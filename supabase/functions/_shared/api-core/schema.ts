// supabase/functions/_shared/api-core/schema.ts
// Explicit, bounded building blocks for capability input schemas and output column lists.
// Inputs: every id is a UUID, every free-text field has a length cap, money can't go negative.
// Outputs: explicit columns only — never `*` — so a new column (e.g. a future token or secret)
// can't leak to an AI caller by default. redact.ts is the backstop.
import type { PropSchema } from './types.ts'

export const uuid: PropSchema = { type: 'string', format: 'uuid' }
export const text = (maxLength: number): PropSchema => ({ type: 'string', maxLength })
export const date: PropSchema = { type: 'string', format: 'date' }
export const dateTime: PropSchema = { type: 'string', format: 'date-time' }
// Must match src/lib/currency.js SUPPORTED_CURRENCIES: the dashboard formats amounts with
// Intl.NumberFormat, which throws on a malformed code (e.g. "US$") and would crash whole views.
export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'CHF', 'SEK', 'NOK', 'DKK', 'NZD', 'SGD', 'INR', 'BRL', 'MXN']
export const currency: PropSchema = { type: 'string', enum: SUPPORTED_CURRENCIES }
export const bool: PropSchema = { type: 'boolean' }
export const money: PropSchema = { type: 'number', minimum: 0, maximum: 10_000_000 }
export const PROJECT_STATUS: PropSchema = { type: 'string', enum: ['active', 'paused', 'archived'] }
export const INVOICE_STATUS: PropSchema = {
  type: 'string', enum: ['draft', 'sent', 'viewed', 'paid', 'overdue', 'void', 'partially_paid'] }

// Output column lists. Deliberately excluded everywhere: user_id, public_token (client-page bearer
// credential), signature forensics, bank details (payment_instructions), storage paths, crypto material.
export const COLS = {
  clients: 'id, name, company, email, tags, notes, archived_at, created_at, updated_at',
  projects: 'id, client_id, name, description, status, color, budget_amount, budget_currency, task_key, archived_at, created_at, updated_at',
  tasks: 'id, project_id, column_id, ref_number, title, description, position, due_date, priority, labels, archived_at, created_at, updated_at',
  contracts: 'id, client_id, project_id, title, description, start_date, end_date, value, currency, hourly_rate, status, sent_at, signed_at, signer_name, declined_at, decline_reason, created_at, updated_at',
  invoices: 'id, client_id, project_id, invoice_number, issue_date, due_date, currency, status, notes, terms, sent_at, viewed_at, paid_at, created_at, updated_at',
  invoiceLines: 'id, position, description, quantity, unit_price, tax_rate, discount_rate',
  timeEntries: 'id, project_id, task_id, contract_id, started_at, ended_at, duration_minutes, description, billable, hourly_rate, invoiced_on_invoice_id, created_at',
  expenses: 'id, project_id, client_id, spent_on, amount, currency, category, description, billable, invoiced_on_invoice_id, created_at',
  changeRequests: 'id, project_id, contract_id, client_id, title, description, currency, amount, hours, hourly_rate, added_days, status, sent_at, decided_at, approver_name, decline_reason, billed_invoice_id, created_at, updated_at',
} as const
export const INVOICE_WITH_LINES = `${COLS.invoices}, invoice_line_items(${COLS.invoiceLines})`
