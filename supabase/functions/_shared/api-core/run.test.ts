// supabase/functions/_shared/api-core/run.test.ts
import { describe, it, expect } from 'vitest'
import { extractBearer, matchRest, errorResponse, assembleArgs } from './run.ts'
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
})
