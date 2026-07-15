// supabase/functions/_shared/api-core/mcp.test.ts
import { describe, it, expect } from 'vitest'
import { handleMcp, toolDefFor } from './mcp.ts'
import '../api-core/capabilities.ts'
import type { ApiContext } from './types.ts'

const ctx = (tier: string, scope: string): ApiContext =>
  ({ userId: 'u', tier, scope: scope as never, db: null as never })

describe('toolDefFor', () => {
  it('maps a capability to an MCP tool definition', () => {
    const def = toolDefFor({ name: 'list_clients', summary: 'List clients', input: { type: 'object' } } as never)
    expect(def.name).toBe('list_clients')
    expect(def.description).toBe('List clients')
    expect(def.inputSchema).toEqual({ type: 'object' })
  })
})

describe('handleMcp tools/list', () => {
  it('lists only tools the tier+scope allows (tier_1 read excludes writes and studio tools)', async () => {
    const res = await handleMcp(ctx('tier_1', 'read'),
      { jsonrpc: '2.0', id: 1, method: 'tools/list' }) as { result: { tools: { name: string }[] } }
    const names = res.result.tools.map((t) => t.name)
    expect(names).toContain('list_clients')
    expect(names).not.toContain('create_client')      // write, read token
    expect(names).not.toContain('list_expenses')       // studio feature
  })
  it('free tier gets an empty tool list', async () => {
    const res = await handleMcp(ctx('free', 'read_write'),
      { jsonrpc: '2.0', id: 1, method: 'tools/list' }) as { result: { tools: unknown[] } }
    expect(res.result.tools).toEqual([])
  })
})

describe('handleMcp tools/call gate', () => {
  it('rejects a gated tool with a JSON-RPC error', async () => {
    const res = await handleMcp(ctx('tier_1', 'read_write'),
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_expenses', arguments: {} } }) as { error?: { message: string } }
    expect(res.error).toBeTruthy()
  })
  it('returns a notification (no id) as null', async () => {
    expect(await handleMcp(ctx('tier_1', 'read'), { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull()
  })
})
