// supabase/functions/_shared/api-core/limits.test.ts
import { describe, it, expect } from 'vitest'
import { tierCeiling } from './limits.ts'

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
