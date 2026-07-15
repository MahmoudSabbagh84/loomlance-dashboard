// supabase/functions/_shared/api-core/types.ts
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import type { TokenScope } from './tokens.ts'
export type { TokenScope }

// JSON Schema subset we use for tool input validation (also serves MCP inputSchema).
export type JsonSchema = { type: 'object'; properties?: Record<string, unknown>; required?: string[] }

// Filled in by context.ts; import-only here to avoid a cycle.
export type ApiContext = {
  userId: string
  tier: string
  scope: TokenScope
  db: import('jsr:@supabase/supabase-js@2').SupabaseClient // owner-scoped (RLS applies)
  _serviceDb: SupabaseClient // service-role client, for rate-limit/audit bookkeeping only
  _tokenId: string
}

export type Capability = {
  name: string
  feature: string | null           // FEATURES.* value, or null for all paid tiers
  access: 'read' | 'write'
  summary: string
  input: JsonSchema
  rest: { method: 'GET' | 'POST' | 'PATCH'; path: string }
  handler: (ctx: ApiContext, args: Record<string, unknown>) => Promise<unknown>
}
