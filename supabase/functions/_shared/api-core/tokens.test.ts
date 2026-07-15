import { describe, it, expect } from 'vitest'
import { generateToken, hashToken, tokenScopeMarker } from './tokens.ts'

describe('api token generation', () => {
  it('read token carries the ro marker and matching prefix', async () => {
    const t = await generateToken('read')
    expect(t.secret.startsWith('lmnc_ro_')).toBe(true)
    expect(t.prefix).toBe(t.secret.slice(0, 12))
    expect(t.hash).toBe(await hashToken(t.secret))
  })
  it('read_write token carries the rw marker', async () => {
    const t = await generateToken('read_write')
    expect(t.secret.startsWith('lmnc_rw_')).toBe(true)
  })
  it('hash is deterministic hex SHA-256 (64 chars)', async () => {
    const h = await hashToken('lmnc_rw_abc')
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(h).toBe(await hashToken('lmnc_rw_abc'))
  })
  it('two generated secrets are unique', async () => {
    const a = await generateToken('read'); const b = await generateToken('read')
    expect(a.secret).not.toBe(b.secret)
  })
  it('marker helper maps scope', () => {
    expect(tokenScopeMarker('read')).toBe('ro')
    expect(tokenScopeMarker('read_write')).toBe('rw')
  })
})
