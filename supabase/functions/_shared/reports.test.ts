// supabase/functions/_shared/reports.test.ts
// Proves the Deno-portable port in ./reports.ts is equivalent to src/lib/reports.js — mirrors that
// file's test cases (src/lib/__tests__/reports.test.js) against the ported aggregators.
import { describe, it, expect } from 'vitest'
import { monthBuckets, revenueReport, plReport, agingReport, timeReport } from './reports.ts'

const RANGE = { from: '2026-05-01', to: '2026-06-30' }

describe('monthBuckets', () => {
  it('spans inclusive months with labels', () => {
    expect(monthBuckets('2026-05-10', '2026-07-02')).toEqual([
      { key: '2026-05', label: 'May 26' },
      { key: '2026-06', label: 'Jun 26' },
      { key: '2026-07', label: 'Jul 26' },
    ])
  })
})

describe('revenueReport', () => {
  it('groups payments by month/client/project per currency', () => {
    const payments = [
      { amount: 100, currency: 'USD', paid_at: '2026-05-10T12:00:00Z', invoices: { clients: { name: 'Acme' }, projects: { name: 'Site' } } },
      { amount: 50, currency: 'USD', paid_at: '2026-06-02T09:00:00Z', invoices: { clients: { name: 'Acme' }, projects: null } },
      { amount: 40, currency: 'EUR', paid_at: '2026-06-03T09:00:00Z', invoices: { clients: { name: 'Globex' }, projects: { name: 'App' } } },
    ]
    const r = revenueReport(payments, RANGE)
    expect(r.currencies.sort()).toEqual(['EUR', 'USD'])
    expect(r.byCurrency.USD.total).toBe(150)
    expect(r.byCurrency.USD.monthTotals['2026-05']).toBe(100)
    expect(r.byCurrency.USD.monthTotals['2026-06']).toBe(50)
    expect(r.byCurrency.USD.byClient).toEqual([{ name: 'Acme', total: 150 }])
    expect(r.byCurrency.USD.byProject.find((p: { name: string }) => p.name === 'Unassigned').total).toBe(50)
  })
})

describe('plReport', () => {
  it('computes net = revenue - expense per month', () => {
    const payments = [{ amount: 200, currency: 'USD', paid_at: '2026-06-01T00:00:00Z' }]
    const expenses = [{ amount: 75, currency: 'USD', spent_on: '2026-06-15' }]
    const r = plReport(payments, expenses, RANGE)
    const jun = r.byCurrency.USD.months.find((m: { key: string }) => m.key === '2026-06')
    expect(jun).toMatchObject({ revenue: 200, expense: 75, net: 125 })
    expect(r.byCurrency.USD.totals).toEqual({ revenue: 200, expense: 75, net: 125 })
  })
})

describe('agingReport', () => {
  const today = new Date(2026, 5, 30) // 2026-06-30
  const li = (amt: number) => [{ quantity: 1, unit_price: amt, tax_rate: 0, discount_rate: 0 }]
  it('buckets invoices by days past due', () => {
    const invoices = [
      { invoice_number: 'A', currency: 'USD', due_date: '2026-07-05', clients: { name: 'X' }, invoice_line_items: li(10) }, // future -> current
      { invoice_number: 'B', currency: 'USD', due_date: '2026-06-30', clients: { name: 'X' }, invoice_line_items: li(20) }, // due today -> current
      { invoice_number: 'C', currency: 'USD', due_date: '2026-06-15', clients: { name: 'X' }, invoice_line_items: li(30) }, // 15 -> d1_30
      { invoice_number: 'D', currency: 'USD', due_date: '2026-03-01', clients: { name: 'X' }, invoice_line_items: li(40) }, // >90 -> d90plus
    ]
    const r = agingReport(invoices, today)
    expect(r.byCurrency.USD.buckets.current).toBe(30)
    expect(r.byCurrency.USD.buckets.d1_30).toBe(30)
    expect(r.byCurrency.USD.buckets.d90plus).toBe(40)
    expect(r.byCurrency.USD.total).toBe(100)
  })
})

describe('timeReport', () => {
  it('splits billable vs non-billable and computes amount', () => {
    const entries = [
      { duration_minutes: 90, billable: true, hourly_rate: 100, projects: { name: 'Site' } },
      { duration_minutes: 30, billable: false, hourly_rate: 0, projects: { name: 'Site' } },
      { duration_minutes: 60, billable: true, hourly_rate: 50, projects: { name: 'App' } },
    ]
    const r = timeReport(entries)
    const site = r.byProject.find((p) => p.project === 'Site')
    expect(site).toMatchObject({ billableHours: 1.5, nonBillableHours: 0.5, totalHours: 2, amount: 150 })
    expect(r.totals.amount).toBe(200)
    expect(r.totals.billableHours).toBe(2.5)
  })
})
