// supabase/functions/_shared/api-core/redact.ts
// Central backstop: keys that must never leave the API, whatever a handler selects. Capabilities
// already use explicit column lists (schema.ts COLS); this catches a future `select('*')` or embed.
//  - public_token / *_token: bearer credentials, e.g. for the CLIENT's hosted pages (sign contract,
//    approve change request, pay invoice). Leaking one lets a read-only agent act as the client.
//  - signature forensics, bank details, storage paths, crypto material, hashes.
const NEVER_RETURN = new Set([
  'public_token', 'signature_image', 'signer_ip', 'signer_user_agent', 'payment_instructions', 'signing_pdf_url',
])
// Suffix rules catch columns that don't exist yet (e.g. a future notes_ciphertext or avatar_path).
const NEVER_RETURN_SUFFIX = /(_token|_ciphertext|_iv|_dek|_hash|_path)$/

const isSensitive = (key: string) => NEVER_RETURN.has(key) || NEVER_RETURN_SUFFIX.test(key)

export function redactSensitive<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redactSensitive) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      if (!isSensitive(k)) out[k] = redactSensitive(v)
    return out as T
  }
  return value
}
