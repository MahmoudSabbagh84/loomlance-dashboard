import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import ResetPasswordPage from '../ResetPasswordPage'
import * as auth from '@/api/auth'
import { AppError } from '@/lib/errors'

vi.mock('@/api/auth')
vi.mock('@/components/layout/MaintenanceBanner', () => ({ MaintenanceBanner: () => null }))

function renderPage() {
  return render(
    <MemoryRouter>
      <ResetPasswordPage />
    </MemoryRouter>
  )
}

async function submit(user, password, confirm = password) {
  await user.type(screen.getByLabelText(/^new password/i), password)
  await user.type(screen.getByLabelText(/confirm new password/i), confirm)
  await user.click(screen.getByRole('button', { name: /update password/i }))
}

beforeEach(() => {
  vi.mocked(auth.updatePassword).mockReset()
})

describe('ResetPasswordPage', () => {
  it('lists the password requirements', () => {
    renderPage()
    expect(screen.getByRole('list', { name: /password requirements/i })).toHaveTextContent(/one uppercase/i)
  })

  it('blocks a password that misses a requirement', async () => {
    const user = userEvent.setup()
    renderPage()
    await submit(user, 'password1234')
    expect(auth.updatePassword).not.toHaveBeenCalled()
    expect(screen.getByText(/meet the requirements/i)).toBeInTheDocument()
  })

  it('does not ask for the current password (reset links skip that check)', async () => {
    auth.updatePassword.mockResolvedValue()
    const user = userEvent.setup()
    renderPage()
    expect(screen.queryByLabelText(/current password/i)).not.toBeInTheDocument()
    await submit(user, 'N3w!password')
    expect(auth.updatePassword).toHaveBeenCalledWith('N3w!password')
  })

  it('shows a breached password next to the field', async () => {
    auth.updatePassword.mockRejectedValue(new AppError('PASSWORD_BREACHED', 'This password has appeared in a data breach.'))
    const user = userEvent.setup()
    renderPage()
    await submit(user, 'N3w!password')
    expect(await screen.findByText(/appeared in a data breach/i)).toBeInTheDocument()
  })

  it('offers a new reset link when the link has expired', async () => {
    auth.updatePassword.mockRejectedValue(new AppError('SESSION_EXPIRED', 'Your session has expired.'))
    const user = userEvent.setup()
    renderPage()
    await submit(user, 'N3w!password')
    expect(await screen.findByText(/reset link has expired/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /request a new link/i })).toHaveAttribute('href', '/forgot-password')
  })
})
