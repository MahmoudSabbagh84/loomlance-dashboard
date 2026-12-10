// supabase/functions/_shared/api-core/db.test.ts
import { describe, it, expect, vi } from 'vitest'
import { check, rows } from './db.ts'
import { GateError } from './gate.ts'

const fail = (error: { code?: string; message?: string }) => ({ data: null, error })

function thrown(fn: () => unknown): GateError {
  try { fn() } catch (e) { return e as GateError }
  throw new Error('expected a throw')
}

describe('check', () => {
  it('returns the data when the query succeeded', () => {
    expect(check({ data: { id: 'c1' }, error: null })).toEqual({ id: 'c1' })
  })

  it('turns a rejected request (e.g. PostgREST refusing the owner JWT) into DB_ERROR, never empty data', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const e = thrown(() => check(fail({ code: 'PGRST301', message: 'No suitable key or wrong key type' })))
    expect(e).toBeInstanceOf(GateError)
    expect(e.code).toBe('DB_ERROR')
    expect(e.status).toBe(502)
    expect(e.message).not.toMatch(/PGRST|key/i) // internals stay in the log, not in the reply
  })

  it('maps "no row" from .single() to NOT_FOUND 404', () => {
    const e = thrown(() => check(fail({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' })))
    expect(e.code).toBe('NOT_FOUND')
    expect(e.status).toBe(404)
  })

  it('surfaces our own SQL business rules (raise exception KEYWORD) as a 409 with that code', () => {
    const e = thrown(() => check(fail({ code: 'P0001', message: 'NO_UNBILLED_TIME for project' })))
    expect(e.code).toBe('NO_UNBILLED_TIME')
    expect(e.status).toBe(409)
    expect(e.message).toMatch(/no unbilled time/i)
  })

  it('does not echo free-text P0001 messages', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const e = thrown(() => check(fail({ code: 'P0001', message: 'internal detail: table x' })))
    expect(e.code).toBe('DB_ERROR')
  })
})

describe('rows', () => {
  it('returns [] for a successful empty result', () => {
    expect(rows({ data: null, error: null })).toEqual([])
  })

  it('throws instead of returning [] when the query failed', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => rows(fail({ code: 'PGRST301', message: 'JWT rejected' }))).toThrow(GateError)
  })
})
