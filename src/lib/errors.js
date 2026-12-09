export class AppError extends Error {
  constructor(code, userMessage, cause) {
    super(userMessage)
    this.code = code
    this.userMessage = userMessage
    this.cause = cause
  }
}

const CODE_MESSAGES = {
  PROJECT_LIMIT_EXCEEDED: 'You’ve hit your project limit. Upgrade to add more.',
  INVOICE_NUMBER_TAKEN: 'That invoice number is already in use. Pick a different one.',
  TASK_KEY_TAKEN: 'That task key is already used by another project. Pick a different one.',
  INVOICE_LIMIT_EXCEEDED: 'You’ve hit your invoice limit for this period.',
  STRIPE_NOT_CONNECTED: 'Connect your Stripe account in Profile → Payments first.',
  INVOICE_LINK_INVALID: 'This invoice link is no longer valid.',
  NO_UNBILLED_TIME: 'No unbilled time for this client.',
  NO_BILLABLE_EXPENSES: 'No billable expenses for this client.',
  TIMER_ALREADY_RUNNING: 'A timer is already running. Stop it first.',
  TIER_FEATURE_LOCKED: 'This feature is on a higher tier. Upgrade to use it.',
  UNAUTHORIZED: 'You don’t have permission to do that.',
  NOT_FOUND: 'Couldn’t find what you were looking for.',
  // Supabase Auth
  INVALID_CREDENTIALS: 'Wrong email or password.',
  PASSWORD_WEAK: 'Password doesn’t meet the requirements. Use 8+ characters with an uppercase letter, a lowercase letter, a number and a symbol.',
  PASSWORD_BREACHED: 'This password has appeared in a data breach. Choose a different one.',
  CURRENT_PASSWORD_WRONG: 'Your current password is incorrect.',
  CURRENT_PASSWORD_REQUIRED: 'Enter your current password.',
  SAME_PASSWORD: 'Your new password must be different from your current one.',
  REAUTH_NEEDED: 'For your security, sign out and sign back in, then change your password.',
  SESSION_EXPIRED: 'Your session has expired. Sign in again to continue.',
  RATE_LIMITED: 'Too many attempts. Wait a minute and try again.',
  UNKNOWN: 'Something went wrong. Please try again.',
}

// Supabase Auth error codes (AuthApiError.code) → our codes.
const AUTH_CODES = {
  invalid_credentials: 'INVALID_CREDENTIALS',
  current_password_mismatch: 'CURRENT_PASSWORD_WRONG',
  current_password_required: 'CURRENT_PASSWORD_REQUIRED',
  same_password: 'SAME_PASSWORD',
  reauthentication_needed: 'REAUTH_NEEDED',
  reauthentication_not_valid: 'REAUTH_NEEDED',
  session_not_found: 'SESSION_EXPIRED',
  session_expired: 'SESSION_EXPIRED',
  over_request_rate_limit: 'RATE_LIMITED',
  over_email_send_rate_limit: 'RATE_LIMITED',
}

function detectAuthCode(err) {
  if (err.code === 'weak_password') {
    return (err.reasons || []).includes('pwned') ? 'PASSWORD_BREACHED' : 'PASSWORD_WEAK'
  }
  if (err.name === 'AuthSessionMissingError') return 'SESSION_EXPIRED'
  return AUTH_CODES[err.code]
}

function detectCode(supabaseError) {
  const authCode = detectAuthCode(supabaseError)
  if (authCode) return authCode
  // pgRST raises P0001 for raise exception; the trigger sets message = code keyword
  if (supabaseError.code === 'P0001' && supabaseError.message) {
    const code = supabaseError.message.trim().split(/\s+/)[0]
    if (CODE_MESSAGES[code]) return code
  }
  if (supabaseError.code === '23505') {
    const m = supabaseError.message || ''
    if (m.includes('invoices_user_id_invoice_number_key')) return 'INVOICE_NUMBER_TAKEN'
    if (m.includes('projects_user_id_task_key_key')) return 'TASK_KEY_TAKEN'
    if (m.includes('time_entries_one_running')) return 'TIMER_ALREADY_RUNNING'
  }
  if (supabaseError.code === '42501' || supabaseError.code === 'PGRST301') return 'UNAUTHORIZED'
  if (supabaseError.code === 'PGRST116') return 'NOT_FOUND'
  return 'UNKNOWN'
}

export function mapPostgresError(err) {
  if (err instanceof AppError) return err
  const code = detectCode(err || {})
  return new AppError(code, CODE_MESSAGES[code], err)
}
