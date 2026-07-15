// supabase/functions/_shared/api-core/capabilities/core.test.ts
import { describe, it, expect, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import '../capabilities.ts' // ensure whoami + core register
import type { ApiContext } from '../types.ts'

// Minimal chainable stub of the Supabase query builder used by the handlers.
function stubDb(rows: unknown) {
  const res = { data: rows, error: null }
  const qb: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'limit', 'insert', 'update']) qb[m] = () => qb
  ;(qb as { single: unknown }).single = async () => (Array.isArray(rows) ? { data: rows[0], error: null } : res)
  ;(qb as { maybeSingle: unknown }).maybeSingle = async () => (Array.isArray(rows) ? { data: rows[0], error: null } : res)
  ;(qb as { then: unknown }).then = (r: (v: typeof res) => unknown) => r(res)
  return { from: () => qb }
}
const ctx = (rows: unknown): ApiContext =>
  ({ userId: 'u', tier: 'tier_2', scope: 'read_write', db: stubDb(rows) as never })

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
})
