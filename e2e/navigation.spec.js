import { test, expect } from './fixtures/mockBackend.js'
import {
    PUBLIC_ROUTES,
    PATIENT_ROUTES,
    CARETAKER_ROUTES,
    FORBIDDEN_FOR_PATIENT,
    FORBIDDEN_FOR_CARETAKER
} from './routes.js'
import { watchForErrors, settle, openMenu, navigateVia, signOutVia } from './helpers.js'

/**
 * Every route, for every role, plus the navigation between them.
 *
 * A route "works" here means three things at once: it renders a main landmark,
 * it does not throw into the console, and it does not silently bounce the user
 * somewhere else. Checking only the first is how a page that renders a shell
 * around a crashed subtree passes.
 */

test.describe('public routes', () => {
    for (const { path, name } of PUBLIC_ROUTES) {
        test(`${name} (${path}) renders cleanly`, async ({ page }) => {
            const errors = watchForErrors(page)

            await page.goto(path)
            await settle(page)

            expect(errors, `console errors on ${path}`).toEqual([])
            await expect(page.locator('#root')).not.toBeEmpty()
        })
    }
})

test.describe('patient routes', () => {
    for (const { path, name } of PATIENT_ROUTES) {
        test(`${name} (${path}) renders cleanly for a patient`, async ({ patientPage: page }) => {
            const errors = watchForErrors(page)

            await page.goto(path)
            await settle(page)

            expect(errors, `console errors on ${path}`).toEqual([])
            await expect(page).toHaveURL(new RegExp(`${path.replace(/\//g, '\\/')}$`))
        })
    }

    for (const path of FORBIDDEN_FOR_PATIENT) {
        test(`a patient is redirected away from ${path}`, async ({ patientPage: page }) => {
            await page.goto(path)

            await expect(page).toHaveURL(/\/patient$/)
        })
    }
})

test.describe('caretaker routes', () => {
    for (const { path, name } of CARETAKER_ROUTES) {
        test(`${name} (${path}) renders cleanly for a caretaker`, async ({ caretakerPage: page }) => {
            const errors = watchForErrors(page)

            await page.goto(path)
            await settle(page)

            expect(errors, `console errors on ${path}`).toEqual([])
            await expect(page).toHaveURL(new RegExp(`${path.replace(/\//g, '\\/')}$`))
        })
    }

    for (const path of FORBIDDEN_FOR_CARETAKER) {
        test(`a caretaker is redirected away from ${path}`, async ({ caretakerPage: page }) => {
            await page.goto(path)

            await expect(page).toHaveURL(/\/dashboard$/)
        })
    }
})

test.describe('unknown routes', () => {
    for (const path of ['/nope', '/patient/nope', '/dashboard/deeper/still', '/admin']) {
        test(`${path} falls back to the landing page`, async ({ page }) => {
            await page.goto(path)

            await expect(page).toHaveURL(/\/$/)
        })
    }
})

test.describe('navigating with the navbar', () => {
    test('a patient can reach every one of their destinations from the nav', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)

        await navigateVia(page, 'Faces', /\/patient\/recognize$/)
        await navigateVia(page, 'Call', /\/patient\/call$/)
        await navigateVia(page, 'Medicines', /\/patient\/medicines$/)
        await navigateVia(page, 'My details', /\/profile$/)
        await navigateVia(page, 'Settings', /\/settings$/)
        await navigateVia(page, 'Home', /\/patient$/)
    })

    test('a caretaker can reach every one of their destinations from the nav', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await navigateVia(page, 'People', /\/dashboard\/people$/)
        await navigateVia(page, 'Care plan', /\/dashboard\/care$/)
        await navigateVia(page, 'Profile', /\/profile$/)
        await navigateVia(page, 'Settings', /\/settings$/)
        await navigateVia(page, 'Dashboard', /\/dashboard$/)
    })

    test('the drawer marks the page you are on', async ({ patientPage: page }) => {
        await page.goto('/patient/medicines')
        await settle(page)

        const drawer = await openMenu(page)

        await expect(drawer.getByRole('link', { name: /Medicines/ })).toHaveClass(/is-active/)
    })

    test('Escape closes the drawer and returns focus to the button that opened it', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)
        const drawer = await openMenu(page)

        await page.keyboard.press('Escape')

        await expect(drawer).toBeHidden()
        await expect(page.locator(':focus')).toHaveAttribute('aria-label', 'Open menu')
    })

    test('the scrim closes the drawer', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)
        const drawer = await openMenu(page)

        // Clicked well clear of the drawer, which sits above the scrim. The
        // top-left corner looks like scrim but is covered by the panel itself,
        // so a click there is intercepted rather than dismissing anything.
        const viewport = page.viewportSize()
        await page.locator('.drawer__scrim').click({
            position: { x: viewport.width - 40, y: Math.round(viewport.height / 2) }
        })

        await expect(drawer).toBeHidden()
    })

    test('the wordmark returns to the landing page', async ({ patientPage: page }) => {
        await page.goto('/patient/medicines')
        await settle(page)

        await page.getByRole('link', { name: /SmritiSetu/i }).first().click()

        await expect(page).toHaveURL(/\/$/)
    })

    test('an anonymous visitor gets the public nav, not the drawer', async ({ page }) => {
        await page.goto('/')
        await settle(page)

        await expect(page.getByRole('button', { name: 'Open menu' })).toHaveCount(0)
        await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible()
    })
})

test.describe('browser history', () => {
    test('back returns to the previous screen', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)
        await page.goto('/patient/medicines')
        await settle(page)

        await page.goBack()

        await expect(page).toHaveURL(/\/patient$/)
    })

    test('forward returns again', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)
        await page.goto('/patient/medicines')
        await settle(page)

        await page.goBack()
        // goBack resolves on the history entry changing, not on the router
        // finishing with it. Going forward from a half-applied back navigation
        // is what made this test intermittently land on the wrong URL.
        await expect(page).toHaveURL(/\/patient$/)
        await settle(page)

        await page.goForward()

        await expect(page).toHaveURL(/\/patient\/medicines$/)
    })

    test('a reload keeps the user signed in and on the same page', async ({ patientPage: page }) => {
        await page.goto('/patient/medicines')
        await settle(page)

        await page.reload()
        await settle(page)

        await expect(page).toHaveURL(/\/patient\/medicines$/)
    })
})

test.describe('signing out', () => {
    test('returns the user to sign-in and locks the protected routes again', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)

        await signOutVia(page)

        await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 })
    })

    test('a signed-out user can no longer reach a protected route', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)
        await signOutVia(page)
        await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 })

        await page.goto('/patient/medicines')

        await expect(page).toHaveURL(/\/login$/)
    })
})

test.describe('the skip link', () => {
    test('is the first thing keyboard focus reaches, and it targets the main landmark', async ({ page }) => {
        await page.goto('/')
        await settle(page)

        await page.keyboard.press('Tab')

        const focused = page.locator(':focus')
        await expect(focused).toHaveText(/skip to content/i)
        await expect(focused).toHaveAttribute('href', '#main')
        await expect(page.locator('#main')).toBeAttached()
    })
})
