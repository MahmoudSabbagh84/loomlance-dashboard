# API + MCP Server — Deploy Runbook

> Feature is code-complete on `main` (commits `268266a..6a03cb2`). This runbook covers the
> owner-only steps to take it live. Project ref: `zbipqfsqxnvrzhpdjvvy`.
> Release check 2026-12-07: unit tests 406/406, lint clean, production build OK, `deno check` (Deno 2.9.6) of
> `api/index.ts` + `mcp/index.ts` clean. Edge functions NOT yet deployed. The Tier A security work
> (2026-11-15 audit) is uncommitted in the working tree — commit it before deploying or pushing.

## Prerequisites

```bash
# From the repo root. Authenticate + link the CLI to the project.
npx supabase login                 # or export SUPABASE_ACCESS_TOKEN=...
npx supabase link --project-ref zbipqfsqxnvrzhpdjvvy
```

## 1. Database migrations (already applied to zbipqfsqxnvrzhpdjvvy)

The two migrations are already applied to the dev/live project. Confirm, and push any that a
separate prod project might be missing:

```bash
npx supabase migration list --linked
#   expect: 20260715153551_api_tokens  and  20260715170849_api_rate_audit  present
```

> ⚠️ **Don't use `npx supabase db push` on this project.** Many migrations from June 2026 were applied
> under different version numbers than the local files (e.g. local `20260619020000_expenses` vs live
> `20260619032518`), so the CLI refuses or tries to re-apply old migrations. Apply new migrations one at
> a time (Supabase MCP `apply_migration` or the SQL editor), then rename the local file to the version
> the database recorded. Repairing the history (`supabase migration repair`) is a separate cleanup.
> Also: the latest CLI (v3) rejects this `config.toml` (`[inbucket]` is no longer supported) — use
> `npx supabase@2 …` until the config is updated.

### 1b. Security hardening migration — ✅ APPLIED 2026-12-07 (version 20261207214218)

`20261207214218_api_security_hardening.sql` (from the 2026-11-15 audit,
`docs/security/2026-11-15-api-mcp-security-audit.md`):
- locks `api_rate_bump` to the server (it was callable by anyone);
- narrows what a signed-in user can write on `api_tokens` to exactly what the dashboard needs
  (insert the token's own fields; update only `revoked_at`) and makes revocation one-way;
- backfills legacy never-expiring tokens, then requires every token to expire within 366 days
  (the dashboard now offers 30 / 90 / 365 days);
- revokes all of a user's API tokens whenever their password changes (trigger on `auth.users`).

The migration is idempotent (safe to re-run). The final version was verified against the live schema
inside a rolled-back transaction on 2026-11-18 (11/11 checks passed, nothing persisted — see the
audit's Status section). Applied 2026-12-07 through the Supabase MCP `apply_migration`; all checks below
passed on the live database (plus: service role can still call `api_rate_bump`, `revoked_at` stays
updatable, the expiry constraint exists, zero never-expiring tokens). To re-confirm:

```sql
select has_function_privilege('anon', 'public.api_rate_bump(uuid,timestamptz,integer)', 'execute'); -- expect false
select count(*) from pg_trigger where tgname in
  ('on_auth_password_change_revoke_api_tokens', 'api_tokens_revocation_is_final');                    -- expect 2
select has_column_privilege('authenticated', 'public.api_tokens', 'scope', 'update');               -- expect false
select has_column_privilege('authenticated', 'public.api_tokens', 'created_at', 'insert');          -- expect false
```

### 1c. Turn on leaked-password protection (dashboard toggle)

Supabase Dashboard → Authentication → Sign In / Providers → **Email** provider → enable
"Prevent use of leaked passwords" → Save
(direct: `https://supabase.com/dashboard/project/zbipqfsqxnvrzhpdjvvy/auth/providers?provider=Email`).
Flagged by the Supabase security advisor; a stolen password is the cheapest way to get a token.
**Pro plan and above only** — on the Free plan the option is greyed out/absent; then skip this step
(non-blocking for the API deploy) and revisit if the project moves to Pro.

## 2. Set the JWT secret (REQUIRED — the owner-JWT minting needs it)

`buildContext` mints a short-lived owner JWT (HS256) so capability handlers run under the caller's
RLS. It signs with `JWT_SECRET`, which is **not** auto-injected — set it explicitly.

Get the value from: **Supabase Dashboard → Project Settings → API → JWT Settings → JWT Secret**.

```bash
npx supabase secrets set JWT_SECRET="<paste the project's JWT secret>"
```

> `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are auto-injected into edge
> functions — do NOT set those.

> ⚠️ **Checked 2026-12-07: the project signs logins with an ES256 signing key** (the project's
> `/auth/v1/.well-known/jwks.json` publishes one EC P-256 key). The legacy anon key is still enabled,
> which means the **legacy JWT secret is still trusted**, so HS256 owner JWTs should verify today.
> Paste the **Legacy JWT secret** (Dashboard → Project Settings → JWT Keys → Legacy JWT secret).
> **Do not revoke the legacy JWT secret or disable the legacy API keys while the API depends on it** —
> every data call would start failing. The step-5 data call is the canary: if `/me` works but
> `/clients` 401s, this is why. Lasting fix (before any legacy-key cleanup): stop minting owner JWTs
> from the shared secret (revisit `_shared/api-core/context.ts:mintOwnerJwt`).

## 3. Deploy the two edge functions

Shared `_shared/**` imports are bundled automatically by the CLI.

```bash
npx supabase functions deploy api
npx supabase functions deploy mcp
```

## 4. Ship the dashboard (adds the "API & MCP" Settings tab)

The frontend deploys via AWS Amplify on push to `main`.

```bash
git push origin main               # triggers the Amplify build of app.loomlance.com
```

## 5. Smoke test (after Amplify finishes)

Log into `app.loomlance.com` → **Settings → API & MCP → Create token** (read-write), copy it, then:

```bash
TOKEN="lmnc_rw_..."
BASE="https://zbipqfsqxnvrzhpdjvvy.supabase.co/functions/v1"

# whoami — does NOT need JWT_SECRET (no DB), proves auth + tier gate
curl -s "$BASE/api/v1/me" -H "Authorization: Bearer $TOKEN" | jq
#   expect: {"tier":"tier_2"|"tier_1", "scope":"read_write", "tools":[...]}

# a real data call — DOES need JWT_SECRET (RLS via owner JWT)
curl -s "$BASE/api/v1/clients" -H "Authorization: Bearer $TOKEN" | jq 'length'
#   expect: your client count. If this 401/500s while /me works → JWT_SECRET wrong
#   or asymmetric signing keys (see the watch item in step 2).

# MCP handshake
curl -s "$BASE/mcp" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools | length'
#   expect: a positive tool count matching the account's tier

# gate check — a FREE-tier or READ-ONLY token should be denied:
#   read-only token doing a write → 403; free-tier token → 403 UPGRADE_REQUIRED
```

## 6. Full live E2E

```bash
API_MCP_LIVE=1 npx playwright test tests/e2e/api-mcp.spec.js
#   mint → whoami (tier_2, has list_expenses) → read-only write denied (403) → revoke → 401
```

If a selector needs a tweak at first live run, it's isolated to that one spec.

## 7. End-user (Claude / Cursor) MCP config

What a customer pastes into their MCP client (the Settings tab's Connect card shows this,
personalized):

```json
{
  "mcpServers": {
    "loomlance": {
      "url": "https://zbipqfsqxnvrzhpdjvvy.supabase.co/functions/v1/mcp",
      "headers": { "Authorization": "Bearer lmnc_rw_..." }
    }
  }
}
```

REST base for scripts: `https://zbipqfsqxnvrzhpdjvvy.supabase.co/functions/v1/api/v1`

## Fast-follows (non-blocking, after go-live)

- MCP JSON-RPC **batch** handling (`_shared/api-core/mcp.ts` — currently single-message only).
- `pg_cron` retention sweep for `api_rate_windows` (delete > 1 day) and `api_audit` (delete > 90 days).
- Wire the `api.loomlance.com` custom domain (the Connect card already prefers it when live).

## Rollback

- Functions: `npx supabase functions delete api` / `... mcp` (or redeploy a prior version).
- The paywall/gate is enforced in-function; deleting the functions fully disables the API/MCP
  surface with no effect on the rest of the app. The `api_tokens`/`api_audit`/`api_rate_windows`
  tables are inert without the functions.
