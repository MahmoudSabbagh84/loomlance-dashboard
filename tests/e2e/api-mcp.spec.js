import { test, expect } from '@playwright/test'

// The `api` + `mcp` edge functions aren't deployed yet (deploy + the OWNER_JWT_SIGNING_KEY function secret
// are owner steps done after this task). Until then every assertion below would fail against a
// live app, so the whole spec is gated behind an explicit opt-in — `npx playwright test` stays
// green pre-deploy, and the owner un-skips with `API_MCP_LIVE=1` once the functions are live.
const LIVE = !!process.env.API_MCP_LIVE

const EMAIL = process.env.E2E_USER_EMAIL || 'test@loomlance.local'
const PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

// Supabase's real function-invocation host is <VITE_SUPABASE_URL>/functions/v1/<name> (see
// src/lib/apiConnect.js), not the legacy <ref>.functions.supabase.co form the original brief used.
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://zbipqfsqxnvrzhpdjvvy.supabase.co'
const API_BASE = `${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/api/v1`

test.describe('API + MCP e2e', () => {
  test.skip(!LIVE, 'requires deployed api/mcp functions + OWNER_JWT_SIGNING_KEY; run with API_MCP_LIVE=1 after deploy')

  test('mint tokens in the UI, exercise the gate over HTTP, revoke -> 401', async ({ page, request }) => {
    const stamp = Date.now()
    const rwName = `ZZ-e2e-rw-${stamp}`
    const roName = `ZZ-e2e-ro-${stamp}`

    await page.goto('/login')
    await page.locator('#email').fill(EMAIL)
    await page.locator('#password').fill(PASSWORD)
    await page.getByRole('button', { name: /sign in/i }).click()
    await expect(page).toHaveURL('/')

    // A fresh browser context is always a "first visit", so the tab's guided tour would auto-start
    // and its overlay intercept clicks. The tour has its own unit tests; mark it seen here.
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k))
      const userId = key && JSON.parse(localStorage.getItem(key))?.user?.id
      if (userId) localStorage.setItem(`loomlance.tour.api-tokens.${userId}`, 'seen')
    })

    await page.goto('/profile?tab=api')
    await expect(page.getByRole('button', { name: 'Create token' })).toBeVisible()

    // 1. Create a read-write token via the modal; capture the one-time secret.
    await page.getByRole('button', { name: 'Create token' }).click()
    let dialog = page.getByRole('dialog')
    await dialog.getByLabel('Name').fill(rwName)
    await dialog.getByRole('radio', { name: /read & write/i }).click()
    await dialog.getByRole('button', { name: 'Create token' }).click()
    const rwSecret = await dialog.getByLabel('Your token').inputValue()
    expect(rwSecret).toMatch(/^lmnc_rw_/)
    await dialog.getByRole('button', { name: 'Done' }).click()

    // 2. GET /me with the RW bearer -> tier_2, and the tool list includes a tier-2-only tool.
    const meRes = await request.get(`${API_BASE}/me`, {
      headers: { Authorization: `Bearer ${rwSecret}` },
    })
    expect(meRes.ok()).toBeTruthy()
    const me = await meRes.json()
    expect(me.tier).toBe('tier_2')
    expect(me.tools).toContain('list_expenses')

    // 2b. A real data call. /me never touches the database; this one runs under the owner JWT the
    // The API mints its owner JWT with OWNER_JWT_SIGNING_KEY, so a missing or unimported key shows up here as a 502 (2026-12-09 smoke test).
    const clientsRes = await request.get(`${API_BASE}/clients`, {
      headers: { Authorization: `Bearer ${rwSecret}` },
    })
    expect(clientsRes.status()).toBe(200)
    expect(Array.isArray(await clientsRes.json())).toBe(true)

    // 3. Create a read-only token; a write call must be gated with 403.
    await page.getByRole('button', { name: 'Create token' }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByLabel('Name').fill(roName)
    await dialog.getByRole('radio', { name: /read-only/i }).click()
    await dialog.getByRole('button', { name: 'Create token' }).click()
    const roSecret = await dialog.getByLabel('Your token').inputValue()
    expect(roSecret).toMatch(/^lmnc_ro_/)
    await dialog.getByRole('button', { name: 'Done' }).click()

    const writeRes = await request.post(`${API_BASE}/clients`, {
      headers: { Authorization: `Bearer ${roSecret}` },
      data: { name: 'ZZ-e2e-should-be-denied' },
    })
    expect(writeRes.status()).toBe(403)

    // 4. Revoke the RW token in the UI; GET /me with it now 401s.
    const rwRow = page.getByRole('row', { name: new RegExp(rwName) })
    await rwRow.getByRole('button', { name: 'Revoke' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click()
    await expect(rwRow.getByText('Revoked')).toBeVisible()

    const revokedRes = await request.get(`${API_BASE}/me`, {
      headers: { Authorization: `Bearer ${rwSecret}` },
    })
    expect(revokedRes.status()).toBe(401)

    // 5. Cleanup: revoke the RO token too so no active ZZ- tokens linger after the run.
    const roRow = page.getByRole('row', { name: new RegExp(roName) })
    await roRow.getByRole('button', { name: 'Revoke' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click()
    await expect(roRow.getByText('Revoked')).toBeVisible()
  })
})
