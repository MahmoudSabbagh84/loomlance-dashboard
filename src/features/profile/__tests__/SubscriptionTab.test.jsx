import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SubscriptionTab } from '../SubscriptionTab'
import { useProfile } from '@/hooks/useProfile'
import { useBilling } from '@/hooks/useBilling'

vi.mock('@/hooks/useProfile')
vi.mock('@/hooks/useBilling')

const startCheckout = vi.fn()
const openPortal = vi.fn()

function renderTab(profile) {
  useProfile.mockReturnValue({ data: profile })
  useBilling.mockReturnValue({ loading: null, startCheckout, openPortal })
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/profile?tab=subscription']}>
        <SubscriptionTab />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const freelancer = (over) => ({
  subscription_tier: 'tier_1', subscription_status: 'active', stripe_customer_id: 'cus_1',
  stripe_subscription_id: 'sub_1', current_period_end: '2027-01-10T00:00:00Z', ...over,
})

beforeEach(() => vi.clearAllMocks())

describe('SubscriptionTab upgrade', () => {
  it('lets a Freelancer subscriber switch to Studio in place, after confirming the charge', async () => {
    renderTab(freelancer())
    expect(screen.queryByRole('button', { name: /trial/i })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Studio' }))
    expect(startCheckout).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toHaveTextContent(/charged the difference today/i)
    await userEvent.click(screen.getByRole('button', { name: 'Switch plan' }))
    expect(startCheckout).toHaveBeenCalledWith('studio', 'monthly')
  })

  it('tells a trialing subscriber the trial carries on, with no charge now', async () => {
    renderTab(freelancer({ subscription_status: 'trialing' }))
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Studio' }))
    expect(screen.getByRole('dialog')).toHaveTextContent(/trial continues/i)
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/charged the difference today/i)
  })

  it('offers the 14-day trial only to someone who has never subscribed', async () => {
    renderTab({ subscription_tier: 'free', subscription_status: 'active', stripe_customer_id: null, stripe_subscription_id: null })
    const [first] = screen.getAllByRole('button', { name: 'Start 14-day trial' })
    await userEvent.click(first)
    expect(startCheckout).toHaveBeenCalledWith('freelancer', 'monthly')
  })

  it('offers a plain subscription, with no second trial, after a cancelled one', () => {
    renderTab(freelancer({ subscription_tier: 'free', subscription_status: 'canceled' }))
    expect(screen.queryByRole('button', { name: /trial/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/14-day trial/i)).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Subscribe' })).toHaveLength(2)
  })

  it('sends a subscriber with a failed payment to Manage billing instead of a new checkout', async () => {
    renderTab(freelancer({ subscription_status: 'past_due' }))
    await userEvent.click(screen.getByRole('button', { name: 'Fix billing first' }))
    expect(openPortal).toHaveBeenCalled()
    expect(startCheckout).not.toHaveBeenCalled()
  })
})
