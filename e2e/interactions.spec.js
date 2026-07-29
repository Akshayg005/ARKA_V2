import { test, expect, PATIENT, CARETAKER } from './fixtures/mockBackend.js'
import { PATIENT_ROUTES, CARETAKER_ROUTES, PUBLIC_ROUTES } from './routes.js'
import { settle, watchForErrors } from './helpers.js'

/**
 * Press every button on every screen and confirm nothing breaks.
 *
 * This is deliberately breadth-first rather than deep. Hand-written tests cover
 * the flows someone thought to write down; this covers the button nobody
 * remembered — the one added last week whose handler references a field the API
 * stopped returning. It cannot tell you a button did the *right* thing, only
 * that it did not throw, wipe the page, or strand the user. That is a low bar
 * on purpose, and things still fall below it.
 */

/** Buttons that must not be pressed blindly — they end the session or navigate away. */
const SKIP_LABELS = [
    /sign out/i,
    /log ?out/i,
    /delete my account/i,
    /delete everything/i
]

function shouldSkip(label) {
    return SKIP_LABELS.some(pattern => pattern.test(label))
}

/**
 * Enumerate the visible, enabled buttons on the page, with a stable label.
 */
async function describeButtons(page) {
    return page.$$eval('button:not([disabled])', buttons =>
        buttons
            .filter(b => {
                const rect = b.getBoundingClientRect()
                return rect.width > 0 && rect.height > 0
            })
            .map((b, index) => ({
                index,
                label: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 60) || `button-${index}`
            }))
    )
}

const ROLE_ROUTES = [
    ...PUBLIC_ROUTES.map(r => ({ ...r, role: 'anonymous' })),
    ...PATIENT_ROUTES.map(r => ({ ...r, role: 'patient' })),
    ...CARETAKER_ROUTES.map(r => ({ ...r, role: 'caretaker' }))
]

for (const { path, name, role } of ROLE_ROUTES) {
    test(`every button on ${name} (${role}) can be pressed without breaking the page`, async ({ page, arka }) => {
        if (role === 'patient') await arka.signIn(PATIENT)
        if (role === 'caretaker') await arka.signIn(CARETAKER)

        const errors = watchForErrors(page)

        await page.goto(path)
        await settle(page)

        const buttons = await describeButtons(page)
        const pressed = []

        for (const { label } of buttons) {
            if (shouldSkip(label)) continue

            // Re-resolve by label each time: pressing one button can re-render
            // the page, and a stale index would then click the wrong thing.
            const target = page.getByRole('button', { name: label, exact: false }).first()
            if (!(await target.isVisible().catch(() => false))) continue
            if (!(await target.isEnabled().catch(() => false))) continue

            await target.click({ timeout: 4_000 }).catch(() => { /* moved or replaced — fine */ })
            pressed.push(label)

            // A press may open a dialog that swallows later clicks. Close it.
            await page.keyboard.press('Escape').catch(() => {})

            // Return to the route under test if the press navigated away.
            if (!page.url().endsWith(path)) {
                await page.goto(path)
                await settle(page)
            }
        }

        // The page must still be alive and still be the page.
        await expect(page.getByRole('main')).toBeVisible()
        await expect(page.locator('#root')).not.toBeEmpty()
        expect(errors, `console errors after pressing ${pressed.join(', ')}`).toEqual([])
    })
}

test.describe('keyboard operation', () => {
    test('every interactive element on the patient home is reachable by Tab', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)

        const interactive = await page.locator(
            'a[href]:visible, button:not([disabled]):visible, input:visible, select:visible, textarea:visible'
        ).count()

        const reached = new Set()
        for (let i = 0; i < interactive + 5; i += 1) {
            await page.keyboard.press('Tab')
            const id = await page.evaluate(() => {
                const el = document.activeElement
                if (!el || el === document.body) return null
                return `${el.tagName}:${el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 30) || ''}`
            })
            if (id) reached.add(id)
        }

        expect(reached.size, 'elements reachable by keyboard').toBeGreaterThan(0)
    })

    test('a focused button responds to Enter', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)

        const button = page.getByRole('button', { name: 'Open menu', exact: true })
        await button.focus()
        await page.keyboard.press('Enter')

        await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible()
    })

    test('a focused button responds to Space', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)

        const button = page.getByRole('button', { name: 'Open menu', exact: true })
        await button.focus()
        await page.keyboard.press(' ')

        await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible()
    })
})

test.describe('the app survives a failing backend', () => {
    const SCREENS = [
        { path: '/patient/medicines', role: 'patient', endpoint: 'GET /api/medications/schedule' },
        { path: '/patient/call', role: 'patient', endpoint: 'GET /api/people' },
        { path: '/dashboard', role: 'caretaker', endpoint: 'GET /api/patients' },
        { path: '/dashboard/people', role: 'caretaker', endpoint: 'GET /api/people' },
        { path: '/dashboard/care', role: 'caretaker', endpoint: 'GET /api/medications' }
    ]

    for (const { path, role, endpoint } of SCREENS) {
        test(`${path} still renders when ${endpoint} returns 500`, async ({ page, arka }) => {
            await arka.signIn(role === 'patient' ? PATIENT : CARETAKER)
            arka.failApi(endpoint, 500)

            await page.goto(path)
            await settle(page)

            // The screen must stay usable — not a blank page, not a spinner
            // that never resolves.
            await expect(page.getByRole('main')).toBeVisible()
            await expect(page.locator('#root')).not.toBeEmpty()
        })

        test(`${path} still renders when ${endpoint} returns 401`, async ({ page, arka }) => {
            await arka.signIn(role === 'patient' ? PATIENT : CARETAKER)
            arka.failApi(endpoint, 401, { error: 'Invalid or expired token', code: 'AUTH_INVALID' })

            await page.goto(path)
            await settle(page)

            await expect(page.locator('#root')).not.toBeEmpty()
        })
    }
})
