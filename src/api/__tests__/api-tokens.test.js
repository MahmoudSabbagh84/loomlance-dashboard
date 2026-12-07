import { describe, it, expect, vi } from 'vitest'

const insert = vi.fn()
vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
    from: () => ({ insert: (row) => { insert(row); return { select: () => ({ single: async () => ({ data: { id: 't1' }, error: null }) }) } } }),
  },
}))

import { createToken } from '../api-tokens'

// Every token must expire (DB constraint api_tokens_bounded_expiry). Fail fast with a clear
// message instead of letting a caller hit a raw CHECK violation.
describe('createToken', () => {
  it('refuses to create a token without an expiry', async () => {
    insert.mockClear()
    await expect(createToken({ name: 'x', scope: 'read' })).rejects.toThrow(/expir/i)
    expect(insert).not.toHaveBeenCalled()
  })
  it('passes the expiry through when given', async () => {
    insert.mockClear()
    const expiresAt = new Date(Date.now() + 90 * 86_400_000).toISOString()
    await createToken({ name: 'x', scope: 'read', expiresAt })
    expect(insert.mock.calls[0][0].expires_at).toBe(expiresAt)
  })
})
