import AxeBuilder from '@axe-core/playwright'
import { test, expect, PATIENT, CARETAKER } from './fixtures/mockBackend.js'
import { PUBLIC_ROUTES, PATIENT_ROUTES, CARETAKER_ROUTES } from './routes.js'
import { settle, openMenu } from './helpers.js'

/**
 * Accessibility scanning with axe-core.
 *
 * This matters more here than in most apps. SmritiSetu's users are older, often have
 * impaired vision, and increasingly navigate by voice or by habit rather than
 * by reading. A contrast failure or an unlabelled control is not a lint warning
 * on this product — it is the feature not working for the person it is for.
 *
 * Scans run at WCAG 2.1 AA. Nothing is suppressed: an exception would need to
 * be argued for in a comment here, and none has been.
 */

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

function scanner(page) {
    return new AxeBuilder({ page }).withTags(WCAG_TAGS)
}

/** Render violations so a failure names the element instead of a rule id. */
function describe(violations) {
    return violations.map(v => ({
        rule: v.id,
        impact: v.impact,
        help: v.help,
        elements: v.nodes.slice(0, 3).map(n => n.html.slice(0, 120))
    }))
}

const ROLE_ROUTES = [
    ...PUBLIC_ROUTES.map(r => ({ ...r, role: 'anonymous' })),
    ...PATIENT_ROUTES.map(r => ({ ...r, role: 'patient' })),
    ...CARETAKER_ROUTES.map(r => ({ ...r, role: 'caretaker' }))
]

test.describe('WCAG 2.1 AA', () => {
    for (const { path, name, role } of ROLE_ROUTES) {
        test(`${name} (${role}) has no violations`, async ({ page, arka }) => {
            if (role === 'patient') await arka.signIn(PATIENT)
            if (role === 'caretaker') await arka.signIn(CARETAKER)

            await page.goto(path)
            await settle(page)

            const { violations } = await scanner(page).analyze()

            expect(describe(violations), `axe violations on ${path}`).toEqual([])
        })
    }
})

test.describe('states that only appear after interaction', () => {
    test('the navigation drawer is accessible when open', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)
        await openMenu(page)

        const { violations } = await scanner(page).analyze()

        expect(describe(violations), 'axe violations with the drawer open').toEqual([])
    })

    test('the signup form is accessible', async ({ page }) => {
        await page.goto('/login')
        await settle(page)
        await page.getByRole('button', { name: /create one/i }).click()

        const { violations } = await scanner(page).analyze()

        expect(describe(violations), 'axe violations on the signup form').toEqual([])
    })

    test('the caretaker signup variant is accessible', async ({ page }) => {
        await page.goto('/login')
        await settle(page)
        await page.getByRole('button', { name: /create one/i }).click()
        await page.getByRole('button', { name: /caretaker/i }).click()

        const { violations } = await scanner(page).analyze()

        expect(describe(violations), 'axe violations on caretaker signup').toEqual([])
    })

    test('a form showing validation errors is accessible', async ({ page }) => {
        await page.goto('/login')
        await settle(page)
        await page.getByRole('button', { name: /create one/i }).click()
        await page.getByLabel(/full name/i).fill('Pat Ient')
        await page.getByLabel('Email').fill('new@arka.test')
        await page.getByLabel('Password', { exact: true }).fill('password123')
        await page.getByLabel(/emergency contact name/i).fill('   ')
        await page.getByLabel(/emergency contact number/i).fill('   ')
        await page.getByRole('button', { name: /create account/i }).click()

        const { violations } = await scanner(page).analyze()

        expect(describe(violations), 'axe violations with errors shown').toEqual([])
    })

    test('the add-person dialog is accessible', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard/people')
        await settle(page)
        await page.getByRole('button', { name: /add (a )?person|new person/i }).first().click()

        const { violations } = await scanner(page).analyze()

        expect(describe(violations), 'axe violations in the add-person dialog').toEqual([])
    })
})

test.describe('landmarks and structure', () => {
    for (const { path, name, role } of ROLE_ROUTES) {
        test(`${name} (${role}) has exactly one main landmark`, async ({ page, arka }) => {
            if (role === 'patient') await arka.signIn(PATIENT)
            if (role === 'caretaker') await arka.signIn(CARETAKER)

            await page.goto(path)
            await settle(page)

            await expect(page.locator('main')).toHaveCount(1)
        })

        test(`${name} (${role}) has exactly one level-1 heading`, async ({ page, arka }) => {
            if (role === 'patient') await arka.signIn(PATIENT)
            if (role === 'caretaker') await arka.signIn(CARETAKER)

            await page.goto(path)
            await settle(page)

            // More than one h1 leaves a screen-reader user with no single
            // answer to "what page am I on".
            await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
        })
    }

    test('the document declares its language', async ({ page }) => {
        await page.goto('/')

        await expect(page.locator('html')).toHaveAttribute('lang', /^en/)
    })

    test('the page has a descriptive title', async ({ page }) => {
        await page.goto('/')

        await expect(page).toHaveTitle(/SmritiSetu/)
    })
})

test.describe('focus is always visible', () => {
    test('a keyboard user can see where they are', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)

        await page.keyboard.press('Tab')
        await page.keyboard.press('Tab')

        const hasVisibleFocus = await page.evaluate(() => {
            const el = document.activeElement
            if (!el || el === document.body) return false
            const style = getComputedStyle(el)
            // Any of these is a legitimate way to show focus.
            return style.outlineStyle !== 'none'
                || parseFloat(style.outlineWidth) > 0
                || style.boxShadow !== 'none'
                || style.borderColor !== getComputedStyle(document.body).borderColor
        })

        expect(hasVisibleFocus, 'focused element has no visible indicator').toBe(true)
    })
})

test.describe('touch targets', () => {
    // WCAG 2.1 AA asks for 44x44 CSS pixels. For an audience with reduced fine
    // motor control this is a floor, not a target.
    test('every button on the patient home is large enough to hit', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)

        const undersized = await page.$$eval('button:not([disabled]), a[href]', elements =>
            elements
                .filter(el => {
                    const rect = el.getBoundingClientRect()
                    return rect.width > 0 && rect.height > 0
                        && (rect.width < 44 || rect.height < 44)
                })
                .map(el => ({
                    label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40),
                    size: `${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`
                }))
        )

        expect(undersized, 'controls smaller than 44x44 CSS pixels').toEqual([])
    })
})
