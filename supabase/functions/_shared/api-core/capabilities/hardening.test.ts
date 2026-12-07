// supabase/functions/_shared/api-core/capabilities/hardening.test.ts
// Security regressions from the 2026-11-15 rogue-AI audit (docs/security/2026-11-15-api-mcp-security-audit.md).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { registry } from '../capabilities.ts'
import { runCapability } from '../run.ts'
import type { ApiContext, PropSchema } from '../types.ts'
import { SUPPORTED_CURRENCIES as DASHBOARD_CURRENCIES } from '../../../../../src/lib/currency.js'

const here = dirname(fileURLToPath(import.meta.url))
const byName = (n: string) => registry.find((c) => c.name === n)!
const UUID = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b'

// Records every select() column string and insert() payload per table.
function recordingDb(rowsByTable: Record<string, unknown> = {}) {
  const selects: Record<string, string[]> = {}
  const inserted: Record<string, unknown[]> = {}
  const from = (table: string) => {
    const res = { data: rowsByTable[table] ?? [], error: null }
    const qb: Record<string, unknown> = {}
    for (const m of ['eq', 'order', 'limit', 'update', 'is', 'gte', 'lt', 'lte']) qb[m] = () => qb
    qb.select = (cols: string) => { (selects[table] ??= []).push(cols); return qb }
    qb.insert = (p: unknown) => { (inserted[table] ??= []).push(...(Array.isArray(p) ? p : [p])); return qb }
    qb.single = async () => ({ data: Array.isArray(res.data) ? res.data[0] ?? {} : res.data, error: null })
    qb.maybeSingle = qb.single
    qb.then = (r: (v: typeof res) => unknown) => r(res)
    return qb
  }
  return { from, rpc: async () => ({ data: null, error: null }), selects, inserted }
}
const ctxFor = (db: ReturnType<typeof recordingDb>): ApiContext =>
  ({ userId: 'u', tier: 'tier_2', scope: 'read_write', db: db as never } as never)

describe('A1: capabilities never select every column', () => {
  for (const file of ['core.ts', 'features_write.ts', 'features_read.ts']) {
    it(`${file} has no select('*') and no (*) embeds`, () => {
      const src = readFileSync(join(here, file), 'utf8')
      expect(src).not.toMatch(/select\(\s*['"`]\s*\*/) // select('*'), select('*, clients(name)')
      expect(src).not.toMatch(/\(\s*\*\s*\)/)           // embeds like invoice_line_items(*)
    })
  }
})

describe('A2: vault listing never returns notes', () => {
  it('list_vault_entries selects metadata without notes', async () => {
    const db = recordingDb()
    await byName('list_vault_entries').handler(ctxFor(db), {})
    expect(db.selects.vault_credentials.join(',')).not.toMatch(/\bnotes\b/)
  })
})

describe('A6: every advertised input is bounded', () => {
  const props = (c: (typeof registry)[number]) => Object.entries(c.input.properties ?? {}) as [string, PropSchema][]

  it('every id / *_id parameter must be a UUID', () => {
    for (const c of registry) for (const [k, s] of props(c))
      if (k === 'id' || k.endsWith('_id'))
        expect(s.type === 'string' && s.format, `${c.name}.${k}`).toBe('uuid')
  })
  it('every free-text string on a write capability has a length cap, enum, or format', () => {
    for (const c of registry.filter((c) => c.access === 'write')) for (const [k, s] of props(c))
      if (s.type === 'string') expect(Boolean(s.maxLength || s.enum || s.format), `${c.name}.${k}`).toBe(true)
  })
  it('report date ranges must be real dates', () => {
    for (const n of ['revenue_summary', 'profit_and_loss', 'time_summary'])
      for (const k of ['from', 'to'])
        expect((byName(n).input.properties![k] as { format?: string }).format, `${n}.${k}`).toBe('date')
  })
  it('create_draft_invoice caps lines and forbids negative or zero amounts', () => {
    const lines = byName('create_draft_invoice').input.properties!.lines as Extract<PropSchema, { type: 'array' }>
    expect(lines.minItems).toBe(1)
    expect(lines.maxItems).toBeLessThanOrEqual(100)
    const item = lines.items as Extract<PropSchema, { type: 'object' }>
    expect(item.properties!.unit_price).toMatchObject({ type: 'number', minimum: 0 })
    expect(item.properties!.quantity).toMatchObject({ type: 'number', exclusiveMinimum: 0 })
  })
  it('expense and change-request amounts cannot be negative', () => {
    expect(byName('create_expense').input.properties!.amount).toMatchObject({ exclusiveMinimum: 0 })
    expect(byName('create_change_request').input.properties!.amount).toMatchObject({ minimum: 0 })
  })
})

describe('A7: the AI never sets prices', () => {
  it('log_time does not accept hourly_rate, and minutes are 1..1440', () => {
    const cap = byName('log_time')
    expect(Object.keys(cap.input.properties ?? {})).not.toContain('hourly_rate')
    expect(cap.input.properties!.minutes).toMatchObject({ type: 'integer', minimum: 1, maximum: 1440 })
  })
  it('a smuggled hourly_rate is rejected before anything is written', async () => {
    const db = recordingDb()
    await expect(runCapability(ctxFor(db), byName('log_time'),
      { project_id: UUID, minutes: 60, hourly_rate: 9999 })).rejects.toMatchObject({ status: 422 })
    expect(db.inserted.time_entries).toBeUndefined()
  })
  it('the log_time handler takes the rate from the contract even if handed one', async () => {
    const db = recordingDb({ contracts: [{ hourly_rate: 100 }], time_entries: [{ id: 't1' }] })
    await byName('log_time').handler(ctxFor(db), { project_id: UUID, contract_id: UUID, minutes: 60, hourly_rate: 9999 })
    expect((db.inserted.time_entries[0] as { hourly_rate: number }).hourly_rate).toBe(100)
  })
})

describe('A6: currency codes are ones the dashboard can render', () => {
  // Sourced from the dashboard so the two lists can't drift apart.
  const SUPPORTED = DASHBOARD_CURRENCIES.map((c: { code: string }) => c.code)
  it('every currency parameter is limited to the supported list', () => {
    const found: string[] = []
    for (const c of registry) for (const [k, s] of Object.entries(c.input.properties ?? {}))
      if (k === 'currency') { found.push(c.name); expect((s as { enum?: string[] }).enum, c.name).toEqual(SUPPORTED) }
    expect(found.length).toBeGreaterThan(0)
  })
  it('a malformed code like US$ (which crashes Intl.NumberFormat) is rejected', async () => {
    await expect(runCapability(ctxFor(recordingDb()), byName('create_expense'),
      { category: 'Software', amount: 10, currency: 'US$' })).rejects.toMatchObject({ status: 422 })
  })
})
