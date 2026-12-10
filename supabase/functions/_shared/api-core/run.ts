// supabase/functions/_shared/api-core/run.ts
// Shared auth + dispatch used by BOTH fronts (REST edge function + MCP server).
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { registry } from './capabilities.ts'
import { assertAllowed, GateError } from './gate.ts'
import { resolveToken, buildContext, assertNotBanned } from './context.ts'
import { getSubscriptionTier, isPaidTier } from '../tier.ts'
import { enforceRateLimit } from './limits.ts'
import { validateArgs } from './validate.ts'
import { redactSensitive } from './redact.ts'
import type { ApiContext, Capability } from './types.ts'

export function extractBearer(authHeader: string | null): string {
  const m = /^Bearer\s+(.+)$/i.exec(authHeader ?? '')
  if (!m) throw new GateError('NO_TOKEN', 'Missing bearer token', 401)
  return m[1].trim()
}

type Env = { SUPABASE_URL: string; SUPABASE_ANON_KEY: string; SUPABASE_SERVICE_ROLE_KEY: string; OWNER_JWT_SIGNING_KEY: string }

export async function authenticate(authHeader: string | null, env: Env): Promise<ApiContext> {
  const secret = extractBearer(authHeader)
  const serviceDb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  const resolved = await resolveToken(serviceDb, secret)
  await assertNotBanned(serviceDb, resolved.userId)
  const tier = await getSubscriptionTier(serviceDb, resolved.userId)
  if (!isPaidTier(tier)) throw new GateError('UPGRADE_REQUIRED', 'The API requires a Freelancer or Studio plan', 403)
  await enforceRateLimit(serviceDb, resolved.tokenId, tier) // reject over-limit calls before any capability runs
  return buildContext(env, serviceDb, resolved)
}

export async function runCapability(ctx: ApiContext, cap: Capability, args: Record<string, unknown>): Promise<unknown> {
  assertAllowed(cap, ctx.tier, ctx.scope)
  // LLM clients often send null for parameters they don't use; treat null as "not provided" (at any
  // depth) so a required key still fails clearly and handlers never write a null they weren't meant
  // to. Consequence, by design: the API cannot clear a field to null — that stays a dashboard action.
  const provided = dropNulls(args) as Record<string, unknown>
  validateArgs(cap.input, provided) // never trust the client to have honored the advertised schema
  return redactSensitive(await cap.handler(ctx, provided))
}

function dropNulls(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(dropNulls)
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)]))
  return v
}

export function matchRest(method: string, pathname: string): { cap: Capability; params: Record<string, string> } | null {
  for (const cap of registry) {
    if (cap.rest.method !== method) continue
    const specParts = cap.rest.path.split('/')
    const urlParts = pathname.split('/')
    if (specParts.length !== urlParts.length) continue
    const params: Record<string, string> = {}
    let ok = true
    for (let i = 0; i < specParts.length; i++) {
      if (specParts[i].startsWith(':')) params[specParts[i].slice(1)] = decodeURIComponent(urlParts[i])
      else if (specParts[i] !== urlParts[i]) { ok = false; break }
    }
    if (ok) return { cap, params }
  }
  return null
}

export function assembleArgs(
  pathParams: Record<string, string>,
  searchParams: URLSearchParams,
  body: Record<string, unknown>,
): Record<string, unknown> {
  // Path params are authoritative: applied last so they win over query and body keys
  // (e.g. a JSON body containing `id` must never override the `:id` in the URL path).
  return { ...body, ...Object.fromEntries(searchParams), ...pathParams }
}

export function errorResponse(e: unknown): { status: number; body: { error: { code: string; message: string } } } {
  if (e instanceof GateError) return { status: e.status, body: { error: { code: e.code, message: e.message } } }
  console.error('api unexpected error', e) // details go to the function logs, never to the caller
  return { status: 500, body: { error: { code: 'INTERNAL', message: 'Something went wrong' } } }
}
