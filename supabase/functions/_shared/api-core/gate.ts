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
