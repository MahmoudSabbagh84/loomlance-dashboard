// Shared tier helper for edge functions. The paywall the pricing page advertises is enforced
// server-side here (not just in the client UI), because a client gate is bypassable with the
// user's own JWT. Mirrors src/lib/tier.js: Freelancer (tier_1) and Studio (tier_2) are the paid
// tiers; Solo (free) is not.
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2'

export const PAID_TIERS = ['tier_1', 'tier_2'] as const

export function isPaidTier(tier: string | null | undefined): boolean {
  return tier === 'tier_1' || tier === 'tier_2'
}

// Reads the caller's subscription tier. Works with the request-scoped user client (an owner can
// read their own profiles row via RLS) or a service client. Defaults to 'free' on any miss.
export async function getSubscriptionTier(client: SupabaseClient, userId: string): Promise<string> {
  const { data } = await client.from('profiles').select('subscription_tier').eq('id', userId).maybeSingle()
  return data?.subscription_tier ?? 'free'
}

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
