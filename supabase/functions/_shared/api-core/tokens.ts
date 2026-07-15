// Portable (Deno + Node): uses only globalThis.crypto. Personal access tokens for the API/MCP
// surface. Raw secret is returned to the caller once at creation; only hash + prefix persist.
export type TokenScope = 'read' | 'read_write'

const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function tokenScopeMarker(scope: TokenScope): 'ro' | 'rw' {
  return scope === 'read' ? 'ro' : 'rw'
}

function randomBase62(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes))
  let out = ''
  for (const b of buf) out += B62[b % 62]
  return out
}

export async function hashToken(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function generateToken(scope: TokenScope): Promise<{ secret: string; prefix: string; hash: string }> {
  const secret = `lmnc_${tokenScopeMarker(scope)}_${randomBase62(43)}`
  return { secret, prefix: secret.slice(0, 12), hash: await hashToken(secret) }
}
