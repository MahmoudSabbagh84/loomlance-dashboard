// supabase/functions/_shared/planChange.test.ts
import { describe, it, expect } from 'vitest'
import { decidePlanChange, summarizeSubscription, switchParams, type SubSummary } from './planChange.ts'

const FREELANCER = 'price_freelancer_monthly'
const STUDIO = 'price_studio_monthly'

const sub = (over: Partial<SubSummary>): SubSummary => ({
  id: 'sub_1', status: 'active', created: 1_700_000_000, trialEnd: null, itemId: 'si_1', priceId: FREELANCER, ...over,
})

describe('decidePlanChange', () => {
  it('sends a first-time customer to Checkout with the 14-day trial', () => {
    expect(decidePlanChange([], STUDIO)).toEqual({ kind: 'checkout', trial: true })
  })

  it('keeps the trial when the only earlier attempt never started (incomplete_expired)', () => {
    expect(decidePlanChange([sub({ status: 'incomplete_expired' })], STUDIO)).toEqual({ kind: 'checkout', trial: true })
  })

  it('gives no second trial to someone who subscribed before and cancelled', () => {
    expect(decidePlanChange([sub({ status: 'canceled', trialEnd: 1_700_100_000 })], STUDIO)).toEqual({ kind: 'checkout', trial: false })
  })

  it('switches a paying subscriber in place instead of opening a second subscription', () => {
    expect(decidePlanChange([sub({ status: 'active' })], STUDIO)).toEqual({
      kind: 'switch', subscriptionId: 'sub_1', itemId: 'si_1', trialing: false, trialEnd: null,
    })
  })

  it('switches a trialing subscriber in place and keeps their trial end date', () => {
    expect(decidePlanChange([sub({ status: 'trialing', trialEnd: 1_700_500_000 })], STUDIO)).toEqual({
      kind: 'switch', subscriptionId: 'sub_1', itemId: 'si_1', trialing: true, trialEnd: 1_700_500_000,
    })
  })

  it('reports "same" when the subscriber is already on that price', () => {
    expect(decidePlanChange([sub({ status: 'active', priceId: STUDIO })], STUDIO)).toEqual({ kind: 'same' })
  })

  it('switches the newest live subscription when older ones are cancelled', () => {
    const subs = [
      sub({ id: 'sub_old', status: 'canceled', created: 1_600_000_000, itemId: 'si_old' }),
      sub({ id: 'sub_new', status: 'active', created: 1_700_000_000, itemId: 'si_new' }),
    ]
    expect(decidePlanChange(subs, STUDIO)).toMatchObject({ kind: 'switch', subscriptionId: 'sub_new', itemId: 'si_new' })
  })

  it.each(['past_due', 'unpaid', 'incomplete', 'paused'])(
    'sends a %s subscriber to fix billing first, never to a new Checkout',
    (status) => {
      expect(decidePlanChange([sub({ status })], STUDIO)).toEqual({ kind: 'fix_billing', status })
    },
  )
})

describe('switchParams', () => {
  // Picking a plan means keeping the subscription, so a scheduled cancellation is undone too.
  it('during a trial: swaps the price with no charge and pins the existing trial end', () => {
    const change = { kind: 'switch', subscriptionId: 'sub_1', itemId: 'si_1', trialing: true, trialEnd: 1_700_500_000 } as const
    expect(switchParams(change, STUDIO)).toEqual({
      items: [{ id: 'si_1', price: STUDIO }],
      proration_behavior: 'none',
      trial_end: 1_700_500_000,
      cancel_at_period_end: false,
    })
  })

  it('when paying: charges the prorated difference now and applies only if that payment succeeds', () => {
    const change = { kind: 'switch', subscriptionId: 'sub_1', itemId: 'si_1', trialing: false, trialEnd: null } as const
    expect(switchParams(change, STUDIO)).toEqual({
      items: [{ id: 'si_1', price: STUDIO }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'pending_if_incomplete',
      cancel_at_period_end: false,
      expand: ['latest_invoice'],
    })
  })
})

describe('summarizeSubscription', () => {
  it('reads the first item and the trial end off a Stripe subscription', () => {
    const stripeSub = {
      id: 'sub_9', status: 'trialing', created: 1_700_000_000, trial_end: 1_701_000_000,
      items: { data: [{ id: 'si_9', price: { id: STUDIO } }] },
    }
    expect(summarizeSubscription(stripeSub)).toEqual({
      id: 'sub_9', status: 'trialing', created: 1_700_000_000, trialEnd: 1_701_000_000, itemId: 'si_9', priceId: STUDIO,
    })
  })

  it('tolerates a subscription with no items', () => {
    expect(summarizeSubscription({ id: 'sub_0', status: 'canceled', created: 1, trial_end: null, items: { data: [] } }))
      .toEqual({ id: 'sub_0', status: 'canceled', created: 1, trialEnd: null, itemId: null, priceId: null })
  })
})
