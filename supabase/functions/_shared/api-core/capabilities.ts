// supabase/functions/_shared/api-core/capabilities.ts
import { filterCapabilities } from './gate.ts'
import type { ApiContext } from './types.ts'
import { registry, register } from './registry.ts'

// registry/register live in ./registry.ts (a leaf module) so capability groups below can import
// `register` without creating an import cycle with this file. Re-exported here so this stays the
// single public entry point (`import { registry, register } from './capabilities.ts'`).
export { registry, register }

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

import './capabilities/core.ts' // self-registers the core group
import './capabilities/features_write.ts' // self-registers time/expense/change-request groups
import './capabilities/features_read.ts' // self-registers reports/github/recurring/vault-metadata groups
