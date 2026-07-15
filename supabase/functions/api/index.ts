// Versioned REST front over the shared api-core. Deploy: npx supabase functions deploy api
import { corsHeadersFor, json as jsonBase } from '../_shared/cors.ts'
import { authenticate, matchRest, runCapability, errorResponse } from '../_shared/api-core/run.ts'
import '../_shared/api-core/capabilities.ts' // populate the registry (all groups self-register)

const env = () => ({
  SUPABASE_URL: Deno.env.get('SUPABASE_URL')!, SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY')!,
  SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, JWT_SECRET: Deno.env.get('JWT_SECRET')!,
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
    const args: Record<string, unknown> = { ...match.params, ...Object.fromEntries(url.searchParams) }
    if (req.method !== 'GET') Object.assign(args, await req.json().catch(() => ({})))
    return json(await runCapability(ctx, match.cap, args), 200)
  } catch (e) {
    const { status, body } = errorResponse(e)
    return json(body, status)
  }
})
