// supabase/functions/_shared/api-core/validate.test.ts
import { describe, it, expect } from 'vitest'
import { validateArgs } from './validate.ts'
import { GateError } from './gate.ts'
import type { JsonSchema } from './types.ts'

const UUID = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b'

function rejection(schema: JsonSchema, args: Record<string, unknown>): GateError {
  try { validateArgs(schema, args) } catch (e) { return e as GateError }
  throw new Error('expected validateArgs to throw')
}

describe('validateArgs', () => {
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      title: { type: 'string', maxLength: 10 },
      minutes: { type: 'integer', minimum: 1, maximum: 1440 },
      billable: { type: 'boolean' },
      lines: { type: 'array', minItems: 1, maxItems: 2, items: {
        type: 'object', properties: { unit_price: { type: 'number', minimum: 0 } }, required: ['unit_price'] } },
    },
    required: ['id'],
  }

  it('accepts args that match the schema', () => {
    expect(() => validateArgs(schema, { id: UUID, title: 'ok', minutes: 60, billable: true,
      lines: [{ unit_price: 5 }] })).not.toThrow()
  })
  it('rejects a missing required key with a 422', () => {
    const e = rejection(schema, {})
    expect(e).toBeInstanceOf(GateError)
    expect(e.status).toBe(422)
    expect(e.code).toBe('INVALID_ARGS')
    expect(e.message).toMatch(/id/)
  })
  it('rejects unknown keys (a hallucinated or smuggled parameter)', () => {
    expect(rejection(schema, { id: UUID, hourly_rate: 9999 }).message).toMatch(/hourly_rate/)
  })
  it('rejects a wrong type', () => {
    expect(rejection(schema, { id: UUID, minutes: '60' }).message).toMatch(/minutes/)
  })
  it('rejects a non-uuid id', () => {
    expect(rejection(schema, { id: 'not-a-uuid' }).message).toMatch(/id/)
  })
  it('rejects a non-integer for an integer field', () => {
    expect(rejection(schema, { id: UUID, minutes: 1.5 }).message).toMatch(/minutes/)
  })
  it('rejects numbers outside the allowed range (negative or huge time entries)', () => {
    expect(rejection(schema, { id: UUID, minutes: -30 }).message).toMatch(/minutes/)
    expect(rejection(schema, { id: UUID, minutes: 100000 }).message).toMatch(/minutes/)
  })
  it('rejects strings over maxLength', () => {
    expect(rejection(schema, { id: UUID, title: 'x'.repeat(11) }).message).toMatch(/title/)
  })
  it('enforces array size limits', () => {
    expect(rejection(schema, { id: UUID, lines: [] }).message).toMatch(/lines/)
    expect(rejection(schema, { id: UUID, lines: [{ unit_price: 1 }, { unit_price: 1 }, { unit_price: 1 }] }).message)
      .toMatch(/lines/)
  })
  it('validates array items against the item schema', () => {
    expect(rejection(schema, { id: UUID, lines: [{ unit_price: -5 }] }).message).toMatch(/lines\[0\]\.unit_price/)
    expect(rejection(schema, { id: UUID, lines: [{}] }).message).toMatch(/lines\[0\]\.unit_price/)
  })
  it('rejects values outside an enum', () => {
    const s: JsonSchema = { type: 'object', properties: { status: { type: 'string', enum: ['active', 'paused'] } } }
    expect(rejection(s, { status: 'deleted' }).message).toMatch(/status/)
    expect(() => validateArgs(s, { status: 'paused' })).not.toThrow()
  })
  it('accepts an ISO date for format: date and rejects garbage', () => {
    const s: JsonSchema = { type: 'object', properties: { from: { type: 'string', format: 'date' } } }
    expect(() => validateArgs(s, { from: '2026-11-15' })).not.toThrow()
    expect(rejection(s, { from: 'yesterday' }).message).toMatch(/from/)
  })

  it('rejects keys inherited from Object.prototype (constructor, toString, __proto__)', () => {
    const s: JsonSchema = { type: 'object', properties: { name: { type: 'string' } } }
    expect(rejection(s, { constructor: 'x' }).message).toMatch(/constructor/)
    expect(rejection(s, { toString: 'x' }).message).toMatch(/toString/)
    expect(rejection(s, JSON.parse('{"__proto__": {"polluted": true}}')).message).toMatch(/__proto__/)
  })
  it('rejects impossible calendar dates', () => {
    const s: JsonSchema = { type: 'object', properties: { d: { type: 'string', format: 'date' } } }
    expect(rejection(s, { d: '2026-02-30' }).message).toMatch(/d/)
    expect(() => validateArgs(s, { d: '2028-02-29' })).not.toThrow() // leap day is real
  })
  it('requires an ISO-shaped date-time', () => {
    const s: JsonSchema = { type: 'object', properties: { t: { type: 'string', format: 'date-time' } } }
    expect(rejection(s, { t: '1' }).message).toMatch(/t/)
    expect(() => validateArgs(s, { t: '2026-11-15T10:30:00Z' })).not.toThrow()
    expect(() => validateArgs(s, { t: '2026-11-15T10:30:00.000-05:00' })).not.toThrow()
  })
})
