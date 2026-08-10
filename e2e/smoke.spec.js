import { test, expect, FIXTURES } from './fixtures/mockBackend.js'

/**
 * Proves the harness itself works before anything is built on it: the app
 * boots, the mocked session is accepted, and each role lands where it should.
 * If this file fails, nothing else in the suite means anything.
 */

test('the landing page renders for an anonymous visitor', async ({ page }) => {
    await page.goto('/')

    await expect(page).toHaveTitle(/SmritiSetu/i)
    await expect(page.locator('#root')).not.toBeEmpty()
})

test('an anonymous visitor is sent to sign in from a protected route', async ({ page }) => {
    await page.goto('/patient')

    await expect(page).toHaveURL(/\/login$/)
})

test('a signed-in patient reaches their home screen', async ({ patientPage: page }) => {
    await page.goto('/patient')

    await expect(page).toHaveURL(/\/patient$/)
    await expect(page.getByRole('main')).toBeVisible()
})

test('a signed-in caretaker reaches the dashboard', async ({ caretakerPage: page }) => {
    await page.goto('/dashboard')

    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByRole('main')).toBeVisible()
})

test('the backend is reached through the mock, not the network', async ({ patientPage: page, arka }) => {
    await page.goto('/patient')
    await page.waitForLoadState('networkidle')

    expect(arka.calls.length).toBeGreaterThan(0)
})

test('the patient profile drives what is on screen', async ({ patientPage: page }) => {
    await page.goto('/profile')

    await expect(page.getByText(FIXTURES.PATIENT.full_name).first()).toBeVisible()
})

test('no request escapes to the real Supabase project', async ({ patientPage: page }) => {
    const escaped = []
    page.on('requestfailed', r => escaped.push(r.url()))

    await page.goto('/patient')
    await page.waitForLoadState('networkidle')

    expect(escaped.filter(u => u.includes('supabase.co'))).toEqual([])
})
