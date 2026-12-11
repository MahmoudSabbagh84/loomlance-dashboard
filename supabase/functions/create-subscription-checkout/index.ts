// create-subscription-checkout — authenticated. Puts the caller on the chosen plan.
// This is LoomLance's own platform billing (charging the freelancer) — distinct from the
// Stripe Connect flow (clients paying the freelancer's invoices).
//
// One live subscription per customer (rules in _shared/planChange.ts):
// - no subscription yet → a SUBSCRIPTION Checkout Session; the 14-day trial only if this
//   customer has never had a subscription before
// - trialing/active → change the price on that subscription in place (trial: no charge, same
//   trial end; paying: the prorated difference is charged now and the change applies only
//   once that payment succeeds)
// - past_due/unpaid/incomplete/paused → refuse; fix billing in the portal first
//
// Body: { plan: 'freelancer' | 'studio', period: 'monthly' | 'annual' }
// Returns: { url } (go to Stripe: Checkout, or the invoice to pay for a switch) or
//          { switched: true } (changed in place; the webhook updates the profile's tier).
// Price IDs come from env (not hardcoded); the webhook derives the tier from the product's
// metadata.tier, so this stays price-id-agnostic for mapping.
//
// Secrets: STRIPE_SECRET_KEY, PUBLIC_SITE_URL,
//   STRIPE_PRICE_FREELANCER_MONTHLY, STRIPE_PRICE_FREELANCER_ANNUAL,
//   STRIPE_PRICE_STUDIO_MONTHLY, STRIPE_PRICE_STUDIO_ANNUAL
// Deploy: supabase functions deploy create-subscription-checkout
import Stripe from 'npm:stripe@^16'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { corsHeadersFor, json as jsonBase } from '../_shared/cors.ts'
import { decidePlanChange, summarizeSubscription, switchParams } from '../_shared/planChange.ts'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', { apiVersion: '2024-06-20' })

Deno.serve(async (req) => {
  const json = (obj: unknown, status = 200) => jsonBase(obj, status, req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeadersFor(req) })
  try {
    const { plan, period } = await req.json()
    const key = `STRIPE_PRICE_${String(plan || '').toUpperCase()}_${String(period || '').toUpperCase()}`
    const priceId = Deno.env.get(key)
    if (!priceId) return json({ error: 'Unknown plan/period' }, 400)

    const userClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } }, auth: { persistSession: false } },
    )
    const { data: { user } } = await userClient.auth.getUser()
    if (!user) return json({ error: 'Not authenticated' }, 401)

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false },
    })
    const { data: profile } = await admin
      .from('profiles')
      .select('stripe_customer_id, business_name')
      .eq('id', user.id)
      .single()

    // One Stripe Customer per user (reused across upgrades).
    let customerId = profile?.stripe_customer_id
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        name: profile?.business_name || undefined,
        metadata: { user_id: user.id },
      })
      customerId = customer.id
      await admin.from('profiles').update({ stripe_customer_id: customerId }).eq('id', user.id)
    }

    // Everything this customer has ever subscribed to; Stripe is the source of truth.
    const { data: subs } = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 })
    const change = decidePlanChange(subs.map(summarizeSubscription), priceId)

    if (change.kind === 'same') return json({ error: 'You’re already on this plan.' }, 409)
    if (change.kind === 'fix_billing') {
      return json({ error: 'Your subscription has a payment that needs attention. Sort it out in Manage billing, then change plan.' }, 409)
    }
    if (change.kind === 'switch') {
      const updated = await stripe.subscriptions.update(change.subscriptionId, switchParams(change, priceId))
      if (updated.pending_update) {
        // The prorated charge didn't go through (declined, or the bank wants confirmation).
        // Nothing changed yet: the switch applies once this invoice is paid.
        const invoice = updated.latest_invoice as Stripe.Invoice | null
        if (invoice?.hosted_invoice_url) return json({ url: invoice.hosted_invoice_url })
        return json({ error: 'Your card was declined, so your plan hasn’t changed. Update it in Manage billing and try again.' }, 402)
      }
      return json({ switched: true })
    }

    const siteUrl = Deno.env.get('PUBLIC_SITE_URL') ?? ''
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      subscription_data: { ...(change.trial ? { trial_period_days: 14 } : {}), metadata: { user_id: user.id } },
      success_url: `${siteUrl}/profile?tab=subscription&upgraded=1`,
      cancel_url: `${siteUrl}/profile?tab=subscription`,
      metadata: { user_id: user.id },
      allow_promotion_codes: true,
    })
    return json({ url: session.url })
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
