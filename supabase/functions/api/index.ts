// Versioned REST front over the shared api-core. Deploy: npx supabase functions deploy api
import { corsHeadersFor, json as jsonBase } from '../_shared/cors.ts'
import { authenticate, matchRest, runCapability, errorResponse, assembleArgs } from '../_shared/api-core/run.ts'
import { audit } from '../_shared/api-core/limits.ts'
import '../_shared/api-core/capabilities.ts' // populate the registry (all groups self-register)

const env = () => ({
  SUPABASE_URL: Deno.env.get('SUPABASE_URL')!, SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY')!,
  SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, OWNER_JWT_SIGNING_KEY: Deno.env.get('OWNER_JWT_SIGNING_KEY')!,
})

Deno.serve(async (req) => {
  const json = (o: unknown, s = 200) => jsonBase(o, s, req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeadersFor(req) })
  try {
    const ctx = await authenticate(req.headers.get('Authorization'), env())
    const url = new URL(req.url)
    // Strip the function mount prefix so paths compare as /v1/...
    const pathname = url.pathname.replace(/^\/api/, '') || '/'
    const match = matchRest(req.method, pathname)
    if (!match) return json({ error: { code: 'NOT_FOUND', message: 'Unknown endpoint' } }, 404)
    const body = req.method === 'GET' ? {} : await req.json().catch(() => ({}))
    const args = assembleArgs(match.params, url.searchParams, body)
    const result = await runCapability(ctx, match.cap, args)
    // Best-effort: awaited (so it completes before the edge function returns/suspends) but
    // its own failure must never fail the real response.
    await audit(ctx._serviceDb, { token_id: ctx._tokenId, user_id: ctx.userId, capability: match.cap.name, status: 200 })
      .catch(() => {})
    return json(result, 200)
  } catch (e) {
    const { status, body } = errorResponse(e)
    return json(body, status)
  }
})
