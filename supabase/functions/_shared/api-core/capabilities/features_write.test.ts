// supabase/functions/_shared/api-core/capabilities/features_write.test.ts
import { describe, it, expect, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import { FEATURES } from '../../tier.ts'
import type { ApiContext } from '../types.ts'

const byName = (n: string) => registry.find((c) => c.name === n)!

describe('feature write capabilities', () => {
  beforeAll(async () => { await import('./features_write.ts') })
  it('time tools are tagged TIME_TRACKING', () => {
    for (const n of ['list_time_entries', 'log_time', 'generate_invoice_from_time'])
      expect(byName(n).feature).toBe(FEATURES.TIME_TRACKING)
  })
  it('expense tools are tagged EXPENSES (studio only)', () => {
    for (const n of ['list_expenses', 'create_expense', 'generate_invoice_from_expenses'])
      expect(byName(n).feature).toBe(FEATURES.EXPENSES)
  })
  it('create_change_request is tagged CHANGE_REQUESTS and is write', () => {
    expect(byName('create_change_request').feature).toBe(FEATURES.CHANGE_REQUESTS)
    expect(byName('create_change_request').access).toBe('write')
  })
  it('no capability in this group sends anything', () => {
    for (const n of ['log_time','create_expense','create_change_request'])
      expect(byName(n).summary.toLowerCase()).not.toContain('send')
  })
})

// Regression coverage (mirrors Task 5's create_draft_invoice user_id fix): time_entries, expenses,
// and change_requests all have `user_id uuid not null` + an RLS `with check (user_id = auth.uid())`
// — an insert missing user_id would be rejected. Stub asserts the handlers set it.
function stubDb(row: unknown) {
  const res = { data: row, error: null }
  const inserted: Record<string, unknown[]> = {}
  function makeQb(table: string) {
    const qb: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order']) qb[m] = () => qb
    qb.insert = (payload: unknown) => {
      const rowsIn = Array.isArray(payload) ? payload : [payload]
      inserted[table] = (inserted[table] ?? []).concat(rowsIn)
      return qb
    }
    ;(qb as { single: unknown }).single = async () => res
    return qb
  }
  return { from: (table: string) => makeQb(table), rpc: async () => ({ data: 'inv-1', error: null }), inserted }
}
type StubDb = ReturnType<typeof stubDb>
const ctxWithDb = (db: StubDb): ApiContext =>
  ({ userId: 'u1', tier: 'tier_2', scope: 'read_write', db: db as never })

describe('feature write capabilities set user_id on insert', () => {
  beforeAll(async () => { await import('./features_write.ts') })

  it('log_time inserts a time_entries row with user_id and a completed span (ended_at set)', async () => {
    const db = stubDb({ id: 't1' })
    await byName('log_time').handler(ctxWithDb(db), { project_id: 'p1', minutes: 30 })
    const row = db.inserted['time_entries'][0] as Record<string, unknown>
    expect(row.user_id).toBe('u1')
    expect(row.duration_minutes).toBe(30)
    expect(row.started_at).toBeTruthy()
    expect(row.ended_at).toBeTruthy() // required for generate_invoice_from_time_for_project eligibility
  })

  it('log_time carries an explicit hourly_rate straight through to the insert', async () => {
    const db = stubDb({ id: 't1' })
    await byName('log_time').handler(ctxWithDb(db), { project_id: 'p1', minutes: 30, hourly_rate: 90 })
    const row = db.inserted['time_entries'][0] as Record<string, unknown>
    expect(row.hourly_rate).toBe(90)
  })

  it('log_time falls back to the tagged contract\'s hourly_rate when none is passed explicitly', async () => {
    const db = stubDb({ hourly_rate: 75 }) // stubbed contract row returned by the contracts lookup
    await byName('log_time').handler(ctxWithDb(db), { project_id: 'p1', minutes: 30, contract_id: 'c1' })
    const row = db.inserted['time_entries'][0] as Record<string, unknown>
    expect(row.hourly_rate).toBe(75)
  })

  it('create_expense inserts an expenses row with user_id and spent_on (not spent_at)', async () => {
    const db = stubDb({ id: 'e1' })
    await byName('create_expense').handler(ctxWithDb(db), { category: 'Software', amount: 42 })
    const row = db.inserted['expenses'][0] as Record<string, unknown>
    expect(row.user_id).toBe('u1')
    expect(row.spent_on).toBeTruthy()
    expect(row.spent_at).toBeUndefined()
  })

  it('create_change_request inserts a change_requests row with user_id and status=draft', async () => {
    const db = stubDb({ id: 'cr1' })
    await byName('create_change_request').handler(ctxWithDb(db), { project_id: 'p1', title: 'Extra scope', amount: 500 })
    const row = db.inserted['change_requests'][0] as Record<string, unknown>
    expect(row.user_id).toBe('u1')
    expect(row.status).toBe('draft')
  })
})
