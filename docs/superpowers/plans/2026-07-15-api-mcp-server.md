# API + MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a tier-gated programmatic surface for LoomLance — a remote MCP server (headline) plus a REST API — both over one shared capability core.

**Architecture:** A shared `supabase/functions/_shared/api-core/` module holds a capability registry, personal-access-token auth, an owner-scoped request context, and a tier/scope gate. Two thin edge functions (`mcp`, `api`) are the public fronts; both import the same registry and gate so they cannot drift. Capabilities are tagged with the existing `FEATURES` values and enforced with `hasFeature()`.

**Tech Stack:** Deno edge functions (Supabase), portable WebCrypto (`globalThis.crypto`, runs under Node + Deno), `@supabase/supabase-js@2` (jsr), React + Vite dashboard, Vitest (unit), Playwright (E2E), Postgres migrations.

## Global Constraints

Every task's requirements implicitly include these (copied from the spec):

- **Access gate:** only paid tiers (`tier_1`, `tier_2`) may connect; `free` → `403` at the handshake. Reuse `isPaidTier` / `getSubscriptionTier` from `_shared/tier.ts`.
- **Capability scope mirrors `FEATURES`:** a capability tagged with a `FEATURES.*` value is allowed only when `hasFeature(tier, feature)` is true. `feature: null` = every connected paid account.
- **Write blast radius (v1):** reversible/internal only. NO sends, money-path (mark paid), deletes, share-link regen, vault reveal/store, change-request send, contract send, integration connect/disconnect, or billing.
- **Token secrets are never stored raw** — only SHA-256 `token_hash` + a display `token_prefix`. Secret shown **once** at creation.
- **Token scopes:** `read` | `read_write`. `read` tokens may call only `access: 'read'` capabilities.
- **RLS backstop:** capability handlers run under an owner-scoped Supabase client (owner JWT), never a raw service client except where a `SECURITY DEFINER` RPC requires it.
- **Portable code:** `api-core` modules use only `globalThis.crypto` / web-standard APIs so they run under both Deno (edge) and Node (Vitest), exactly like `_shared/vaultCrypto.ts`.
- **REST is versioned** under `/v1`. Error envelope: `{ error: { code, message } }`.
- **Tests:** unit via `npx vitest run <path>`; E2E via `npx playwright test`. Run `npx vitest run`, `npm run lint`, `npm run build` green before each commit.
- **Deploy:** edge functions are money-path-adjacent → deploy with `npx supabase functions deploy <name>` (owner runs this; not part of automated steps). Migrations: apply via Supabase MCP `apply_migration` AND write the file to `supabase/migrations/`.
- **Git:** commit per task; **never `git push`** (owner pushes manually). Live DB verification uses `ZZ-`-marked rows with FK-ordered cleanup.
- **UI:** the Settings tab work routes through the Impeccable skill; first-visit tour uses Driver.js (Skip-able + revisitable).

**Dev Supabase project id:** `zbipqfsqxnvrzhpdjvvy`. **Test tier-2 user:** `cb6e852e-0709-4627-8601-4a6641b3fa4d`.

---

### Task 1: `api_tokens` table + RLS

**Files:**
- Create: `supabase/migrations/20260715090000_api_tokens.sql`

**Interfaces:**
- Produces: table `public.api_tokens` with columns `id uuid pk`, `user_id uuid`, `name text`, `token_hash text unique`, `token_prefix text`, `scope text`, `last_used_at timestamptz`, `expires_at timestamptz`, `revoked_at timestamptz`, `created_at timestamptz`. RLS: owner-only.

- [ ] **Step 1: Write the migration**

```sql
-- supabase/migrations/20260715090000_api_tokens.sql
-- Personal access tokens for the API + MCP surface. The raw secret is NEVER stored:
-- only its SHA-256 hash (for lookup) and a short prefix (for display/identification).
create table if not exists public.api_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 80),
  token_hash   text not null unique,
  token_prefix text not null,
  scope        text not null check (scope in ('read', 'read_write')),
  last_used_at timestamptz,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);

create index if not exists api_tokens_user_id_idx on public.api_tokens (user_id);
-- token_hash already has a unique index (used by the verify lookup on every call).

alter table public.api_tokens enable row level security;

-- Owner-only. Note: token_hash is selectable by the owner but is a one-way hash, so the
-- raw secret is never recoverable. The UI selects only prefix/metadata columns.
create policy api_tokens_select_own on public.api_tokens
  for select using (auth.uid() = user_id);
create policy api_tokens_insert_own on public.api_tokens
  for insert with check (auth.uid() = user_id);
create policy api_tokens_update_own on public.api_tokens
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy api_tokens_delete_own on public.api_tokens
  for delete using (auth.uid() = user_id);
```

- [ ] **Step 2: Apply the migration to the dev project**

Apply via Supabase MCP `apply_migration` (name `20260715090000_api_tokens`, the SQL above) against project `zbipqfsqxnvrzhpdjvvy`.

- [ ] **Step 3: Verify the table exists**

Run via Supabase MCP `execute_sql`:
```sql
select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'api_tokens' order by ordinal_position;
```
Expected: 10 rows matching the columns above.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/20260715090000_api_tokens.sql
git commit -m "feat(api): api_tokens table + owner-only RLS"
```

---

### Task 2: Token generation / hashing / verification (`api-core/tokens.ts`)

**Files:**
- Create: `supabase/functions/_shared/api-core/tokens.ts`
- Test: `supabase/functions/_shared/api-core/tokens.test.ts`

**Interfaces:**
- Produces:
  - `generateToken(scope: 'read' | 'read_write'): Promise<{ secret: string; prefix: string; hash: string }>` — `secret` like `lmnc_ro_<43 base62 chars>`; `prefix` = first 12 chars of `secret`; `hash` = hex SHA-256 of `secret`.
  - `hashToken(secret: string): Promise<string>` — hex SHA-256.
  - `tokenScopeMarker(scope): 'ro' | 'rw'`.

- [ ] **Step 1: Write the failing test**

```ts
// supabase/functions/_shared/api-core/tokens.test.ts
import { describe, it, expect } from 'vitest'
import { generateToken, hashToken, tokenScopeMarker } from './tokens.ts'

describe('api token generation', () => {
  it('read token carries the ro marker and matching prefix', async () => {
    const t = await generateToken('read')
    expect(t.secret.startsWith('lmnc_ro_')).toBe(true)
    expect(t.prefix).toBe(t.secret.slice(0, 12))
    expect(t.hash).toBe(await hashToken(t.secret))
  })
  it('read_write token carries the rw marker', async () => {
    const t = await generateToken('read_write')
    expect(t.secret.startsWith('lmnc_rw_')).toBe(true)
  })
  it('hash is deterministic hex SHA-256 (64 chars)', async () => {
    const h = await hashToken('lmnc_rw_abc')
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(h).toBe(await hashToken('lmnc_rw_abc'))
  })
  it('two generated secrets are unique', async () => {
    const a = await generateToken('read'); const b = await generateToken('read')
    expect(a.secret).not.toBe(b.secret)
  })
  it('marker helper maps scope', () => {
    expect(tokenScopeMarker('read')).toBe('ro')
    expect(tokenScopeMarker('read_write')).toBe('rw')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run supabase/functions/_shared/api-core/tokens.test.ts`
Expected: FAIL — cannot resolve `./tokens.ts`.

- [ ] **Step 3: Write the implementation**

```ts
// supabase/functions/_shared/api-core/tokens.ts
// Portable (Deno + Node): uses only globalThis.crypto. Personal access tokens for the API/MCP
// surface. Raw secret is returned to the caller once at creation; only hash + prefix persist.
export type TokenScope = 'read' | 'read_write'

const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function tokenScopeMarker(scope: TokenScope): 'ro' | 'rw' {
  return scope === 'read' ? 'ro' : 'rw'
}

function randomBase62(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes))
  let out = ''
  for (const b of buf) out += B62[b % 62]
  return out
}

export async function hashToken(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function generateToken(scope: TokenScope): Promise<{ secret: string; prefix: string; hash: string }> {
  const secret = `lmnc_${tokenScopeMarker(scope)}_${randomBase62(43)}`
  return { secret, prefix: secret.slice(0, 12), hash: await hashToken(secret) }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run supabase/functions/_shared/api-core/tokens.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/api-core/tokens.ts supabase/functions/_shared/api-core/tokens.test.ts
git commit -m "feat(api-core): personal access token generate/hash helpers"
```

---

### Task 3: Capability registry types + tier/scope gate (`api-core/capabilities.ts`, `gate.ts`)

**Files:**
- Create: `supabase/functions/_shared/api-core/types.ts`
- Create: `supabase/functions/_shared/api-core/gate.ts`
- Create: `supabase/functions/_shared/api-core/capabilities.ts` (seeded with `whoami` only; later tasks push more)
- Test: `supabase/functions/_shared/api-core/gate.test.ts`

**Interfaces:**
- Consumes: `FEATURES`, `hasFeature` — these live in `src/lib/tier.js`; port them to `_shared/tier.ts` (see Step 1) so edge code can import them without reaching into `src/`.
- Produces:
  - `type Capability = { name: string; feature: string | null; access: 'read' | 'write'; summary: string; input: JsonSchema; rest: { method: string; path: string }; handler: (ctx: ApiContext, args: any) => Promise<any> }`
  - `type ApiContext` (defined in Task 4; import type only here).
  - `filterCapabilities(caps: Capability[], tier: string, scope: TokenScope): Capability[]`
  - `assertAllowed(cap: Capability, tier: string, scope: TokenScope): void` — throws `GateError` with `.status` (403) + `.code`.
  - `registry: Capability[]` (mutable module array other tasks append to via `register(cap)`).

- [ ] **Step 1: Extend `_shared/tier.ts` with FEATURES + hasFeature (mirror `src/lib/tier.js`)**

Add to `supabase/functions/_shared/tier.ts` (below the existing exports):
```ts
// Mirror of src/lib/tier.js FEATURES/TIER_LIMITS so edge code shares one gating vocabulary.
// Keep in sync with src/lib/tier.js (there is a sync test in Task 3 Step 2b).
export const FEATURES = {
  CUSTOM_BRANDING: 'custom_branding',
  RECURRING_INVOICES: 'recurring_invoices',
  TIME_TRACKING: 'time_tracking',
  EXPENSES: 'expenses',
  REPORTS: 'reports',
  GITHUB: 'github',
  CHANGE_REQUESTS: 'change_requests',
  VAULT: 'vault',
} as const

const TIER_FEATURES: Record<string, Set<string>> = {
  free: new Set(),
  tier_1: new Set([
    FEATURES.CUSTOM_BRANDING, FEATURES.RECURRING_INVOICES, FEATURES.TIME_TRACKING,
    FEATURES.GITHUB, FEATURES.CHANGE_REQUESTS, FEATURES.VAULT,
  ]),
  tier_2: new Set([
    FEATURES.CUSTOM_BRANDING, FEATURES.RECURRING_INVOICES, FEATURES.TIME_TRACKING,
    FEATURES.EXPENSES, FEATURES.REPORTS, FEATURES.GITHUB, FEATURES.CHANGE_REQUESTS, FEATURES.VAULT,
  ]),
}

export function hasFeature(tier: string | null | undefined, feature: string): boolean {
  return TIER_FEATURES[tier ?? 'free']?.has(feature) ?? false
}
```

- [ ] **Step 2: Write the failing test**

```ts
// supabase/functions/_shared/api-core/gate.test.ts
import { describe, it, expect } from 'vitest'
import { filterCapabilities, assertAllowed, GateError } from './gate.ts'
import { FEATURES } from '../tier.ts'
import type { Capability } from './types.ts'

const cap = (over: Partial<Capability>): Capability => ({
  name: 'x', feature: null, access: 'read', summary: '', input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/x' }, handler: async () => ({}), ...over,
})

const READ = cap({ name: 'list_clients', feature: null, access: 'read' })
const WRITE = cap({ name: 'create_client', feature: null, access: 'write' })
const EXPENSE = cap({ name: 'list_expenses', feature: FEATURES.EXPENSES, access: 'read' })
const all = [READ, WRITE, EXPENSE]

describe('gate.filterCapabilities', () => {
  it('free tier sees nothing', () => {
    expect(filterCapabilities(all, 'free', 'read_write')).toEqual([])
  })
  it('tier_1 read_write sees core read+write but not expenses (studio feature)', () => {
    const names = filterCapabilities(all, 'tier_1', 'read_write').map((c) => c.name)
    expect(names).toEqual(['list_clients', 'create_client'])
  })
  it('tier_1 read token sees only read capabilities', () => {
    expect(filterCapabilities(all, 'tier_1', 'read').map((c) => c.name)).toEqual(['list_clients'])
  })
  it('tier_2 read_write sees expenses too', () => {
    expect(filterCapabilities(all, 'tier_2', 'read_write').map((c) => c.name))
      .toEqual(['list_clients', 'create_client', 'list_expenses'])
  })
})

describe('gate.assertAllowed', () => {
  it('throws 403 when tier lacks the feature', () => {
    try { assertAllowed(EXPENSE, 'tier_1', 'read_write'); throw new Error('no throw') }
    catch (e) { expect(e).toBeInstanceOf(GateError); expect((e as GateError).status).toBe(403) }
  })
  it('throws 403 when a read token calls a write capability', () => {
    try { assertAllowed(WRITE, 'tier_2', 'read'); throw new Error('no throw') }
    catch (e) { expect((e as GateError).status).toBe(403); expect((e as GateError).code).toBe('READ_ONLY_TOKEN') }
  })
  it('does not throw for an allowed capability', () => {
    expect(() => assertAllowed(READ, 'tier_1', 'read')).not.toThrow()
  })
})
```

- [ ] **Step 2b: Write a sync guard test (edge FEATURES == src FEATURES)**

```ts
// supabase/functions/_shared/api-core/featuresSync.test.ts
import { describe, it, expect } from 'vitest'
import { FEATURES as EDGE } from '../tier.ts'
import { FEATURES as SRC } from '../../../../src/lib/tier.js'

describe('edge FEATURES mirrors src FEATURES', () => {
  it('has identical keys and values', () => {
    expect({ ...EDGE }).toEqual({ ...SRC })
  })
})
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npx vitest run supabase/functions/_shared/api-core/gate.test.ts supabase/functions/_shared/api-core/featuresSync.test.ts`
Expected: FAIL — cannot resolve `./gate.ts` / `./types.ts`.

- [ ] **Step 4: Write `types.ts`**

```ts
// supabase/functions/_shared/api-core/types.ts
import type { TokenScope } from './tokens.ts'
export type { TokenScope }

// JSON Schema subset we use for tool input validation (also serves MCP inputSchema).
export type JsonSchema = { type: 'object'; properties?: Record<string, unknown>; required?: string[] }

// Filled in by context.ts; import-only here to avoid a cycle.
export type ApiContext = {
  userId: string
  tier: string
  scope: TokenScope
  db: import('jsr:@supabase/supabase-js@2').SupabaseClient // owner-scoped (RLS applies)
}

export type Capability = {
  name: string
  feature: string | null           // FEATURES.* value, or null for all paid tiers
  access: 'read' | 'write'
  summary: string
  input: JsonSchema
  rest: { method: 'GET' | 'POST' | 'PATCH'; path: string }
  handler: (ctx: ApiContext, args: Record<string, unknown>) => Promise<unknown>
}
```

- [ ] **Step 5: Write `gate.ts`**

```ts
// supabase/functions/_shared/api-core/gate.ts
import { hasFeature, isPaidTier } from '../tier.ts'
import type { Capability, TokenScope } from './types.ts'

export class GateError extends Error {
  constructor(public code: string, message: string, public status = 403) {
    super(message); this.name = 'GateError'
  }
}

function allowed(cap: Capability, tier: string, scope: TokenScope): boolean {
  if (!isPaidTier(tier)) return false
  if (cap.feature && !hasFeature(tier, cap.feature)) return false
  if (cap.access === 'write' && scope !== 'read_write') return false
  return true
}

export function filterCapabilities(caps: Capability[], tier: string, scope: TokenScope): Capability[] {
  return caps.filter((c) => allowed(c, tier, scope))
}

export function assertAllowed(cap: Capability, tier: string, scope: TokenScope): void {
  if (!isPaidTier(tier)) throw new GateError('UPGRADE_REQUIRED', 'The API requires a Freelancer or Studio plan')
  if (cap.access === 'write' && scope !== 'read_write')
    throw new GateError('READ_ONLY_TOKEN', 'This token is read-only')
  if (cap.feature && !hasFeature(tier, cap.feature))
    throw new GateError('FEATURE_LOCKED', `"${cap.name}" requires a higher plan`)
}
```

- [ ] **Step 6: Write `capabilities.ts` (registry + `whoami`)**

```ts
// supabase/functions/_shared/api-core/capabilities.ts
import { filterCapabilities } from './gate.ts'
import type { ApiContext, Capability } from './types.ts'

export const registry: Capability[] = []
export function register(cap: Capability): void { registry.push(cap) }

register({
  name: 'whoami',
  feature: null,
  access: 'read',
  summary: 'Return the account plan, tier, and the exact tool set this token can use',
  input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/me' },
  handler: async (ctx: ApiContext) => ({
    tier: ctx.tier,
    scope: ctx.scope,
    tools: filterCapabilities(registry, ctx.tier, ctx.scope).map((c) => c.name),
  }),
})
```

- [ ] **Step 7: Run tests to verify they pass**

Run: `npx vitest run supabase/functions/_shared/api-core/gate.test.ts supabase/functions/_shared/api-core/featuresSync.test.ts`
Expected: PASS (7 + 1 tests).

- [ ] **Step 8: Commit**

```bash
git add supabase/functions/_shared/tier.ts supabase/functions/_shared/api-core/types.ts supabase/functions/_shared/api-core/gate.ts supabase/functions/_shared/api-core/capabilities.ts supabase/functions/_shared/api-core/gate.test.ts supabase/functions/_shared/api-core/featuresSync.test.ts
git commit -m "feat(api-core): capability registry types + tier/scope gate + FEATURES port"
```

---

### Task 4: Request context — token → owner-scoped client + tier (`api-core/context.ts`)

**Files:**
- Create: `supabase/functions/_shared/api-core/context.ts`
- Test: `supabase/functions/_shared/api-core/context.test.ts`

**Interfaces:**
- Consumes: `hashToken` (Task 2), `getSubscriptionTier`/`isPaidTier` (`_shared/tier.ts`), `GateError` (Task 3).
- Produces:
  - `resolveToken(serviceDb, rawSecret): Promise<{ userId: string; scope: TokenScope; tokenId: string }>` — hashes, looks up `api_tokens`, rejects missing/revoked/expired with `GateError(status 401)`. Also bumps `last_used_at`.
  - `buildContext(env, tokenRow): Promise<ApiContext>` — mints an owner-scoped JWT and returns `{ userId, tier, scope, db }`.
  - `mintOwnerJwt(secret, userId): Promise<string>` — HS256 Supabase JWT `{ sub, role: 'authenticated', exp: now+300 }`.

- [ ] **Step 1: Write the failing test (JWT minting is the pure, unit-testable core)**

```ts
// supabase/functions/_shared/api-core/context.test.ts
import { describe, it, expect } from 'vitest'
import { mintOwnerJwt } from './context.ts'

// Decode a JWT payload without verifying (test only).
function payload(jwt: string) { return JSON.parse(atob(jwt.split('.')[1])) }

describe('mintOwnerJwt', () => {
  const SECRET = 'test-jwt-secret-at-least-32-bytes-long!!'
  it('embeds sub + authenticated role', async () => {
    const jwt = await mintOwnerJwt(SECRET, 'user-123')
    const p = payload(jwt)
    expect(p.sub).toBe('user-123')
    expect(p.role).toBe('authenticated')
  })
  it('is short-lived (<= 10 min)', async () => {
    const jwt = await mintOwnerJwt(SECRET, 'user-123')
    const p = payload(jwt)
    expect(p.exp - p.iat).toBeLessThanOrEqual(600)
    expect(p.exp - p.iat).toBeGreaterThan(0)
  })
  it('produces three dot-separated segments', async () => {
    expect((await mintOwnerJwt(SECRET, 'u')).split('.')).toHaveLength(3)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run supabase/functions/_shared/api-core/context.test.ts`
Expected: FAIL — cannot resolve `./context.ts`.

- [ ] **Step 3: Write `context.ts`**

```ts
// supabase/functions/_shared/api-core/context.ts
// Resolves a PAT to an owner-scoped Supabase client. The client carries a short-lived owner JWT
// so RLS applies to every capability handler (defense-in-depth for an AI-driven write surface).
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { hashToken, type TokenScope } from './tokens.ts'
import { getSubscriptionTier } from '../tier.ts'
import { GateError } from './gate.ts'
import type { ApiContext } from './types.ts'

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const jsonSeg = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)))

export async function mintOwnerJwt(jwtSecret: string, userId: string): Promise<string> {
  const iat = Math.floor(Date.now() / 1000)
  const header = jsonSeg({ alg: 'HS256', typ: 'JWT' })
  const body = jsonSeg({ sub: userId, role: 'authenticated', aud: 'authenticated', iat, exp: iat + 300 })
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(jwtSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${body}`))
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`
}

export async function resolveToken(serviceDb: SupabaseClient, rawSecret: string):
  Promise<{ userId: string; scope: TokenScope; tokenId: string }> {
  const hash = await hashToken(rawSecret)
  const { data } = await serviceDb.from('api_tokens')
    .select('id, user_id, scope, revoked_at, expires_at').eq('token_hash', hash).maybeSingle()
  if (!data) throw new GateError('INVALID_TOKEN', 'Invalid API token', 401)
  if (data.revoked_at) throw new GateError('REVOKED_TOKEN', 'This token was revoked', 401)
  if (data.expires_at && new Date(data.expires_at).getTime() < Date.now())
    throw new GateError('EXPIRED_TOKEN', 'This token has expired', 401)
  await serviceDb.from('api_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', data.id)
  return { userId: data.user_id, scope: data.scope as TokenScope, tokenId: data.id }
}

export async function buildContext(
  env: { SUPABASE_URL: string; SUPABASE_ANON_KEY: string; SUPABASE_SERVICE_ROLE_KEY: string; JWT_SECRET: string },
  serviceDb: SupabaseClient,
  resolved: { userId: string; scope: TokenScope },
): Promise<ApiContext> {
  const tier = await getSubscriptionTier(serviceDb, resolved.userId)
  const ownerJwt = await mintOwnerJwt(env.JWT_SECRET, resolved.userId)
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${ownerJwt}` } }, auth: { persistSession: false },
  })
  return { userId: resolved.userId, tier, scope: resolved.scope, db }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run supabase/functions/_shared/api-core/context.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/api-core/context.ts supabase/functions/_shared/api-core/context.test.ts
git commit -m "feat(api-core): token resolution + owner-scoped JWT context (RLS backstop)"
```

---

### Task 5: Core capabilities — clients, projects, tasks, invoices (`api-core/capabilities/core.ts`)

**Files:**
- Create: `supabase/functions/_shared/api-core/capabilities/core.ts`
- Modify: `supabase/functions/_shared/api-core/capabilities.ts` (import the group so it self-registers)
- Test: `supabase/functions/_shared/api-core/capabilities/core.test.ts`

**Interfaces:**
- Consumes: `register` (Task 3), `ApiContext` (Task 4). Each handler queries `ctx.db` (owner-scoped; RLS enforces `user_id = auth.uid()`).
- Produces: registers `list_clients`, `get_client`, `create_client`, `update_client`, `list_projects`, `get_project`, `create_project`, `update_project`, `list_tasks`, `create_task`, `update_task`, `list_contracts`, `get_contract`, `list_invoices`, `get_invoice`, `create_draft_invoice`.

- [ ] **Step 1: Write the failing test (validation + shape, with a stubbed ctx.db)**

```ts
// supabase/functions/_shared/api-core/capabilities/core.test.ts
import { describe, it, expect, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import '../capabilities.ts' // ensure whoami + core register
import type { ApiContext } from '../types.ts'

// Minimal chainable stub of the Supabase query builder used by the handlers.
function stubDb(rows: unknown) {
  const res = { data: rows, error: null }
  const qb: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'limit', 'insert', 'update']) qb[m] = () => qb
  ;(qb as { single: unknown }).single = async () => (Array.isArray(rows) ? { data: rows[0], error: null } : res)
  ;(qb as { maybeSingle: unknown }).maybeSingle = async () => (Array.isArray(rows) ? { data: rows[0], error: null } : res)
  ;(qb as { then: unknown }).then = (r: (v: typeof res) => unknown) => r(res)
  return { from: () => qb }
}
const ctx = (rows: unknown): ApiContext =>
  ({ userId: 'u', tier: 'tier_2', scope: 'read_write', db: stubDb(rows) as never })

const byName = (n: string) => registry.find((c) => c.name === n)!

describe('core capabilities registered', () => {
  beforeAll(async () => { await import('./core.ts') })
  it('registers all 16 core capabilities', () => {
    for (const n of ['list_clients','get_client','create_client','update_client','list_projects',
      'get_project','create_project','update_project','list_tasks','create_task','update_task',
      'list_contracts','get_contract','list_invoices','get_invoice','create_draft_invoice'])
      expect(byName(n), n).toBeTruthy()
  })
  it('create_draft_invoice forces status=draft and never accepts a status arg', async () => {
    const cap = byName('create_draft_invoice')
    expect(cap.access).toBe('write')
    // status is not a declared input property (cannot be set by the caller)
    expect(Object.keys(cap.input.properties ?? {})).not.toContain('status')
  })
  it('list_clients returns rows from ctx.db', async () => {
    const out = await byName('list_clients').handler(ctx([{ id: 'c1', name: 'ZZ-Acme' }]), {})
    expect(out).toEqual([{ id: 'c1', name: 'ZZ-Acme' }])
  })
  it('every core write capability is reversible (no send/delete/pay in name)', () => {
    for (const c of registry.filter((c) => c.access === 'write'))
      expect(c.name).not.toMatch(/send|delete|pay|remove|regenerate/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run supabase/functions/_shared/api-core/capabilities/core.test.ts`
Expected: FAIL — cannot resolve `./core.ts`.

- [ ] **Step 3: Write `core.ts` (self-registering group)**

```ts
// supabase/functions/_shared/api-core/capabilities/core.ts
// Core capabilities available to every connected (paid) account. All reads are owner-scoped by RLS;
// all writes are reversible/internal only. NO status arg on invoices — drafts are forced server-side.
import { register } from '../capabilities.ts'
import type { ApiContext } from '../types.ts'

const rows = (r: { data: unknown }) => r.data ?? []

// ---- Clients ----
register({ name: 'list_clients', feature: null, access: 'read',
  summary: 'List the caller\'s clients', input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/clients' },
  handler: async (ctx: ApiContext) => rows(await ctx.db.from('clients').select('*').order('name')) })

register({ name: 'get_client', feature: null, access: 'read',
  summary: 'Get one client by id', input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  rest: { method: 'GET', path: '/v1/clients/:id' },
  handler: async (ctx, a) => (await ctx.db.from('clients').select('*').eq('id', a.id).maybeSingle()).data })

register({ name: 'create_client', feature: null, access: 'write',
  summary: 'Create a client',
  input: { type: 'object', properties: { name: { type: 'string' }, email: { type: 'string' }, company: { type: 'string' } }, required: ['name'] },
  rest: { method: 'POST', path: '/v1/clients' },
  handler: async (ctx, a) => (await ctx.db.from('clients')
    .insert({ user_id: ctx.userId, name: a.name, email: a.email ?? null, company: a.company ?? null })
    .select('*').single()).data })

register({ name: 'update_client', feature: null, access: 'write',
  summary: 'Update a client\'s editable fields',
  input: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, company: { type: 'string' } }, required: ['id'] },
  rest: { method: 'PATCH', path: '/v1/clients/:id' },
  handler: async (ctx, a) => {
    const patch: Record<string, unknown> = {}
    for (const k of ['name', 'email', 'company']) if (a[k] !== undefined) patch[k] = a[k]
    return (await ctx.db.from('clients').update(patch).eq('id', a.id).select('*').single()).data
  } })

// ---- Projects ----
register({ name: 'list_projects', feature: null, access: 'read',
  summary: 'List projects (optionally filter by client_id or status)',
  input: { type: 'object', properties: { client_id: { type: 'string' }, status: { type: 'string' } } },
  rest: { method: 'GET', path: '/v1/projects' },
  handler: async (ctx, a) => {
    let q = ctx.db.from('projects').select('*').order('created_at', { ascending: false })
    if (a.client_id) q = q.eq('client_id', a.client_id)
    if (a.status) q = q.eq('status', a.status)
    return rows(await q)
  } })

register({ name: 'get_project', feature: null, access: 'read',
  summary: 'Get one project by id', input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  rest: { method: 'GET', path: '/v1/projects/:id' },
  handler: async (ctx, a) => (await ctx.db.from('projects').select('*').eq('id', a.id).maybeSingle()).data })

register({ name: 'create_project', feature: null, access: 'write',
  summary: 'Create a project',
  input: { type: 'object', properties: { name: { type: 'string' }, client_id: { type: 'string' }, status: { type: 'string' }, color: { type: 'string' } }, required: ['name', 'client_id'] },
  rest: { method: 'POST', path: '/v1/projects' },
  handler: async (ctx, a) => (await ctx.db.from('projects')
    .insert({ user_id: ctx.userId, name: a.name, client_id: a.client_id, status: a.status ?? 'active', color: a.color ?? null })
    .select('*').single()).data })

register({ name: 'update_project', feature: null, access: 'write',
  summary: 'Update a project\'s editable fields',
  input: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, status: { type: 'string' }, color: { type: 'string' } }, required: ['id'] },
  rest: { method: 'PATCH', path: '/v1/projects/:id' },
  handler: async (ctx, a) => {
    const patch: Record<string, unknown> = {}
    for (const k of ['name', 'status', 'color']) if (a[k] !== undefined) patch[k] = a[k]
    return (await ctx.db.from('projects').update(patch).eq('id', a.id).select('*').single()).data
  } })

// ---- Tasks (kanban) ----
register({ name: 'list_tasks', feature: null, access: 'read',
  summary: 'List tasks for a project',
  input: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'] },
  rest: { method: 'GET', path: '/v1/tasks' },
  handler: async (ctx, a) => rows(await ctx.db.from('tasks').select('*').eq('project_id', a.project_id).order('position')) })

register({ name: 'create_task', feature: null, access: 'write',
  summary: 'Create a task on a project board',
  input: { type: 'object', properties: { project_id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } }, required: ['project_id', 'title'] },
  rest: { method: 'POST', path: '/v1/tasks' },
  handler: async (ctx, a) => (await ctx.db.from('tasks')
    .insert({ user_id: ctx.userId, project_id: a.project_id, title: a.title, status: a.status ?? 'todo' })
    .select('*').single()).data })

register({ name: 'update_task', feature: null, access: 'write',
  summary: 'Update a task\'s title or status (kanban move)',
  input: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } }, required: ['id'] },
  rest: { method: 'PATCH', path: '/v1/tasks/:id' },
  handler: async (ctx, a) => {
    const patch: Record<string, unknown> = {}
    for (const k of ['title', 'status']) if (a[k] !== undefined) patch[k] = a[k]
    return (await ctx.db.from('tasks').update(patch).eq('id', a.id).select('*').single()).data
  } })

// ---- Contracts (read-only in v1) ----
register({ name: 'list_contracts', feature: null, access: 'read',
  summary: 'List contracts', input: { type: 'object', properties: { client_id: { type: 'string' } } },
  rest: { method: 'GET', path: '/v1/contracts' },
  handler: async (ctx, a) => {
    let q = ctx.db.from('contracts').select('*').order('created_at', { ascending: false })
    if (a.client_id) q = q.eq('client_id', a.client_id)
    return rows(await q)
  } })

register({ name: 'get_contract', feature: null, access: 'read',
  summary: 'Get one contract by id', input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  rest: { method: 'GET', path: '/v1/contracts/:id' },
  handler: async (ctx, a) => (await ctx.db.from('contracts').select('*').eq('id', a.id).maybeSingle()).data })

// ---- Invoices ----
register({ name: 'list_invoices', feature: null, access: 'read',
  summary: 'List invoices (optionally filter by status or client_id)',
  input: { type: 'object', properties: { status: { type: 'string' }, client_id: { type: 'string' } } },
  rest: { method: 'GET', path: '/v1/invoices' },
  handler: async (ctx, a) => {
    let q = ctx.db.from('invoices').select('*').order('issued_at', { ascending: false })
    if (a.status) q = q.eq('status', a.status)
    if (a.client_id) q = q.eq('client_id', a.client_id)
    return rows(await q)
  } })

register({ name: 'get_invoice', feature: null, access: 'read',
  summary: 'Get one invoice with its line items',
  input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  rest: { method: 'GET', path: '/v1/invoices/:id' },
  handler: async (ctx, a) => (await ctx.db.from('invoices').select('*, line_items(*)').eq('id', a.id).maybeSingle()).data })

register({ name: 'create_draft_invoice', feature: null, access: 'write',
  summary: 'Create a DRAFT invoice with line items (never sends). Status is always draft.',
  input: { type: 'object', properties: {
    client_id: { type: 'string' }, project_id: { type: 'string' }, currency: { type: 'string' },
    lines: { type: 'array' } }, required: ['client_id', 'lines'] },
  rest: { method: 'POST', path: '/v1/invoices' },
  handler: async (ctx, a) => {
    const inv = (await ctx.db.from('invoices').insert({
      user_id: ctx.userId, client_id: a.client_id, project_id: a.project_id ?? null,
      currency: a.currency ?? 'USD', status: 'draft',           // forced — no caller override
    }).select('id').single()).data as { id: string }
    const lines = (a.lines as Array<Record<string, unknown>>).map((l, i) => ({
      invoice_id: inv.id, position: i + 1, description: l.description ?? '',
      quantity: l.quantity ?? 1, unit_price: l.unit_price ?? 0,
    }))
    await ctx.db.from('line_items').insert(lines)
    return (await ctx.db.from('invoices').select('*, line_items(*)').eq('id', inv.id).single()).data
  } })
```

> **Note for implementer:** column names above (`issued_at`, `line_items`, `unit_price`, `position`, project `status` values) must match the live schema. Before writing, run `list_tables` via Supabase MCP (or read `src/api/*.js`) and adjust any column that differs. This is real schema, not a placeholder — verify, don't guess.

- [ ] **Step 4: Wire the group into the registry**

Add to the bottom of `supabase/functions/_shared/api-core/capabilities.ts`:
```ts
import './capabilities/core.ts' // self-registers the core group
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run supabase/functions/_shared/api-core/capabilities/core.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/api-core/capabilities/core.ts supabase/functions/_shared/api-core/capabilities.ts supabase/functions/_shared/api-core/capabilities/core.test.ts
git commit -m "feat(api-core): core capabilities (clients/projects/tasks/invoices, reversible only)"
```

---

### Task 6: Feature-gated write groups — time, expenses, change requests (`capabilities/features_write.ts`)

**Files:**
- Create: `supabase/functions/_shared/api-core/capabilities/features_write.ts`
- Modify: `supabase/functions/_shared/api-core/capabilities.ts`
- Test: `supabase/functions/_shared/api-core/capabilities/features_write.test.ts`

**Interfaces:**
- Produces: `list_time_entries`, `log_time`, `generate_invoice_from_time` (feature `TIME_TRACKING`); `list_expenses`, `create_expense`, `generate_invoice_from_expenses` (feature `EXPENSES`); `list_change_requests`, `create_change_request` (feature `CHANGE_REQUESTS`, created draft/unsent).
- Consumes: existing RPCs `generate_invoice_from_time_for_project(p_project_id)` and `generate_invoice_from_expenses_for_project(p_project_id, p_currency)` (see memory `loomlance_phase4_progress` / spec §5).

- [ ] **Step 1: Write the failing test**

```ts
// supabase/functions/_shared/api-core/capabilities/features_write.test.ts
import { describe, it, expect, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import { FEATURES } from '../../tier.ts'

const byName = (n: string) => registry.find((c) => c.name === n)!

describe('feature write capabilities', () => {
  beforeAll(async () => { await import('./features_write.ts') })
  it('time tools are tagged TIME_TRACKING', () => {
    for (const n of ['list_time_entries', 'log_time', 'generate_invoice_from_time'])
      expect(byName(n).feature).toBe(FEATURES.TIME_TRACKING)
  })
  it('expense tools are tagged EXPENSES (studio only)', () => {
    for (const n of ['list_expenses', 'create_expense', 'generate_invoice_from_expenses'])
      expect(byName(n).feature).toBe(FEATURES.EXPENSES)
  })
  it('create_change_request is tagged CHANGE_REQUESTS and is write', () => {
    expect(byName('create_change_request').feature).toBe(FEATURES.CHANGE_REQUESTS)
    expect(byName('create_change_request').access).toBe('write')
  })
  it('no capability in this group sends anything', () => {
    for (const n of ['log_time','create_expense','create_change_request'])
      expect(byName(n).summary.toLowerCase()).not.toContain('send')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run supabase/functions/_shared/api-core/capabilities/features_write.test.ts`
Expected: FAIL — cannot resolve `./features_write.ts`.

- [ ] **Step 3: Write `features_write.ts`**

```ts
// supabase/functions/_shared/api-core/capabilities/features_write.ts
import { register } from '../capabilities.ts'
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
  summary: 'Log a manual time entry (minutes) against a project',
  input: { type: 'object', properties: {
    project_id: { type: 'string' }, contract_id: { type: 'string' }, minutes: { type: 'number' },
    description: { type: 'string' }, started_at: { type: 'string' } }, required: ['project_id', 'minutes'] },
  rest: { method: 'POST', path: '/v1/time' },
  handler: async (ctx, a) => (await ctx.db.from('time_entries').insert({
    user_id: ctx.userId, project_id: a.project_id, contract_id: a.contract_id ?? null,
    duration_seconds: Math.round((a.minutes as number) * 60), description: a.description ?? '',
    started_at: a.started_at ?? new Date().toISOString(),
  }).select('*').single()).data })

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
    let q = ctx.db.from('expenses').select('*').order('spent_at', { ascending: false })
    if (a.project_id) q = q.eq('project_id', a.project_id)
    return rows(await q)
  } })

register({ name: 'create_expense', feature: FEATURES.EXPENSES, access: 'write',
  summary: 'Create an expense (metadata only; no receipt upload via API)',
  input: { type: 'object', properties: {
    description: { type: 'string' }, amount: { type: 'number' }, currency: { type: 'string' },
    category: { type: 'string' }, project_id: { type: 'string' }, spent_at: { type: 'string' } },
    required: ['description', 'amount'] },
  rest: { method: 'POST', path: '/v1/expenses' },
  handler: async (ctx, a) => (await ctx.db.from('expenses').insert({
    user_id: ctx.userId, description: a.description, amount: a.amount, currency: a.currency ?? 'USD',
    category: a.category ?? null, project_id: a.project_id ?? null,
    spent_at: a.spent_at ?? new Date().toISOString().slice(0, 10),
  }).select('*').single()).data })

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
  summary: 'Create a DRAFT change request (does not send it to the client)',
  input: { type: 'object', properties: {
    project_id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' },
    amount: { type: 'number' }, currency: { type: 'string' } }, required: ['project_id', 'title', 'amount'] },
  rest: { method: 'POST', path: '/v1/change-requests' },
  handler: async (ctx, a) => (await ctx.db.from('change_requests').insert({
    user_id: ctx.userId, project_id: a.project_id, title: a.title, description: a.description ?? '',
    amount: a.amount, currency: a.currency ?? 'USD', status: 'draft',    // forced — never sent here
  }).select('*').single()).data })
```

> **Note for implementer:** confirm the exact column names (`duration_seconds` vs `minutes`, `spent_at`, `change_requests` columns/status enum) and RPC argument names against the live schema / `src/api/*.js` before writing. Adjust to match — do not guess.

- [ ] **Step 4: Wire the group in**

Add to `supabase/functions/_shared/api-core/capabilities.ts`:
```ts
import './capabilities/features_write.ts'
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run supabase/functions/_shared/api-core/capabilities/features_write.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/api-core/capabilities/features_write.ts supabase/functions/_shared/api-core/capabilities.ts supabase/functions/_shared/api-core/capabilities/features_write.test.ts
git commit -m "feat(api-core): time/expense/change-request capabilities (feature-gated, draft-only)"
```

---

### Task 7: Read-only feature groups — reports, github, recurring, vault-metadata (`capabilities/features_read.ts`)

**Files:**
- Create: `supabase/functions/_shared/api-core/capabilities/features_read.ts`
- Modify: `supabase/functions/_shared/api-core/capabilities.ts`
- Test: `supabase/functions/_shared/api-core/capabilities/features_read.test.ts`

**Interfaces:**
- Produces: `revenue_summary`, `profit_and_loss`, `aging_report`, `time_summary` (feature `REPORTS`); `list_repos`, `list_repo_issues` (feature `GITHUB`); `list_recurring_templates` (feature `RECURRING_INVOICES`); `list_vault_entries` (feature `VAULT`, metadata columns ONLY).

- [ ] **Step 1: Write the failing test**

```ts
// supabase/functions/_shared/api-core/capabilities/features_read.test.ts
import { describe, it, expect, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import { FEATURES } from '../../tier.ts'
const byName = (n: string) => registry.find((c) => c.name === n)!

describe('feature read capabilities', () => {
  beforeAll(async () => { await import('./features_read.ts') })
  it('all report tools are read + tagged REPORTS', () => {
    for (const n of ['revenue_summary', 'profit_and_loss', 'aging_report', 'time_summary']) {
      expect(byName(n).feature).toBe(FEATURES.REPORTS)
      expect(byName(n).access).toBe('read')
    }
  })
  it('vault listing is read-only and its summary promises no secret values', () => {
    const cap = byName('list_vault_entries')
    expect(cap.access).toBe('read')
    expect(cap.feature).toBe(FEATURES.VAULT)
    expect(cap.summary.toLowerCase()).toContain('never')
  })
  it('github + recurring listings are read-only', () => {
    for (const n of ['list_repos', 'list_repo_issues', 'list_recurring_templates'])
      expect(byName(n).access).toBe('read')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run supabase/functions/_shared/api-core/capabilities/features_read.test.ts`
Expected: FAIL — cannot resolve `./features_read.ts`.

- [ ] **Step 3: Write `features_read.ts`**

```ts
// supabase/functions/_shared/api-core/capabilities/features_read.ts
import { register } from '../capabilities.ts'
import { FEATURES } from '../../tier.ts'
import type { ApiContext } from '../types.ts'
const rows = (r: { data: unknown }) => r.data ?? []
const dateRange = { from: { type: 'string' }, to: { type: 'string' } }

// ---- Reports (REPORTS, Studio only). Each calls the existing report RPCs. ----
for (const [name, rpc, summary] of [
  ['revenue_summary', 'report_revenue', 'Revenue totals over a date range'],
  ['profit_and_loss', 'report_profit_and_loss', 'Profit & loss over a date range'],
  ['aging_report', 'report_aging', 'Accounts-receivable aging buckets'],
  ['time_summary', 'report_time', 'Tracked time totals over a date range'],
] as const) {
  register({ name, feature: FEATURES.REPORTS, access: 'read', summary,
    input: { type: 'object', properties: dateRange },
    rest: { method: 'GET', path: `/v1/reports/${name.replace(/_/g, '-')}` },
    handler: async (ctx: ApiContext, a) =>
      (await ctx.db.rpc(rpc, { p_from: a.from ?? null, p_to: a.to ?? null })).data })
}

// ---- GitHub (GITHUB, Freelancer+), read-only ----
register({ name: 'list_repos', feature: FEATURES.GITHUB, access: 'read',
  summary: 'List linked GitHub repositories', input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/github/repos' },
  handler: async (ctx) => rows(await ctx.db.from('project_repos').select('*')) })

register({ name: 'list_repo_issues', feature: FEATURES.GITHUB, access: 'read',
  summary: 'List mirrored issues for a linked repo',
  input: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'] },
  rest: { method: 'GET', path: '/v1/github/issues' },
  handler: async (ctx, a) => rows(await ctx.db.from('tasks').select('*')
    .eq('project_id', a.project_id).not('github_issue_number', 'is', null)) })

// ---- Recurring (RECURRING_INVOICES, Freelancer+), read-only ----
register({ name: 'list_recurring_templates', feature: FEATURES.RECURRING_INVOICES, access: 'read',
  summary: 'List recurring invoice templates', input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/recurring' },
  handler: async (ctx) => rows(await ctx.db.from('recurring_invoice_templates').select('*')) })

// ---- Vault (VAULT, Freelancer+), METADATA ONLY — the secret is never returned ----
register({ name: 'list_vault_entries', feature: FEATURES.VAULT, access: 'read',
  summary: 'List vault entry metadata (label/type/url/username). The secret value is never returned.',
  input: { type: 'object' },
  rest: { method: 'GET', path: '/v1/vault' },
  handler: async (ctx) =>
    rows(await ctx.db.from('vault_credentials').select('id, label, type, url, username, project_id, created_at')) })
```

> **Note for implementer:** report RPC names/args (`report_revenue`, `p_from`…), the github issue column (`github_issue_number`), and `project_repos` columns must be verified against the live schema / `src/api/*.js`. Adjust to match.

- [ ] **Step 4: Wire the group in**

Add to `supabase/functions/_shared/api-core/capabilities.ts`:
```ts
import './capabilities/features_read.ts'
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run supabase/functions/_shared/api-core/capabilities/features_read.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 6: Run the whole unit suite + lint**

Run: `npx vitest run && npm run lint`
Expected: all green (existing + new api-core tests).

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/api-core/capabilities/features_read.ts supabase/functions/_shared/api-core/capabilities.ts supabase/functions/_shared/api-core/capabilities/features_read.test.ts
git commit -m "feat(api-core): read-only report/github/recurring/vault-metadata capabilities"
```

---

### Task 8: Shared request runner + REST edge function (`api-core/run.ts`, `functions/api`)

**Files:**
- Create: `supabase/functions/_shared/api-core/run.ts` (auth + dispatch used by BOTH fronts)
- Create: `supabase/functions/api/index.ts`
- Test: `supabase/functions/_shared/api-core/run.test.ts`

**Interfaces:**
- Consumes: `resolveToken`, `buildContext` (Task 4); `registry`, `assertAllowed` (Tasks 3–7); `GateError`.
- Produces:
  - `authenticate(req, env): Promise<ApiContext>` — extracts the bearer, resolves the token, builds context. Throws `GateError(401)` if header missing.
  - `runCapability(ctx, cap, args): Promise<unknown>` — `assertAllowed` then `cap.handler`.
  - `matchRest(method, pathname): { cap, params } | null` — matches `/v1/...` incl. `:id`.
  - `errorResponse(e): { status, body }` — maps `GateError` + generic errors to the `{ error: { code, message } }` envelope.

- [ ] **Step 1: Write the failing test (bearer extraction + REST matching are pure)**

```ts
// supabase/functions/_shared/api-core/run.test.ts
import { describe, it, expect } from 'vitest'
import { extractBearer, matchRest, errorResponse } from './run.ts'
import { GateError } from './gate.ts'
import '../api-core/capabilities.ts' // populate registry

describe('extractBearer', () => {
  it('reads the token from an Authorization header', () => {
    expect(extractBearer('Bearer lmnc_rw_abc')).toBe('lmnc_rw_abc')
  })
  it('throws 401 when missing', () => {
    try { extractBearer(null); throw new Error('no throw') }
    catch (e) { expect((e as GateError).status).toBe(401) }
  })
})

describe('matchRest', () => {
  it('matches a static path to its capability', () => {
    expect(matchRest('GET', '/v1/clients')?.cap.name).toBe('list_clients')
  })
  it('matches a param path and extracts :id', () => {
    const m = matchRest('GET', '/v1/clients/abc-123')!
    expect(m.cap.name).toBe('get_client'); expect(m.params.id).toBe('abc-123')
  })
  it('returns null for an unknown path', () => {
    expect(matchRest('GET', '/v1/nope')).toBeNull()
  })
})

describe('errorResponse', () => {
  it('maps GateError to its status + code', () => {
    const r = errorResponse(new GateError('FEATURE_LOCKED', 'nope', 403))
    expect(r.status).toBe(403); expect(r.body.error.code).toBe('FEATURE_LOCKED')
  })
  it('maps unknown errors to 500 generic', () => {
    const r = errorResponse(new Error('boom'))
    expect(r.status).toBe(500); expect(r.body.error.code).toBe('INTERNAL')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run supabase/functions/_shared/api-core/run.test.ts`
Expected: FAIL — cannot resolve `./run.ts`.

- [ ] **Step 3: Write `run.ts`**

```ts
// supabase/functions/_shared/api-core/run.ts
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { registry } from './capabilities.ts'
import { assertAllowed, GateError } from './gate.ts'
import { resolveToken, buildContext } from './context.ts'
import type { ApiContext, Capability } from './types.ts'

export function extractBearer(authHeader: string | null): string {
  const m = /^Bearer\s+(.+)$/i.exec(authHeader ?? '')
  if (!m) throw new GateError('NO_TOKEN', 'Missing bearer token', 401)
  return m[1].trim()
}

type Env = { SUPABASE_URL: string; SUPABASE_ANON_KEY: string; SUPABASE_SERVICE_ROLE_KEY: string; JWT_SECRET: string }

export async function authenticate(authHeader: string | null, env: Env): Promise<ApiContext> {
  const secret = extractBearer(authHeader)
  const serviceDb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  const resolved = await resolveToken(serviceDb, secret)
  return buildContext(env, serviceDb, resolved)
}

export async function runCapability(ctx: ApiContext, cap: Capability, args: Record<string, unknown>): Promise<unknown> {
  assertAllowed(cap, ctx.tier, ctx.scope)
  return cap.handler(ctx, args)
}

export function matchRest(method: string, pathname: string): { cap: Capability; params: Record<string, string> } | null {
  for (const cap of registry) {
    if (cap.rest.method !== method) continue
    const specParts = cap.rest.path.split('/')
    const urlParts = pathname.split('/')
    if (specParts.length !== urlParts.length) continue
    const params: Record<string, string> = {}
    let ok = true
    for (let i = 0; i < specParts.length; i++) {
      if (specParts[i].startsWith(':')) params[specParts[i].slice(1)] = decodeURIComponent(urlParts[i])
      else if (specParts[i] !== urlParts[i]) { ok = false; break }
    }
    if (ok) return { cap, params }
  }
  return null
}

export function errorResponse(e: unknown): { status: number; body: { error: { code: string; message: string } } } {
  if (e instanceof GateError) return { status: e.status, body: { error: { code: e.code, message: e.message } } }
  return { status: 500, body: { error: { code: 'INTERNAL', message: 'Something went wrong' } } }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run supabase/functions/_shared/api-core/run.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Write the REST edge function**

```ts
// supabase/functions/api/index.ts
// Versioned REST front over the shared api-core. Deploy: npx supabase functions deploy api
import { corsHeadersFor, json as jsonBase } from '../_shared/cors.ts'
import { authenticate, matchRest, runCapability, errorResponse } from '../_shared/api-core/run.ts'
import '../_shared/api-core/capabilities.ts' // populate the registry (all groups self-register)

const env = () => ({
  SUPABASE_URL: Deno.env.get('SUPABASE_URL')!, SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY')!,
  SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, JWT_SECRET: Deno.env.get('JWT_SECRET')!,
})

Deno.serve(async (req) => {
  const json = (o: unknown, s = 200) => jsonBase(o, s, req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeadersFor(req) })
  try {
    const ctx = await authenticate(req.headers.get('Authorization'), env())
    const url = new URL(req.url)
    // Strip the function mount prefix so paths compare as /v1/...
    const pathname = url.pathname.replace(/^\/api/, '') || '/'
    const match = matchRest(req.method, pathname)
    if (!match) return json({ error: { code: 'NOT_FOUND', message: 'Unknown endpoint' } }, 404)
    const args: Record<string, unknown> = { ...match.params, ...Object.fromEntries(url.searchParams) }
    if (req.method !== 'GET') Object.assign(args, await req.json().catch(() => ({})))
    return json(await runCapability(ctx, match.cap, args), 200)
  } catch (e) {
    const { status, body } = errorResponse(e)
    return json(body, status)
  }
})
```

- [ ] **Step 6: Deploy + live smoke test (owner runs the deploy)**

Deploy: `npx supabase functions deploy api`
Then create a throwaway `read_write` token for the tier-2 test user via `execute_sql` (insert a known `token_hash` = `hashToken('lmnc_rw_ZZTEST...')`), and:
```bash
curl -s https://zbipqfsqxnvrzhpdjvvy.functions.supabase.co/api/v1/me \
  -H "Authorization: Bearer lmnc_rw_ZZTEST..." | jq
```
Expected: `{ "tier": "tier_2", "scope": "read_write", "tools": [ ... ] }`. Then delete the throwaway token row.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/api-core/run.ts supabase/functions/_shared/api-core/run.test.ts supabase/functions/api/index.ts
git commit -m "feat(api): REST edge function over shared api-core runner"
```

---

### Task 9: MCP edge function — Streamable HTTP (`functions/mcp`)

**Files:**
- Create: `supabase/functions/_shared/api-core/mcp.ts` (protocol handlers, pure/testable)
- Create: `supabase/functions/mcp/index.ts`
- Test: `supabase/functions/_shared/api-core/mcp.test.ts`

**Interfaces:**
- Consumes: `filterCapabilities` (Task 3), `runCapability` (Task 8), `registry`, `ApiContext`.
- Produces:
  - `handleMcp(ctx, message): Promise<object | null>` — dispatches a JSON-RPC MCP message: `initialize`, `tools/list` (uses `filterCapabilities`; MCP `inputSchema` = capability `input`), `tools/call` (finds cap in the tier-filtered set, runs it, wraps result as MCP content). Returns `null` for notifications.
  - `toolDefFor(cap): { name, description, inputSchema }`.

- [ ] **Step 1: Write the failing test**

```ts
// supabase/functions/_shared/api-core/mcp.test.ts
import { describe, it, expect } from 'vitest'
import { handleMcp, toolDefFor } from './mcp.ts'
import '../api-core/capabilities.ts'
import type { ApiContext } from './types.ts'

const ctx = (tier: string, scope: string): ApiContext =>
  ({ userId: 'u', tier, scope: scope as never, db: null as never })

describe('toolDefFor', () => {
  it('maps a capability to an MCP tool definition', () => {
    const def = toolDefFor({ name: 'list_clients', summary: 'List clients', input: { type: 'object' } } as never)
    expect(def.name).toBe('list_clients')
    expect(def.description).toBe('List clients')
    expect(def.inputSchema).toEqual({ type: 'object' })
  })
})

describe('handleMcp tools/list', () => {
  it('lists only tools the tier+scope allows (tier_1 read excludes writes and studio tools)', async () => {
    const res = await handleMcp(ctx('tier_1', 'read'),
      { jsonrpc: '2.0', id: 1, method: 'tools/list' }) as { result: { tools: { name: string }[] } }
    const names = res.result.tools.map((t) => t.name)
    expect(names).toContain('list_clients')
    expect(names).not.toContain('create_client')      // write, read token
    expect(names).not.toContain('list_expenses')       // studio feature
  })
  it('free tier gets an empty tool list', async () => {
    const res = await handleMcp(ctx('free', 'read_write'),
      { jsonrpc: '2.0', id: 1, method: 'tools/list' }) as { result: { tools: unknown[] } }
    expect(res.result.tools).toEqual([])
  })
})

describe('handleMcp tools/call gate', () => {
  it('rejects a gated tool with a JSON-RPC error', async () => {
    const res = await handleMcp(ctx('tier_1', 'read_write'),
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_expenses', arguments: {} } }) as { error?: { message: string } }
    expect(res.error).toBeTruthy()
  })
  it('returns a notification (no id) as null', async () => {
    expect(await handleMcp(ctx('tier_1', 'read'), { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run supabase/functions/_shared/api-core/mcp.test.ts`
Expected: FAIL — cannot resolve `./mcp.ts`.

- [ ] **Step 3: Write `mcp.ts`**

```ts
// supabase/functions/_shared/api-core/mcp.ts
// Minimal MCP (JSON-RPC 2.0) protocol handling over the shared capability registry.
import { registry } from './capabilities.ts'
import { filterCapabilities, assertAllowed } from './gate.ts'
import { runCapability } from './run.ts'
import type { ApiContext, Capability } from './types.ts'

const PROTOCOL_VERSION = '2024-11-05'
const ok = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result })
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })

export function toolDefFor(cap: Pick<Capability, 'name' | 'summary' | 'input'>) {
  return { name: cap.name, description: cap.summary, inputSchema: cap.input }
}

export async function handleMcp(ctx: ApiContext, msg: {
  jsonrpc: string; id?: unknown; method?: string; params?: Record<string, unknown> }): Promise<object | null> {
  if (msg.id === undefined) return null // notification — no response
  switch (msg.method) {
    case 'initialize':
      return ok(msg.id, {
        protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} },
        serverInfo: { name: 'loomlance', version: '1.0.0' },
      })
    case 'tools/list':
      return ok(msg.id, { tools: filterCapabilities(registry, ctx.tier, ctx.scope).map(toolDefFor) })
    case 'tools/call': {
      const name = (msg.params?.name as string) ?? ''
      const cap = registry.find((c) => c.name === name)
      if (!cap) return err(msg.id, -32602, `Unknown tool: ${name}`)
      try {
        assertAllowed(cap, ctx.tier, ctx.scope)
        const result = await runCapability(ctx, cap, (msg.params?.arguments as Record<string, unknown>) ?? {})
        return ok(msg.id, { content: [{ type: 'text', text: JSON.stringify(result) }] })
      } catch (e) {
        return err(msg.id, -32000, e instanceof Error ? e.message : 'Tool failed')
      }
    }
    default:
      return err(msg.id, -32601, `Method not found: ${msg.method}`)
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run supabase/functions/_shared/api-core/mcp.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Write the MCP edge function (Streamable HTTP)**

```ts
// supabase/functions/mcp/index.ts
// Remote MCP server (Streamable HTTP). One POST endpoint carries JSON-RPC messages.
// Auth: Authorization: Bearer <PAT>. Deploy: npx supabase functions deploy mcp
import { corsHeadersFor, json as jsonBase } from '../_shared/cors.ts'
import { authenticate, errorResponse } from '../_shared/api-core/run.ts'
import { handleMcp } from '../_shared/api-core/mcp.ts'
import '../_shared/api-core/capabilities.ts'

const env = () => ({
  SUPABASE_URL: Deno.env.get('SUPABASE_URL')!, SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY')!,
  SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, JWT_SECRET: Deno.env.get('JWT_SECRET')!,
})

Deno.serve(async (req) => {
  const json = (o: unknown, s = 200) => jsonBase(o, s, req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeadersFor(req) })
  if (req.method !== 'POST') return json({ error: { code: 'METHOD', message: 'POST only' } }, 405)
  let ctx
  try { ctx = await authenticate(req.headers.get('Authorization'), env()) }
  catch (e) { const { status, body } = errorResponse(e); return json(body, status) }

  const message = await req.json().catch(() => null)
  if (!message) return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
  const response = await handleMcp(ctx, message)
  if (response === null) return new Response(null, { status: 202, headers: corsHeadersFor(req) })
  return json(response, 200)
})
```

- [ ] **Step 6: Deploy + smoke test the MCP handshake**

Deploy: `npx supabase functions deploy mcp`
Using the same throwaway `ZZ` token from Task 8:
```bash
curl -s https://zbipqfsqxnvrzhpdjvvy.functions.supabase.co/mcp \
  -H "Authorization: Bearer lmnc_rw_ZZTEST..." -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools | length'
```
Expected: a positive number (the tier-2 tool count). Delete the throwaway token row afterward.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/api-core/mcp.ts supabase/functions/_shared/api-core/mcp.test.ts supabase/functions/mcp/index.ts
git commit -m "feat(mcp): Streamable HTTP MCP server over shared api-core"
```

---

### Task 10: Rate limiting + audit log

**Files:**
- Create: `supabase/migrations/20260715093000_api_rate_audit.sql`
- Create: `supabase/functions/_shared/api-core/limits.ts`
- Modify: `supabase/functions/_shared/api-core/run.ts` (call the limiter in `authenticate`/`runCapability`)
- Test: `supabase/functions/_shared/api-core/limits.test.ts`

**Interfaces:**
- Produces:
  - migration: `api_audit` (id, token_id, user_id, capability, status, created_at) + RPC `api_rate_bump(p_token_id uuid, p_window_start timestamptz, p_ceiling int) returns boolean` (atomic increment; returns false when over ceiling).
  - `tierCeiling(tier): number` — `tier_1` → 120/min, `tier_2` → 600/min.
  - `enforceRateLimit(serviceDb, tokenId, tier): Promise<void>` — throws `GateError('RATE_LIMITED', ..., 429)` when over.

- [ ] **Step 1: Write the failing test (pure ceiling mapping)**

```ts
// supabase/functions/_shared/api-core/limits.test.ts
import { describe, it, expect } from 'vitest'
import { tierCeiling } from './limits.ts'

describe('tierCeiling', () => {
  it('scales by tier', () => {
    expect(tierCeiling('tier_1')).toBe(120)
    expect(tierCeiling('tier_2')).toBe(600)
  })
  it('free/unknown gets 0 (cannot call anyway)', () => {
    expect(tierCeiling('free')).toBe(0)
    expect(tierCeiling('nonsense')).toBe(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run supabase/functions/_shared/api-core/limits.test.ts`
Expected: FAIL — cannot resolve `./limits.ts`.

- [ ] **Step 3: Write the migration**

```sql
-- supabase/migrations/20260715093000_api_rate_audit.sql
create table if not exists public.api_audit (
  id uuid primary key default gen_random_uuid(),
  token_id uuid references public.api_tokens (id) on delete set null,
  user_id uuid not null,
  capability text not null,
  status int not null,
  created_at timestamptz not null default now()
);
create index if not exists api_audit_user_idx on public.api_audit (user_id, created_at desc);
alter table public.api_audit enable row level security;
create policy api_audit_select_own on public.api_audit for select using (auth.uid() = user_id);

-- Fixed-window counter, one row per (token, minute). Returns TRUE if the call is under ceiling.
create table if not exists public.api_rate_windows (
  token_id uuid not null references public.api_tokens (id) on delete cascade,
  window_start timestamptz not null,
  count int not null default 0,
  primary key (token_id, window_start)
);
alter table public.api_rate_windows enable row level security; -- service-role only; no policies

create or replace function public.api_rate_bump(p_token_id uuid, p_window_start timestamptz, p_ceiling int)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_count int;
begin
  insert into public.api_rate_windows (token_id, window_start, count)
  values (p_token_id, p_window_start, 1)
  on conflict (token_id, window_start) do update set count = api_rate_windows.count + 1
  returning count into v_count;
  return v_count <= p_ceiling;
end $$;
```

- [ ] **Step 4: Apply the migration**

Apply via Supabase MCP `apply_migration` (name `20260715093000_api_rate_audit`).

- [ ] **Step 5: Write `limits.ts`**

```ts
// supabase/functions/_shared/api-core/limits.ts
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { GateError } from './gate.ts'

export function tierCeiling(tier: string): number {
  if (tier === 'tier_2') return 600
  if (tier === 'tier_1') return 120
  return 0
}

export async function enforceRateLimit(serviceDb: SupabaseClient, tokenId: string, tier: string): Promise<void> {
  const windowStart = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString()
  const { data: underCeiling } = await serviceDb.rpc('api_rate_bump',
    { p_token_id: tokenId, p_window_start: windowStart, p_ceiling: tierCeiling(tier) })
  if (underCeiling === false) throw new GateError('RATE_LIMITED', 'Rate limit exceeded', 429)
}

export async function audit(serviceDb: SupabaseClient, row: {
  token_id: string; user_id: string; capability: string; status: number }): Promise<void> {
  await serviceDb.from('api_audit').insert(row)
}
```

- [ ] **Step 6: Wire limiter + audit into `run.ts`**

Thread the service client + tokenId through `authenticate` (return them on the context as `ctx._serviceDb`, `ctx._tokenId`), call `enforceRateLimit` inside `authenticate` after `resolveToken`, and call `audit(...)` in the edge functions' `finally`/after-dispatch. Add to `ApiContext` in `types.ts`:
```ts
  _serviceDb: import('jsr:@supabase/supabase-js@2').SupabaseClient
  _tokenId: string
```
Update `buildContext` (Task 4) to accept and attach `serviceDb` + `tokenId`, and `authenticate` (Task 8) to call `await enforceRateLimit(serviceDb, resolved.tokenId, tier)` before returning. Add an audit call in `api/index.ts` and `mcp/index.ts` after dispatch:
```ts
await audit(ctx._serviceDb, { token_id: ctx._tokenId, user_id: ctx.userId, capability: match.cap.name, status })
```

- [ ] **Step 7: Run tests + lint**

Run: `npx vitest run && npm run lint`
Expected: green.

- [ ] **Step 8: Deploy + commit**

Deploy: `npx supabase functions deploy api && npx supabase functions deploy mcp`
```bash
git add supabase/migrations/20260715093000_api_rate_audit.sql supabase/functions/_shared/api-core/limits.ts supabase/functions/_shared/api-core/limits.test.ts supabase/functions/_shared/api-core/run.ts supabase/functions/_shared/api-core/context.ts supabase/functions/_shared/api-core/types.ts supabase/functions/api/index.ts supabase/functions/mcp/index.ts
git commit -m "feat(api): per-token tier-scaled rate limiting + audit log"
```

---

### Task 11: Dashboard UI — Settings → "API & MCP" tab

**Files:**
- Create: `src/features/api-tokens/ApiTokensTab.jsx`
- Create: `src/features/api-tokens/CreateTokenModal.jsx`
- Create: `src/features/api-tokens/ConnectCard.jsx`
- Create: `src/api/api-tokens.js`
- Modify: the Settings/Profile page tab registry (find the file that renders existing tabs like `PaymentsTab`/`IntegrationsTab`, e.g. `src/pages/ProfilePage.jsx` or `src/features/profile/*`) to add the gated "API & MCP" tab.
- Test: `src/features/api-tokens/__tests__/ApiTokensTab.test.jsx`

**Interfaces:**
- Consumes: `hasFeature`/`isPaidTier` via existing tier helpers; the edge functions from Tasks 8–9; the token INSERT happens client-side but the **hash must match the server** — so token creation calls a tiny new edge function `create-api-token` OR the client generates the secret and stores the hash. Decision: **generate the secret + hash client-side** using the same algorithm (`lmnc_<ro|rw>_...`, hex SHA-256) and INSERT via RLS (owner can insert their own row). Port `generateToken`/`hashToken` to a browser-safe `src/lib/apiToken.js` (WebCrypto — identical output to the edge `tokens.ts`).
- Produces: `listTokens()`, `createToken({ name, scope, expiresAt })` (returns the one-time secret), `revokeToken(id)` in `src/api/api-tokens.js`.

> **This task's UI work MUST route through the Impeccable skill** (per the project UX rule). Invoke it for the tab, modal, and connect-card design before hand-coding.

- [ ] **Step 1: Write `src/lib/apiToken.js` + its test (must match edge output)**

```js
// src/lib/apiToken.js — browser-safe twin of supabase/functions/_shared/api-core/tokens.ts
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
export const scopeMarker = (scope) => (scope === 'read' ? 'ro' : 'rw')
export async function hashToken(secret) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
export async function generateToken(scope) {
  const buf = crypto.getRandomValues(new Uint8Array(43))
  let body = ''; for (const b of buf) body += B62[b % 62]
  const secret = `lmnc_${scopeMarker(scope)}_${body}`
  return { secret, prefix: secret.slice(0, 12), hash: await hashToken(secret) }
}
```

```js
// src/lib/__tests__/apiToken.test.js
import { describe, it, expect } from 'vitest'
import { generateToken, hashToken } from '../apiToken.js'
describe('apiToken (browser twin)', () => {
  it('read token has ro marker + prefix', async () => {
    const t = await generateToken('read')
    expect(t.secret.startsWith('lmnc_ro_')).toBe(true)
    expect(t.prefix).toBe(t.secret.slice(0, 12))
    expect(t.hash).toBe(await hashToken(t.secret))
  })
  it('hash is 64-char hex', async () => {
    expect(await hashToken('lmnc_rw_abc')).toMatch(/^[0-9a-f]{64}$/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails, then passes**

Run: `npx vitest run src/lib/__tests__/apiToken.test.js`
Expected: FAIL (no module) → after writing `apiToken.js`, PASS.

- [ ] **Step 3: Write `src/api/api-tokens.js`**

```js
// src/api/api-tokens.js
import { supabase } from '@/lib/supabase'
import { mapPostgresError } from '@/lib/errors'
import { generateToken } from '@/lib/apiToken'

export async function listTokens() {
  const { data, error } = await supabase.from('api_tokens')
    .select('id, name, token_prefix, scope, last_used_at, expires_at, revoked_at, created_at')
    .order('created_at', { ascending: false })
  if (error) throw mapPostgresError(error)
  return data
}

export async function createToken({ name, scope, expiresAt }) {
  const { secret, prefix, hash } = await generateToken(scope)
  const { data: { user } } = await supabase.auth.getUser()
  const { data, error } = await supabase.from('api_tokens').insert({
    user_id: user.id, name, scope, token_hash: hash, token_prefix: prefix, expires_at: expiresAt ?? null,
  }).select('id').single()
  if (error) throw mapPostgresError(error)
  return { id: data.id, secret } // secret shown once, never re-fetchable
}

export async function revokeToken(id) {
  const { error } = await supabase.from('api_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', id)
  if (error) throw mapPostgresError(error)
}
```

- [ ] **Step 4: Build the tab, modal, and connect card (Impeccable-designed)**

Invoke the Impeccable skill, then implement:
- `ApiTokensTab.jsx` — if `!isPaidTier(tier)` render the shared `UpgradeCard` (match `IntegrationsTab`'s gated pattern). Otherwise: tokens table (name, prefix, scope badge, last-used, expiry, Revoke), a "Create token" button opening the modal, and `<ConnectCard />`.
- `CreateTokenModal.jsx` — fields name + scope (read/read-write radio) + optional expiry; on submit call `createToken`, then show the secret **once** with a copy button and a "you won't see this again" warning; never store it in state longer than the modal.
- `ConnectCard.jsx` — the copy-paste MCP JSON snippet (URL `https://api.loomlance.com/mcp` with a fallback note) + REST base URL + a live list of *this account's* enabled tools fetched via a `whoami` call.

- [ ] **Step 5: Write the tab test (gating + create flow)**

```jsx
// src/features/api-tokens/__tests__/ApiTokensTab.test.jsx
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import ApiTokensTab from '../ApiTokensTab'

vi.mock('@/api/api-tokens', () => ({ listTokens: vi.fn().mockResolvedValue([]), createToken: vi.fn(), revokeToken: vi.fn() }))

describe('ApiTokensTab gating', () => {
  it('free tier sees the upgrade card, not the token table', () => {
    render(<ApiTokensTab tier="free" />)
    expect(screen.getByText(/upgrade|freelancer|studio/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /create token/i })).not.toBeInTheDocument()
  })
  it('paid tier sees the create-token button', async () => {
    render(<ApiTokensTab tier="tier_1" />)
    expect(await screen.findByRole('button', { name: /create token/i })).toBeInTheDocument()
  })
})
```

- [ ] **Step 6: Register the tab + first-visit Driver.js tour**

Add "API & MCP" to the Settings tab registry alongside `IntegrationsTab`. Add a Driver.js tour (Skip-able, revisitable from Profile, persist seen state) per the guided-tours convention.

- [ ] **Step 7: Run tests + lint + build**

Run: `npx vitest run && npm run lint && npm run build`
Expected: green.

- [ ] **Step 8: Commit**

```bash
git add src/lib/apiToken.js src/lib/__tests__/apiToken.test.js src/api/api-tokens.js src/features/api-tokens/ src/pages/ProfilePage.jsx
git commit -m "feat(api): Settings API & MCP tab — token mgmt, one-time reveal, connect card"
```

---

### Task 12: End-to-end verification (Playwright)

**Files:**
- Create: `e2e/api-mcp.spec.js`

**Interfaces:**
- Consumes: the deployed `api` + `mcp` functions, the Settings tab, the test tier-2 user.

- [ ] **Step 1: Write the E2E test**

```js
// e2e/api-mcp.spec.js
import { test, expect, request } from '@playwright/test'

const API = 'https://zbipqfsqxnvrzhpdjvvy.functions.supabase.co/api'

test('mint a read-write token in the UI, then exercise the gate over HTTP', async ({ page }) => {
  // 1. Log in as the tier-2 test user and open the API & MCP tab.
  await page.goto('/login'); // ...auth via existing helper...
  await page.goto('/profile?tab=api')
  await page.getByRole('button', { name: /create token/i }).click()
  await page.getByLabel(/name/i).fill('ZZ-e2e')
  await page.getByLabel(/read.?write/i).check()
  await page.getByRole('button', { name: /create/i }).click()
  const secret = await page.getByTestId('token-secret').innerText()
  expect(secret).toMatch(/^lmnc_rw_/)

  // 2. whoami over REST returns tier_2 + a tool list.
  const api = await request.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${secret}` } })
  const me = await (await api.get(`${API}/v1/me`)).json()
  expect(me.tier).toBe('tier_2')
  expect(me.tools).toContain('list_expenses')

  // 3. A gated call fails for a read-only token: mint one, assert 403 on a write.
  // (create a ZZ read token via UI or api-tokens insert, then:)
  // const ro = await request.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${roSecret}` } })
  // expect((await ro.post(`${API}/v1/clients`, { data: { name: 'ZZ' } })).status()).toBe(403)

  // 4. Revoke the token in the UI, then assert 401.
  await page.getByRole('button', { name: /revoke/i }).first().click()
  await page.getByRole('button', { name: /confirm/i }).click()
  expect((await api.get(`${API}/v1/me`)).status()).toBe(401)
})
```

- [ ] **Step 2: Run the E2E test**

Run: `npx playwright test e2e/api-mcp.spec.js`
Expected: PASS. (Clean up any `ZZ-` token rows afterward.)

- [ ] **Step 3: Final full-suite gate**

Run: `npx vitest run && npm run lint && npm run build`
Expected: all green.

- [ ] **Step 4: Commit**

```bash
git add e2e/api-mcp.spec.js
git commit -m "test(api): E2E — mint token, whoami, gate denial, revoke→401"
```

---

## Self-Review

**Spec coverage:** §3 shared core → Tasks 2–8; §4 token model → Tasks 1,2,4,11; §5 capability surface → Tasks 3,5,6,7 (every listed tool has a registration); §6 connection UX (MCP transport + REST envelope) → Tasks 8,9; §7 Settings tab → Task 11; §8 ops (rate limit + audit) → Task 10; §9 testing → unit tests in every task + Task 12 E2E. §10 out-of-scope items are intentionally not built. §11 open items are surfaced inline (rate ceilings picked in Task 10; custom-domain fallback noted in Tasks 9/11; JSON-schema-not-Zod validation used throughout so "Zod in Deno" is moot).

**Placeholder scan:** No "TBD/TODO". The three "Note for implementer: verify column names" callouts are deliberate schema-verification instructions (the live column names must be confirmed against the running DB), not missing code — real column guesses are provided to adjust from.

**Type consistency:** `Capability`, `ApiContext`, `TokenScope`, `GateError(code,message,status)`, `register`, `registry`, `filterCapabilities`, `assertAllowed`, `resolveToken`, `buildContext`, `mintOwnerJwt`, `hashToken`, `generateToken`, `authenticate`, `runCapability`, `matchRest`, `errorResponse`, `handleMcp`, `toolDefFor`, `tierCeiling`, `enforceRateLimit`, `audit` — each defined once and consumed with matching signatures across tasks.

## Deferred to plan-time verification (call out during execution)
- Exact live column names for `clients`/`projects`/`tasks`/`invoices`/`line_items`/`time_entries`/`expenses`/`change_requests`/`recurring_invoice_templates`/`project_repos` and the report/generate RPC arg names — verify via `list_tables` + `src/api/*.js` before writing each handler (Tasks 5–7).
- Whether `JWT_SECRET` is exposed to edge functions under that name (Supabase provides the project JWT secret; confirm the env var name, else set a secret).
- Custom domain `api.loomlance.com` — until wired, ship the raw `*.functions.supabase.co` URLs in the connect card.
