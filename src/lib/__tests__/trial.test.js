import { describe, it, expect } from 'vitest'
import { shouldStartTrial, planButton } from '@/lib/trial'

const free = { subscription_tier: 'free', stripe_customer_id: null, stripe_subscription_id: null }

describe('shouldStartTrial', () => {
  it('redirects a paid-intent free user with no stripe customer yet', () => {
    expect(shouldStartTrial(free, 'freelancer')).toBe('redirect')
    expect(shouldStartTrial(free, 'studio')).toBe('redirect')
  })

  it('shows the banner once a customer exists but no subscription (bailed)', () => {
    expect(shouldStartTrial({ ...free, stripe_customer_id: 'cus_1' }, 'freelancer')).toBe('banner')
  })

  it('does nothing for a Solo / no-intent signup', () => {
    expect(shouldStartTrial(free, 'solo')).toBe('none')
    expect(shouldStartTrial(free, undefined)).toBe('none')
  })

  it('does nothing once subscribed (tier set or subscription id present)', () => {
    expect(
      shouldStartTrial(
        { subscription_tier: 'tier_1', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1' },
        'freelancer'
      )
    ).toBe('none')
    expect(shouldStartTrial({ ...free, stripe_subscription_id: 'sub_1' }, 'freelancer')).toBe('none')
  })

  it('does nothing without a profile', () => {
    expect(shouldStartTrial(null, 'freelancer')).toBe('none')
  })
})

describe('planButton', () => {
  const sub = (over) => ({ subscription_tier: 'tier_1', subscription_status: 'active', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', ...over })

  it('offers the trial to someone who has never subscribed', () => {
    expect(planButton(free)).toBe('trial')
    expect(planButton({ ...free, stripe_customer_id: 'cus_1' })).toBe('trial') // left Checkout without finishing
  })

  it('switches a paying or trialing subscriber in place', () => {
    expect(planButton(sub())).toBe('switch')
    expect(planButton(sub({ subscription_status: 'trialing' }))).toBe('switch')
  })

  it('offers a plain subscription, without a second trial, after a cancelled one', () => {
    expect(planButton(sub({ subscription_tier: 'free', subscription_status: 'canceled' }))).toBe('subscribe')
  })

  it('sends a subscriber whose payment is failing to fix billing first', () => {
    expect(planButton(sub({ subscription_status: 'past_due' }))).toBe('fix_billing')
    expect(planButton(sub({ subscription_status: 'incomplete' }))).toBe('fix_billing')
  })
})
