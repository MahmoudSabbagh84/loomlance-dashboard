export const FEATURES = Object.freeze({
  CUSTOM_BRANDING: 'custom_branding',
  RECURRING_INVOICES: 'recurring_invoices',
  TIME_TRACKING: 'time_tracking',
  EXPENSES: 'expenses',
  REPORTS: 'reports',
  GITHUB: 'github',
  CHANGE_REQUESTS: 'change_requests',
  VAULT: 'vault',
})

export const TIER_LIMITS = Object.freeze({
  free: {
    maxActiveProjects: 1,
    features: new Set([]),
  },
  tier_1: {
    maxActiveProjects: 5,
    features: new Set([
      FEATURES.CUSTOM_BRANDING,
      FEATURES.RECURRING_INVOICES,
      FEATURES.TIME_TRACKING,
      FEATURES.GITHUB,
      FEATURES.CHANGE_REQUESTS,
      FEATURES.VAULT,
    ]),
  },
  tier_2: {
    maxActiveProjects: Infinity,
    features: new Set([
      FEATURES.CUSTOM_BRANDING,
      FEATURES.RECURRING_INVOICES,
      FEATURES.TIME_TRACKING,
      FEATURES.EXPENSES,
      FEATURES.REPORTS,
      FEATURES.GITHUB,
      FEATURES.CHANGE_REQUESTS,
      FEATURES.VAULT,
    ]),
  },
})

export function canCreateProject(tier, currentActiveCount) {
  const limit = TIER_LIMITS[tier]?.maxActiveProjects ?? 0
  return currentActiveCount < limit
}

export function hasFeature(tier, feature) {
  return TIER_LIMITS[tier]?.features.has(feature) ?? false
}

// Mirrors supabase/functions/_shared/tier.ts isPaidTier — used for gates that aren't tied to a
// single FEATURES flag (e.g. the API/MCP tab, which every paid plan gets, not a specific add-on).
export const PAID_TIERS = ['tier_1', 'tier_2']
export function isPaidTier(tier) {
  return tier === 'tier_1' || tier === 'tier_2'
}

// Marketing plan names map to internal tiers: Freelancer = tier_1, Studio = tier_2
// (Solo = free; Agency = tier_3, coming soon). Keep upgrade copy in marketing terms.
export const UPGRADE_COPY = Object.freeze({
  active_projects: {
    title: 'You’ve hit your project limit',
    body: (tier) =>
      tier === 'free'
        ? 'Solo includes 1 active project. Upgrade to Freelancer for 5, or Studio for unlimited.'
        : 'Freelancer includes 5 active projects. Upgrade to Studio for unlimited.',
  },
  [FEATURES.CUSTOM_BRANDING]: {
    title: 'Brand your invoices',
    body: () => 'Add your logo, accent color, and custom footer. Available on Freelancer and Studio.',
  },
  [FEATURES.RECURRING_INVOICES]: {
    title: 'Automate monthly billing',
    body: () => 'Set up recurring invoices that send themselves. Available on Freelancer and Studio.',
  },
  [FEATURES.TIME_TRACKING]: {
    title: 'Track billable hours',
    body: () => 'Built-in timer and manual entries; generate invoices from tracked time. Freelancer and Studio.',
  },
  [FEATURES.EXPENSES]: {
    title: 'Track expenses with receipts',
    body: () => 'Log expenses by category and project; upload receipts. Available on Studio.',
  },
  [FEATURES.REPORTS]: {
    title: 'Run revenue and P&L reports',
    body: () => 'Detailed reporting on revenue, profit & loss, aging, and time. Available on Studio.',
  },
  [FEATURES.GITHUB]: {
    title: 'Connect your GitHub repos',
    body: () => 'Mirror repo issues onto your board and complete tasks from commit messages. Available on Freelancer and Studio.',
  },
  [FEATURES.CHANGE_REQUESTS]: {
    title: 'Bill scope creep, cleanly',
    body: () => 'Send clients an approvable change request, then turn it into an invoice in one click. Available on Freelancer and Studio.',
  },
  [FEATURES.VAULT]: {
    title: 'Store secrets securely',
    body: () => 'An encrypted vault for API keys, .env files, and client logins. Available on Freelancer and Studio.',
  },
  // Not a FEATURES.* flag (see isPaidTier above) — every paid plan gets the API/MCP surface, so
  // this key is used directly as the UpgradeCard `feature` prop rather than added to FEATURES
  // (which must stay byte-identical to the edge copy — see api-core/featuresSync.test.ts).
  api_access: {
    title: 'Connect an AI assistant',
    body: () => 'Wire LoomLance into Claude, Cursor, or your own scripts over a personal-access-token API and MCP server. Available on Freelancer and Studio.',
  },
})

export function getSplashUpgradeUrl(target) {
  const base = import.meta.env.VITE_SPLASH_URL || 'https://splash.loomlance.com'
  return `${base}/pricing?upgrade=${encodeURIComponent(target ?? 'tier_1')}`
}
