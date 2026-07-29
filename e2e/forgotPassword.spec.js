import { test, expect, PATIENT } from './fixtures/mockBackend.js'
import { settle } from './helpers.js'

/**
 * Resetting a forgotten password, through the browser.
 *
 * The flow is three steps precisely so a wrong code is caught before a new
 * password is typed. These tests hold that shape in place, and check the two
 * outcomes a user actually cares about: being told plainly that an address is
 * not registered, and not being able to reach the password step without a
 * verified code.
 */

const EMAIL = PATIENT.email
const CODE = '123456'

async function openReset(page) {
    await page.goto('/forgot-password')
    await settle(page)
}

/** Complete step one and land on the code entry. */
async function reachCodeStep(page) {
    await openReset(page)
    await page.getByLabel('Email').fill(EMAIL)
    await page.getByRole('button', { name: /send me a code/i }).click()
    await expect(page.getByLabel(/verification code/i)).toBeVisible()
}

test.describe('getting there', () => {
    test('is linked from the sign-in form', async ({ page, arka }) => {
        await page.goto('/login')
        await settle(page)

        await page.getByRole('link', { name: /forgotten your password/i }).click()

        await expect(page).toHaveURL(/\/forgot-password$/)
    })

    // There is no password to have forgotten while creating an account, and the
    // link would only be one more thing to read.
    test('is not offered while signing up', async ({ page, arka }) => {
        await page.goto('/login')
        await settle(page)
        await page.getByRole('button', { name: /create one/i }).click()

        await expect(page.getByRole('link', { name: /forgotten your password/i })).toHaveCount(0)
    })

    test('offers a way back to sign in', async ({ page, arka }) => {
        await openReset(page)

        await page.getByRole('link', { name: /back to sign in/i }).click()

        await expect(page).toHaveURL(/\/login$/)
    })

    test('opens on step one of three', async ({ page, arka }) => {
        await openReset(page)

        await expect(page.getByText(/step 1 of 3/i)).toBeVisible()
    })
})

test.describe('step one: which account', () => {
    test('sends the address to the server', async ({ page, arka }) => {
        await openReset(page)
        await page.getByLabel('Email').fill(EMAIL)
        await page.getByRole('button', { name: /send me a code/i }).click()

        await expect.poll(() => arka.callsTo('POST /api/auth/forgot-password').length).toBe(1)
        expect(arka.callsTo('POST /api/auth/forgot-password')[0].body).toEqual({ email: EMAIL })
    })

    test('moves to the code step once a code has been sent', async ({ page, arka }) => {
        await reachCodeStep(page)

        await expect(page.getByText(/step 2 of 3/i)).toBeVisible()
    })

    // The behaviour asked for: an unknown address is named rather than being
    // met with "check your inbox" for a message that will never arrive.
    test('says plainly when no account exists', async ({ page, arka }) => {
        arka.failApi('POST /api/auth/forgot-password', 404, {
            error: 'No account exists for that email address.',
            code: 'USER_NOT_FOUND'
        })

        await openReset(page)
        await page.getByLabel('Email').fill('nobody@arka.test')
        await page.getByRole('button', { name: /send me a code/i }).click()

        await expect(page.getByRole('alert')).toContainText(/no account exists/i)
    })

    test('stays on step one when the address is unknown', async ({ page, arka }) => {
        arka.failApi('POST /api/auth/forgot-password', 404, {
            error: 'No account exists for that email address.',
            code: 'USER_NOT_FOUND'
        })

        await openReset(page)
        await page.getByLabel('Email').fill('nobody@arka.test')
        await page.getByRole('button', { name: /send me a code/i }).click()
        await expect(page.getByRole('alert')).toBeVisible()

        await expect(page.getByLabel(/verification code/i)).toHaveCount(0)
    })

    test('does not submit an empty or malformed address', async ({ page, arka }) => {
        await openReset(page)

        await page.getByRole('button', { name: /send me a code/i }).click()
        expect(arka.callsTo('POST /api/auth/forgot-password')).toHaveLength(0)

        await page.getByLabel('Email').fill('not-an-email')
        await page.getByRole('button', { name: /send me a code/i }).click()
        expect(arka.callsTo('POST /api/auth/forgot-password')).toHaveLength(0)
    })
})

test.describe('step two: the code', () => {
    test('accepts a correct code and moves on', async ({ page, arka }) => {
        await reachCodeStep(page)

        await page.getByLabel(/verification code/i).fill(CODE)
        await page.getByRole('button', { name: /check the code/i }).click()

        await expect(page.getByText(/step 3 of 3/i)).toBeVisible()
        await expect(page.getByLabel('New password', { exact: true })).toBeVisible()
    })

    test('sends the code with the address it belongs to', async ({ page, arka }) => {
        await reachCodeStep(page)
        await page.getByLabel(/verification code/i).fill(CODE)
        await page.getByRole('button', { name: /check the code/i }).click()

        await expect.poll(() => arka.callsTo('POST /api/auth/verify-reset-code').length).toBe(1)
        expect(arka.callsTo('POST /api/auth/verify-reset-code')[0].body)
            .toEqual({ email: EMAIL, code: CODE })
    })

    test('reports a wrong code without advancing', async ({ page, arka }) => {
        arka.failApi('POST /api/auth/verify-reset-code', 400, {
            error: 'That code is not right, or it has expired. Request a new one.',
            code: 'INVALID_CODE'
        })

        await reachCodeStep(page)
        await page.getByLabel(/verification code/i).fill('999999')
        await page.getByRole('button', { name: /check the code/i }).click()

        await expect(page.getByRole('alert')).toContainText(/not right/i)
        await expect(page.getByLabel('New password', { exact: true })).toHaveCount(0)
    })

    test('will not submit until six digits are entered', async ({ page, arka }) => {
        await reachCodeStep(page)

        await page.getByLabel(/verification code/i).fill('123')

        await expect(page.getByRole('button', { name: /check the code/i })).toBeDisabled()
    })

    // The field strips anything that cannot be part of a code, so the user
    // cannot construct an entry the server will reject on format alone.
    test('strips anything that is not a digit', async ({ page, arka }) => {
        await reachCodeStep(page)
        const field = page.getByLabel(/verification code/i)

        await field.fill('12ab34')

        expect(await field.inputValue()).toBe('1234')
    })

    test('holds no more than six digits', async ({ page, arka }) => {
        await reachCodeStep(page)
        const field = page.getByLabel(/verification code/i)

        // maxlength stops the browser accepting a seventh character at all,
        // before the digit filter ever sees it.
        await expect(field).toHaveAttribute('maxlength', '6')

        await field.fill('123456')
        expect(await field.inputValue()).toBe('123456')
    })

    test('offers the one-time-code hint so a phone can autofill it', async ({ page, arka }) => {
        await reachCodeStep(page)

        await expect(page.getByLabel(/verification code/i))
            .toHaveAttribute('autocomplete', 'one-time-code')
    })

    test('can request another code', async ({ page, arka }) => {
        await reachCodeStep(page)

        await page.getByRole('button', { name: /send another code/i }).click()

        await expect.poll(() => arka.callsTo('POST /api/auth/forgot-password').length).toBe(2)
    })

    test('can go back and use a different email', async ({ page, arka }) => {
        await reachCodeStep(page)

        await page.getByRole('button', { name: /use a different email/i }).click()

        await expect(page.getByText(/step 1 of 3/i)).toBeVisible()
    })
})

test.describe('step three: the new password', () => {
    async function reachPasswordStep(page) {
        await reachCodeStep(page)
        await page.getByLabel(/verification code/i).fill(CODE)
        await page.getByRole('button', { name: /check the code/i }).click()
        await expect(page.getByLabel('New password', { exact: true })).toBeVisible()
    }

    test('sets the password and returns to sign in', async ({ page, arka }) => {
        await reachPasswordStep(page)

        await page.getByLabel('New password', { exact: true }).fill('brand-new-password')
        await page.getByLabel('Confirm new password', { exact: true }).fill('brand-new-password')
        await page.getByRole('button', { name: /set new password/i }).click()

        await expect(page).toHaveURL(/\/login$/)
        expect(arka.callsTo('POST /api/auth/reset-password')[0].body).toMatchObject({
            reset_token: 'e2e-reset-token',
            password: 'brand-new-password'
        })
    })

    test('says the password was changed once back on the sign-in page', async ({ page, arka }) => {
        await reachPasswordStep(page)
        await page.getByLabel('New password', { exact: true }).fill('brand-new-password')
        await page.getByLabel('Confirm new password', { exact: true }).fill('brand-new-password')
        await page.getByRole('button', { name: /set new password/i }).click()

        await expect(page.getByRole('status')).toContainText(/password has been changed/i)
    })

    test('refuses two passwords that do not match', async ({ page, arka }) => {
        await reachPasswordStep(page)

        await page.getByLabel('New password', { exact: true }).fill('brand-new-password')
        await page.getByLabel('Confirm new password', { exact: true }).fill('something-else')
        await page.getByRole('button', { name: /set new password/i }).click()

        await expect(page.getByRole('alert')).toContainText(/do not match/i)
        // Nothing is sent — the server has no business seeing a password the
        // user has already told us they mistyped.
        expect(arka.callsTo('POST /api/auth/reset-password')).toHaveLength(0)
    })

    test('sends the user back to the start when the reset has expired', async ({ page, arka }) => {
        arka.failApi('POST /api/auth/reset-password', 401, {
            error: 'That reset has expired. Please start again.',
            code: 'RESET_EXPIRED'
        })

        await reachPasswordStep(page)
        await page.getByLabel('New password', { exact: true }).fill('brand-new-password')
        await page.getByLabel('Confirm new password', { exact: true }).fill('brand-new-password')
        await page.getByRole('button', { name: /set new password/i }).click()

        // Left on a form whose submit button can never succeed, the user has no
        // way forward. Returning to step one is the only thing that can work.
        await expect(page.getByText(/step 1 of 3/i)).toBeVisible()
        await expect(page.getByRole('alert')).toContainText(/expired/i)
    })

    test('warns that other devices will be signed out', async ({ page, arka }) => {
        await reachPasswordStep(page)

        await expect(page.getByText(/signs you out everywhere else/i)).toBeVisible()
    })
})

test.describe('the token is never persisted', () => {
    // It can set the account's password, so it lives in component state only.
    test('nothing is written to storage during the flow', async ({ page, arka }) => {
        await reachCodeStep(page)
        await page.getByLabel(/verification code/i).fill(CODE)
        await page.getByRole('button', { name: /check the code/i }).click()
        await expect(page.getByLabel('New password', { exact: true })).toBeVisible()

        const stored = await page.evaluate(() => JSON.stringify({
            local: { ...localStorage },
            session: { ...sessionStorage }
        }))

        expect(stored).not.toContain('e2e-reset-token')
    })
})
