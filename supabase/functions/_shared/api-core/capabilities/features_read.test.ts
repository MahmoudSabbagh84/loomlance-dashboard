// supabase/functions/_shared/api-core/capabilities/features_read.test.ts
import { describe, it, expect, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import { FEATURES } from '../../tier.ts'
import type { ApiContext } from '../types.ts'
const byName = (n: string) => registry.find((c) => c.name === n)!

// Minimal chainable stub of the Supabase query builder used by the report handlers: every
// filter method (gte/lt/lte/in/not/select) just returns the same builder, and awaiting it
// (via `.then`) resolves to the fixed rows for that table.
function stubDb(rowsByTable: Record<string, unknown[]>): ApiContext['db'] {
  function makeQb(table: string) {
    const qb: Record<string, unknown> = {}
    for (const m of ['select', 'gte', 'lt', 'lte', 'in', 'not', 'order', 'eq']) qb[m] = () => qb
    ;(qb as { then: unknown }).then = (r: (v: { data: unknown; error: null }) => unknown) =>
      r({ data: rowsByTable[table] ?? [], error: null })
    return qb
  }
  return { from: (table: string) => makeQb(table) } as never
}

describe('feature read capabilities', () => {
  beforeAll(async () => { await import('./features_read.ts') })
  it('all report tools are read + tagged REPORTS', () => {
    for (const n of ['revenue_summary', 'profit_and_loss', 'aging_report', 'time_summary']) {
      expect(byName(n).feature).toBe(FEATURES.REPORTS)
      expect(byName(n).access).toBe('read')
    }
  })
  it('revenue_summary returns an aggregated summary shape, not raw rows', async () => {
    const payments = [
      { amount: 100, currency: 'USD', paid_at: '2026-05-10T12:00:00Z', invoices: { clients: { name: 'Acme' }, projects: { name: 'Site' } } },
    ]
    const ctx = { userId: 'u', tier: 'tier_2', scope: 'read_write', db: stubDb({ invoice_payments: payments }) } as ApiContext
    const out = await byName('revenue_summary').handler(ctx, { from: '2026-05-01', to: '2026-05-31' }) as {
      byCurrency: Record<string, { total: number }>
      currencies: string[]
    }
    expect(Array.isArray(out)).toBe(false)
    expect(out.currencies).toEqual(['USD'])
    expect(out.byCurrency.USD.total).toBe(100)
  })
  it('vault listing is read-only and its summary promises no secret values', () => {
    const cap = byName('list_vault_entries')
    expect(cap.access).toBe('read')
    expect(cap.feature).toBe(FEATURES.VAULT)
    expect(cap.summary.toLowerCase()).toContain('never')
  })
  it('github + recurring listings are read-only', () => {
    for (const n of ['list_repos', 'list_repo_issues', 'list_recurring_templates'])
      expect(byName(n).access).toBe('read')
  })
})
