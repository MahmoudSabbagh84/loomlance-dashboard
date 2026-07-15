// supabase/functions/_shared/api-core/capabilities/core.test.ts
import { describe, it, expect, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import '../capabilities.ts' // ensure whoami + core register
import type { ApiContext } from '../types.ts'

// Minimal chainable stub of the Supabase query builder used by the handlers. Routes `from(table)`
// by table name so callers can distinguish e.g. the `invoices` insert from the `invoice_line_items`
// insert, and records every `.insert(...)` payload (keyed by table) so tests can assert on it.
function stubDb(
  rows: unknown,
  rpcResult: unknown = { data: 'INV-0001', error: null },
  errorTables: Set<string> = new Set(),
) {
  const res = { data: rows, error: null }
  const inserted: Record<string, unknown[]> = {}
  function makeQb(table: string) {
    const qb: Record<string, unknown> = {}
    const tableRes = errorTables.has(table) ? { data: null, error: { message: `stubbed ${table} insert error` } } : res
    for (const m of ['select', 'eq', 'order', 'limit', 'update', 'is']) qb[m] = () => qb
    qb.insert = (payload: unknown) => {
      const rowsIn = Array.isArray(payload) ? payload : [payload]
      inserted[table] = (inserted[table] ?? []).concat(rowsIn)
      return qb
    }
    ;(qb as { single: unknown }).single = async () => (Array.isArray(rows) ? { data: rows[0], error: null } : tableRes)
    ;(qb as { maybeSingle: unknown }).maybeSingle = async () => (Array.isArray(rows) ? { data: rows[0], error: null } : tableRes)
    ;(qb as { then: unknown }).then = (r: (v: typeof res) => unknown) => r(tableRes)
    return qb
  }
  return { from: (table: string) => makeQb(table), rpc: async () => rpcResult, inserted }
}
type StubDb = ReturnType<typeof stubDb>
const ctxWithDb = (db: StubDb): ApiContext =>
  ({ userId: 'u', tier: 'tier_2', scope: 'read_write', db: db as never })
const ctx = (rows: unknown): ApiContext => ctxWithDb(stubDb(rows))

const byName = (n: string) => registry.find((c) => c.name === n)!

describe('core capabilities registered', () => {
  beforeAll(async () => { await import('./core.ts') })
  it('registers all 16 core capabilities', () => {
    for (const n of ['list_clients','get_client','create_client','update_client','list_projects',
      'get_project','create_project','update_project','list_tasks','create_task','update_task',
      'list_contracts','get_contract','list_invoices','get_invoice','create_draft_invoice'])
      expect(byName(n), n).toBeTruthy()
  })
  it('create_draft_invoice forces status=draft and never accepts a status arg', async () => {
    const cap = byName('create_draft_invoice')
    expect(cap.access).toBe('write')
    // status is not a declared input property (cannot be set by the caller)
    expect(Object.keys(cap.input.properties ?? {})).not.toContain('status')
  })
  it('list_clients returns rows from ctx.db', async () => {
    const out = await byName('list_clients').handler(ctx([{ id: 'c1', name: 'ZZ-Acme' }]), {})
    expect(out).toEqual([{ id: 'c1', name: 'ZZ-Acme' }])
  })
  it('every core write capability is reversible (no send/delete/pay in name)', () => {
    for (const c of registry.filter((c) => c.access === 'write'))
      expect(c.name).not.toMatch(/send|delete|pay|remove|regenerate/)
  })
  it('create_draft_invoice sets user_id on every invoice_line_items row it inserts', async () => {
    const db = stubDb({ id: 'inv-1' })
    const cap = byName('create_draft_invoice')
    await cap.handler(ctxWithDb(db), {
      client_id: 'c1',
      lines: [
        { description: 'Design work', quantity: 2, unit_price: 100 },
        { description: 'Dev work', quantity: 5, unit_price: 150 },
      ],
    })
    const lineItemRows = db.inserted['invoice_line_items']
    expect(lineItemRows).toBeTruthy()
    expect(lineItemRows.length).toBe(2)
    for (const row of lineItemRows) expect((row as { user_id: unknown }).user_id).toBe('u')
  })
  it('create_draft_invoice rejects when the invoice_line_items insert errors (does not silently succeed)', async () => {
    const db = stubDb({ id: 'inv-1' }, undefined, new Set(['invoice_line_items']))
    const cap = byName('create_draft_invoice')
    await expect(cap.handler(ctxWithDb(db), {
      client_id: 'c1',
      lines: [{ description: 'Design work', quantity: 2, unit_price: 100 }],
    })).rejects.toThrow('Could not create invoice line items')
  })
})
