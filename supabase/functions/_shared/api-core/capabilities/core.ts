// supabase/functions/_shared/api-core/capabilities/core.ts
// Core capabilities available to every connected (paid) account. All reads are owner-scoped by RLS;
// all writes are reversible/internal only. NO status arg on invoices — drafts are forced server-side.
//
// Column names verified against src/api/*.js and supabase/migrations/*.sql (not guessed):
//   - tasks: no `status` column. Kanban stage is `column_id` (FK -> kanban_columns), NOT NULL, no
//     default. Ordering column is `position` (matches brief's guess).
//   - invoices: order/list column is `issue_date`, not `issued_at`. `invoice_number` is NOT NULL +
//     unique per user with no default — generated via the `next_invoice_number(p_user_id)` RPC
//     (see src/api/invoices.js `nextInvoiceNumber`). `due_date` is NOT NULL with no DB default.
//   - invoice line items live in table `invoice_line_items` (not `line_items`).
//   - projects.status enum + `color` column matched the brief's guess as written.
// Imports `register` from ./registry.ts (not ./capabilities.ts) to avoid an import cycle:
// capabilities.ts imports this file for its registration side effect, so this file cannot import
// back from capabilities.ts (verified with a plain-Node ESM repro — it deadlocks on the `registry`
// const's TDZ because import declarations are evaluated before any of the importing module's own
// top-level statements, regardless of source position).
import { register } from '../registry.ts'
import { GateError } from '../gate.ts'
import type { ApiContext } from '../types.ts'
import { uuid, text, date, currency, money, PROJECT_STATUS, INVOICE_STATUS, COLS, INVOICE_WITH_LINES } from '../schema.ts'

const rows = (r: { data: unknown }) => r.data ?? []

// ---- Clients ----
register({ name: 'list_clients', feature: null, access: 'read',
  summary: 'List the caller\'s (non-archived) clients', input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/clients' },
  handler: async (ctx: ApiContext) => rows(await ctx.db.from('clients').select(COLS.clients).is('archived_at', null).order('name')) })

register({ name: 'get_client', feature: null, access: 'read',
  summary: 'Get one client by id', input: { type: 'object', properties: { id: uuid }, required: ['id'] },
  rest: { method: 'GET', path: '/v1/clients/:id' },
  handler: async (ctx, a) => (await ctx.db.from('clients').select(COLS.clients).eq('id', a.id).maybeSingle()).data })

register({ name: 'create_client', feature: null, access: 'write',
  summary: 'Create a client',
  input: { type: 'object', properties: { name: text(200), email: text(254), company: text(200) }, required: ['name'] },
  rest: { method: 'POST', path: '/v1/clients' },
  handler: async (ctx, a) => (await ctx.db.from('clients')
    .insert({ user_id: ctx.userId, name: a.name, email: a.email ?? null, company: a.company ?? null })
    .select(COLS.clients).single()).data })

register({ name: 'update_client', feature: null, access: 'write',
  summary: 'Update a client\'s editable fields',
  input: { type: 'object', properties: { id: uuid, name: text(200), email: text(254), company: text(200) }, required: ['id'] },
  rest: { method: 'PATCH', path: '/v1/clients/:id' },
  handler: async (ctx, a) => {
    const patch: Record<string, unknown> = {}
    for (const k of ['name', 'email', 'company']) if (a[k] !== undefined) patch[k] = a[k]
    return (await ctx.db.from('clients').update(patch).eq('id', a.id).select(COLS.clients).single()).data
  } })

// ---- Projects ----
register({ name: 'list_projects', feature: null, access: 'read',
  summary: 'List (non-archived) projects (optionally filter by client_id or status)',
  input: { type: 'object', properties: { client_id: uuid, status: PROJECT_STATUS } },
  rest: { method: 'GET', path: '/v1/projects' },
  handler: async (ctx, a) => {
    let q = ctx.db.from('projects').select(COLS.projects).is('archived_at', null).order('created_at', { ascending: false })
    if (a.client_id) q = q.eq('client_id', a.client_id)
    if (a.status) q = q.eq('status', a.status)
    return rows(await q)
  } })

register({ name: 'get_project', feature: null, access: 'read',
  summary: 'Get one project by id', input: { type: 'object', properties: { id: uuid }, required: ['id'] },
  rest: { method: 'GET', path: '/v1/projects/:id' },
  handler: async (ctx, a) => (await ctx.db.from('projects').select(COLS.projects).eq('id', a.id).maybeSingle()).data })

register({ name: 'create_project', feature: null, access: 'write',
  summary: 'Create a project',
  input: { type: 'object', properties: { name: text(200), client_id: uuid, status: PROJECT_STATUS, color: text(20) }, required: ['name', 'client_id'] },
  rest: { method: 'POST', path: '/v1/projects' },
  handler: async (ctx, a) => {
    // `color` is NOT NULL with a DB default ('#2D3E50') — omit the key entirely when unset so the
    // default applies, rather than sending an explicit null that would violate the constraint.
    const row: Record<string, unknown> = { user_id: ctx.userId, name: a.name, client_id: a.client_id, status: a.status ?? 'active' }
    if (a.color !== undefined) row.color = a.color
    return (await ctx.db.from('projects').insert(row).select(COLS.projects).single()).data
  } })

register({ name: 'update_project', feature: null, access: 'write',
  summary: 'Update a project\'s editable fields',
  input: { type: 'object', properties: { id: uuid, name: text(200), status: PROJECT_STATUS, color: text(20) }, required: ['id'] },
  rest: { method: 'PATCH', path: '/v1/projects/:id' },
  handler: async (ctx, a) => {
    const patch: Record<string, unknown> = {}
    for (const k of ['name', 'status', 'color']) if (a[k] !== undefined) patch[k] = a[k]
    return (await ctx.db.from('projects').update(patch).eq('id', a.id).select(COLS.projects).single()).data
  } })

// ---- Tasks (kanban) ----
// Real schema has NO `status` column on tasks — the kanban stage is `column_id`, a required FK to
// `kanban_columns` (auto-seeded per project: To Do/In Progress/Review/Done). Since none of the 16
// capabilities exposes kanban_columns, create_task resolves a default column (lowest `position`)
// when the caller doesn't supply one, so the tool is usable without a prerequisite lookup call.
register({ name: 'list_tasks', feature: null, access: 'read',
  summary: 'List a project\'s (non-archived) tasks, ordered by board position',
  input: { type: 'object', properties: { project_id: uuid }, required: ['project_id'] },
  rest: { method: 'GET', path: '/v1/tasks' },
  handler: async (ctx, a) => rows(await ctx.db.from('tasks').select(COLS.tasks)
    .eq('project_id', a.project_id).is('archived_at', null).order('position')) })

register({ name: 'create_task', feature: null, access: 'write',
  summary: 'Create a task on a project board (defaults to the board\'s first column)',
  input: { type: 'object', properties: { project_id: uuid, title: text(500), column_id: uuid }, required: ['project_id', 'title'] },
  rest: { method: 'POST', path: '/v1/tasks' },
  handler: async (ctx, a) => {
    let columnId = a.column_id as string | undefined
    if (!columnId) {
      const col = (await ctx.db.from('kanban_columns').select('id')
        .eq('project_id', a.project_id).order('position').limit(1).maybeSingle()).data as { id: string } | null
      if (!col) throw new GateError('NO_BOARD_COLUMNS', 'Project has no board columns', 422)
      columnId = col.id
    }
    return (await ctx.db.from('tasks')
      .insert({ user_id: ctx.userId, project_id: a.project_id, column_id: columnId, title: a.title })
      .select(COLS.tasks).single()).data
  } })

register({ name: 'update_task', feature: null, access: 'write',
  summary: 'Update a task\'s title or move it to another column (kanban move)',
  input: { type: 'object', properties: { id: uuid, title: text(500), column_id: uuid }, required: ['id'] },
  rest: { method: 'PATCH', path: '/v1/tasks/:id' },
  handler: async (ctx, a) => {
    const patch: Record<string, unknown> = {}
    for (const k of ['title', 'column_id']) if (a[k] !== undefined) patch[k] = a[k]
    return (await ctx.db.from('tasks').update(patch).eq('id', a.id).select(COLS.tasks).single()).data
  } })

// ---- Contracts (read-only in v1) ----
register({ name: 'list_contracts', feature: null, access: 'read',
  summary: 'List contracts', input: { type: 'object', properties: { client_id: uuid } },
  rest: { method: 'GET', path: '/v1/contracts' },
  handler: async (ctx, a) => {
    let q = ctx.db.from('contracts').select(COLS.contracts).order('created_at', { ascending: false })
    if (a.client_id) q = q.eq('client_id', a.client_id)
    return rows(await q)
  } })

register({ name: 'get_contract', feature: null, access: 'read',
  summary: 'Get one contract by id', input: { type: 'object', properties: { id: uuid }, required: ['id'] },
  rest: { method: 'GET', path: '/v1/contracts/:id' },
  handler: async (ctx, a) => (await ctx.db.from('contracts').select(COLS.contracts).eq('id', a.id).maybeSingle()).data })

// ---- Invoices ----
register({ name: 'list_invoices', feature: null, access: 'read',
  summary: 'List invoices (optionally filter by status or client_id)',
  input: { type: 'object', properties: { status: INVOICE_STATUS, client_id: uuid } },
  rest: { method: 'GET', path: '/v1/invoices' },
  handler: async (ctx, a) => {
    let q = ctx.db.from('invoices').select(COLS.invoices).order('issue_date', { ascending: false })
    if (a.status) q = q.eq('status', a.status)
    if (a.client_id) q = q.eq('client_id', a.client_id)
    return rows(await q)
  } })

register({ name: 'get_invoice', feature: null, access: 'read',
  summary: 'Get one invoice with its line items',
  input: { type: 'object', properties: { id: uuid }, required: ['id'] },
  rest: { method: 'GET', path: '/v1/invoices/:id' },
  handler: async (ctx, a) => (await ctx.db.from('invoices').select(INVOICE_WITH_LINES).eq('id', a.id).maybeSingle()).data })

register({ name: 'create_draft_invoice', feature: null, access: 'write',
  summary: 'Create a DRAFT invoice with line items (never sends). Status is always draft.',
  input: { type: 'object', properties: {
    client_id: uuid, project_id: uuid, currency, due_date: date,
    lines: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: {
      description: text(500), quantity: { type: 'number', exclusiveMinimum: 0, maximum: 100_000 }, unit_price: money },
      required: ['description', 'unit_price'] } } }, required: ['client_id', 'lines'] },
  rest: { method: 'POST', path: '/v1/invoices' },
  handler: async (ctx, a) => {
    // invoice_number is NOT NULL + unique per user with no DB default — generated the same way the
    // app does (src/api/invoices.js nextInvoiceNumber -> next_invoice_number RPC).
    const invoiceNumberRes = (await ctx.db.rpc('next_invoice_number', { p_user_id: ctx.userId })) as
      { data: string; error: unknown } | string
    if (typeof invoiceNumberRes !== 'string' && (invoiceNumberRes.error || !invoiceNumberRes.data))
      throw new GateError('WRITE_FAILED', 'Could not create draft invoice', 500)
    const number = typeof invoiceNumberRes === 'string' ? invoiceNumberRes : invoiceNumberRes.data
    // due_date is NOT NULL with no DB default; default to 14 days out when the caller omits it.
    const dueDate = (a.due_date as string | undefined)
      ?? new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const invRes = (await ctx.db.from('invoices').insert({
      user_id: ctx.userId, client_id: a.client_id, project_id: a.project_id ?? null,
      invoice_number: number, due_date: dueDate, currency: a.currency ?? 'USD',
      status: 'draft',                                          // forced — no caller override
    }).select('id').single()) as { data: { id: string } | null; error: unknown }
    if (invRes.error || !invRes.data) throw new GateError('WRITE_FAILED', 'Could not create draft invoice', 500)
    const inv = invRes.data
    // invoice_line_items.user_id is NOT NULL with an RLS `with check (user_id = auth.uid())` —
    // every row must carry it (matches src/api/invoices.js createInvoice's line-item mapping).
    const lines = (a.lines as Array<Record<string, unknown>>).map((l, i) => ({
      invoice_id: inv.id, user_id: ctx.userId, position: i, description: l.description ?? '',
      quantity: l.quantity ?? 1, unit_price: l.unit_price ?? 0,
    }))
    const lineItemsRes = (await ctx.db.from('invoice_line_items').insert(lines)) as { error: unknown }
    if (lineItemsRes.error) throw new GateError('WRITE_FAILED', 'Could not create invoice line items', 500)
    return (await ctx.db.from('invoices').select(INVOICE_WITH_LINES).eq('id', inv.id).single()).data
  } })
