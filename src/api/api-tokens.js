import { supabase } from '@/lib/supabase'
import { mapPostgresError } from '@/lib/errors'
import { generateToken } from '@/lib/apiToken'

export async function listTokens() {
  const { data, error } = await supabase
    .from('api_tokens')
    .select('id, name, token_prefix, scope, last_used_at, expires_at, revoked_at, created_at')
    .order('created_at', { ascending: false })
  if (error) throw mapPostgresError(error)
  return data
}

// Generates the secret + hash client-side (see src/lib/apiToken.js — byte-identical to the
// edge verify path) and inserts only the hash + prefix. The raw secret never leaves this
// function's return value; it is not persisted anywhere and cannot be re-fetched afterward.
export async function createToken({ name, scope, expiresAt }) {
  const { secret, prefix, hash } = await generateToken(scope)
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const { data, error } = await supabase
    .from('api_tokens')
    .insert({
      user_id: user.id,
      name,
      scope,
      token_hash: hash,
      token_prefix: prefix,
      expires_at: expiresAt ?? null,
    })
    .select('id')
    .single()
  if (error) throw mapPostgresError(error)
  return { id: data.id, secret } // shown once by the caller, then discarded
}

export async function revokeToken(id) {
  const { error } = await supabase
    .from('api_tokens')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
  if (error) throw mapPostgresError(error)
}
