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

## 2. Give the API its own JWT signing key (REQUIRED — the owner-JWT minting needs it)

`buildContext` mints a short-lived owner JWT so capability handlers run under the caller's RLS.
It signs **ES256 with our own key** (`OWNER_JWT_SIGNING_KEY`: a private EC P-256 JWK with a `kid`),
imported into the project as a JWT signing key so the Data API trusts it.

> Why not the legacy JWT secret: the project moved to JWT signing keys (current key = ES256), and
> Supabase does not reveal signing-key secrets in that system. 2026-12-09 a wrong value was saved as
> `JWT_SECRET`, every data call failed, and no copyable dashboard value matched the anon key's
> signature. Supabase's documented route for minting your own JWTs is importing your own key.

1. Generate the key **into a file** (never print it; the `kid` is the only part worth showing):
   ```bash
   node -e "const c=require('crypto'),fs=require('fs');const {privateKey}=c.generateKeyPairSync('ec',{namedCurve:'P-256'});const j=privateKey.export({format:'jwk'});const k={kty:j.kty,kid:c.randomUUID(),d:j.d,crv:j.crv,x:j.x,y:j.y},s=JSON.stringify(k);fs.writeFileSync('private.jwk.json',s);fs.writeFileSync('secret.env','OWNER_JWT_SIGNING_KEY=\''+s+'\'\n');console.log('kid',k.kid,'sha256',c.createHash('sha256').update(s).digest('hex'))"
   ```
   (Do this outside the repo, e.g. a temp folder.)
2. Save it as the edge secret: `npx supabase@2 secrets set --env-file secret.env --project-ref zbipqfsqxnvrzhpdjvvy`.
   Check: `secrets list` shows `OWNER_JWT_SIGNING_KEY` with the sha256 printed in step 1.
3. Import it: Dashboard → Project Settings → JWT Keys → **JWT Signing Keys** → create a **standby key**
   → ECC (P-256) → import an existing private key → paste the contents of `private.jwk.json`.
   Check: `https://zbipqfsqxnvrzhpdjvvy.supabase.co/auth/v1/.well-known/jwks.json` lists the `kid`.
4. Delete `private.jwk.json` and `secret.env`. If the key is ever lost or leaked, generate a new one,
   import it, update the secret, then revoke the old key in the dashboard (no other change needed).

> `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are auto-injected into edge
> functions — do NOT set those. `JWT_SECRET` is no longer used.

> ⚠️ This key can mint a token for **any** user, exactly as the legacy secret could. It lives only in
> the edge secret and the project's signing keys. **Do not revoke it while the API depends on it**:
> every data call would fail. The step-5 data call is the canary: if `/me` works but `/clients`
> returns 502 (DB_ERROR), the key is missing, not imported, or revoked.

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

# whoami — does NOT need the signing key (no DB), proves auth + tier gate
curl -s "$BASE/api/v1/me" -H "Authorization: Bearer $TOKEN" | jq
#   expect: {"tier":"tier_2"|"tier_1", "scope":"read_write", "tools":[...]}

# a real data call — DOES need OWNER_JWT_SIGNING_KEY (RLS via owner JWT)
curl -s "$BASE/api/v1/clients" -H "Authorization: Bearer $TOKEN" | jq 'length'
#   expect: your client count. If this 502s (DB_ERROR) while /me works → signing key missing or not imported (step 2)
#   or revoked. Before 2026-12-09 this failure came back as 200 [] — db.ts check()/rows() now
#   surface it.

# MCP handshake
curl -s "$BASE/mcp" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools | length'
#   expect: a positive tool count matching the account's tier

# gate check — a FREE-tier or READ-ONLY token should be denied:
#   read-only token doing a write → 403; free-tier token → 403 UPGRADE_REQUIRED
```

## 6. Full live E2E

```bash
API_MCP_LIVE=1 E2E_USER_EMAIL=demo@loomlance.com E2E_USER_PASSWORD='<demo password>' \
  npx playwright test tests/e2e/api-mcp.spec.js
#   mint → whoami (tier_2, has list_expenses) → GET /clients 200 (owner-JWT canary)
#   → read-only write denied (403) → revoke → 401. A failed run can leave an active ZZ-e2e-* token:
#   revoke leftovers (api_tokens.revoked_at) before moving on.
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
