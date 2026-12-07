// supabase/functions/_shared/api-core/context.ts
// Resolves a PAT to an owner-scoped Supabase client. The client carries a short-lived owner JWT
// so RLS applies to every capability handler (defense-in-depth for an AI-driven write surface).
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { hashToken, type TokenScope } from './tokens.ts'
import { getSubscriptionTier } from '../tier.ts'
import { GateError } from './gate.ts'
import type { ApiContext } from './types.ts'

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const jsonSeg = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)))

export async function mintOwnerJwt(jwtSecret: string, userId: string): Promise<string> {
  const iat = Math.floor(Date.now() / 1000)
  const header = jsonSeg({ alg: 'HS256', typ: 'JWT' })
  const body = jsonSeg({ sub: userId, role: 'authenticated', aud: 'authenticated', iat, exp: iat + 300 })
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(jwtSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${body}`))
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`
}

export async function resolveToken(serviceDb: SupabaseClient, rawSecret: string):
  Promise<{ userId: string; scope: TokenScope; tokenId: string }> {
  const hash = await hashToken(rawSecret)
  const { data } = await serviceDb.from('api_tokens')
    .select('id, user_id, scope, revoked_at, expires_at').eq('token_hash', hash).maybeSingle()
  if (!data) throw new GateError('INVALID_TOKEN', 'Invalid API token', 401)
  if (data.revoked_at) throw new GateError('REVOKED_TOKEN', 'This token was revoked', 401)
  if (data.expires_at && new Date(data.expires_at).getTime() < Date.now())
    throw new GateError('EXPIRED_TOKEN', 'This token has expired', 401)
  await serviceDb.from('api_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', data.id)
  return { userId: data.user_id, scope: data.scope as TokenScope, tokenId: data.id }
}

// A token keeps working only while its owner could still sign in. An admin ban blocks sign-in
// (GoTrue) but PostgREST never consults ban state, so without this an existing token would
// outlive the ban. Checked live (not by revoking tokens) so an unban restores access cleanly.
export async function assertNotBanned(serviceDb: SupabaseClient, userId: string): Promise<void> {
  const { data, error } = await serviceDb.auth.admin.getUserById(userId)
  if (error) {
    console.error('ban check failed', error)
    throw new GateError('AUTH_UNAVAILABLE', 'Could not verify the account', 503)
  }
  const user = data?.user as { banned_until?: string | null } | null | undefined
  if (!user) throw new GateError('INVALID_TOKEN', 'Invalid API token', 401)
  if (user.banned_until && new Date(user.banned_until).getTime() > Date.now())
    throw new GateError('ACCOUNT_SUSPENDED', 'This account is suspended', 403)
}

export async function buildContext(
  env: { SUPABASE_URL: string; SUPABASE_ANON_KEY: string; SUPABASE_SERVICE_ROLE_KEY: string; JWT_SECRET: string },
  serviceDb: SupabaseClient,
  resolved: { userId: string; scope: TokenScope; tokenId: string },
): Promise<ApiContext> {
  const tier = await getSubscriptionTier(serviceDb, resolved.userId)
  const ownerJwt = await mintOwnerJwt(env.JWT_SECRET, resolved.userId)
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${ownerJwt}` } }, auth: { persistSession: false, autoRefreshToken: false },
  })
  return { userId: resolved.userId, tier, scope: resolved.scope, db, _serviceDb: serviceDb, _tokenId: resolved.tokenId }
}
