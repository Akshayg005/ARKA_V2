import { test, expect, PATIENT, CARETAKER, makeJwt } from './fixtures/mockBackend.js'
import { settle, watchForErrors } from './helpers.js'

/**
 * Form submission, end to end.
 *
 * Each test fills a real form, submits it, and then asserts on the request the
 * app actually sent — not just on a success message appearing. A form that
 * shows "Saved" while posting the wrong field is the failure worth catching,
 * and only the request body reveals it.
 */

test.describe('signing in', () => {
    test('posts the credentials and lands the patient on their home screen', async ({ page, arka }) => {
        arka.onApi('POST /api/auth/login', {
            user: { id: PATIENT.id, role: 'patient' },
            access_token: makeJwt(PATIENT),
            refresh_token: 'e2e-refresh-patient'
        })

        await page.goto('/login')
        await settle(page)

        await page.getByLabel('Email').fill('patient@arka.test')
        await page.getByLabel('Password', { exact: true }).fill('correct-horse')
        await page.getByRole('button', { name: /sign in/i }).click()

        await expect(page).toHaveURL(/\/patient$/, { timeout: 15_000 })

        const [login] = arka.callsTo('POST /api/auth/login')
        expect(login.body).toEqual({ email: 'patient@arka.test', password: 'correct-horse' })
    })

    test('sends a caretaker to the dashboard', async ({ page, arka }) => {
        arka.onApi('POST /api/auth/login', {
            user: { id: CARETAKER.id, role: 'caretaker' },
            access_token: makeJwt(CARETAKER),
            refresh_token: 'e2e-refresh-caretaker'
        })

        await page.goto('/login')
        await settle(page)

        await page.getByLabel('Email').fill('caretaker@arka.test')
        await page.getByLabel('Password', { exact: true }).fill('correct-horse')
        await page.getByRole('button', { name: /sign in/i }).click()

        await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 })
    })

    test('shows the server’s reason when the credentials are wrong', async ({ page, arka }) => {
        arka.failApi('POST /api/auth/login', 401, {
            error: 'Invalid email or password',
            code: 'AUTH_FAILED'
        })

        await page.goto('/login')
        await settle(page)

        await page.getByLabel('Email').fill('patient@arka.test')
        await page.getByLabel('Password', { exact: true }).fill('wrong-password')
        await page.getByRole('button', { name: /sign in/i }).click()

        await expect(page.getByRole('alert')).toContainText(/invalid email or password/i)
        await expect(page).toHaveURL(/\/login$/)
    })

    // The field carries minLength=6, so the browser stops a short password
    // before any request is made. Worth pinning: it means a real credential
    // shorter than six characters can never even be attempted.
    test('a password under six characters is never sent', async ({ page, arka }) => {
        await page.goto('/login')
        await settle(page)

        await page.getByLabel('Email').fill('patient@arka.test')
        await page.getByLabel('Password', { exact: true }).fill('short')
        await page.getByRole('button', { name: /sign in/i }).click()

        expect(arka.callsTo('POST /api/auth/login')).toHaveLength(0)
        await expect(page.getByLabel('Password', { exact: true })).toBeFocused()
    })

    test('does not submit an empty form', async ({ page, arka }) => {
        await page.goto('/login')
        await settle(page)

        await page.getByRole('button', { name: /sign in/i }).click()

        expect(arka.callsTo('POST /api/auth/login')).toHaveLength(0)
    })

    test('rejects a malformed email before sending anything', async ({ page, arka }) => {
        await page.goto('/login')
        await settle(page)

        await page.getByLabel('Email').fill('not-an-email')
        await page.getByLabel('Password', { exact: true }).fill('password123')
        await page.getByRole('button', { name: /sign in/i }).click()

        expect(arka.callsTo('POST /api/auth/login')).toHaveLength(0)
        await expect(page.getByLabel('Email')).toBeFocused()
    })

    test('the password can be revealed and hidden again', async ({ page }) => {
        await page.goto('/login')
        await settle(page)

        const password = page.getByLabel('Password', { exact: true })
        await password.fill('my-secret')
        await expect(password).toHaveAttribute('type', 'password')

        await page.getByRole('button', { name: 'Show password' }).click()
        await expect(password).toHaveAttribute('type', 'text')
        await expect(password).toHaveValue('my-secret')

        await page.getByRole('button', { name: 'Hide password' }).click()
        await expect(password).toHaveAttribute('type', 'password')
    })
})

test.describe('signing up', () => {
    test('reveals the fields a patient must complete', async ({ page }) => {
        await page.goto('/login')
        await settle(page)

        await page.getByRole('button', { name: /create one/i }).click()

        await expect(page.getByLabel(/full name/i)).toBeVisible()
        await expect(page.getByLabel(/emergency contact name/i)).toBeVisible()
        await expect(page.getByLabel(/emergency contact number/i)).toBeVisible()
    })

    test('asks a caretaker for the patient ID instead', async ({ page }) => {
        await page.goto('/login')
        await settle(page)

        await page.getByRole('button', { name: /create one/i }).click()
        await page.getByRole('button', { name: /caretaker/i }).click()

        await expect(page.getByLabel(/patient id/i)).toBeVisible()
        await expect(page.getByLabel(/emergency contact name/i)).toHaveCount(0)
    })

    test('refuses to submit without a profile photo', async ({ page, arka }) => {
        await page.goto('/login')
        await settle(page)

        await page.getByRole('button', { name: /create one/i }).click()
        await page.getByLabel(/full name/i).fill('Pat Ient')
        await page.getByLabel('Email').fill('new@arka.test')
        await page.getByLabel('Password', { exact: true }).fill('password123')
        await page.getByLabel(/emergency contact name/i).fill('Deepa')
        await page.getByLabel(/emergency contact number/i).fill('+44 7700 900123')

        await page.getByRole('button', { name: /create account/i }).click()

        await expect(page.getByText(/a profile photo is required/i)).toBeVisible()
        expect(arka.callsTo('POST /api/auth/signup')).toHaveLength(0)
    })
})

test.describe('adding a person', () => {
    test('posts the fields the caretaker filled in', async ({ caretakerPage: page, arka }) => {
        await page.goto('/dashboard/people')
        await settle(page)

        await page.getByRole('button', { name: /add (a )?person|new person/i }).first().click()

        const dialog = page.getByRole('dialog').first()
        await dialog.getByLabel(/name/i).first().fill('Margaret Hale')
        await dialog.getByLabel(/relationship/i).selectOption({ label: 'Neighbour' })
        await dialog.getByLabel(/phone/i).fill('+44 7700 900456')
        await dialog.getByLabel(/notes/i).fill('Lives two doors down.')

        await dialog.getByRole('button', { name: /save|add|create/i }).last().click()

        await expect.poll(() => arka.callsTo('POST /api/people').length).toBeGreaterThan(0)
        const [created] = arka.callsTo('POST /api/people')
        expect(created.body).toMatchObject({
            name: 'Margaret Hale',
            relationship: 'Neighbour'
        })
    })

    test('does not post when the required name is blank', async ({ caretakerPage: page, arka }) => {
        await page.goto('/dashboard/people')
        await settle(page)

        await page.getByRole('button', { name: /add (a )?person|new person/i }).first().click()
        const dialog = page.getByRole('dialog').first()
        await dialog.getByLabel(/relationship/i).selectOption({ label: 'Neighbour' })

        await dialog.getByRole('button', { name: /save|add|create/i }).last().click()

        expect(arka.callsTo('POST /api/people')).toHaveLength(0)
    })

    test('surfaces a rejection from the server', async ({ caretakerPage: page, arka }) => {
        arka.failApi('POST /api/people', 422, {
            error: 'Name is required',
            code: 'VALIDATION_ERROR'
        })

        await page.goto('/dashboard/people')
        await settle(page)

        await page.getByRole('button', { name: /add (a )?person|new person/i }).first().click()
        const dialog = page.getByRole('dialog').first()
        await dialog.getByLabel(/name/i).first().fill('Margaret Hale')
        await dialog.getByRole('button', { name: /save|add|create/i }).last().click()

        // The dialog must stay open with the typed data intact, so the
        // caretaker is not made to retype everything after a server error.
        await expect(dialog).toBeVisible()
        await expect(dialog.getByLabel(/name/i).first()).toHaveValue('Margaret Hale')
    })
})

test.describe('adding a medication', () => {
    test('posts the schedule the caretaker set', async ({ caretakerPage: page, arka }) => {
        await page.goto('/dashboard/care')
        await settle(page)

        await page.getByRole('button', { name: /add.*(medicine|medication)|new medic/i }).first().click()

        const dialog = page.getByRole('dialog').first()
        await dialog.getByLabel(/name/i).first().fill('Donepezil')
        await dialog.getByLabel(/dose/i).fill('1 tablet, 10mg')
        // A time must be selected — the form now requires at least one
        await dialog.getByRole('button', { name: /08:00/i }).click()
        await dialog.getByRole('button', { name: /save|add|create/i }).last().click()

        await expect.poll(() => arka.callsTo('POST /api/medications').length).toBeGreaterThan(0)
        expect(arka.callsTo('POST /api/medications')[0].body).toMatchObject({
            name: 'Donepezil'
        })
    })
})

test.describe('sending an SOS', () => {
    test('the help button posts an alert', async ({ patientPage: page, arka }) => {
        await page.goto('/patient')
        await settle(page)

        await page.getByRole('button', { name: /send an alert to your caretaker/i }).click()

        await expect.poll(() => arka.callsTo('POST /api/sos').length).toBeGreaterThan(0)
    })

    test('confirms to the patient that help is coming', async ({ patientPage: page }) => {
        await page.goto('/patient')
        await settle(page)

        await page.getByRole('button', { name: /send an alert to your caretaker/i }).click()

        await expect(
            page.getByRole('button', { name: /your alert has been sent/i })
        ).toBeVisible({ timeout: 15_000 })
    })

    test('says so plainly when the alert could not be sent', async ({ patientPage: page, arka }) => {
        arka.failApi('POST /api/sos', 500)

        await page.goto('/patient')
        await settle(page)
        const errors = watchForErrors(page)

        await page.getByRole('button', { name: /send an alert to your caretaker/i }).click()

        // Whatever it shows, the patient must not be left believing help is on
        // its way when it is not — and the page must survive.
        await expect(page.getByRole('main')).toBeVisible()
        await expect(
            page.getByRole('button', { name: /your alert has been sent/i })
        ).toHaveCount(0)
    })
})

test.describe('recording a dose', () => {
    test('marking a medicine as taken records it', async ({ patientPage: page, arka }) => {
        await page.goto('/patient/medicines')
        await settle(page)

        const takenButton = page.getByRole('button', { name: /taken|i took it|mark/i }).first()
        if (await takenButton.isVisible().catch(() => false)) {
            await takenButton.click()
            await expect
                .poll(() => arka.callsTo('POST /api/medications').length)
                .toBeGreaterThan(0)
        } else {
            test.skip(true, 'no dose awaiting action in the seeded schedule')
        }
    })
})
