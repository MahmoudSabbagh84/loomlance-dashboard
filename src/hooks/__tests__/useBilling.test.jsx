import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { toast } from 'sonner'
import { invokeEdge } from '@/api/edge'
import { useBilling } from '../useBilling'

vi.mock('@/api/edge', () => ({ invokeEdge: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

let qc
const wrapper = ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
const realLocation = window.location

beforeEach(() => {
  qc = new QueryClient()
  vi.clearAllMocks()
  delete window.location
  window.location = { href: 'http://localhost/profile' }
})
afterEach(() => {
  window.location = realLocation
  vi.useRealTimers()
})

describe('useBilling.startCheckout', () => {
  it('goes to Stripe when the server returns a URL (new subscription, or an invoice to pay)', async () => {
    invokeEdge.mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    const { result } = renderHook(() => useBilling(), { wrapper })
    await act(() => result.current.startCheckout('studio', 'monthly'))
    expect(invokeEdge).toHaveBeenCalledWith('create-subscription-checkout', { plan: 'studio', period: 'monthly' })
    expect(window.location.href).toBe('https://checkout.stripe.com/c/pay/cs_1')
  })

  it('stays on the page after an in-place switch, confirms it, and refreshes the profile', async () => {
    vi.useFakeTimers()
    invokeEdge.mockResolvedValue({ switched: true })
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    const { result } = renderHook(() => useBilling(), { wrapper })
    await act(() => result.current.startCheckout('studio', 'monthly'))
    expect(window.location.href).toBe('http://localhost/profile')
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Studio'))
    expect(result.current.loading).toBe(null)
    await act(() => vi.advanceTimersByTimeAsync(12_000))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['profile'] })
  })

  it('shows the server’s message when the change is refused', async () => {
    const err = Object.assign(new Error('x'), { userMessage: 'You’re already on this plan.' })
    invokeEdge.mockRejectedValue(err)
    const { result } = renderHook(() => useBilling(), { wrapper })
    await act(() => result.current.startCheckout('studio', 'monthly'))
    expect(toast.error).toHaveBeenCalledWith('You’re already on this plan.')
    expect(result.current.loading).toBe(null)
  })
})
