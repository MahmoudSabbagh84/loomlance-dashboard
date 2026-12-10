// supabase/functions/_shared/api-core/capabilities/dbErrors.test.ts
// Invariant: a capability that queries the database must never turn a failed query into a normal
// result. Regression for the 2026-12-09 deploy smoke test, where PostgREST rejected the owner JWT
// (401) and list_clients answered 200 [] — an AI client would have concluded the user has no clients.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import '../capabilities.ts'
import { GateError } from '../gate.ts'
import type { ApiContext } from '../types.ts'

const DB_FAILURE = { data: null, error: { code: 'PGRST301', message: 'No suitable key or wrong key type' } }

// Every query-builder call chains; awaiting at any point (or .single()/.maybeSingle()) yields the failure.
function failingDb() {
  const state = { touched: false }
  const qb: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve(DB_FAILURE)
      return () => qb
    },
  })
  const db = {
    from: () => { state.touched = true; return qb },
    rpc: async () => { state.touched = true; return DB_FAILURE },
  }
  return { db, state }
}

// Plausible arguments covering every capability's inputs (handlers read these before querying).
const ARGS = {
  id: '00000000-0000-0000-0000-000000000001',
  project_id: '00000000-0000-0000-0000-000000000002',
  client_id: '00000000-0000-0000-0000-000000000003',
  contract_id: '00000000-0000-0000-0000-000000000004',
  name: 'ZZ', title: 'ZZ', description: 'ZZ', status: 'todo', currency: 'USD',
  amount: 10, hours: 1, minutes: 60, date: '2026-12-09', started_at: '2026-12-09T10:00:00Z',
  ended_at: '2026-12-09T11:00:00Z', lines: [{ description: 'ZZ', quantity: 1, unit_price: 1 }],
}

beforeAll(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('log_time rate lookup', () => {
  it('rejects when the contract rate lookup fails instead of billing at a fallback rate', async () => {
    const inserted: unknown[] = []
    const ok = (data: unknown) => {
      const qb: unknown = new Proxy(function () {}, {
        get(_t, prop) {
          if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve({ data, error: null })
          if (prop === 'insert') return (row: unknown) => { inserted.push(row); return qb }
          return () => qb
        },
      })
      return qb
    }
    const failing: unknown = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve(DB_FAILURE)
        return () => failing
      },
    })
    const db = {
      from: (table: string) =>
        table === 'contracts' ? failing : table === 'profiles' ? ok({ default_hourly_rate: 50 }) : ok({ id: 't1' }),
    }
    const ctx = { userId: 'u', tier: 'tier_2', scope: 'read_write', db: db as never } as ApiContext
    const cap = registry.find((c) => c.name === 'log_time')!
    await expect(cap.handler(ctx, { project_id: ARGS.project_id, contract_id: ARGS.contract_id, minutes: 30 }))
      .rejects.toBeInstanceOf(GateError)
    expect(inserted).toEqual([]) // nothing written at the wrong rate
  })
})

describe('capabilities never hide database failures', () => {
  for (const cap of registry) {
    it(`${cap.name}: a failed query rejects with a GateError instead of returning data`, async () => {
      const { db, state } = failingDb()
      const ctx = { userId: 'u', tier: 'tier_2', scope: 'read_write', db: db as never } as ApiContext
      let outcome: { ok: true; value: unknown } | { ok: false; error: unknown }
      try {
        outcome = { ok: true, value: await cap.handler(ctx, { ...ARGS }) }
      } catch (error) {
        outcome = { ok: false, error }
      }
      if (!state.touched) return // e.g. whoami never queries
      expect(outcome.ok, `${cap.name} resolved with ${JSON.stringify((outcome as { value?: unknown }).value)}`).toBe(false)
      expect((outcome as { error: unknown }).error).toBeInstanceOf(GateError)
    })
  }
})
