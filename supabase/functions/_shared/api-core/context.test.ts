// supabase/functions/_shared/api-core/context.test.ts
import { describe, it, expect } from 'vitest'
import { mintOwnerJwt, assertNotBanned } from './context.ts'

const fromB64url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
// Decode a JWT segment without verifying (test only).
const segment = (jwt: string, i: 0 | 1) => JSON.parse(new TextDecoder().decode(fromB64url(jwt.split('.')[i])))

// A key shaped like `supabase gen signing-key --algorithm ES256` output: a private EC JWK + kid.
async function makeSigningKey(kid = 'test-kid-1') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.privateKey)), kid }
  return { json: JSON.stringify(jwk), publicKey: pair.publicKey }
}

describe('mintOwnerJwt', () => {
  it('signs ES256 with the imported key, naming it by kid so Supabase can find the public key', async () => {
    const key = await makeSigningKey('my-kid')
    const jwt = await mintOwnerJwt(key.json, 'user-123')
    expect(segment(jwt, 0)).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'my-kid' })
    const [h, p, s] = jwt.split('.')
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key.publicKey, fromB64url(s), new TextEncoder().encode(`${h}.${p}`))
    expect(valid).toBe(true)
  })
  it('embeds sub + authenticated role/audience', async () => {
    const p = segment(await mintOwnerJwt((await makeSigningKey()).json, 'user-123'), 1)
    expect(p).toMatchObject({ sub: 'user-123', role: 'authenticated', aud: 'authenticated' })
  })
  it('is short-lived (<= 10 min)', async () => {
    const p = segment(await mintOwnerJwt((await makeSigningKey()).json, 'user-123'), 1)
    expect(p.exp - p.iat).toBeLessThanOrEqual(600)
    expect(p.exp - p.iat).toBeGreaterThan(0)
  })
  it('refuses a missing or unusable signing key with a message naming the secret', async () => {
    const { json } = await makeSigningKey()
    const { kid: _kid, ...noKid } = JSON.parse(json)
    const { d: _d, ...publicOnly } = JSON.parse(json)
    for (const bad of [undefined, '', 'not json', JSON.stringify(noKid), JSON.stringify(publicOnly)]) {
      await expect(mintOwnerJwt(bad as unknown as string, 'u')).rejects.toThrow(/OWNER_JWT_SIGNING_KEY/)
    }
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
