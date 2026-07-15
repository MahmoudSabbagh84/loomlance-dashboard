// supabase/functions/_shared/api-core/context.test.ts
import { describe, it, expect } from 'vitest'
import { mintOwnerJwt } from './context.ts'

// Decode a JWT payload without verifying (test only).
function payload(jwt: string) { return JSON.parse(atob(jwt.split('.')[1])) }

describe('mintOwnerJwt', () => {
  const SECRET = 'test-jwt-secret-at-least-32-bytes-long!!'
  it('embeds sub + authenticated role', async () => {
    const jwt = await mintOwnerJwt(SECRET, 'user-123')
    const p = payload(jwt)
    expect(p.sub).toBe('user-123')
    expect(p.role).toBe('authenticated')
  })
  it('is short-lived (<= 10 min)', async () => {
    const jwt = await mintOwnerJwt(SECRET, 'user-123')
    const p = payload(jwt)
    expect(p.exp - p.iat).toBeLessThanOrEqual(600)
    expect(p.exp - p.iat).toBeGreaterThan(0)
  })
  it('produces three dot-separated segments', async () => {
    expect((await mintOwnerJwt(SECRET, 'u')).split('.')).toHaveLength(3)
  })
})
