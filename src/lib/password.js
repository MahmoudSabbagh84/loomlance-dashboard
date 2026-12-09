import { z } from 'zod'

// Mirrors the Supabase Auth setting "Lowercase, uppercase letters, digits and symbols" with a
// minimum length of 8 (Dashboard → Authentication → Sign In / Providers → Email). Supabase checks
// each set with Go's strings.ContainsAny, so only these ASCII characters count; keep this list in
// step with that setting and with the Splash signup form (signup.html → validatePassword).
const SYMBOLS = '!@#$%^&*()_+-=[]{};\'\\:"|<>?,./`~'
const MIN_LENGTH = 8
// bcrypt ignores everything past 72 bytes, so Supabase rejects longer passwords.
const MAX_BYTES = 72

const containsAny = (pw, chars) => [...pw].some((c) => chars.includes(c))

const RULES = [
  { id: 'length', label: `${MIN_LENGTH}+ characters`, test: (pw) => pw.length >= MIN_LENGTH },
  { id: 'uppercase', label: 'One uppercase', test: (pw) => /[A-Z]/.test(pw) },
  { id: 'lowercase', label: 'One lowercase', test: (pw) => /[a-z]/.test(pw) },
  { id: 'number', label: 'One number', test: (pw) => /[0-9]/.test(pw) },
  { id: 'symbol', label: 'One symbol (!@#$…)', test: (pw) => containsAny(pw, SYMBOLS) },
]

export function checkPasswordRules(password = '') {
  return RULES.map(({ id, label, test }) => ({ id, label, met: test(password) }))
}

export const newPasswordSchema = z
  .string()
  .refine((pw) => checkPasswordRules(pw).every((r) => r.met), {
    message: 'Password doesn’t meet the requirements below.',
  })
  .refine((pw) => new TextEncoder().encode(pw).length <= MAX_BYTES, {
    message: `Password must be ${MAX_BYTES} characters or fewer.`,
  })
