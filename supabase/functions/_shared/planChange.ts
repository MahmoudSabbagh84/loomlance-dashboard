// Pure plan-change rules for LoomLance's own subscription billing. No Deno/Stripe imports:
// Vitest unit-tests this file directly, and create-subscription-checkout imports it (with the
// .ts extension) at runtime.
//
// The rule that matters: a customer has at most ONE live subscription. Choosing a plan while
// subscribed changes the price on that subscription; it never opens a second Checkout (which
// would bill both plans and hand out a second trial).

export interface SubSummary {
  id: string
  status: string
  created: number
  trialEnd: number | null
  itemId: string | null
  priceId: string | null
}

export type PlanChange =
  | { kind: 'checkout'; trial: boolean }
  | { kind: 'switch'; subscriptionId: string; itemId: string; trialing: boolean; trialEnd: number | null }
  | { kind: 'same' }
  | { kind: 'fix_billing'; status: string }

// Can take a price change right now.
const SWITCHABLE = new Set(['trialing', 'active'])
// Still exists but owes money or is mid-payment: sort out billing first. Opening a new
// Checkout here would create a second subscription.
const NEEDS_BILLING_FIX = new Set(['past_due', 'unpaid', 'incomplete', 'paused'])

export function decidePlanChange(subs: SubSummary[], priceId: string): PlanChange {
  const newestFirst = [...subs].sort((a, b) => b.created - a.created)

  const live = newestFirst.find((s) => SWITCHABLE.has(s.status))
  if (live) {
    if (live.priceId === priceId) return { kind: 'same' }
    if (live.itemId) {
      return {
        kind: 'switch',
        subscriptionId: live.id,
        itemId: live.itemId,
        trialing: live.status === 'trialing',
        trialEnd: live.status === 'trialing' ? live.trialEnd : null,
      }
    }
  }

  const stuck = newestFirst.find((s) => NEEDS_BILLING_FIX.has(s.status))
  if (stuck) return { kind: 'fix_billing', status: stuck.status }
  if (live) return { kind: 'fix_billing', status: live.status } // live but has no item to change

  // One free trial per customer: an attempt whose first payment never went through
  // (incomplete_expired) never started, so it doesn't use the trial up.
  const trial = subs.every((s) => s.status === 'incomplete_expired')
  return { kind: 'checkout', trial }
}

// Stripe subscription-update params for a switch. Picking a plan means keeping the
// subscription, so a scheduled cancellation is undone as part of the switch.
// - Trialing: swap the price, charge nothing, and pin the existing trial end so the change
//   can't restart or end the trial.
// - Paying: invoice the prorated difference immediately, and keep the change pending unless
//   that payment succeeds, so no one gets the higher plan without paying for it.
export function switchParams(change: Extract<PlanChange, { kind: 'switch' }>, priceId: string) {
  const items = [{ id: change.itemId, price: priceId }]
  if (change.trialing) {
    return {
      items,
      proration_behavior: 'none' as const,
      trial_end: change.trialEnd ?? undefined,
      cancel_at_period_end: false,
    }
  }
  return {
    items,
    proration_behavior: 'always_invoice' as const,
    payment_behavior: 'pending_if_incomplete' as const,
    cancel_at_period_end: false,
    expand: ['latest_invoice'],
  }
}

// The fields decidePlanChange needs, read off a Stripe.Subscription.
export function summarizeSubscription(sub: {
  id: string
  status: string
  created: number
  trial_end: number | null
  items: { data: Array<{ id: string; price: { id: string } }> }
}): SubSummary {
  const item = sub.items?.data?.[0]
  return {
    id: sub.id,
    status: sub.status,
    created: sub.created,
    trialEnd: sub.trial_end ?? null,
    itemId: item?.id ?? null,
    priceId: item?.price?.id ?? null,
  }
}
