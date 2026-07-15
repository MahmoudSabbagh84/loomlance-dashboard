import { useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Copy, Check } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Label } from '@/components/ui/Label'
import { useCreateApiToken } from '@/hooks/useApiTokens'

const SCOPES = [
  { value: 'read', title: 'Read-only', desc: 'Can view clients, projects, invoices, and reports. Cannot create or change anything.' },
  { value: 'read_write', title: 'Read & write', desc: 'Can also log time, create draft invoices/change requests, and update projects & tasks.' },
]

export function CreateTokenModal({ open, onClose }) {
  const create = useCreateApiToken()
  const [name, setName] = useState('')
  const [scope, setScope] = useState('read_write')
  const [expiresAt, setExpiresAt] = useState('')
  const [secret, setSecret] = useState(null) // one-time reveal only; never persisted beyond this modal
  const [copied, setCopied] = useState(false)

  const close = () => {
    // Wipe the secret from memory the instant the modal goes away.
    setSecret(null)
    setName('')
    setScope('read_write')
    setExpiresAt('')
    setCopied(false)
    onClose()
  }

  const submit = async () => {
    if (!name.trim()) return toast.error('Give this token a name')
    try {
      const { secret: newSecret } = await create.mutateAsync({
        name: name.trim(),
        scope,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      })
      setSecret(newSecret)
    } catch (e) {
      toast.error(e.userMessage || 'Could not create the token')
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret)
      setCopied(true)
      toast.success('Copied')
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Could not copy')
    }
  }

  return (
    <Modal open={open} onClose={close} title={secret ? 'Token created' : 'Create a personal access token'}>
      {secret ? (
        <div className="space-y-4">
          <div className="flex items-start gap-2.5 rounded-md border border-warning/30 bg-warning/10 p-3">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
            <p className="text-sm text-fg">
              Copy this token now. For your security, LoomLance never stores or shows the full value again —
              only the tool that holds it can use it.
            </p>
          </div>
          <div>
            <Label htmlFor="new-token-secret">Your token</Label>
            <div className="flex gap-2">
              <Input
                id="new-token-secret"
                readOnly
                value={secret}
                onFocus={(e) => e.target.select()}
                className="flex-1 font-mono text-xs tracking-tight"
              />
              <Button type="button" variant="secondary" onClick={copy}>
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
          </div>
          <div className="flex justify-end pt-1">
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <Label htmlFor="token-name" required>
              Name
            </Label>
            <Input
              id="token-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Claude Desktop"
              autoFocus
            />
          </div>
          <div>
            <Label required>Access</Label>
            <div className="space-y-2" role="radiogroup" aria-label="Token access scope">
              {SCOPES.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  onClick={() => setScope(s.value)}
                  role="radio"
                  aria-checked={scope === s.value}
                  className={`block w-full rounded-lg border p-3 text-left transition-colors ${
                    scope === s.value ? 'border-primary bg-primary/5' : 'border-border hover:border-border-strong'
                  }`}
                >
                  <span className="text-sm font-medium text-fg">{s.title}</span>
                  <p className="mt-0.5 text-xs text-fg-muted">{s.desc}</p>
                </button>
              ))}
            </div>
          </div>
          <div>
            <Label htmlFor="token-expiry">Expires</Label>
            <Input
              id="token-expiry"
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              min={new Date().toISOString().slice(0, 10)}
            />
            <p className="mt-1 text-xs text-fg-subtle">Leave blank for a token that never expires.</p>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button loading={create.isPending} onClick={submit}>
              Create token
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
