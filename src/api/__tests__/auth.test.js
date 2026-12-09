import { describe, it, expect, vi, beforeEach } from 'vitest'
import { updatePassword } from '../auth'

const updateUser = vi.fn()

vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { updateUser: (...a) => updateUser(...a) } },
}))

beforeEach(() => {
  updateUser.mockReset().mockResolvedValue({ data: {}, error: null })
})

describe('updatePassword', () => {
  it('sends current_password when changing a password from the account screen', async () => {
    await updatePassword('N3w!password', 'Old!pass1')
    expect(updateUser).toHaveBeenCalledWith({ password: 'N3w!password', current_password: 'Old!pass1' })
  })

  it('sends only the new password from a reset link (no current password known)', async () => {
    await updatePassword('N3w!password')
    expect(updateUser).toHaveBeenCalledWith({ password: 'N3w!password' })
  })

  it('throws a friendly AppError when Supabase rejects the current password', async () => {
    updateUser.mockResolvedValue({ data: null, error: { code: 'current_password_mismatch' } })
    await expect(updatePassword('N3w!password', 'wrong')).rejects.toMatchObject({ code: 'CURRENT_PASSWORD_WRONG' })
  })
})
