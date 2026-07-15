// supabase/functions/_shared/api-core/limits.ts
// Per-token, tier-scaled rate limiting (fixed one-minute window) + best-effort audit logging.
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { GateError } from './gate.ts'

export function tierCeiling(tier: string): number {
  if (tier === 'tier_2') return 600
  if (tier === 'tier_1') return 120
  return 0
}

export async function enforceRateLimit(serviceDb: SupabaseClient, tokenId: string, tier: string): Promise<void> {
  const windowStart = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString()
  const { data: underCeiling, error } = await serviceDb.rpc('api_rate_bump',
    { p_token_id: tokenId, p_window_start: windowStart, p_ceiling: tierCeiling(tier) })
  if (error) {
    console.error('api_rate_bump failed', error)
    throw new GateError('RATE_LIMIT_UNAVAILABLE', 'Rate limit check failed', 503)
  }
  if (underCeiling === false) throw new GateError('RATE_LIMITED', 'Rate limit exceeded', 429)
}

// Best-effort: callers must not let an audit-insert failure clobber the real response.
export async function audit(serviceDb: SupabaseClient, row: {
  token_id: string; user_id: string; capability: string; status: number }): Promise<void> {
  const { error } = await serviceDb.from('api_audit').insert(row)
  if (error) console.error('api_audit insert failed', error)
}
