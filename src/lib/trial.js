// Decide what to do about a paid-plan signup intent, dashboard-side.
//   redirect → first time: send to Stripe Checkout (starts the trial)
//   banner   → already sent once (stripe_customer_id exists) but no subscription → resume prompt
//   none     → Solo/no intent, or already trialing/subscribed
const PAID = new Set(['freelancer', 'studio'])

export function shouldStartTrial(profile, selectedPlan) {
  if (!profile) return 'none'
  if (!PAID.has(selectedPlan)) return 'none'
  const isFree = profile.subscription_tier === 'free' && !profile.stripe_subscription_id
  if (!isFree) return 'none'
  return profile.stripe_customer_id ? 'banner' : 'redirect'
}

// What a paid-plan button does for this profile (the server enforces the same rules in
// supabase/functions/_shared/planChange.ts):
//   trial       → never subscribed: Checkout with the 14-day trial
//   subscribe   → subscribed before (trial used): Checkout, no second trial
//   switch      → trialing/active: change the plan on the existing subscription
//   fix_billing → a payment is failing or pending: sort it out in the billing portal first
export function planButton(profile) {
  if (!profile?.stripe_subscription_id) return 'trial'
  const status = profile.subscription_status
  if (status === 'trialing' || status === 'active') return 'switch'
  if (status === 'canceled') return 'subscribe'
  return 'fix_billing'
}
