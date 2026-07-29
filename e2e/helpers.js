import { expect } from '@playwright/test'
import { isRealError } from './routes.js'

/**
 * Shared page interactions.
 *
 * These exist because the same two things — waiting for the app to finish
 * booting, and getting the navigation drawer open — are needed by nearly every
 * spec, and getting either subtly wrong produces flakes that look like product
 * bugs.
 */

/** Collect genuine console errors and uncaught exceptions for the test's lifetime. */
export function watchForErrors(page) {
    const errors = []
    page.on('console', msg => {
        if (msg.type() === 'error' && isRealError(msg.text())) errors.push(msg.text())
    })
    page.on('pageerror', err => errors.push(err.message))
    return errors
}

/** Wait until the app has booted past its loading skeleton. */
export async function settle(page) {
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('main')).toBeVisible({ timeout: 15_000 })
}

/**
 * Open the navigation drawer.
 *
 * The drawer closes itself whenever the route changes. Clicking the hamburger
 * immediately after a navigation therefore races that effect: the click opens
 * the drawer, the pending effect closes it again, and the next step waits
 * forever on a link that is no longer in the DOM. Asserting the drawer is
 * actually open — and re-clicking if it is not — removes the race rather than
 * papering over it with a sleep.
 */
export async function openMenu(page) {
    const drawer = page.getByRole('dialog', { name: 'Menu' })
    if (await drawer.isVisible().catch(() => false)) return drawer

    const hamburger = page.getByRole('button', { name: 'Open menu', exact: true })

    await expect(async () => {
        if (await drawer.isVisible().catch(() => false)) return
        await hamburger.click({ timeout: 2_000 })
        await expect(drawer).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 15_000 })

    return drawer
}

/** Navigate by clicking a drawer link, the way a user would. */
export async function navigateVia(page, label, expectedUrl) {
    const drawer = await openMenu(page)
    await drawer.getByRole('link', { name: label, exact: false }).first().click()
    await expect(page).toHaveURL(expectedUrl)
    await settle(page)
}

/** Sign out through the drawer. */
export async function signOutVia(page) {
    const drawer = await openMenu(page)
    await drawer.getByRole('button', { name: /sign out/i }).click()
}

/**
 * A small valid JPEG, for upload flows.
 * Generated rather than committed so the repo carries no binary fixtures.
 */
export const TEST_JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
    'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA' +
    'AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
    'base64'
)

/** A tiny valid PNG. */
export const TEST_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
)

/** Attach a file to the first file input on the page. */
export async function attachFile(page, { name = 'photo.jpg', mimeType = 'image/jpeg', buffer = TEST_JPEG } = {}) {
    const input = page.locator('input[type="file"]').first()
    await input.setInputFiles({ name, mimeType, buffer })
}
