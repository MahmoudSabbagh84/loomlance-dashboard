// src/lib/__tests__/errors.test.js
import { describe, it, expect } from 'vitest'
import { mapPostgresError, AppError } from '@/lib/errors'

describe('mapPostgresError', () => {
  it('maps PROJECT_LIMIT_EXCEEDED raised by trigger to friendly message', () => {
    const supabaseError = { code: 'P0001', message: 'PROJECT_LIMIT_EXCEEDED' }
    const e = mapPostgresError(supabaseError)
    expect(e).toBeInstanceOf(AppError)
    expect(e.code).toBe('PROJECT_LIMIT_EXCEEDED')
    expect(e.userMessage).toMatch(/limit/i)
  })

  it('maps unique violation (23505) on invoices.invoice_number to INVOICE_NUMBER_TAKEN', () => {
    const supabaseError = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "invoices_user_id_invoice_number_key"',
    }
    const e = mapPostgresError(supabaseError)
    expect(e.code).toBe('INVOICE_NUMBER_TAKEN')
  })

  it('maps the task_key unique violation to TASK_KEY_TAKEN', () => {
    const err = mapPostgresError({
      code: '23505',
      message: 'duplicate key value violates unique constraint "projects_user_id_task_key_key"',
    })
    expect(err.code).toBe('TASK_KEY_TAKEN')
    expect(err.userMessage.toLowerCase()).toContain('task key')
  })

  it('falls back to UNKNOWN for unhandled errors', () => {
    const e = mapPostgresError({ code: '99999', message: 'weird' })
    expect(e.code).toBe('UNKNOWN')
    expect(e.userMessage).toMatch(/something went wrong/i)
  })

  describe('Supabase Auth errors', () => {
    it('maps a breached (pwned) password to PASSWORD_BREACHED', () => {
      const e = mapPostgresError({ name: 'AuthWeakPasswordError', code: 'weak_password', reasons: ['pwned'] })
      expect(e.code).toBe('PASSWORD_BREACHED')
      expect(e.userMessage).toMatch(/data breach/i)
    })

    it('maps a password failing the strength rules to PASSWORD_WEAK', () => {
      const e = mapPostgresError({ name: 'AuthWeakPasswordError', code: 'weak_password', reasons: ['characters'] })
      expect(e.code).toBe('PASSWORD_WEAK')
    })

    it('maps a wrong or missing current password', () => {
      expect(mapPostgresError({ code: 'current_password_mismatch' }).code).toBe('CURRENT_PASSWORD_WRONG')
      expect(mapPostgresError({ code: 'current_password_required' }).code).toBe('CURRENT_PASSWORD_REQUIRED')
    })

    it('maps reusing the old password to SAME_PASSWORD', () => {
      expect(mapPostgresError({ code: 'same_password' }).code).toBe('SAME_PASSWORD')
    })

    it('tells the user to sign in again when Supabase demands reauthentication', () => {
      const e = mapPostgresError({ code: 'reauthentication_needed' })
      expect(e.code).toBe('REAUTH_NEEDED')
      expect(e.userMessage).toMatch(/sign out and sign back in/i)
    })

    it('maps wrong login details to INVALID_CREDENTIALS', () => {
      const e = mapPostgresError({ code: 'invalid_credentials', message: 'Invalid login credentials' })
      expect(e.code).toBe('INVALID_CREDENTIALS')
      expect(e.userMessage).toMatch(/wrong email or password/i)
    })

    it('maps a missing session to SESSION_EXPIRED', () => {
      expect(mapPostgresError({ name: 'AuthSessionMissingError', message: 'Auth session missing!' }).code)
        .toBe('SESSION_EXPIRED')
    })

    it('maps auth rate limits to RATE_LIMITED', () => {
      expect(mapPostgresError({ code: 'over_request_rate_limit' }).code).toBe('RATE_LIMITED')
    })
  })

  it('passes through AppError instances unchanged', () => {
    const original = new AppError('STRIPE_NOT_CONNECTED', 'Connect Stripe first')
    expect(mapPostgresError(original)).toBe(original)
  })
})
