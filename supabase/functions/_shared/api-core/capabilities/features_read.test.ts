// supabase/functions/_shared/api-core/capabilities/features_read.test.ts
import { describe, it, expect, beforeAll } from 'vitest'
import { registry } from '../capabilities.ts'
import { FEATURES } from '../../tier.ts'
const byName = (n: string) => registry.find((c) => c.name === n)!

describe('feature read capabilities', () => {
  beforeAll(async () => { await import('./features_read.ts') })
  it('all report tools are read + tagged REPORTS', () => {
    for (const n of ['revenue_summary', 'profit_and_loss', 'aging_report', 'time_summary']) {
      expect(byName(n).feature).toBe(FEATURES.REPORTS)
      expect(byName(n).access).toBe('read')
    }
  })
  it('vault listing is read-only and its summary promises no secret values', () => {
    const cap = byName('list_vault_entries')
    expect(cap.access).toBe('read')
    expect(cap.feature).toBe(FEATURES.VAULT)
    expect(cap.summary.toLowerCase()).toContain('never')
  })
  it('github + recurring listings are read-only', () => {
    for (const n of ['list_repos', 'list_repo_issues', 'list_recurring_templates'])
      expect(byName(n).access).toBe('read')
  })
})
