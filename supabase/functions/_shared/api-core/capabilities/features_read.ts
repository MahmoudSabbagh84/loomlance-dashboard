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
//     by-client, aging buckets). Porting that aggregation layer into the edge function is out of
//     scope for a read-only listing capability (no other capability group in this codebase
//     duplicates client aggregation — list_time_entries/list_expenses etc. all return raw rows), so
//     each report capability instead mirrors the exact underlying DIRECT QUERY from reports.js:
//       - revenue_summary   -> fetchPayments(from,to): invoice_payments + invoices/clients/projects
//       - profit_and_loss   -> fetchPayments(from,to) + fetchExpensesInRange(from,to) (both feed PnL)
//       - aging_report      -> fetchOpenInvoices(): invoices in ('sent','viewed','overdue') + line items
//       - time_summary      -> fetchTimeEntriesInRange(from,to): completed (ended_at not null) entries
//     `from`/`to` are the same half-open UTC day range reports.js uses (`nextDay` helper ported below).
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
//     supabase/migrations/20260708192730_vault_credentials.sql) — EXCLUDED. The safe column list
//     mirrors src/api/vault.js's META_COLS exactly: id, project_id, label, type, username, url,
//     notes, last_accessed_at, created_at.
import { register } from '../registry.ts'
import { FEATURES } from '../../tier.ts'
import type { ApiContext } from '../types.ts'

const rows = (r: { data: unknown }) => r.data ?? []

// Mirrors src/api/reports.js's nextDay(): turns an inclusive `to` date into the exclusive upper
// bound of a half-open UTC-day range, so `.lt(col, nextDay(to))` includes all of `to`'s day.
function nextDay(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

const dateRange = { from: { type: 'string' }, to: { type: 'string' } }

// ---- Reports (REPORTS, Studio only) — mirrors src/api/reports.js's direct queries exactly ----
register({ name: 'revenue_summary', feature: FEATURES.REPORTS, access: 'read',
  summary: 'Payments received in a date range (revenue), with client/project context',
  input: { type: 'object', properties: dateRange, required: ['from', 'to'] },
  rest: { method: 'GET', path: '/v1/reports/revenue-summary' },
  handler: async (ctx: ApiContext, a) => rows(await ctx.db.from('invoice_payments')
    .select('amount, currency, paid_at, invoices(client_id, project_id, clients(name), projects(name))')
    .gte('paid_at', `${a.from}T00:00:00Z`)
    .lt('paid_at', `${nextDay(a.to as string)}T00:00:00Z`)) })

register({ name: 'profit_and_loss', feature: FEATURES.REPORTS, access: 'read',
  summary: 'Payments (revenue) and expenses in a date range, for profit-and-loss reporting',
  input: { type: 'object', properties: dateRange, required: ['from', 'to'] },
  rest: { method: 'GET', path: '/v1/reports/profit-and-loss' },
  handler: async (ctx, a) => {
    const from = a.from as string
    const to = a.to as string
    const payments = rows(await ctx.db.from('invoice_payments')
      .select('amount, currency, paid_at, invoices(client_id, project_id, clients(name), projects(name))')
      .gte('paid_at', `${from}T00:00:00Z`)
      .lt('paid_at', `${nextDay(to)}T00:00:00Z`))
    const expenses = rows(await ctx.db.from('expenses')
      .select('amount, currency, spent_on')
      .gte('spent_on', from)
      .lte('spent_on', to))
    return { payments, expenses }
  } })

register({ name: 'aging_report', feature: FEATURES.REPORTS, access: 'read',
  summary: 'Open (sent/viewed/overdue) invoices with line items, for accounts-receivable aging',
  input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/reports/aging-report' },
  handler: async (ctx) => rows(await ctx.db.from('invoices')
    .select('id, invoice_number, currency, due_date, status, clients(name), invoice_line_items(quantity, unit_price, tax_rate, discount_rate)')
    .in('status', ['sent', 'viewed', 'overdue'])) })

register({ name: 'time_summary', feature: FEATURES.REPORTS, access: 'read',
  summary: 'Completed (ended) tracked time entries in a date range, with project context',
  input: { type: 'object', properties: dateRange, required: ['from', 'to'] },
  rest: { method: 'GET', path: '/v1/reports/time-summary' },
  handler: async (ctx, a) => rows(await ctx.db.from('time_entries')
    .select('duration_minutes, billable, hourly_rate, project_id, projects(name)')
    .not('ended_at', 'is', null)
    .gte('started_at', `${a.from}T00:00:00Z`)
    .lt('started_at', `${nextDay(a.to as string)}T00:00:00Z`)) })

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
  input: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'] },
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
  summary: 'List vault entry metadata (label/type/url/username). The secret value is never returned.',
  input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/vault' },
  handler: async (ctx) => rows(await ctx.db.from('vault_credentials')
    .select('id, project_id, label, type, username, url, notes, last_accessed_at, created_at')
    .order('created_at', { ascending: false })) })
