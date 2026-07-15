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
