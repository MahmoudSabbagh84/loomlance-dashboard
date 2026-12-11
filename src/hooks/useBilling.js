import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { invokeEdge } from '@/api/edge'

const PLAN_NAMES = { freelancer: 'Freelancer', studio: 'Studio' }

// Drives the LoomLance subscription flows: choose a plan and open the Stripe Billing Portal.
// Choosing a plan either hands off to Stripe (a new subscription's Checkout, or an invoice to
// pay for a switch) or changes the existing subscription in place (the server decides).
export function useBilling() {
  const [loading, setLoading] = useState(null) // e.g. 'freelancer:monthly' | 'portal'
  const qc = useQueryClient()

  const startCheckout = async (plan, period) => {
    setLoading(`${plan}:${period}`)
    try {
      const data = await invokeEdge('create-subscription-checkout', { plan, period })
      if (data?.url) {
        window.location.href = data.url
        return
      }
      // Switched in place. The subscription webhook updates the profile asynchronously, so
      // refresh it a few times over the next ~12s until the new plan shows.
      toast.success(`You’re on ${PLAN_NAMES[plan] ?? 'the new plan'} now.`)
      for (let i = 1; i <= 6; i += 1) {
        setTimeout(() => qc.invalidateQueries({ queryKey: ['profile'] }), i * 2000)
      }
      setLoading(null)
    } catch (e) {
      toast.error(e.userMessage || 'Could not start checkout')
      setLoading(null)
    }
  }

  const openPortal = async () => {
    setLoading('portal')
    try {
      const { url } = await invokeEdge('create-billing-portal', {})
      window.location.href = url
    } catch (e) {
      toast.error(e.userMessage || 'Could not open the billing portal')
      setLoading(null)
    }
  }

  return { loading, startCheckout, openPortal }
}
