# API + MCP Server — Deploy Runbook

> Feature is code-complete on `main` (commits `268266a..6a03cb2`). This runbook covers the
> owner-only steps to take it live. Project ref: `zbipqfsqxnvrzhpdjvvy`.
> Unit tests green (360/360), build green. Edge functions NOT yet deployed.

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
npx supabase db push               # no-op if already applied
```

## 2. Set the JWT secret (REQUIRED — the owner-JWT minting needs it)

`buildContext` mints a short-lived owner JWT (HS256) so capability handlers run under the caller's
RLS. It signs with `JWT_SECRET`, which is **not** auto-injected — set it explicitly.

Get the value from: **Supabase Dashboard → Project Settings → API → JWT Settings → JWT Secret**.

```bash
npx supabase secrets set JWT_SECRET="<paste the project's JWT secret>"
```

> `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are auto-injected into edge
> functions — do NOT set those.

> ⚠️ **Watch item:** this assumes the project still exposes a legacy shared HS256 "JWT Secret."
> If the dashboard shows **JWT signing keys** (asymmetric ES256/RS256) instead, there is no shared
> secret to paste and the minted HS256 token may be rejected by the gateway. The step-5 data call
> is the canary — if `/me` works but `/clients` 401s, this is why. Fix would be to sign the owner
> JWT with the project's active signing key (revisit `_shared/api-core/context.ts:mintOwnerJwt`).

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
