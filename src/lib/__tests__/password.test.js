// src/lib/__tests__/password.test.js
import { describe, it, expect } from 'vitest'
import { checkPasswordRules, newPasswordSchema } from '@/lib/password'

const metIds = (pw) => checkPasswordRules(pw).filter((r) => r.met).map((r) => r.id)

describe('checkPasswordRules', () => {
  it('reports each Supabase rule separately', () => {
    expect(metIds('abc')).toEqual(['lowercase'])
    expect(metIds('ABCdef12!')).toEqual(['length', 'uppercase', 'lowercase', 'number', 'symbol'])
  })

  it('counts every symbol Supabase accepts, including ` and ~', () => {
    expect(metIds('`')).toContain('symbol')
    expect(metIds('~')).toContain('symbol')
    expect(metIds('\\')).toContain('symbol')
  })

  it('does not count symbols Supabase rejects (non-ASCII, space)', () => {
    expect(metIds('£')).not.toContain('symbol')
    expect(metIds(' ')).not.toContain('symbol')
  })

  it('does not count accented letters as upper or lower case (Supabase checks ASCII only)', () => {
    expect(metIds('ÉÀ')).not.toContain('uppercase')
    expect(metIds('éà')).not.toContain('lowercase')
  })
})

describe('newPasswordSchema', () => {
  it('accepts a password meeting every rule', () => {
    expect(newPasswordSchema.safeParse('Str0ng!pass').success).toBe(true)
  })

  it('rejects a password missing a rule, naming the requirements', () => {
    const r = newPasswordSchema.safeParse('password1234')
    expect(r.success).toBe(false)
    expect(r.error.issues[0].message).toMatch(/requirements/i)
  })

  it('rejects a password over 72 bytes (bcrypt limit)', () => {
    const r = newPasswordSchema.safeParse('Aa1!' + 'x'.repeat(69))
    expect(r.success).toBe(false)
    expect(r.error.issues[0].message).toMatch(/72/)
  })
})
