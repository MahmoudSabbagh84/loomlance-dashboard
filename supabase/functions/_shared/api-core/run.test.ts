// supabase/functions/_shared/api-core/run.test.ts
import { describe, it, expect, vi } from 'vitest'
import { extractBearer, matchRest, errorResponse, assembleArgs, runCapability } from './run.ts'
import { GateError } from './gate.ts'
import '../api-core/capabilities.ts' // populate registry

describe('extractBearer', () => {
  it('reads the token from an Authorization header', () => {
    expect(extractBearer('Bearer lmnc_rw_abc')).toBe('lmnc_rw_abc')
  })
  it('throws 401 when missing', () => {
    try { extractBearer(null); throw new Error('no throw') }
    catch (e) { expect((e as GateError).status).toBe(401) }
  })
})

describe('matchRest', () => {
  it('matches a static path to its capability', () => {
    expect(matchRest('GET', '/v1/clients')?.cap.name).toBe('list_clients')
  })
  it('matches a param path and extracts :id', () => {
    const m = matchRest('GET', '/v1/clients/abc-123')!
    expect(m.cap.name).toBe('get_client'); expect(m.params.id).toBe('abc-123')
  })
  it('returns null for an unknown path', () => {
    expect(matchRest('GET', '/v1/nope')).toBeNull()
  })
})

describe('assembleArgs', () => {
  it('path params win over both query and body (path authority prevents id spoofing)', () => {
    const args = assembleArgs({ id: 'PATH' }, new URLSearchParams('id=QUERY'), { id: 'BODY', name: 'x' })
    expect(args).toEqual({ id: 'PATH', name: 'x' })
  })
  it('query wins over body for a non-path key', () => {
    const args = assembleArgs({}, new URLSearchParams('name=fromQuery'), { name: 'fromBody' })
    expect(args.name).toBe('fromQuery')
  })
})

describe('errorResponse', () => {
  it('maps GateError to its status + code', () => {
    const r = errorResponse(new GateError('FEATURE_LOCKED', 'nope', 403))
    expect(r.status).toBe(403); expect(r.body.error.code).toBe('FEATURE_LOCKED')
  })
  it('maps unknown errors to 500 generic', () => {
    const r = errorResponse(new Error('boom'))
    expect(r.status).toBe(500); expect(r.body.error.code).toBe('INTERNAL')
  })
  it('logs an unknown error (e.g. a misconfigured signing key) but keeps it out of the response', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const boom = new Error('OWNER_JWT_SIGNING_KEY is not set')
    const r = errorResponse(boom)
    expect(log).toHaveBeenCalledWith(expect.any(String), boom)
    expect(JSON.stringify(r.body)).not.toContain('OWNER_JWT_SIGNING_KEY')
    log.mockRestore()
  })
  it('does not log expected GateErrors (401s/403s are normal traffic)', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    errorResponse(new GateError('INVALID_TOKEN', 'Invalid API token', 401))
    expect(log).not.toHaveBeenCalled()
    log.mockRestore()
  })
})

describe('runCapability safety rails', () => {
  const ctx = { userId: 'u', tier: 'tier_2', scope: 'read_write', db: null } as never
  const fakeCap = (result: unknown) => ({
    name: 'fake_read', feature: null, access: 'read' as const, summary: 'fake',
    input: { type: 'object' as const, properties: { id: { type: 'string' as const } } },
    rest: { method: 'GET' as const, path: '/v1/fake' },
    handler: async () => result,
  })

  it('validates args against the capability schema before the handler runs (unknown key -> 422)', async () => {
    let ran = false
    const cap = { ...fakeCap({}), handler: async () => { ran = true; return {} } }
    await expect(runCapability(ctx, cap, { id: 'x', smuggled: 1 })).rejects.toMatchObject({ status: 422 })
    expect(ran).toBe(false)
  })

  it('treats null optional args as omitted (LLM clients often send null for unused params)', async () => {
    let received: Record<string, unknown> | undefined
    const cap = { ...fakeCap({}), handler: async (_c: unknown, a: Record<string, unknown>) => { received = a; return {} } }
    await runCapability(ctx, cap, { id: null })
    expect(received).toEqual({})
  })

  it('treats nested null fields (e.g. invoice line quantity) as omitted too', async () => {
    let received: Record<string, unknown> | undefined
    const cap = { ...fakeCap({}),
      input: { type: 'object' as const, properties: { lines: { type: 'array' as const, items: { type: 'object' as const,
        properties: { description: { type: 'string' as const }, quantity: { type: 'number' as const } } } } } },
      handler: async (_c: unknown, a: Record<string, unknown>) => { received = a; return {} } }
    await runCapability(ctx, cap, { lines: [{ description: 'x', quantity: null }] })
    expect(received).toEqual({ lines: [{ description: 'x' }] })
  })

  it('strips secret-shaped keys by suffix, not just by exact name', async () => {
    const out = JSON.stringify(await runCapability(ctx, fakeCap({ id: 'v1', label: 'kept',
      notes_ciphertext: 'a', notes_iv: 'b', avatar_path: 'c', refresh_token: 'd', file_hash: 'e' }), {}))
    for (const k of ['notes_ciphertext', 'notes_iv', 'avatar_path', 'refresh_token', 'file_hash'])
      expect(out).not.toContain(k)
    expect(out).toContain('kept')
  })

  it('strips client-link tokens and signature data from results, however deeply nested', async () => {
    const out = await runCapability(ctx, fakeCap([{
      id: 'c1', public_token: 'SIGN-LINK', signature_image: 'data:', signer_ip: '1.2.3.4',
      signer_user_agent: 'UA', payment_instructions: 'IBAN', title: 'kept',
      invoices: [{ id: 'i1', public_token: 'PAY-LINK', secret_ciphertext: 'x', wrapped_dek: 'y' }],
    }]), {}) as Array<Record<string, unknown>>
    const text = JSON.stringify(out)
    for (const leaked of ['SIGN-LINK', 'PAY-LINK', 'public_token', 'signature_image', 'signer_ip',
      'signer_user_agent', 'payment_instructions', 'secret_ciphertext', 'wrapped_dek'])
      expect(text).not.toContain(leaked)
    expect(out[0].title).toBe('kept')
  })
})
