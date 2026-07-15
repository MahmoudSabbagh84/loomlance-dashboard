import { useState } from 'react'
import { toast } from 'sonner'
import { Copy, Check, CheckCircle2, Plug } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { getMcpUrl, getRestBaseUrl, getEnabledToolGroups } from '@/lib/apiConnect'

function CopyButton({ value, label = 'Copy' }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      toast.success('Copied')
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Could not copy')
    }
  }
  return (
    <Button type="button" variant="secondary" size="sm" onClick={copy}>
      {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      {copied ? 'Copied' : label}
    </Button>
  )
}

export function ConnectCard({ tier }) {
  const mcp = getMcpUrl()
  const rest = getRestBaseUrl()
  const mcpUrl = mcp.live ?? mcp.stable
  const restUrl = rest.live ?? rest.stable
  const toolGroups = getEnabledToolGroups(tier)

  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        loomlance: {
          url: mcpUrl,
          headers: { Authorization: 'Bearer <YOUR_LOOMLANCE_TOKEN>' },
        },
      },
    },
    null,
    2
  )

  return (
    <Card className="space-y-4">
      <div className="flex items-center gap-2">
        <Plug className="size-4 text-primary" />
        <h3 className="text-sm font-semibold text-fg">Connect an AI assistant or script</h3>
      </div>
      <p className="text-sm text-fg-muted">
        Paste your token into an MCP client (Claude Desktop, Cursor) or call the REST API directly. The custom
        domain <code className="rounded bg-bg-muted px-1">api.loomlance.com</code> is coming soon — the URL below
        will keep working once it lands.
      </p>

      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-xs font-medium uppercase tracking-wider text-fg-muted">MCP config (Claude / Cursor)</span>
          <CopyButton value={mcpConfig} />
        </div>
        <pre className="overflow-x-auto rounded-md border border-border bg-bg-muted p-3 font-mono text-xs leading-relaxed text-fg">
          {mcpConfig}
        </pre>
      </div>

      <div>
        <span className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-fg-muted">REST API base</span>
        <div className="flex gap-2">
          <Input readOnly value={restUrl} onFocus={(e) => e.target.select()} className="flex-1 font-mono text-xs" />
          <CopyButton value={restUrl} />
        </div>
      </div>

      <div className="border-t border-border pt-3">
        <p className="mb-2 text-xs font-medium uppercase tracking-wider text-fg-muted">
          Your plan unlocks
        </p>
        <ul className="space-y-1.5">
          {toolGroups.map((g) => (
            <li key={g.label} className="flex items-start gap-2 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
              <span>
                <span className="font-medium text-fg">{g.label}</span>{' '}
                <span className="text-fg-muted">— {g.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  )
}
