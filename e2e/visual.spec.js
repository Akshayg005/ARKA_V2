import fs from 'node:fs'
import path from 'node:path'

import { test, expect, PATIENT, CARETAKER } from './fixtures/mockBackend.js'
import { PUBLIC_ROUTES, PATIENT_ROUTES, CARETAKER_ROUTES } from './routes.js'
import { settle, openMenu } from './helpers.js'

/**
 * Visual regression.
 *
 * Screenshots are only useful if the only thing that can change them is a real
 * change. Everything non-deterministic is pinned first: the clock, animations,
 * caret blink, and web fonts (which the fixture stubs, so the browser falls
 * back to a local family that renders identically run to run).
 *
 * On a first run these snapshots do not exist and Playwright writes them, so
 * the run reports failure. That is correct — review the images, commit them,
 * and from then on a diff means someone changed the UI.
 */

// ---------------------------------------------------------------------------
// Baselines are per-platform, and only exist for the platform they were taken
// on.
//
// Playwright suffixes every snapshot with the OS — landing-anonymous-chromium-
// win32.png — because identical markup does not render identically across
// platforms. Font hinting and subpixel antialiasing differ enough that
// comparing a Windows baseline against a Linux render fails on text that
// nothing has touched.
//
// So the suite runs wherever baselines exist and stands down where they do
// not, rather than reporting a difference it cannot attribute to a change.
// To add another platform, run `npm run e2e:visual:update` on it and commit
// what appears in e2e/visual.spec.js-snapshots/.
// ---------------------------------------------------------------------------
// __dirname, not import.meta.url: Playwright transpiles these specs to CJS
// (the project is not "type": "module"), and import.meta is a syntax error in
// the output even on a line that never runs.
const SNAPSHOT_DIR = path.join(__dirname, 'visual.spec.js-snapshots')

const hasBaselines = fs.existsSync(SNAPSHOT_DIR)
    && fs.readdirSync(SNAPSHOT_DIR).some(f => f.endsWith(`-${process.platform}.png`))

test.skip(
    !hasBaselines,
    `No visual baselines for ${process.platform}. `
    + `Generate them with "npm run e2e:visual:update" on this platform and commit them.`
)

// A fixed instant, so anything rendering a date or a relative time is stable.
const FROZEN_TIME = new Date('2026-07-28T09:30:00Z')

test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(FROZEN_TIME)

    await page.addStyleTag({
        content: `
            *, *::before, *::after {
                animation-duration: 0s !important;
                animation-delay: 0s !important;
                transition-duration: 0s !important;
                transition-delay: 0s !important;
                caret-color: transparent !important;
            }
            /* The skeleton shimmer never settles, so it would diff every run. */
            .skeleton, [class*="skeleton"] { animation: none !important; }
        `
    })
})

const ROLE_ROUTES = [
    ...PUBLIC_ROUTES.map(r => ({ ...r, role: 'anonymous' })),
    ...PATIENT_ROUTES.map(r => ({ ...r, role: 'patient' })),
    ...CARETAKER_ROUTES.map(r => ({ ...r, role: 'caretaker' }))
]

test.describe('full page', () => {
    for (const { path, name, role } of ROLE_ROUTES) {
        test(`${name} (${role})`, async ({ page, arka }) => {
            if (role === 'patient') await arka.signIn(PATIENT)
            if (role === 'caretaker') await arka.signIn(CARETAKER)

            await page.goto(path)
            await settle(page)
            // Let any post-load layout shift finish before capturing.
            await page.waitForTimeout(300)

            await expect(page).toHaveScreenshot(`${name}-${role}.png`, {
                fullPage: true
            })
        })
    }
})

test.describe('components', () => {
    test('the navigation drawer', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)
        const drawer = await openMenu(page)
        await page.waitForTimeout(200)

        await expect(drawer).toHaveScreenshot('drawer-patient.png')
    })

    test('the signup form', async ({ page }) => {
        await page.goto('/login')
        await settle(page)
        await page.getByRole('button', { name: /create one/i }).click()
        await page.waitForTimeout(200)

        await expect(page.locator('form')).toHaveScreenshot('signup-form-patient.png')
    })

    test('the signup form for a caretaker', async ({ page }) => {
        await page.goto('/login')
        await settle(page)
        await page.getByRole('button', { name: /create one/i }).click()
        await page.getByRole('button', { name: /caretaker/i }).click()
        await page.waitForTimeout(200)

        await expect(page.locator('form')).toHaveScreenshot('signup-form-caretaker.png')
    })

    test('a form showing an error', async ({ page, arka }) => {
        arka.failApi('POST /api/auth/login', 401, {
            error: 'Invalid email or password',
            code: 'AUTH_FAILED'
        })
        await page.goto('/login')
        await settle(page)
        await page.getByLabel('Email').fill('patient@arka.test')
        await page.getByLabel('Password', { exact: true }).fill('wrong-password')
        await page.getByRole('button', { name: /sign in/i }).click()
        await expect(page.getByRole('alert')).toBeVisible()

        await expect(page.locator('.panel').first()).toHaveScreenshot('login-error.png')
    })
})

test.describe('responsive layout', () => {
    const SIZES = [
        { name: 'phone', width: 390, height: 844 },
        { name: 'tablet', width: 820, height: 1180 },
        { name: 'desktop', width: 1440, height: 900 }
    ]

    for (const size of SIZES) {
        test(`the patient home at ${size.name}`, async ({ page, arka }) => {
            await arka.signIn(PATIENT)
            await page.setViewportSize({ width: size.width, height: size.height })

            await page.goto('/patient')
            await settle(page)
            await page.waitForTimeout(300)

            await expect(page).toHaveScreenshot(`patient-home-${size.name}.png`, {
                fullPage: true
            })
        })

        test(`the landing page at ${size.name}`, async ({ page }) => {
            await page.setViewportSize({ width: size.width, height: size.height })

            await page.goto('/')
            await settle(page)
            await page.waitForTimeout(300)

            await expect(page).toHaveScreenshot(`landing-${size.name}.png`, {
                fullPage: true
            })
        })
    }
})

test.describe('the page never scrolls sideways', () => {
    // Horizontal overflow on a phone is the most common way a layout breaks and
    // the easiest to miss on a laptop.
    for (const width of [320, 390, 768]) {
        test(`no horizontal overflow at ${width}px`, async ({ page, arka }) => {
            await arka.signIn(PATIENT)
            await page.setViewportSize({ width, height: 800 })

            for (const { path } of PATIENT_ROUTES) {
                await page.goto(path)
                await settle(page)

                const overflow = await page.evaluate(() =>
                    document.documentElement.scrollWidth - document.documentElement.clientWidth
                )

                expect(overflow, `horizontal overflow on ${path} at ${width}px`).toBeLessThanOrEqual(1)
            }
        })
    }
})
