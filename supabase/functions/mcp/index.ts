// Remote MCP server (Streamable HTTP). One POST endpoint carries JSON-RPC messages.
// Auth: Authorization: Bearer <PAT>. Deploy: npx supabase functions deploy mcp
import { corsHeadersFor, json as jsonBase } from '../_shared/cors.ts'
import { authenticate, errorResponse } from '../_shared/api-core/run.ts'
import { handleMcp } from '../_shared/api-core/mcp.ts'
import { audit } from '../_shared/api-core/limits.ts'
import '../_shared/api-core/capabilities.ts'

const env = () => ({
  SUPABASE_URL: Deno.env.get('SUPABASE_URL')!, SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY')!,
  SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, OWNER_JWT_SIGNING_KEY: Deno.env.get('OWNER_JWT_SIGNING_KEY')!,
})

Deno.serve(async (req) => {
  const json = (o: unknown, s = 200) => jsonBase(o, s, req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeadersFor(req) })
  if (req.method !== 'POST') return json({ error: { code: 'METHOD', message: 'POST only' } }, 405)
  let ctx
  try { ctx = await authenticate(req.headers.get('Authorization'), env()) }
  catch (e) { const { status, body } = errorResponse(e); return json(body, status) }

  const message = await req.json().catch(() => null)
  if (!message) return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
  const response = await handleMcp(ctx, message) as { error?: unknown } | null
  // Audit only actual capability dispatch (tools/call), and only when it didn't error out —
  // initialize/tools.list don't run a capability, so they're not audited. Best-effort: never
  // let an audit-insert failure clobber the real JSON-RPC response.
  if (message.method === 'tools/call' && response && !response.error) {
    const toolName = (message.params?.name as string) ?? 'unknown'
    await audit(ctx._serviceDb, { token_id: ctx._tokenId, user_id: ctx.userId, capability: toolName, status: 200 })
      .catch(() => {})
  }
  if (response === null) return new Response(null, { status: 202, headers: corsHeadersFor(req) })
  return json(response, 200)
})
