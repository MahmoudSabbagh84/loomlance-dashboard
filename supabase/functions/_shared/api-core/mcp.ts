// supabase/functions/_shared/api-core/mcp.ts
// Minimal MCP (JSON-RPC 2.0) protocol handling over the shared capability registry.
import { registry } from './capabilities.ts'
import { filterCapabilities, assertAllowed, GateError } from './gate.ts'
import { runCapability } from './run.ts'
import type { ApiContext, Capability } from './types.ts'

const PROTOCOL_VERSION = '2024-11-05'
const ok = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result })
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })

export function toolDefFor(cap: Pick<Capability, 'name' | 'summary' | 'input'>) {
  return { name: cap.name, description: cap.summary, inputSchema: cap.input }
}

export async function handleMcp(ctx: ApiContext, msg: {
  jsonrpc: string; id?: unknown; method?: string; params?: Record<string, unknown> }): Promise<object | null> {
  if (msg.id === undefined) return null // notification — no response
  switch (msg.method) {
    case 'initialize':
      return ok(msg.id, {
        protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} },
        serverInfo: { name: 'loomlance', version: '1.0.0' },
      })
    case 'tools/list':
      return ok(msg.id, { tools: filterCapabilities(registry, ctx.tier, ctx.scope).map(toolDefFor) })
    case 'tools/call': {
      const name = (msg.params?.name as string) ?? ''
      const cap = registry.find((c) => c.name === name)
      if (!cap) return err(msg.id, -32602, `Unknown tool: ${name}`)
      try {
        assertAllowed(cap, ctx.tier, ctx.scope)
        const result = await runCapability(ctx, cap, (msg.params?.arguments as Record<string, unknown>) ?? {})
        return ok(msg.id, { content: [{ type: 'text', text: JSON.stringify(result) }] })
      } catch (e) {
        // GateError messages are written for the caller (gate denials, invalid args, known failure
        // modes). Anything else is internal — log it, return a generic message (no schema leaks).
        if (e instanceof GateError) return err(msg.id, -32000, e.message)
        console.error('mcp tools/call failed', name, e)
        return err(msg.id, -32000, 'Tool failed')
      }
    }
    default:
      return err(msg.id, -32601, `Method not found: ${msg.method}`)
  }
}
