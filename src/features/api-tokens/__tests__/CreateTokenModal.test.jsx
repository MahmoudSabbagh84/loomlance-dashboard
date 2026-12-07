import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// Safer token defaults (2026-11-15 security audit, A4): read-only unless the user opts in to
// write access, and every token expires (default 90 days, max 1 year — the DB enforces the cap).
vi.mock('@/api/api-tokens', () => ({
  listTokens: vi.fn().mockResolvedValue([]),
  createToken: vi.fn().mockResolvedValue({ id: 't1', secret: 'lmnc_ro_SECRET' }),
  revokeToken: vi.fn(),
}))

import { createToken } from '@/api/api-tokens'
import { CreateTokenModal } from '../CreateTokenModal'

const DAY = 86_400_000

function renderModal() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <CreateTokenModal open onClose={() => {}} />
    </QueryClientProvider>
  )
}

async function createWithName(name = 'Claude Code') {
  fireEvent.change(screen.getByLabelText(/name/i), { target: { value: name } })
  fireEvent.click(screen.getByRole('button', { name: /create token/i }))
  await waitFor(() => expect(createToken).toHaveBeenCalled())
  return createToken.mock.calls.at(-1)[0]
}

describe('CreateTokenModal safe defaults', () => {
  beforeEach(() => createToken.mockClear())

  it('defaults to read-only access', async () => {
    renderModal()
    expect(screen.getByRole('radio', { name: /read-only/i })).toHaveAttribute('aria-checked', 'true')
    expect((await createWithName()).scope).toBe('read')
  })

  it('defaults to a 90-day expiry', async () => {
    renderModal()
    const { expiresAt } = await createWithName()
    const days = (new Date(expiresAt).getTime() - Date.now()) / DAY
    expect(days).toBeGreaterThan(89)
    expect(days).toBeLessThanOrEqual(90)
  })

  it('offers 30 days, 90 days and 1 year — and no never-expiring option', () => {
    renderModal()
    const options = screen.getAllByRole('radio', { name: /days|year/i }).map((o) => o.textContent)
    expect(options.join(' ')).toMatch(/30 days/)
    expect(options.join(' ')).toMatch(/90 days/)
    expect(options.join(' ')).toMatch(/1 year/)
    expect(screen.queryByText(/never expires/i)).toBeNull()
  })

  it('a 1-year choice stays inside the database cap', async () => {
    renderModal()
    fireEvent.click(screen.getByRole('radio', { name: /1 year/i }))
    const { expiresAt } = await createWithName()
    const days = (new Date(expiresAt).getTime() - Date.now()) / DAY
    expect(days).toBeGreaterThan(364)
    expect(days).toBeLessThanOrEqual(366)
  })
})
