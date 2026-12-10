import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { KeyRound, Plus, HelpCircle } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Table, THead, TR, TH, TD } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { Skeleton } from '@/components/ui/Skeleton'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useProfile } from '@/hooks/useProfile'
import { useApiTokens, useRevokeApiToken } from '@/hooks/useApiTokens'
import { useFeatureTour } from '@/hooks/useFeatureTour'
import { isPaidTier } from '@/lib/tier'
import { UpgradeCard } from '@/components/gates/UpgradeCard'
import { relativeTime, formatDate } from '@/lib/date'
import { CreateTokenModal } from './CreateTokenModal'
import { ConnectCard } from './ConnectCard'

const SCOPE_LABEL = { read: 'Read', read_write: 'Read & write' }

// skipMissingElement guards every step: on a brand-new account (the exact moment this tour
// auto-fires) the token table hasn't rendered yet, so a step must degrade gracefully rather
// than throw if its anchor isn't in the DOM.
const TOUR_STEPS = [
  {
    element: '[data-tour="api-tokens-create"]',
    skipMissingElement: true,
    popover: {
      title: 'Create a personal access token',
      description: 'Every AI assistant or script connects with its own token, so you can tell them apart and revoke one without touching the others.',
      side: 'bottom',
    },
  },
  {
    element: '[data-tour="api-tokens-table"]',
    skipMissingElement: true,
    popover: {
      title: 'Manage your tokens',
      description: 'Once created, tokens show up here — when each was last used, its expiry, and a one-click Revoke if a device is lost or a token leaks.',
      side: 'top',
    },
  },
  {
    element: '[data-tour="api-tokens-connect"]',
    skipMissingElement: true,
    popover: {
      title: 'Connect Claude, Cursor, or a script',
      description: 'Copy the MCP config (or the REST base URL) and paste your token in. This list also shows exactly which tools your plan unlocks.',
      side: 'top',
    },
  },
]

export default function ApiTokensTab({ tier: tierProp } = {}) {
  const { data: profile } = useProfile()
  const tier = tierProp ?? profile?.subscription_tier ?? 'free'
  const { data: tokens, isLoading } = useApiTokens()
  const revoke = useRevokeApiToken()
  const [createOpen, setCreateOpen] = useState(false)
  const [revokeTarget, setRevokeTarget] = useState(null)

  // Free tier renders none of this tab's DOM (see the early return below), so none of the
  // tour's anchors would exist yet — don't attempt to auto-start it until the account is paid.
  // Never start it over an open dialog: its overlay would block the one-time token secret.
  const { start: startTour } = useFeatureTour('api-tokens', TOUR_STEPS, {
    auto: isPaidTier(tier) && !createOpen && !revokeTarget,
  })

  const activeTokens = useMemo(() => tokens ?? [], [tokens])

  if (!isPaidTier(tier)) {
    return (
      <div className="max-w-xl">
        <UpgradeCard feature="api_access" currentTier={tier} target="tier_1" />
      </div>
    )
  }

  const onRevoke = async () => {
    try {
      await revoke.mutateAsync(revokeTarget.id)
      toast.success(`"${revokeTarget.name}" revoked`)
    } catch (e) {
      toast.error(e.userMessage || 'Could not revoke this token')
    } finally {
      setRevokeTarget(null)
    }
  }

  return (
    <div className="max-w-3xl space-y-5">
      <div className="flex items-start justify-between gap-3">
        <p className="max-w-xl text-sm text-fg-muted">
          Personal access tokens let an AI assistant (via MCP) or your own scripts (via REST) act on your
          LoomLance account. Each token is scoped read-only or read &amp; write, and can be revoked any time.
        </p>
        <button
          type="button"
          onClick={startTour}
          className="flex shrink-0 items-center gap-1 text-xs font-medium text-fg-muted hover:text-primary"
        >
          <HelpCircle className="size-3.5" /> Take the tour
        </button>
      </div>

      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-fg">Personal access tokens</h3>
        <Button data-tour="api-tokens-create" onClick={() => setCreateOpen(true)}>
          <Plus className="size-4" /> Create token
        </Button>
      </div>

      <div data-tour="api-tokens-table">
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 2 }).map((_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : activeTokens.length === 0 ? (
          <EmptyState
            icon={KeyRound}
            title="No tokens yet"
            description="Create a token to connect Claude, Cursor, or your own scripts to your LoomLance account."
            action={
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" /> Create your first token
              </Button>
            }
          />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Name</TH>
                <TH>Token</TH>
                <TH>Scope</TH>
                <TH>Last used</TH>
                <TH>Expires</TH>
                <TH></TH>
              </TR>
            </THead>
            <tbody>
              {activeTokens.map((t) => {
                const revoked = !!t.revoked_at
                const expired = t.expires_at && new Date(t.expires_at).getTime() < Date.now()
                return (
                  <TR key={t.id}>
                    <TD className="font-medium text-fg">{t.name}</TD>
                    <TD>
                      <code className="rounded bg-bg-muted px-1.5 py-0.5 font-mono text-xs text-fg-muted">
                        {t.token_prefix}…
                      </code>
                    </TD>
                    <TD>
                      <Badge variant={t.scope === 'read_write' ? 'primary' : 'default'}>
                        {SCOPE_LABEL[t.scope] ?? t.scope}
                      </Badge>
                    </TD>
                    <TD className="text-fg-muted">{t.last_used_at ? relativeTime(t.last_used_at) : 'Never'}</TD>
                    <TD className="text-fg-muted">{t.expires_at ? formatDate(t.expires_at) : 'Never'}</TD>
                    <TD>
                      <div className="flex justify-end">
                        {revoked ? (
                          <Badge variant="default">Revoked</Badge>
                        ) : expired ? (
                          <Badge variant="warning">Expired</Badge>
                        ) : (
                          <Button size="sm" variant="ghost" onClick={() => setRevokeTarget(t)}>
                            Revoke
                          </Button>
                        )}
                      </div>
                    </TD>
                  </TR>
                )
              })}
            </tbody>
          </Table>
        )}
      </div>

      <div data-tour="api-tokens-connect">
        <ConnectCard tier={tier} />
      </div>

      {createOpen ? <CreateTokenModal open onClose={() => setCreateOpen(false)} /> : null}

      <ConfirmDialog
        open={!!revokeTarget}
        title="Revoke this token?"
        body={`Anything using "${revokeTarget?.name}" — an AI assistant or script — will immediately lose access. This can't be undone.`}
        confirmLabel="Revoke"
        variant="danger"
        loading={revoke.isPending}
        onCancel={() => setRevokeTarget(null)}
        onConfirm={onRevoke}
      />
    </div>
  )
}
