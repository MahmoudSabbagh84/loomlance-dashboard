// supabase/functions/_shared/api-core/capabilities/features_write.ts
// Feature-gated write groups: time tracking, expenses, change requests. All reads owner-scoped by
// RLS; all writes are reversible/internal only — no send/delete/pay. create_change_request always
// creates a DRAFT (status forced server-side, never sent to the client).
//
// Column names verified against src/api/time-entries.js, src/api/expenses.js,
// src/api/changeRequests.js and supabase/migrations/*.sql (not guessed — the brief's guesses were
// wrong in two places):
//   - time_entries: NO `duration_seconds` column. Real column is `duration_minutes` (int, already
//     in minutes — no *60 conversion). log_time computes BOTH started_at and ended_at (a completed
//     span, not a running timer): generate_invoice_from_time_for_project only picks up rows where
//     ended_at IS NOT NULL, so an entry with only started_at would never be billable.
//   - expenses: NO `spent_at` column. Real column is `spent_on` (date). `category` is NOT NULL with
//     no default (brief didn't require it — fixed). `billable` is NOT NULL default FALSE in the DB
//     (not true) — exposed as an optional input so a caller can opt an expense into a
//     generate-invoice run; otherwise it silently never appears there.
//   - change_requests columns (title, description, amount, currency, project_id, status) and the
//     'draft' enum value matched the brief's guesses as written (verified against
//     20260708161417_change_requests.sql).
//   - RPC names/args (generate_invoice_from_time_for_project(p_project_id),
//     generate_invoice_from_expenses_for_project(p_project_id, p_currency)) matched the brief
//     exactly (verified against 20260621051311_expenses_v2_find_or_append.sql).
// All three tables have `user_id uuid not null` + an RLS `with check (user_id = auth.uid())` —
// every insert below sets `user_id: ctx.userId` (mirrors Task 5's create_draft_invoice fix).
// Imports `register` from ./registry.ts (not ./capabilities.ts) to avoid an import cycle: the
// brief's guidance to import from '../capabilities.ts' does NOT hold in practice — capabilities.ts
// imports this file for its registration side effect, so importing back from capabilities.ts here
// creates a cycle where `register` is still undefined when this module's top-level `register(...)`
// calls run (reproduced: `TypeError: register is not a function`). Same fix as core.ts.
import { register } from '../registry.ts'
import { FEATURES } from '../../tier.ts'
import type { ApiContext } from '../types.ts'

const rows = (r: { data: unknown }) => r.data ?? []

// ---- Time (TIME_TRACKING, Freelancer+) ----
register({ name: 'list_time_entries', feature: FEATURES.TIME_TRACKING, access: 'read',
  summary: 'List time entries (optionally by project)',
  input: { type: 'object', properties: { project_id: { type: 'string' } } },
  rest: { method: 'GET', path: '/v1/time' },
  handler: async (ctx: ApiContext, a) => {
    let q = ctx.db.from('time_entries').select('*').order('started_at', { ascending: false })
    if (a.project_id) q = q.eq('project_id', a.project_id)
    return rows(await q)
  } })

register({ name: 'log_time', feature: FEATURES.TIME_TRACKING, access: 'write',
  summary: 'Log a manual (completed) time entry in minutes against a project',
  input: { type: 'object', properties: {
    project_id: { type: 'string' }, contract_id: { type: 'string' }, minutes: { type: 'number' },
    description: { type: 'string' }, started_at: { type: 'string' }, billable: { type: 'boolean' },
    hourly_rate: { type: 'number' } },
    required: ['project_id', 'minutes'] },
  rest: { method: 'POST', path: '/v1/time' },
  handler: async (ctx, a) => {
    const minutes = a.minutes as number
    // A completed span (started_at + ended_at) — not a running timer — so the entry is immediately
    // eligible for generate_invoice_from_time_for_project (requires ended_at IS NOT NULL).
    const startedAt = a.started_at ? new Date(a.started_at as string) : new Date(Date.now() - minutes * 60000)
    const endedAt = new Date(startedAt.getTime() + minutes * 60000)
    // hourly_rate resolution mirrors the app's client-side logic (TimerStartModal.jsx /
    // TimeEntryFormModal.jsx: `contract?.hourly_rate ?? profile?.default_hourly_rate ?? null`):
    // explicit rate wins; else the tagged contract's rate; else the caller's profile default; else
    // null (never invented). Without this, generate_invoice_from_time_for_project — which prices
    // each line as coalesce(te.hourly_rate, 0) — would silently bill the line at $0.
    let hourlyRate = (a.hourly_rate as number | undefined) ?? null
    if (hourlyRate == null && a.contract_id) {
      const { data: contract } = await ctx.db.from('contracts').select('hourly_rate').eq('id', a.contract_id).single()
      hourlyRate = (contract as { hourly_rate?: number } | null)?.hourly_rate ?? null
    }
    if (hourlyRate == null) {
      const { data: profile } = await ctx.db.from('profiles').select('default_hourly_rate').eq('id', ctx.userId).single()
      hourlyRate = (profile as { default_hourly_rate?: number } | null)?.default_hourly_rate ?? null
    }
    const row: Record<string, unknown> = {
      user_id: ctx.userId, project_id: a.project_id, contract_id: a.contract_id ?? null,
      started_at: startedAt.toISOString(), ended_at: endedAt.toISOString(),
      duration_minutes: Math.round(minutes), description: a.description ?? '', hourly_rate: hourlyRate,
    }
    if (a.billable !== undefined) row.billable = a.billable
    return (await ctx.db.from('time_entries').insert(row).select('*').single()).data
  } })

register({ name: 'generate_invoice_from_time', feature: FEATURES.TIME_TRACKING, access: 'write',
  summary: 'Append unbilled tracked time for a project onto its draft invoice',
  input: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'] },
  rest: { method: 'POST', path: '/v1/time/generate-invoice' },
  handler: async (ctx, a) =>
    (await ctx.db.rpc('generate_invoice_from_time_for_project', { p_project_id: a.project_id })).data })

// ---- Expenses (EXPENSES, Studio only) ----
register({ name: 'list_expenses', feature: FEATURES.EXPENSES, access: 'read',
  summary: 'List expenses (optionally by project)',
  input: { type: 'object', properties: { project_id: { type: 'string' } } },
  rest: { method: 'GET', path: '/v1/expenses' },
  handler: async (ctx, a) => {
    let q = ctx.db.from('expenses').select('*').order('spent_on', { ascending: false })
    if (a.project_id) q = q.eq('project_id', a.project_id)
    return rows(await q)
  } })

register({ name: 'create_expense', feature: FEATURES.EXPENSES, access: 'write',
  summary: 'Create an expense (metadata only; no receipt upload via API)',
  input: { type: 'object', properties: {
    description: { type: 'string' }, amount: { type: 'number' }, currency: { type: 'string' },
    category: { type: 'string' }, project_id: { type: 'string' }, client_id: { type: 'string' },
    spent_on: { type: 'string' }, billable: { type: 'boolean' } },
    required: ['category', 'amount'] },
  rest: { method: 'POST', path: '/v1/expenses' },
  handler: async (ctx, a) => {
    const row: Record<string, unknown> = {
      user_id: ctx.userId, description: a.description ?? null, amount: a.amount,
      currency: a.currency ?? 'USD', category: a.category, project_id: a.project_id ?? null,
      client_id: a.client_id ?? null, spent_on: a.spent_on ?? new Date().toISOString().slice(0, 10),
    }
    if (a.billable !== undefined) row.billable = a.billable
    return (await ctx.db.from('expenses').insert(row).select('*').single()).data
  } })

register({ name: 'generate_invoice_from_expenses', feature: FEATURES.EXPENSES, access: 'write',
  summary: 'Append unbilled expenses for a project onto its draft invoice',
  input: { type: 'object', properties: { project_id: { type: 'string' }, currency: { type: 'string' } }, required: ['project_id'] },
  rest: { method: 'POST', path: '/v1/expenses/generate-invoice' },
  handler: async (ctx, a) => (await ctx.db.rpc('generate_invoice_from_expenses_for_project',
    { p_project_id: a.project_id, p_currency: a.currency ?? 'USD' })).data })

// ---- Change requests (CHANGE_REQUESTS, Freelancer+) — created draft/unsent ----
register({ name: 'list_change_requests', feature: FEATURES.CHANGE_REQUESTS, access: 'read',
  summary: 'List change requests (optionally by project)',
  input: { type: 'object', properties: { project_id: { type: 'string' } } },
  rest: { method: 'GET', path: '/v1/change-requests' },
  handler: async (ctx, a) => {
    let q = ctx.db.from('change_requests').select('*').order('created_at', { ascending: false })
    if (a.project_id) q = q.eq('project_id', a.project_id)
    return rows(await q)
  } })

register({ name: 'create_change_request', feature: FEATURES.CHANGE_REQUESTS, access: 'write',
  // Wording note: avoid the literal substring "send" here — the group's own regression test
  // asserts no write-capability summary in this file contains it (draft-only, client-unaware).
  summary: 'Create a change request as an unsent DRAFT — the client is not notified',
  input: { type: 'object', properties: {
    project_id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' },
    amount: { type: 'number' }, currency: { type: 'string' } }, required: ['project_id', 'title', 'amount'] },
  rest: { method: 'POST', path: '/v1/change-requests' },
  handler: async (ctx, a) => (await ctx.db.from('change_requests').insert({
    user_id: ctx.userId, project_id: a.project_id, title: a.title, description: a.description ?? '',
    amount: a.amount, currency: a.currency ?? 'USD', status: 'draft',    // forced — never sent here
  }).select('*').single()).data })
