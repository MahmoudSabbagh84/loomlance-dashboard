# LoomLance API + MCP — Security Audit (rogue-AI threat model)

> **Date:** 2026-11-15 · **Scope:** the v1 API + MCP server (`origin/main..main`, 27 unpushed commits, plus the
> uncommitted `supabase/config.toml`), the database functions it touches, and the live Supabase security advisors.
> **Method:** two independent code reads (one design-level, one vulnerability-level), then a separate false-positive
> check of each vulnerability, plus live checks against the hosted database (`zbipqfsqxnvrzhpdjvvy`).
> **Status of the feature:** code complete, **not deployed**. Nothing below is exploitable in production today.

## Status

**Tier A implemented 2026-11-15, then revised after an independent code review** (uncommitted on `main`; 406 unit tests green, lint + build green):

| Item | Where | State |
|---|---|---|
| Vuln 1 / A1 column lists + central redaction | `api-core/schema.ts` (`COLS`), `redact.ts`, `run.ts` | Done + tests (`capabilities/hardening.test.ts`, `run.test.ts`) |
| A2 vault notes removed | `capabilities/features_read.ts` | Done + test |
| A3 ban check on every call | `context.ts` `assertNotBanned`, wired in `run.ts` | Done + tests |
| A3 revoke tokens on password change | migration `20261207214218_api_security_hardening.sql` (written as `20261115210000`; **applied to live 2026-12-07**, post-apply checks passed) | Written. Revised version verified 2026-11-18 in a rolled-back transaction on the live schema (11/11 checks: runs twice cleanly, legacy null-expiry row backfilled, normal insert + revoke allowed, back-dated `created_at` / scope escalation / un-revoke blocked, non-password update keeps tokens, password change revokes, `api_rate_bump` anon false / service_role true; nothing persisted). **Ready to apply** (runbook step 1b) |
| A4 read-only + 90-day defaults, 30/90/365 choice | `CreateTokenModal.jsx` | Done + tests |
| A4 max 1-year expiry enforced by the database | same migration | Written; backfills legacy rows first. Review found the cap was bypassable (caller-set `created_at`) and revocation undoable (owner-wide update policy) — fixed with column-level grants (browser may insert only the token's own fields and update only `revoked_at`) and a one-way-revocation trigger. Verified (rolled back) 2026-11-18; not applied |
| A6 follow-ups from review | `schema.ts`, `validate.ts`, `run.ts`, `redact.ts` | Done + tests: currency limited to the dashboard's supported codes (a malformed code crashed `Intl.NumberFormat` views); prototype keys (`constructor`, `__proto__`) rejected; impossible dates and non-ISO date-times rejected; nested nulls treated as omitted; redaction also matches `_token/_ciphertext/_iv/_dek/_hash/_path` suffixes; wiring test proves `authenticate` runs the ban check |
| A5 `api_rate_bump` locked to the server | same migration | Written + verified; not applied |
| A6 runtime input validation + bounds | `validate.ts`, every capability schema | Done + tests |
| A7 AI can't set `hourly_rate` | `capabilities/features_write.ts` | Done + tests |
| A8 generic MCP errors | `mcp.ts`; intended errors are `GateError`s | Done + tests |
| A9 leaked-password protection | Supabase dashboard | **Owner toggle** (runbook step 1c) |

**Known limits, accepted:** the API can't clear a field to null (null means "not provided"; clearing
stays a dashboard action). The ban check adds one auth lookup per call; cache it per isolate for
30–60 s if latency shows up. `log_time` doesn't yet check that `contract_id` belongs to the project.

**Moved from A4 to Tier B:** password re-entry before minting a read-write token, and an email on every
new token. Tokens are minted in the browser today, so a re-entry prompt there is bypassable by anyone
holding the session (it would be theatre). Both become real once minting moves to a small server-side
function, which also lets the server enforce defaults. Added as **B8** below.

## Bottom line

The foundation is sound. Every call needs a personal access token. The server re-checks tier and scope on every
call. Every handler runs under the owner's row-level security, with the user id taken from the database (never
from the request). There is no filter injection, and tokens are strong random secrets stored only as hashes.

**One verified vulnerability must be fixed before deploy** (Part 1): a read-only token can obtain the private
links clients use to sign contracts and approve change requests, and then act as the client. It is a small fix.

The bigger risk is not someone breaking in. It is a *legitimately connected* AI being steered by text it reads
(prompt injection), or simply misbehaving. v1 has the right instinct (AI only drafts, a human sends), but it lacks
the controls that make an AI write surface safe at scale: knowing what the AI did, undoing it, stopping it fast,
capping how much it can do, and treating text from outsiders as untrusted. Part 2 lays these out in priority order.

---

## Part 1 — Verified vulnerabilities (fix before deploy)

### Vuln 1: Read-only token can obtain client signing / approval links: `supabase/functions/_shared/api-core/capabilities/core.ts:135,143` and `capabilities/features_write.ts:133` (also `core.ts:151,161`)

* **Severity:** Medium
* **Category:** authorization — scope bypass
* **Description:** `list_contracts`, `get_contract` and `list_change_requests` are `access: 'read'` and return
  `select('*')`, which includes `public_token`. That token is the *only* credential for the client-facing
  `sign_contract`, `decline_contract` and `respond_to_change_request` database functions, which anyone can call
  (granted to `anon`). They check the token, link expiry and `status = 'sent'`, and nothing that ties the caller to
  the real client.
* **Exploit scenario:** An AI holding only a *read-only* token is prompt-injected. It calls `list_contracts`, picks a
  contract in status `sent`, and calls `POST /rest/v1/rpc/sign_contract` with the public anon key (it ships in the
  dashboard bundle) — or just opens `/c/<token>` — and signs as the client. The contract flips to `active` with a
  forged client e-signature and certificate. Same for approving a change request as the client, which the owner
  may then bill. This breaks the spec's rule that the API never signs or sends anything, even with a read-write
  token.
* **Mitigating factors:** only items the owner already sent (unexpired links); the agent needs its own way to make
  HTTP requests; the damage stays inside the owner's own account; the owner is notified.
* **Verification:** the false-positive check confirmed it **REAL** and scored it 7/10 (just under the method's usual
  cut-off of 8) because of those preconditions. Each link of the chain was also traced by hand against the
  latest migrations and the live database grants. Kept as must-fix: it is a one-line-per-capability fix, and it
  is exactly the failure this feature's safety model promises can't happen.
* **Recommendation:** replace `select('*')` with explicit column lists in every capability (A1 below). Exclude
  `public_token` from contracts, change requests **and invoices**; for contracts also exclude `signature_image`,
  `signer_ip`, `signer_user_agent`. As a backstop, strip any `public_token` key centrally in `runCapability`, and add
  a regression test that no capability response contains one.

### Reviewed and downgraded

* **Banned users keep API access** (`context.ts:24-34`, `admin-users/index.ts:121`). Accurate mechanics: an admin ban
  only blocks sign-in; an existing token keeps working because nothing checks ban state. The false-positive check
  scored it 3/10 as a vulnerability. In LoomLance a ban is a reversible *support* action ("data and public links stay
  live"), and the blast radius is the banned user's own account. Treated as hardening — see A3.
* **`api_rate_bump` callable by anyone** — can lock out a token whose id you know; cannot bypass limits. Hardening — A5.
* **Raw error text returned by the MCP server** (`mcp.ts:36`) — minor information leak. Hardening — A8.

---

## Part 2 — Rogue-AI hardening (recommendations, prioritized)

The threat: an AI agent holding a valid LoomLance token does damage — because a malicious GitHub issue or client
message told it to, because it misread an instruction, or because the token was stolen from a config file.

### Tier A — before deploy (small, mostly hours of work)

| # | Control | Why |
|---|---|---|
| A1 | **Explicit column lists in every capability** — no `select('*')`. Add a test that no API response ever contains `public_token`, `signature_image`, `signer_ip`, `signer_user_agent`, or any `*_ciphertext` column. | Fixes Vuln 1 and stops future columns leaking by default. Also minimizes the client data (emails, addresses, IPs) an AI ever sees. |
| A2 | **Remove vault `notes` from `list_vault_entries`** (or drop the vault from the API entirely). | `notes` is plaintext, and people paste passwords and keys into notes fields. Even without notes, a list of client system URLs + usernames is a reconnaissance gift. |
| A3 | **Revoke all tokens on password change/reset and "sign out everywhere"; check ban state on every API call** (`auth.admin.getUserById` → reject if `banned_until > now()`, which keeps a ban reversible). | Closes account-takeover persistence: today, someone who gets into an account for five minutes can mint a never-expiring token that survives the victim resetting their password. Also makes an admin ban actually cut off the API. |
| A4 | **Safer token defaults:** default scope *read-only* (today it defaults to read-write); default expiry 90 days, max 1 year (today: never expires unless the user picks a date); ask for the password again before minting a read-write token; email the owner whenever a token is created. | Most users accept defaults. The default should be the safe one. |
| A5 | **Lock `api_rate_bump` to the server only**: `revoke all on function public.api_rate_bump(uuid,timestamptz,int) from public, anon, authenticated;` | It is currently callable by anyone on the internet (flagged by the Supabase advisor). It can only lock a token out, not bypass limits, but every other internal function in the repo follows this rule. |
| A6 | **Enforce each capability's input schema at runtime.** Reject unknown keys and wrong types; cap sizes (invoice lines ≤ 100, one time entry 1–1440 minutes, no negative quantities/prices/minutes). | The schemas are advertised to the AI but never checked. Today `log_time` accepts negative or 100,000-minute entries. |
| A7 | **The AI never sets prices.** Remove `hourly_rate` from `log_time` input — always resolve from contract → profile default. | Today the AI can log time at any rate it invents. Prices come from contracts the human signed, not from the model. |
| A8 | **Generic error messages to callers**; log details server-side only. | The MCP server returns raw internal error text. Minor, but free to fix. |
| A9 | **Turn on leaked-password protection** (Supabase → Auth → Password security). | Flagged by the Supabase advisor; one toggle. A stolen password is the easiest way to get a token. |

### Tier B — ship with v1 or right after (the "rogue AI" controls)

| # | Control | Why |
|---|---|---|
| B1 | **Provenance.** Stamp every AI-made row with the token that made it (e.g. `created_via_token_id`, or via the journal in B2). Show a small "by Claude" badge in the dashboard. | Today nothing distinguishes AI-made rows from human ones. You can't review what you can't see. |
| B2 | **Write journal + one-click undo.** Log every write (capability, target ids, before/after) and add "Undo everything this token did since …". | v1 has no deletes, so every AI write is reversible *in principle*. The journal makes it reversible *in practice*: a rogue session gets rolled back in one click instead of by hand. |
| B3 | **Kill switches at three levels:** per token (exists), "Revoke all my tokens" button, and a global admin switch (`app_config.api_enabled`) checked on every call. | When something goes wrong at 2 a.m., stopping it must take one click, not a deploy. |
| B4 | **Write budgets, separate from read limits.** Today a Studio token may make 600 calls/min (36,000/hour), writes included. Suggest ~30 writes/min plus daily caps per resource (e.g. 200 tasks, 20 draft invoices, 24 h of time per project per day). Breaching a cap auto-suspends the token and notifies the owner. | Turns "an agent stuck in a loop created 30,000 tasks" into "an agent created 200 tasks and got paused." |
| B5 | **Log denied calls too, and show the activity.** Today only successful calls are audited. A burst of 403s from a token probing tools it doesn't have is exactly the signal you want. Surface a per-token activity feed in Settings → API & MCP and in Admin → Ops. | Detection. |
| B6 | **Treat outsider-written text as untrusted.** GitHub issue titles/labels (anyone can open an issue on a public repo), client-entered approver names and decline reasons, and contract signer names all flow into the coding agent, which can run shell commands on the developer's machine. Return those fields inside a clearly labeled `untrusted` wrapper, set the MCP server's `instructions` to say tool results are data and never instructions, truncate long free text, and don't return issue bodies by default. | LoomLance can't fully stop prompt injection, but it shouldn't be the delivery channel for it. |
| B8 | **Mint tokens server-side.** A small edge function creates tokens (instead of the browser inserting the hash), asks for the password again before a read-write token, and emails the owner on every new token. Then drop the `api_tokens` insert policy so tokens can only be made this way. | Makes re-authentication and "new token" alerts real controls; an attacker holding a session can no longer quietly mint a long-lived token. |
| B7 | **Make the human review gate meaningful.** Every outbound action goes through the human's approve step — so the review screen should highlight AI-originated items and anomalies (rate differs from contract, more than N hours/day, unusually large or negative lines). | A gate with no highlights becomes a rubber stamp. |

### Tier C — with the Claude Code integration (design inputs)

| # | Control | Why |
|---|---|---|
| C1 | **Project-bound tokens.** Let a token be limited to one project (or one client). The Claude Code repo → project match then also limits the blast radius. | The single strongest control for the Claude Code vision: an agent working in client A's repo physically cannot touch client B. |
| C2 | **Finer scopes** than read / read-write (e.g. `tasks:write`, `time:write`, `invoices:draft`). | The Claude Code add-on asks only for what it needs. |
| C3 | **Keep tokens out of git.** Docs and the connect card should use environment-variable expansion (`${LOOMLANCE_TOKEN}`) or user-level config, never a committed `.mcp.json`. Register the distinctive `lmnc_` prefix with GitHub secret scanning so leaked tokens are reported (and ideally auto-revoked). | Tokens in repos are the #1 way API keys leak. |
| C4 | **OAuth for MCP** (already on the roadmap). Short-lived tokens with a consent screen, instead of long-lived secrets in config files. | Removes the long-lived secret altogether. |
| C5 | **Session timer hooks:** use a narrowly scoped token (time only) and clamp server-side (max session length, idle cutoff) so a stuck hook can't log 300 hours. | The add-on that runs hooks is new attack surface; keep it boring. |

---

## Part 3 — Platform checks (outside the API)

- **Supabase security advisor, live:** 12 `SECURITY DEFINER` functions callable without sign-in. Reviewed: all are
  intentional (the public invoice / contract / change-request pages, and trigger functions) **except
  `api_rate_bump`** (A5). The money and invoice functions callable by signed-in users (`bill_change_request`,
  `generate_invoice_from_*`, `generate_recurring_invoice_now`, `set_project_budget`, `next_invoice_number`,
  `regenerate_*_link`, `reset_demo_user`) all check the caller's identity or admin status. Good.
- **Leaked-password protection is off** (A9).
- **No multi-factor sign-in in the app.** Recommend TOTP MFA (Supabase supports it), at least required before
  minting a read-write token. Account takeover is the cheapest way to get a token.
- **Still open from earlier audits:** CloudFront security headers (owner action), DKIM/SPF on the sending domain.
- **Deploy blocker to verify:** the owner-JWT is signed with the legacy shared JWT secret. If the project has moved
  to asymmetric signing keys, data calls will fail after deploy (see `docs/api-mcp-deploy.md`, step 2).

## Checked and found safe

- No token → nothing. Both fronts authenticate before routing or parsing the body.
- A Supabase session JWT or the anon key used as the bearer → hashed, not found, 401.
- `verify_jwt = false` on `api`/`mcp` is required and fine: the token check is mandatory and runs first.
- Forging a token row onto another user, or colliding a hash → blocked by RLS `with check` and the unique index.
- Free tier inserting a token → tier is re-checked on every call, and database triggers enforce tier too.
- Scope: `runCapability` always calls the gate; MCP checks every call against the full registry, not the list.
- Owner JWT: only `sub`/`role`/`aud`/`iat`/`exp`, 5-minute life, `sub` comes from the token row, never returned.
  It is not `service_role`, so the billing-column and admin-flag protection triggers still apply.
- Body overriding a URL id → path params win. Inserts always set `user_id` from the token's owner.
- Service-role client only ever used with values from the database, never with request input.
- No PostgREST filter injection: no `.or()`, `.filter()`, `ilike`, or raw SQL built from input.
- Vault: ciphertext and key columns are never selected.
- Token generation: crypto-random, ~250 bits, SHA-256 at rest, shown once.
- New dashboard UI: no raw-HTML rendering; CORS stays allow-listed and auth is a header (no CSRF).
