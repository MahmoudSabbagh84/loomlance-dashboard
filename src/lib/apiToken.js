// Browser-safe twin of supabase/functions/_shared/api-core/tokens.ts — MUST produce
// byte-identical output (same alphabet, same format, same hashing) since the dashboard mints
// the secret client-side and only ever stores its hash. Keep the two files in lockstep.
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function scopeMarker(scope) {
  return scope === 'read' ? 'ro' : 'rw'
}

export async function hashToken(secret) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function generateToken(scope) {
  const buf = crypto.getRandomValues(new Uint8Array(43))
  let body = ''
  for (const b of buf) body += B62[b % 62]
  const secret = `lmnc_${scopeMarker(scope)}_${body}`
  return { secret, prefix: secret.slice(0, 12), hash: await hashToken(secret) }
}
