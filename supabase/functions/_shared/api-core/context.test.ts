// supabase/functions/_shared/api-core/context.test.ts
import { describe, it, expect } from 'vitest'
import { mintOwnerJwt, assertNotBanned } from './context.ts'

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

describe('assertNotBanned', () => {
  const svc = (result: { data?: unknown; error?: unknown }) =>
    ({ auth: { admin: { getUserById: async () => ({ data: result.data ?? null, error: result.error ?? null }) } } }) as never
  const future = new Date(Date.now() + 86_400_000).toISOString()
  const past = new Date(Date.now() - 86_400_000).toISOString()

  it('rejects a currently-banned account with a 403', async () => {
    await expect(assertNotBanned(svc({ data: { user: { id: 'u', banned_until: future } } }), 'u'))
      .rejects.toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' })
  })
  it('allows an account that was never banned, or whose ban has lapsed', async () => {
    await expect(assertNotBanned(svc({ data: { user: { id: 'u', banned_until: null } } }), 'u')).resolves.toBeUndefined()
    await expect(assertNotBanned(svc({ data: { user: { id: 'u', banned_until: past } } }), 'u')).resolves.toBeUndefined()
  })
  it('fails closed when the account cannot be looked up', async () => {
    await expect(assertNotBanned(svc({ error: { message: 'gotrue down' } }), 'u')).rejects.toMatchObject({ status: 503 })
    await expect(assertNotBanned(svc({ data: { user: null } }), 'u')).rejects.toMatchObject({ status: 401 })
  })
})
