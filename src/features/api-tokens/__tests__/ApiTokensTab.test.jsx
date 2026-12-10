import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

// ApiTokensTab renders through useProfile (tier) + useApiTokens/useCreateApiToken/useRevokeApiToken
// (react-query hooks over src/api/api-tokens.js). Mocking @/api/api-tokens (per the task brief)
// still leaves real useQuery/useMutation in play, so we wrap in a QueryClientProvider — the
// pattern InvoiceEditor.cache.test.jsx uses — instead of bare-rendering (the trap that left
// VaultPage.test.jsx / ChangeRequestsPanel.test.jsx pre-existing failures elsewhere in this repo).
vi.mock('@/api/api-tokens', () => ({
  listTokens: vi.fn().mockResolvedValue([]),
  createToken: vi.fn(),
  revokeToken: vi.fn(),
}))
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: undefined }) }))
vi.mock('@/hooks/useAuth', () => ({ useUser: () => ({ user: { id: 'u1' }, isLoading: false }) }))
const { useFeatureTour } = vi.hoisted(() => ({
  useFeatureTour: vi.fn(() => ({ start: vi.fn(), hasSeen: () => false })),
}))
vi.mock('@/hooks/useFeatureTour', () => ({ useFeatureTour }))

import ApiTokensTab from '../ApiTokensTab'

function renderTab(tier) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <ApiTokensTab tier={tier} />
      </QueryClientProvider>
    </MemoryRouter>
  )
}

describe('ApiTokensTab guided tour', () => {
  it('holds the first-visit tour while the Create token dialog is open', async () => {
    renderTab('tier_2')
    expect(useFeatureTour).toHaveBeenLastCalledWith('api-tokens', expect.any(Array), { auto: true })

    fireEvent.click(screen.getByRole('button', { name: /^create token$/i }))
    await screen.findByRole('dialog')
    expect(useFeatureTour).toHaveBeenLastCalledWith('api-tokens', expect.any(Array), { auto: false })
  })
})

describe('ApiTokensTab gating', () => {
  it('free tier sees the upgrade card, not the token table', () => {
    renderTab('free')
    expect(screen.getByText(/freelancer|studio/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /create token/i })).not.toBeInTheDocument()
  })

  it('paid tier sees the create-token button', async () => {
    renderTab('tier_1')
    // listTokens resolves to [] (mocked above), so once settled the empty state renders
    // alongside the header button — both "Create token" (header) and "Create your first
    // token" (empty-state CTA) are present. The empty-state CTA only exists once the query
    // has settled (it's hidden behind the loading skeleton before that), so awaiting it via
    // findByRole is what actually waits out the loading state — asserting on the ever-present
    // header button first would resolve instantly, before the empty state renders, and race.
    expect(await screen.findByRole('button', { name: /create your first token/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^create token$/i })).toBeInTheDocument()
  })

  it('paid tier (studio) also sees the create-token button and the connect card', async () => {
    renderTab('tier_2')
    expect(await screen.findByRole('button', { name: /create your first token/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^create token$/i })).toBeInTheDocument()
    expect(screen.getByText(/connect an ai assistant/i)).toBeInTheDocument()
  })
})
