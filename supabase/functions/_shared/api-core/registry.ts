// supabase/functions/_shared/api-core/registry.ts
// The shared capability registry + registrar, kept in its own leaf module (no local imports besides
// types) so capability groups under capabilities/*.ts can call `register` without a cycle back
// through capabilities.ts (which imports each group for its registration side effect).
import type { Capability } from './types.ts'

export const registry: Capability[] = []
export function register(cap: Capability): void { registry.push(cap) }
