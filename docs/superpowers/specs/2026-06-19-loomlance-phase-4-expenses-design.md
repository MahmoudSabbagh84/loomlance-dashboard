# LoomLance Phase 4 — Expenses Design

**Status:** Approved 2026-06-19
**Phase 4 sub-project 3 of 5** (branding ✅ → time tracking ✅ → **expenses** → recurring → reports).

## 1. Goal

Let Tier 2 freelancers record business expenses — with category, amount/currency, optional project/client, and an optional receipt file — and see totals by category. This is cost tracking; it feeds the eventual Reports P&L (revenue − expenses).

## 2. Scope

### In scope
- `expenses` table (Tier 2).
- An `/expenses` page: New/edit/delete expenses, filters (category, project, date range), and a **totals-by-category** panel grouped by currency.
- **Categories:** a preset dropdown plus an "Add custom…" free-text option; stored as text.
- **Receipts:** optional upload to a **private** storage bucket; viewed via short-lived signed URLs (icon → opens the file). Images and PDFs.
- Tier gating: `/expenses` requires the `EXPENSES` feature (tier_2).

### Out of scope (deferred)
- **Re-billing expenses to clients** (adding expenses to an invoice, like time→invoice). Deferred to a later add-on.
- Recurring expenses, mileage tracking, OCR/receipt parsing, multi-file receipts per expense.
- Time/expense **reports** — that's sub-project 5, which reads `expenses`.

## 3. Data model (one migration)

```
expenses (Tier 2)
  id uuid pk
  user_id uuid not null            -- RLS scope; FK auth.users on delete cascade
  project_id uuid                  -- nullable; FK projects(id) on delete set null
  client_id uuid                   -- nullable; FK clients(id) on delete set null
  date date not null default current_date
  amount numeric(14,2) not null
  currency text not null default 'USD'
  category text not null
  description text
  receipt_storage_path text        -- nullable; path in the private receipts bucket
  created_at timestamptz not null default now()
  updated_at timestamptz not null default now()
```
- Indexes: `(user_id, date desc)`; `(project_id)`.
- RLS: 4 policies, all `user_id = auth.uid()`. `set_updated_at` BEFORE UPDATE trigger.

## 4. Receipt storage (private)

Receipts are financial documents, so — unlike the **public** `branding-logos` bucket — the receipts bucket is **private**.

- **New private bucket `receipts`** (`public = false`). RLS uses the canonical form (`to authenticated`, `(select auth.uid())`) with own-folder policies for **select, insert, delete** (select is required so the owner can create signed URLs / download):
  - `select/insert/delete` where `bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid()::text)`.
- **Upload:** plain `.upload(path, file, { contentType })` — **no `upsert`** (the branding lesson: `upsert:true` triggers an existence-check SELECT that RLS 400s). Unique path `<userId>/<timestamp>-<sanitized-filename>`.
- **Display:** `createSignedUrl(path, 3600)` on demand (icon click → open). Never public URLs.
- **Constraints (client-side):** types `image/png`, `image/jpeg`, `image/webp`, `application/pdf`; max **5 MB**. Optional — most expenses may have no receipt.
- **Replace/remove:** deleting an expense best-effort-deletes its receipt object; replacing uploads a new object and deletes the old (via the Storage API — direct `delete from storage.objects` is blocked by a guard trigger).

## 5. Categories

`src/lib/expense-categories.js` exports the preset list:
`Software, Hardware/Equipment, Travel, Meals, Office, Subscriptions, Marketing, Professional services, Fees, Other`.

The form renders a `<Select>` of presets plus an **"Add custom…"** option; choosing it reveals a text input. The stored `category` is the chosen preset string or the custom string. Totals-by-category group on the stored string (presets stay clean; custom values group as typed).

## 6. Components

### 6.1 API + hooks (`src/api/expenses.js`, `src/hooks/useExpenses.js`)
- `listExpenses({ category, projectId, from, to })` — joins `projects(name)`, `clients(name)`; orders by `date desc`.
- `createExpense(payload)`, `updateExpense(id, patch)`, `deleteExpense(id)` (also removes the receipt object if present).
- `uploadReceipt(file)` — validate type/size → plain upload to `<userId>/<ts>-<name>` → returns the path.
- `receiptSignedUrl(path)` — `createSignedUrl(path, 3600)` → URL.
- `removeReceipt(path)` — Storage API delete (best-effort; ignores not-found).

### 6.2 `/expenses` page (`src/pages/ExpensesPage.jsx` + `src/features/expenses/*`)
- Tier-gated: not `hasFeature(tier, EXPENSES)` → `<UpgradeCard feature={EXPENSES} target="tier_2" />`.
- Header: **New expense** button.
- Toolbar filters: category select, project select, date range.
- `ExpensesTable`: date · category · description · project/client · amount (`formatCurrency`) · **receipt icon** (present → button that fetches a signed URL and opens it; absent → em dash) · edit/delete.
- **Totals-by-category** panel: sums grouped by `(category, currency)` — no FX conversion (consistent with the dashboard). Renders per currency.
- `ExpenseFormModal`: date, amount + currency (`SUPPORTED_CURRENCIES`, default `profile.default_currency`), category (preset/custom), optional project & client selects, description, receipt upload/replace/remove.

### 6.3 Routing / nav
- New protected route `/expenses` (Tier 2). The Sidebar already lists **Expenses** as a Tier-2-locked item (locked → `UpgradeDialog`); the page guards too.

## 7. Totals-by-category grouping

A `groupExpensesByCategory(expenses)` helper (unit-tested) returns, per currency, a list of `{ category, currency, total }` plus a grand total per currency. No cross-currency conversion. Used by the totals panel.

## 8. Error handling
- Receipt too large / wrong type → client-side `AppError` ("Receipts must be an image or PDF under 5 MB."), surfaced as a toast; no upload attempted.
- Storage/network errors → `mapPostgresError`/toast. No new server error codes needed.

## 9. Testing
- **Unit:** receipt file validation (type/size) and `groupExpensesByCategory` (per-currency grouping + custom categories).
- **Live (tier-2 test user):** create an expense (preset category + a custom category, amount, optional project) with a receipt upload → row appears + receipt icon opens a signed URL; filter by category; totals-by-category reflect it (and split by currency if two currencies used); edit; remove receipt; delete. Clean up the test expenses + bucket files.
- **Implementation note:** with the Supabase MCP tools unavailable this session, apply the migration + the storage bucket via the Supabase CLI (`npx supabase db push` with `.env.supabase.local` loaded) or hand the SQL to the user; verification of the private-bucket RLS + signed URLs is done live via the app (Playwright), and the `groupExpensesByCategory` logic is unit-tested.

## 10. Decisions made during brainstorming
- **Categories: preset dropdown + "Add custom…"** (stored as text).
- **Receipts: private bucket + short-lived signed URLs**, plain upload (no `upsert`), unique path; icon→view (robust for PDFs) rather than inline thumbnails.
- **Re-billing expenses to clients: deferred.**
- Multi-currency totals never convert; grouped by `(category, currency)`.
