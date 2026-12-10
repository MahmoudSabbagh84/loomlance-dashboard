// supabase/functions/_shared/api-core/db.ts
// Every capability query goes through check()/rows(): a failed query must reach the caller as an
// error, never as empty data. (Deploy smoke test 2026-12-09: PostgREST rejected the owner JWT and
// list_clients answered 200 [] — an AI client would have believed the user had no clients.)
import { GateError } from './gate.ts'

type DbError = { code?: string; message?: string } | null
type DbResult<T> = { data: T; error: DbError }

// Our SQL raises business rules as `raise exception 'KEYWORD ...'` (SQLSTATE P0001), e.g.
// NO_UNBILLED_TIME. The keyword is ours and safe to show; any other text stays in the log.
const BUSINESS_KEYWORD = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/

export function check<T>(res: DbResult<T>): T {
  const e = res.error
  if (!e) return res.data
  if (e.code === 'PGRST116') throw new GateError('NOT_FOUND', 'Not found', 404)
  if (e.code === 'P0001') {
    const keyword = (e.message ?? '').trim().split(/\s+/)[0]
    if (BUSINESS_KEYWORD.test(keyword)) {
      const readable = keyword.toLowerCase().replace(/_/g, ' ')
      throw new GateError(keyword, readable.charAt(0).toUpperCase() + readable.slice(1), 409)
    }
  }
  console.error('api db error', e)
  throw new GateError('DB_ERROR', 'The database request failed', 502)
}

export function rows<T>(res: DbResult<T[] | null>): T[] {
  return check(res) ?? []
}
