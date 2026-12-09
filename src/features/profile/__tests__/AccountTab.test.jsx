import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AccountTab } from '../AccountTab'
import { updatePassword } from '@/api/auth'
import { AppError } from '@/lib/errors'

vi.mock('@/api/auth')
vi.mock('@/hooks/useProfile', () => ({
  useProfile: () => ({ data: { display_name: 'Dev' } }),
  useUpdateProfile: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('@/hooks/useAutosave', () => ({
  useAutosaveForm: () => ({ status: 'idle', retry: vi.fn() }),
}))
vi.mock('@/hooks/useAuth', () => ({ useUser: () => ({ user: { email: 'dev@example.com' } }) }))

async function fillPasswordForm(user, { current = 'Old!pass1', next = 'N3w!password', confirm = next } = {}) {
  await user.type(screen.getByLabelText(/current password/i), current)
  await user.type(screen.getByLabelText(/^new password/i), next)
  await user.type(screen.getByLabelText(/confirm new password/i), confirm)
  await user.click(screen.getByRole('button', { name: /update password/i }))
}

beforeEach(() => {
  vi.mocked(updatePassword).mockReset()
})

describe('AccountTab — change password', () => {
  it('sends the current password along with the new one', async () => {
    updatePassword.mockResolvedValue()
    const user = userEvent.setup()
    render(<AccountTab />)
    await fillPasswordForm(user)
    expect(updatePassword).toHaveBeenCalledWith('N3w!password', 'Old!pass1')
  })

  it('lists the password requirements before submitting', () => {
    render(<AccountTab />)
    const reqs = screen.getByRole('list', { name: /password requirements/i })
    expect(reqs).toHaveTextContent(/8\+ characters/i)
    expect(reqs).toHaveTextContent(/one symbol/i)
  })

  it('blocks a new password that misses a requirement without calling Supabase', async () => {
    const user = userEvent.setup()
    render(<AccountTab />)
    await fillPasswordForm(user, { next: 'password1234' })
    expect(updatePassword).not.toHaveBeenCalled()
    expect(screen.getByText(/meet the requirements/i)).toBeInTheDocument()
  })

  it('shows a wrong current password next to that field', async () => {
    updatePassword.mockRejectedValue(new AppError('CURRENT_PASSWORD_WRONG', 'Your current password is incorrect.'))
    const user = userEvent.setup()
    render(<AccountTab />)
    await fillPasswordForm(user)
    expect(await screen.findByText('Your current password is incorrect.')).toBeInTheDocument()
    expect(screen.getByLabelText(/current password/i)).toHaveAttribute('aria-invalid', 'true')
  })

  it('shows a breached new password next to the new-password field', async () => {
    updatePassword.mockRejectedValue(new AppError('PASSWORD_BREACHED', 'This password has appeared in a data breach.'))
    const user = userEvent.setup()
    render(<AccountTab />)
    await fillPasswordForm(user)
    expect(await screen.findByText(/appeared in a data breach/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/^new password/i)).toHaveAttribute('aria-invalid', 'true')
  })
})
