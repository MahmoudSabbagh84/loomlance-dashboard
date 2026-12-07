// supabase/functions/_shared/api-core/authenticate.test.ts
// Wiring test: authenticate() must run the ban check before anything else is resolved, so a
// suspended account's still-valid token is refused (2026-11-15 audit, A3).
import { describe, it, expect, vi } from 'vitest'

const state = { bannedUntil: null as string | null, tierLookups: 0 }
vi.mock('jsr:@supabase/supabase-js@2', () => ({
  createClient: () => {
    const chain = (table: string) => {
      const qb: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'update']) qb[m] = () => qb
      qb.maybeSingle = async () => {
        if (table === 'profiles') state.tierLookups++
        return table === 'api_tokens'
          ? { data: { id: 'tok', user_id: 'u1', scope: 'read', revoked_at: null, expires_at: null }, error: null }
          : { data: { subscription_tier: 'tier_2' }, error: null }
      }
      qb.single = qb.maybeSingle
      qb.then = (r: (v: unknown) => unknown) => r({ data: null, error: null })
      return qb
    }
    return {
      from: chain,
      rpc: async () => ({ data: true, error: null }),
      auth: { admin: { getUserById: async () => ({ data: { user: { id: 'u1', banned_until: state.bannedUntil } }, error: null }) } },
    }
  },
}))

import { authenticate } from './run.ts'

const env = { SUPABASE_URL: 'http://x', SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 's', JWT_SECRET: 'j'.repeat(32) }

describe('authenticate', () => {
  it('refuses a valid token whose owner is banned, before resolving tier', async () => {
    state.bannedUntil = new Date(Date.now() + 86_400_000).toISOString()
    state.tierLookups = 0
    await expect(authenticate('Bearer lmnc_ro_whatever', env)).rejects.toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' })
    expect(state.tierLookups).toBe(0)
  })
})
