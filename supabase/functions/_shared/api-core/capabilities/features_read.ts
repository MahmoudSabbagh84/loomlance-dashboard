// supabase/functions/_shared/api-core/capabilities/features_read.ts
// Read-only feature groups: reports, github, recurring invoices, vault metadata. All reads are
// owner-scoped by RLS. Imports `register` from ./registry.ts (not ./capabilities.ts) to avoid the
// same import cycle documented in core.ts / features_write.ts.
//
// Reconciliation against the brief (verified against src/api/*.js — the brief's names were guesses):
//   - Reports: there is NO `report_revenue` / `report_profit_and_loss` / `report_aging` /
//     `report_time` RPC anywhere in the schema or src/api. src/api/reports.js implements reports as
//     four DIRECT QUERIES (fetchPayments, fetchExpensesInRange, fetchOpenInvoices,
//     fetchTimeEntriesInRange) whose results are aggregated client-side in src/lib/reports.js
//     (revenueReport/plReport/agingReport/timeReport — pure display-layer bucketing, e.g. by-month,
//     by-client, aging buckets). These 4 capabilities are named/spec'd as *summary/report* tools for
//     an AI assistant consumer ("what's my revenue this quarter?"), so they run the same underlying
//     query AND then pass the rows through the matching aggregator (ported to ../../reports.ts, kept
//     in sync with src/lib/reports.js) before returning — an aggregated summary, not raw rows:
//       - revenue_summary   -> fetchPayments(from,to) -> revenueReport(payments, range)
//       - profit_and_loss   -> fetchPayments + fetchExpensesInRange(from,to) -> plReport(...)
//       - aging_report      -> fetchOpenInvoices() -> agingReport(openInvoices, today)
//       - time_summary      -> fetchTimeEntriesInRange(from,to) -> timeReport(entries)
//     `from`/`to` are optional; when omitted they default to a trailing-12-months window ending
//     today (see `defaultRange` below). The underlying queries mirror the same half-open UTC day
//     range reports.js uses (`nextDay` helper ported below).
//   - GitHub: table is `project_repos` (matches the brief) but its real columns are `id, user_id,
//     project_id, installation_id, repo_id, repo_full_name, default_branch, connected_at,
//     disconnected_at` (verified: supabase/migrations/20260630000000_github_foundation.sql). There is
//     NO `github_issue_number` column on `tasks` — mirrored issues live in a separate table
//     `github_issue_cards` (id, project_id, repo_id, issue_number, title, state, html_url, labels,
//     assignee_login), read the same way src/api/github.js's listIssueCards() does: filtered to
//     project_id + state = 'open', ordered by issue_number ascending.
//   - Recurring: table + columns match src/api/recurring-templates.js's SELECT exactly (no changes).
//   - Vault: table `vault_credentials` (matches brief). Real secret columns are `secret_ciphertext,
//     secret_iv, wrapped_dek, dek_iv, enc_version` (verified:
//     supabase/migrations/20260708192730_vault_credentials.sql) — EXCLUDED. The column list is
//     src/api/vault.js's META_COLS minus `notes` (2026-11-15 audit, A2: notes are plaintext and
//     people paste secrets into them): id, project_id, label, type, username, url,
//     last_accessed_at, created_at.
import { register } from '../registry.ts'
import { FEATURES } from '../../tier.ts'
import type { ApiContext } from '../types.ts'
import { uuid, date } from '../schema.ts'
import { iso, revenueReport, plReport, agingReport, timeReport, type DateRange } from '../../reports.ts'

const rows = (r: { data: unknown }) => r.data ?? []

// Mirrors src/api/reports.js's nextDay(): turns an inclusive `to` date into the exclusive upper
// bound of a half-open UTC-day range, so `.lt(col, nextDay(to))` includes all of `to`'s day.
function nextDay(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

// Default window when `from`/`to` are omitted: trailing 12 months (first day of 11 months ago)
// through today. `today` is computed here, at request time, in the handler — the pure aggregators
// in ../../reports.ts never call `new Date()` themselves.
function defaultRange(today: Date): DateRange {
  const y = today.getFullYear()
  const m = today.getMonth()
  return { from: iso(new Date(y, m - 11, 1)), to: iso(today) }
}

function resolveRange(a: Record<string, unknown>, today: Date): DateRange {
  const fallback = defaultRange(today)
  return { from: (a.from as string) ?? fallback.from, to: (a.to as string) ?? fallback.to }
}

const dateRange = { from: date, to: date }

// ---- Reports (REPORTS, Studio only) — aggregated summaries, ported from src/lib/reports.js ----
register({ name: 'revenue_summary', feature: FEATURES.REPORTS, access: 'read',
  summary: 'Aggregated revenue summary (payments received) for a date range, by month/client/project/currency',
  input: { type: 'object', properties: dateRange },
  rest: { method: 'GET', path: '/v1/reports/revenue-summary' },
  handler: async (ctx: ApiContext, a) => {
    const range = resolveRange(a, new Date())
    const payments = rows(await ctx.db.from('invoice_payments')
      .select('amount, currency, paid_at, invoices(client_id, project_id, clients(name), projects(name))')
      .gte('paid_at', `${range.from}T00:00:00Z`)
      .lt('paid_at', `${nextDay(range.to)}T00:00:00Z`))
    return revenueReport(payments as never[], range)
  } })

register({ name: 'profit_and_loss', feature: FEATURES.REPORTS, access: 'read',
  summary: 'Aggregated profit-and-loss summary (revenue vs expenses, net) for a date range, by month/currency',
  input: { type: 'object', properties: dateRange },
  rest: { method: 'GET', path: '/v1/reports/profit-and-loss' },
  handler: async (ctx, a) => {
    const range = resolveRange(a, new Date())
    const payments = rows(await ctx.db.from('invoice_payments')
      .select('amount, currency, paid_at, invoices(client_id, project_id, clients(name), projects(name))')
      .gte('paid_at', `${range.from}T00:00:00Z`)
      .lt('paid_at', `${nextDay(range.to)}T00:00:00Z`))
    const expenses = rows(await ctx.db.from('expenses')
      .select('amount, currency, spent_on')
      .gte('spent_on', range.from)
      .lte('spent_on', range.to))
    return plReport(payments as never[], expenses as never[], range)
  } })

register({ name: 'aging_report', feature: FEATURES.REPORTS, access: 'read',
  summary: 'Aggregated accounts-receivable aging summary (open invoices bucketed by days past due), by currency',
  input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/reports/aging-report' },
  handler: async (ctx) => {
    const openInvoices = rows(await ctx.db.from('invoices')
      .select('id, invoice_number, currency, due_date, status, clients(name), invoice_line_items(quantity, unit_price, tax_rate, discount_rate)')
      .in('status', ['sent', 'viewed', 'overdue']))
    return agingReport(openInvoices as never[], new Date())
  } })

register({ name: 'time_summary', feature: FEATURES.REPORTS, access: 'read',
  summary: 'Aggregated tracked-time summary (billable/non-billable hours + amount) for a date range, by project',
  input: { type: 'object', properties: dateRange },
  rest: { method: 'GET', path: '/v1/reports/time-summary' },
  handler: async (ctx, a) => {
    const range = resolveRange(a, new Date())
    const entries = rows(await ctx.db.from('time_entries')
      .select('duration_minutes, billable, hourly_rate, project_id, projects(name)')
      .not('ended_at', 'is', null)
      .gte('started_at', `${range.from}T00:00:00Z`)
      .lt('started_at', `${nextDay(range.to)}T00:00:00Z`))
    return timeReport(entries as never[])
  } })

// ---- GitHub (GITHUB, Freelancer+), read-only ----
register({ name: 'list_repos', feature: FEATURES.GITHUB, access: 'read',
  summary: 'List linked GitHub repositories (one per project, excluding disconnected links)',
  input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/github/repos' },
  handler: async (ctx) => rows(await ctx.db.from('project_repos')
    .select('id, project_id, repo_full_name, repo_id, default_branch, connected_at')
    .is('disconnected_at', null)) })

register({ name: 'list_repo_issues', feature: FEATURES.GITHUB, access: 'read',
  summary: 'List open mirrored GitHub issues for a linked project repo',
  input: { type: 'object', properties: { project_id: uuid }, required: ['project_id'] },
  rest: { method: 'GET', path: '/v1/github/issues' },
  handler: async (ctx, a) => rows(await ctx.db.from('github_issue_cards')
    .select('id, issue_number, title, html_url, labels, assignee_login')
    .eq('project_id', a.project_id).eq('state', 'open')
    .order('issue_number', { ascending: true })) })

// ---- Recurring (RECURRING_INVOICES, Freelancer+), read-only ----
register({ name: 'list_recurring_templates', feature: FEATURES.RECURRING_INVOICES, access: 'read',
  summary: 'List recurring invoice templates', input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/recurring' },
  handler: async (ctx) => rows(await ctx.db.from('recurring_invoice_templates')
    .select('id, client_id, project_id, title, cadence, line_items, currency, due_days, notes, next_run_at, end_date, active, last_generated_at, clients(name), projects(name)')
    .order('created_at', { ascending: false })) })

// ---- Vault (VAULT, Freelancer+), METADATA ONLY — the secret is never returned ----
register({ name: 'list_vault_entries', feature: FEATURES.VAULT, access: 'read',
  summary: 'List vault entry metadata (label/type/url/username). Secrets and notes are never returned.',
  input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/vault' },
  handler: async (ctx) => rows(await ctx.db.from('vault_credentials')
    .select('id, project_id, label, type, username, url, last_accessed_at, created_at')
    .order('created_at', { ascending: false })) })
