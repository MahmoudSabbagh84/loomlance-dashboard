// supabase/functions/_shared/api-core/limits.test.ts
import { describe, it, expect } from 'vitest'
import { tierCeiling, enforceRateLimit } from './limits.ts'
import { GateError } from './gate.ts'

describe('tierCeiling', () => {
  it('scales by tier', () => {
    expect(tierCeiling('tier_1')).toBe(120)
    expect(tierCeiling('tier_2')).toBe(600)
  })
  it('free/unknown gets 0 (cannot call anyway)', () => {
    expect(tierCeiling('free')).toBe(0)
    expect(tierCeiling('nonsense')).toBe(0)
  })
})

function stubDb(preset: { data: boolean | null; error: { message: string } | null }) {
  return { rpc: async () => preset } as any
}

describe('enforceRateLimit', () => {
  it('resolves without throwing when under ceiling', async () => {
    const db = stubDb({ data: true, error: null })
    await expect(enforceRateLimit(db, 'token-1', 'tier_1')).resolves.toBeUndefined()
  })

  it('throws a 429 RATE_LIMITED GateError when over ceiling', async () => {
    const db = stubDb({ data: false, error: null })
    await expect(enforceRateLimit(db, 'token-1', 'tier_1')).rejects.toMatchObject({
      name: 'GateError', code: 'RATE_LIMITED', status: 429,
    })
  })

  it('fails closed with a 503 GateError when the RPC errors', async () => {
    const db = stubDb({ data: null, error: { message: 'boom' } })
    await expect(enforceRateLimit(db, 'token-1', 'tier_1')).rejects.toMatchObject({
      name: 'GateError', code: 'RATE_LIMIT_UNAVAILABLE', status: 503,
    })
  })

  it('rejects with an instance of GateError specifically', async () => {
    const db = stubDb({ data: null, error: { message: 'boom' } })
    await expect(enforceRateLimit(db, 'token-1', 'tier_1')).rejects.toBeInstanceOf(GateError)
  })
})
