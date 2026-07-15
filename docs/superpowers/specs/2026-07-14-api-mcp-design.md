# API + MCP Server — Design Spec

> **Status:** Approved design (brainstorm complete). Next step: implementation plan.
> **Date:** 2026-07-14
> **Author:** brainstorm session (Claude + owner)

## 1. Goal

Give LoomLance a **programmatic surface** — a remote **MCP server** (the headline: a freelancer
wires LoomLance into Claude/Cursor and drives the product by chat) plus a **REST API** as its
shared foundation. Both are:

1. **Gated behind paid tiers** — only Freelancer (`tier_1`) and Studio (`tier_2`) can connect at
   all. Solo (`free`) gets a 403 at the connection handshake.
2. **Capability-scoped per tier** — the tools/endpoints an account can use mirror the existing
   `FEATURES` map exactly (via `hasFeature`). One source of truth; MCP and REST cannot drift.

### Primary use case (locked)
MCP-first, **read + write**. Concrete jobs: "log 2h to the Globex project", "draft an invoice from
unbilled time", "what's overdue?". REST is the same capabilities for scripts/automation.

## 2. Decisions (locked during brainstorm)

| Decision | Choice |
|---|---|
| Primary consumer | AI assistant, read + write (MCP is the star; REST is the shared foundation) |
| Access gate | **All paid tiers** (`tier_1`+); mirrors GitHub/vault/change-request paywall |
| Capability scope | **Mirror existing `FEATURES` per tier** via `hasFeature()` — one source of truth |
| Auth | **Personal access tokens** (bearer); tier + scope resolved from the token owner per call |
| Write blast radius | **Internal + reversible only** — no sends, money-path, or deletes in v1 |
| Token scopes | **read** vs **read_write**, chosen at mint time |
| Architecture | **Approach A** — two thin edge functions (`mcp`, `api`) over one shared `api-core` |

## 3. Architecture — shared core (`supabase/functions/_shared/api-core/`)

The core is the whole design; the two edge functions are thin fronts over it.

```
_shared/api-core/
  tokens.ts        # mint / hash / verify PATs; resolve token -> { userId, scope, tier }
  capabilities.ts  # the registry: the single list of everything the API/MCP can do
  context.ts       # builds per-request ctx: owner-scoped Supabase client + userId
  gate.ts          # filter(caps, tier, scope) + assertAllowed(cap, tier, scope)
  errors.ts        # normalized error envelope (reuses mapPostgresError codes)
```

### The capability (atomic unit both fronts share)

```ts
{
  name: 'log_time',
  feature: FEATURES.TIME_TRACKING,   // null = available to every connected (paid) account
  access: 'write',                   // 'read' | 'write'
  summary: 'Log a time entry against a project',
  input:  zodSchema,                 // validates args; MCP tool inputSchema derives from this
  rest:   { method: 'POST', path: '/v1/time' },
  handler: async (ctx, args) => { ... }
}
```

### The two fronts
- **`mcp` edge function** — remote **Streamable HTTP** MCP server.
  - `initialize` → resolve token → `{ tier, scope }`.
  - `tools/list` → `gate.filter(registry, tier, scope)`; MCP `inputSchema` derived from each
    capability's `input`. Summaries are human-readable.
  - `tools/call` → **re-check** `gate.assertAllowed` (never trust the prior list) → validate args →
    `handler(ctx, args)`. A gated call returns a clean MCP error, not a crash.
- **`api` edge function** — versioned REST router. Matches `method + path` against the registry's
  `rest` field → same `gate` → same `handler`.

Both fronts import the **same registry** and call the **same `gate`**, so adding or re-tiering a
capability is a one-line edit in `capabilities.ts` that both surfaces pick up automatically.

## 4. Auth & token model

### `api_tokens` table

| column | notes |
|---|---|
| `id`, `user_id` | owner (FK -> auth.users) |
| `name` | user label, e.g. "Claude Desktop" |
| `token_hash` | **SHA-256 of the secret** — raw secret is never stored |
| `token_prefix` | first ~8 chars (`lmnc_rw_a1b2…`) shown in the UI to identify the token |
| `scope` | `read` \| `read_write` |
| `last_used_at`, `expires_at`, `revoked_at` | lifecycle |
| `created_at` | audit |

RLS: owner-only select/insert/delete on their own rows (the raw secret is never selectable —
only prefix/metadata).

### Secret format
`lmnc_<ro|rw>_<32 random bytes, base62>`. Shown **once** at creation; afterward only the prefix is
visible. The `ro`/`rw` marker mirrors the scope for at-a-glance identification.

### Verify path (per request)
1. Hash the incoming bearer (SHA-256) → look up `token_hash`.
2. Reject if missing / `revoked_at` set / `expires_at` past → `401`.
3. Load owner's `subscription_tier` via existing `getSubscriptionTier`.
4. If tier is not paid → `403` (Free cannot connect).
5. Bump `last_used_at` (throttled write).

Tier **and** scope both come from this single lookup.

### RLS as backstop (important for an AI write surface)
`context.ts` mints a **short-lived Supabase JWT for the owner** and builds a user-scoped client, so
every handler runs under the owner's RLS policies automatically — a hallucinated or buggy handler
physically cannot reach another tenant's rows. Fall back to the service-client + explicit `user_id`
pattern (as in `vault-store`) only where a `SECURITY DEFINER` RPC requires it.

## 5. v1 capability surface

Every row is one registry entry, exposed identically as an MCP tool and a REST endpoint. **Tier**
is enforced by `gate` via `hasFeature()`; **write** rows also require a `read_write` token. Free
sees none of this (403 at connect).

### Core — `feature: null` (every connected paid account)

| Capability | Access | REST |
|---|---|---|
| `whoami` — plan, tier, and the exact tool set this token can use | read | `GET /v1/me` |
| `list_clients` / `get_client` | read | `GET /v1/clients[/:id]` |
| `create_client` / `update_client` | write | `POST/PATCH /v1/clients` |
| `list_projects` / `get_project` | read | `GET /v1/projects[/:id]` |
| `create_project` / `update_project` | write | `POST/PATCH /v1/projects` |
| `list_tasks` / `create_task` / `update_task` (status / kanban move) | read+write | `/v1/tasks` |
| `list_contracts` / `get_contract` | read | `GET /v1/contracts[/:id]` |
| `list_invoices` / `get_invoice` | read | `GET /v1/invoices[/:id]` |
| `create_draft_invoice` (line items; status forced to `draft`) | write | `POST /v1/invoices` |

### Time — `TIME_TRACKING` (Freelancer+)
- `list_time_entries` (read)
- `log_time` (write — manual entry against project/contract)
- `generate_invoice_from_time` (write — per-project, appends to the project's **draft** via the
  existing find-or-append RPC)

### Expenses — `EXPENSES` (Studio only)
- `list_expenses` (read)
- `create_expense` (write — metadata only; no receipt upload in v1)
- `generate_invoice_from_expenses` (write — per project/client, -> draft)

### Reports — `REPORTS` (Studio only), all read
- `revenue_summary` · `profit_and_loss` · `aging_report` · `time_summary` (each takes a date range;
  reuses the Reports query layer)

### Change requests — `CHANGE_REQUESTS` (Freelancer+)
- `list_change_requests` (read)
- `create_change_request` (write — created **draft/unsent**; sending stays dashboard-only)

### Read-only groups (Freelancer+)
- **GitHub** (`GITHUB`): `list_repos` · `list_repo_issues`
- **Recurring** (`RECURRING_INVOICES`): `list_recurring_templates`
- **Vault** (`VAULT`): `list_vault_entries` — label/type/url/username **only, never the secret**

### Explicitly excluded from v1 (dashboard-only, per the reversible-internal-only rule)
Send invoice · mark paid · delete anything · regenerate/expire share links · reveal or store vault
secrets · send change request · e-sign/send contracts · connect/disconnect integrations · manage
billing.

### Resulting per-tier picture
- **Freelancer (`tier_1`)** read-write token: all core + time + change-request + read-only
  github/recurring/vault-metadata.
- **Studio (`tier_2`)** read-write token: the above **plus** expense + report tools.
- **read-only token** (any tier): exactly the `read` rows its tier owns, nothing else.
- `whoami` lets the AI discover its own allowed surface up front.

## 6. Connection UX

### MCP (remote, Streamable HTTP)
Stable URL `https://api.loomlance.com/mcp` (edge function behind the custom domain; falls back to
the raw `*.functions.supabase.co/mcp` until the domain is wired). User config:

```json
{ "mcpServers": { "loomlance": {
    "url": "https://api.loomlance.com/mcp",
    "headers": { "Authorization": "Bearer lmnc_rw_..." } } } }
```

`initialize` resolves token -> tier/scope; `tools/list` returns only allowed tools with summaries;
a gated call returns a clean MCP error (`403 — requires Studio` / `read-only token`).

### REST
- Base `https://api.loomlance.com/v1`; `Authorization: Bearer …`; JSON in/out.
- Router: `method + path` -> registry entry -> same `gate` -> same `handler`.
- Error envelope: `{ error: { code, message } }` reusing `mapPostgresError` codes. Gated -> `403`,
  bad args -> `422`, unknown -> `404`, revoked/expired token -> `401`, rate limit -> `429`.
- Versioned (`/v1`) so the surface can evolve without breaking connected agents.

## 7. Dashboard UI — Settings → "API & MCP" tab

New tab, gated by `isPaidTier` (Free sees an `UpgradeCard`, consistent with other paywalled tabs).

- **Tokens list:** name, prefix, scope badge, last-used, expiry; **Revoke** per row.
- **Create-token modal:** name, scope (read / read-write), optional expiry -> shows the secret
  **once** with copy + "you won't see this again."
- **Connect card:** copy-paste MCP config snippet + REST base URL + a one-line list of *this
  account's* enabled tools (from the same `gate.filter`, so the UI cannot misrepresent the tier).
- First-visit **Driver.js** tour (per the guided-tours convention); all UI work routed through the
  **Impeccable** skill (per the UX/UI convention).

## 8. Ops & safety

- **Rate limiting:** per-token fixed-window counter (Postgres counter / `token_usage` row);
  tier-scaled ceilings (Freelancer lower, Studio higher). Over -> `429`. Natural throttle against a
  runaway agent.
- **Audit:** `last_used_at` + a lightweight append-only `api_audit` log (token id, capability,
  status) surfaced in Admin -> Ops.
- **Deploy:** both edge functions are money-path-adjacent -> `npx supabase functions deploy`. Needs
  the JWT secret (for minting owner-scoped JWTs) — already present in Supabase secrets.

## 9. Testing

- **Unit (Vitest):** the `gate` across every tier × scope × capability combination; token
  hash/verify; secret format + one-time reveal; each handler's arg validation. Mirrors
  `src/lib/__tests__/tier.test.js` style.
- **Deno tests** for `api-core`: registry integrity (every capability has feature/access/schema/
  handler; no REST path collisions).
- **One Playwright E2E:** mint a token in the Settings tab -> call `whoami` + one read + one gated
  write over HTTP -> assert the gate (Freelancer token denied an expense tool; read-only token
  denied a write) -> revoke -> assert `401`.

## 10. Out of scope for v1 (future)
- OAuth 2.1 flow (design the token layer so it can be layered on later without breaking PATs).
- Public REST API docs site / OpenAPI spec generation.
- Write access to sends / money-path / deletes (behind a confirm-preview handshake) — a deliberate
  later phase once the read+draft surface is proven.
- Receipt-file upload via `create_expense`.
- Agency (`tier_3`) — inherits the same gates automatically once it launches.

## 11. Open items to confirm at plan time
- Exact rate-limit ceilings per tier (pick conservative defaults; tune later).
- Whether `api.loomlance.com` custom domain is wired now or v1 ships on the raw functions domain.
- Zod availability in the Deno edge runtime (else a small hand-rolled validator in `api-core`).
