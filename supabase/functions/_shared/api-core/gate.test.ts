import { describe, it, expect } from 'vitest'
import { filterCapabilities, assertAllowed, GateError } from './gate.ts'
import { FEATURES } from '../tier.ts'
import type { Capability } from './types.ts'

const cap = (over: Partial<Capability>): Capability => ({
  name: 'x', feature: null, access: 'read', summary: '', input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/x' }, handler: async () => ({}), ...over,
})

const READ = cap({ name: 'list_clients', feature: null, access: 'read' })
const WRITE = cap({ name: 'create_client', feature: null, access: 'write' })
const EXPENSE = cap({ name: 'list_expenses', feature: FEATURES.EXPENSES, access: 'read' })
const all = [READ, WRITE, EXPENSE]

describe('gate.filterCapabilities', () => {
  it('free tier sees nothing', () => {
    expect(filterCapabilities(all, 'free', 'read_write')).toEqual([])
  })
  it('tier_1 read_write sees core read+write but not expenses (studio feature)', () => {
    const names = filterCapabilities(all, 'tier_1', 'read_write').map((c) => c.name)
    expect(names).toEqual(['list_clients', 'create_client'])
  })
  it('tier_1 read token sees only read capabilities', () => {
    expect(filterCapabilities(all, 'tier_1', 'read').map((c) => c.name)).toEqual(['list_clients'])
  })
  it('tier_2 read_write sees expenses too', () => {
    expect(filterCapabilities(all, 'tier_2', 'read_write').map((c) => c.name))
      .toEqual(['list_clients', 'create_client', 'list_expenses'])
  })
})

describe('gate.assertAllowed', () => {
  it('throws 403 when tier lacks the feature', () => {
    try { assertAllowed(EXPENSE, 'tier_1', 'read_write'); throw new Error('no throw') }
    catch (e) { expect(e).toBeInstanceOf(GateError); expect((e as GateError).status).toBe(403) }
  })
  it('throws 403 when a read token calls a write capability', () => {
    try { assertAllowed(WRITE, 'tier_2', 'read'); throw new Error('no throw') }
    catch (e) { expect((e as GateError).status).toBe(403); expect((e as GateError).code).toBe('READ_ONLY_TOKEN') }
  })
  it('does not throw for an allowed capability', () => {
    expect(() => assertAllowed(READ, 'tier_1', 'read')).not.toThrow()
  })
})
