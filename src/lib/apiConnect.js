// Connection details for the Settings -> API & MCP tab. URLs are derived, never hard-coded
// against a specific project; tool groups are computed from the account's own tier so the UI
// can never claim access the backend gate wouldn't actually grant.
import { hasFeature, FEATURES } from '@/lib/tier'

const CUSTOM_DOMAIN = 'https://api.loomlance.com'

// Supabase's actual function invocation URL (per @supabase/supabase-js + docs) is
// <VITE_SUPABASE_URL>/functions/v1/<name> — NOT <ref>.functions.supabase.co. Derive the
// functions base straight from VITE_SUPABASE_URL so it always matches the real host.
export function getFunctionsBase() {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || ''
  return supabaseUrl ? `${supabaseUrl.replace(/\/$/, '')}/functions/v1` : null
}

export function getMcpUrl() {
  const base = getFunctionsBase()
  return { stable: `${CUSTOM_DOMAIN}/mcp`, live: base ? `${base}/mcp` : null }
}

// The REST edge function (supabase/functions/api/index.ts) is mounted at /functions/v1/api and
// strips a leading /api segment off its own pathname, so /functions/v1/api/v1/... is the correct
// invocation shape — the function name IS "api", and "v1" is the API's own version prefix.
export function getRestBaseUrl() {
  const base = getFunctionsBase()
  return { stable: `${CUSTOM_DOMAIN}/v1`, live: base ? `${base}/api/v1` : null }
}

// Always-on core, available to every connected paid account (feature: null in the registry).
const CORE_GROUP = { label: 'Clients, projects & tasks', detail: 'list + create/update' }
const CORE_GROUP_2 = { label: 'Contracts & invoices', detail: 'read + draft-only creation' }

// Mirrors the capability groups in supabase/functions/_shared/api-core/capabilities/*.ts —
// each entry is gated by the same FEATURES key the edge gate enforces, so this list can never
// promise more than the account's tier actually unlocks.
const FEATURE_GROUPS = [
  { feature: FEATURES.TIME_TRACKING, label: 'Time tracking', detail: 'log time + generate invoices from it' },
  { feature: FEATURES.CHANGE_REQUESTS, label: 'Change requests', detail: 'list + create as draft' },
  { feature: FEATURES.GITHUB, label: 'GitHub repos & issues', detail: 'read-only' },
  { feature: FEATURES.RECURRING_INVOICES, label: 'Recurring invoice templates', detail: 'read-only' },
  { feature: FEATURES.VAULT, label: 'Vault entries', detail: 'metadata only — secrets are never returned' },
  { feature: FEATURES.EXPENSES, label: 'Expenses (Studio)', detail: 'log + generate invoices from them' },
  { feature: FEATURES.REPORTS, label: 'Reports (Studio)', detail: 'revenue, P&L, aging, time — read-only' },
]

export function getEnabledToolGroups(tier) {
  return [
    CORE_GROUP,
    CORE_GROUP_2,
    ...FEATURE_GROUPS.filter((g) => hasFeature(tier, g.feature)),
  ]
}
