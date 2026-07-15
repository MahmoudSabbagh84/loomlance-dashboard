import { describe, it, expect } from 'vitest'
import { generateToken, hashToken, scopeMarker } from '../apiToken.js'

describe('apiToken (browser twin of _shared/api-core/tokens.ts)', () => {
  it('read token carries the ro marker and a matching 12-char prefix', async () => {
    const t = await generateToken('read')
    expect(t.secret.startsWith('lmnc_ro_')).toBe(true)
    expect(t.prefix).toBe(t.secret.slice(0, 12))
    expect(t.prefix).toHaveLength(12)
    expect(t.hash).toBe(await hashToken(t.secret))
  })

  it('read_write token carries the rw marker', async () => {
    const t = await generateToken('read_write')
    expect(t.secret.startsWith('lmnc_rw_')).toBe(true)
  })

  it('hash is deterministic 64-char hex SHA-256', async () => {
    const h = await hashToken('lmnc_rw_abc')
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(h).toBe(await hashToken('lmnc_rw_abc'))
  })

  it('two generated secrets are unique', async () => {
    const a = await generateToken('read')
    const b = await generateToken('read')
    expect(a.secret).not.toBe(b.secret)
  })

  it('marker helper maps scope', () => {
    expect(scopeMarker('read')).toBe('ro')
    expect(scopeMarker('read_write')).toBe('rw')
  })

  it('secret body is 43 base62 characters', async () => {
    const t = await generateToken('read')
    const body = t.secret.slice('lmnc_ro_'.length)
    expect(body).toHaveLength(43)
    expect(body).toMatch(/^[A-Za-z0-9]{43}$/)
  })
})
