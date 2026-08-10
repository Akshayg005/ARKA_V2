import { test, expect, PATIENT, CARETAKER } from './fixtures/mockBackend.js'
import { settle } from './helpers.js'

/**
 * The caretaker dashboard, and the account-deletion flow.
 *
 * These cover the two things a caretaker reported missing — who the patient is,
 * and where they are — plus the day summary and the deletion confirmation.
 */

test.describe('knowing who the patient is', () => {
    test('shows the patient by name', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByRole('heading', { name: PATIENT.full_name })).toBeVisible()
    })

    // Recorded at signup or on claim, stored all along, and simply never
    // rendered — which is why the dashboard looked like it had forgotten.
    test('shows the relationship the caretaker recorded', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/your daughter/i)).toBeVisible()
    })

    test('shows the patient’s SmritiSetu ID', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(PATIENT.public_id)).toBeVisible()
    })

    test('offers a way to phone the patient', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        const call = page.locator(`a[href="tel:${PATIENT.phone}"]`)
        await expect(call.first()).toBeVisible()
    })

    test('shows the care notes', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/prefers to be called pat/i)).toBeVisible()
    })

    test('shows the emergency contact', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/emergency contact/i)).toBeVisible()
    })
})

test.describe('knowing where the patient is', () => {
    test('shows the location panel rather than “no data”', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/where pat is/i)).toBeVisible()
        await expect(page.getByText(/no location yet/i)).toHaveCount(0)
    })

    test('shows the coordinates last recorded', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/19\.0596, 72\.8295/)).toBeVisible()
    })

    test('links out to directions', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        const directions = page.getByRole('link', { name: /directions/i }).first()
        await expect(directions).toHaveAttribute('href', /maps\.google\.com/)
    })

    test('says which safe area the patient is in', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/at home/i).first()).toBeVisible()
    })

    test('warns when the patient is outside their safe area', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi(`GET /api/patients/${PATIENT.id}/activity`, {
            locations: [], current_location: null, in_safe_zone: false,
            safe_zones: [], open_breaches: [], medications: [],
            recognitions: [], other_caretakers: [], unavailable: []
        })

        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/away from safe area/i)).toBeVisible()
    })

    // "No zones configured" must not look like "they have wandered off".
    test('distinguishes no safe area from being outside one', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi(`GET /api/patients/${PATIENT.id}/activity`, {
            locations: [], current_location: null, in_safe_zone: null,
            safe_zones: [], open_breaches: [], medications: [],
            recognitions: [], other_caretakers: [], unavailable: []
        })

        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/no safe area set/i)).toBeVisible()
        await expect(page.getByText(/away from safe area/i)).toHaveCount(0)
    })

    test('says so plainly when the feed could not be loaded', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.failApi(`GET /api/patients/${PATIENT.id}/activity`, 500)

        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/could not load pat/i)).toBeVisible()
    })
})

test.describe('the patient’s day', () => {
    test('lists what the patient did today', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/took donepezil/i)).toBeVisible()
        await expect(page.getByText(/where are my glasses/i)).toBeVisible()
    })

    test('summarises the day', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/2 things in all/i)).toBeVisible()
        await expect(page.getByText(/first at 8:05am/i)).toBeVisible()
    })

    test('opens on today', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText('Today', { exact: true })).toBeVisible()
    })

    test('can look back at an earlier day', async ({ caretakerPage: page, arka }) => {
        await page.goto('/dashboard')
        await settle(page)

        await page.getByRole('button', { name: /show the day before/i }).first().click()

        await expect(page.getByText('Yesterday')).toBeVisible()
        await expect.poll(() => arka.callsTo('GET /api/activity').length).toBeGreaterThan(1)
    })

    test('cannot look past today', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(
            page.getByRole('button', { name: /show the day after/i }).first()
        ).toBeDisabled()
    })

    // Bare arrows left the caretaker to guess what moved. Every control now
    // says what it does in words, and explains itself on hover.
    test('the day controls are worded, not just arrows', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText('Earlier day').first()).toBeVisible()
        await expect(page.getByText('Later day').first()).toBeVisible()
    })

    test('the day controls explain themselves on hover', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByRole('button', { name: /show the day before/i }).first())
            .toHaveAttribute('title', /see what pat did the day before/i)
    })

    test('says nothing was recorded rather than showing a blank space', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi('GET /api/activity', {
            date: new Date().toISOString().slice(0, 10),
            patient_id: PATIENT.id,
            events: [], groups: [], totals: { all: 0 },
            first_at: null, last_at: null
        })

        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByText(/nothing recorded today/i)).toBeVisible()
    })
})

test.describe('alert actions say what they do', () => {
    const ALERT = {
        id: 'sos-1',
        status: 'active',
        created_at: new Date().toISOString(),
        location: { lat: 19.0596, lng: 72.8295 },
        patient: { full_name: PATIENT.full_name, phone: PATIENT.phone }
    }

    // "Acknowledge" and "Resolve" are the API's words. A caretaker choosing
    // between them mid-emergency needs to know which one closes the alert.
    test('the buttons are named after the action, not the API', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi('GET /api/sos', { alerts: [ALERT] })

        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByRole('button', { name: /on it/i })).toBeVisible()
        await expect(page.getByRole('button', { name: /safe now/i })).toBeVisible()
    })

    test('each explains itself on hover', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi('GET /api/sos', { alerts: [ALERT] })

        await page.goto('/dashboard')
        await settle(page)

        await expect(page.getByRole('button', { name: /on it/i }))
            .toHaveAttribute('title', /alert stays open/i)
        await expect(page.getByRole('button', { name: /safe now/i }))
            .toHaveAttribute('title', /close this alert/i)
    })

    // Against a real, slow network rather than a mocked promise. The unit tests
    // prove the component's states; this proves a caretaker on a bad connection
    // actually sees one.
    test('shows a spinner while the request is in flight', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi('GET /api/sos', { alerts: [ALERT] })
        arka.onApi('PATCH /api/sos', async () => {
            await new Promise(resolve => setTimeout(resolve, 1500))
            return { alert: { id: 'sos-1', status: 'acknowledged' } }
        })

        await page.goto('/dashboard')
        await settle(page)

        const button = page.getByRole('button', { name: /on it/i })
        await button.click()

        await expect(button).toHaveAttribute('aria-busy', 'true')
        await expect(button.locator('.spinner')).toBeVisible()
    })

    test('the button cannot be pressed twice while it is working', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi('GET /api/sos', { alerts: [ALERT] })
        arka.onApi('PATCH /api/sos', async () => {
            await new Promise(resolve => setTimeout(resolve, 1200))
            return { alert: { id: 'sos-1', status: 'acknowledged' } }
        })

        await page.goto('/dashboard')
        await settle(page)

        const button = page.getByRole('button', { name: /on it/i })
        await button.click()
        await expect(button).toBeDisabled()

        // Acknowledging the same alert twice is worse than doing nothing.
        await expect.poll(() => arka.callsTo('PATCH /api/sos').length).toBe(1)
    })

    test('says so when the alert could not be updated', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi('GET /api/sos', { alerts: [ALERT] })
        arka.failApi('PATCH /api/sos', 500)

        await page.goto('/dashboard')
        await settle(page)
        await page.getByRole('button', { name: /safe now/i }).click()

        // Previously this failed into the console alone: the alert stayed on
        // the list with nothing on screen explaining why.
        await expect(page.getByText(/could not close that alert/i)).toBeVisible()
    })

    test('the button recovers after a failure', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi('GET /api/sos', { alerts: [ALERT] })
        arka.failApi('PATCH /api/sos', 500)

        await page.goto('/dashboard')
        await settle(page)
        const button = page.getByRole('button', { name: /safe now/i })
        await button.click()

        await expect(page.getByText(/could not close that alert/i)).toBeVisible()
        // Not left disabled forever — the caretaker can try again.
        await expect(button).toBeEnabled()
    })

    test('they still do what they did before', async ({ page, arka }) => {
        await arka.signIn(CARETAKER)
        arka.onApi('GET /api/sos', { alerts: [ALERT] })

        await page.goto('/dashboard')
        await settle(page)
        await page.getByRole('button', { name: /on it/i }).click()

        await expect.poll(() => arka.callsTo('PATCH /api/sos').length).toBeGreaterThan(0)
    })
})

test.describe('when the map is not configured', () => {
    // A caretaker looking for their patient must not read a missing build
    // setting as "we do not know where they are".
    test('says the location is still correct', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        const placeholder = page.getByText(/map picture is not set up/i)
        if (await placeholder.count() === 0) {
            test.skip(true, 'a Google Maps key is configured in this environment')
        }

        await expect(placeholder).toContainText(/shown as coordinates/i)
        await expect(page.getByText(/get directions.*still works/i)).toBeVisible()
    })

    test('keeps the setup instruction out of the caretaker’s way', async ({ caretakerPage: page }) => {
        await page.goto('/dashboard')
        await settle(page)

        const placeholder = page.getByText(/map picture is not set up/i)
        if (await placeholder.count() === 0) {
            test.skip(true, 'a Google Maps key is configured in this environment')
        }

        // Still present for whoever deploys it, but marked as such rather than
        // being the headline.
        await expect(page.getByText(/administrator: set VITE_GOOGLE_MAPS_API_KEY/i)).toBeVisible()
    })
})

test.describe('closing an account', () => {
    test('the option is on the profile page', async ({ patientPage: page }) => {
        await page.goto('/profile')
        await settle(page)

        await expect(page.getByRole('button', { name: /^close my account$/i })).toBeVisible()
    })

    test('is collapsed until asked for', async ({ patientPage: page }) => {
        await page.goto('/profile')
        await settle(page)

        await expect(page.getByLabel(/type delete to confirm/i)).toHaveCount(0)
    })

    test('requires the word DELETE in capitals', async ({ patientPage: page }) => {
        await page.goto('/profile')
        await settle(page)
        await page.getByRole('button', { name: /^close my account$/i }).click()

        const confirm = page.getByRole('button', { name: /close my account permanently/i })
        await expect(confirm).toBeDisabled()

        await page.getByLabel(/type delete to confirm/i).fill('delete')
        await expect(confirm).toBeDisabled()

        await page.getByLabel(/type delete to confirm/i).fill('DELETE')
        await expect(confirm).toBeEnabled()
    })

    test('sends the deletion request only once confirmed', async ({ patientPage: page, arka }) => {
        arka.onApi('DELETE /api/profile', { message: 'Your account has been closed.' })

        await page.goto('/profile')
        await settle(page)
        await page.getByRole('button', { name: /^close my account$/i }).click()
        await page.getByLabel(/type delete to confirm/i).fill('DELETE')
        await page.getByRole('button', { name: /close my account permanently/i }).click()

        await expect.poll(() => arka.callsTo('DELETE /api/profile').length).toBe(1)
    })

    test('backing out sends nothing', async ({ patientPage: page, arka }) => {
        await page.goto('/profile')
        await settle(page)
        await page.getByRole('button', { name: /^close my account$/i }).click()
        await page.getByLabel(/type delete to confirm/i).fill('DELETE')

        await page.getByRole('button', { name: /keep my account/i }).click()

        expect(arka.callsTo('DELETE /api/profile')).toHaveLength(0)
        await expect(page.getByLabel(/type delete to confirm/i)).toHaveCount(0)
    })

    test('reports a failure instead of pretending it worked', async ({ patientPage: page, arka }) => {
        arka.failApi('DELETE /api/profile', 500, {
            error: 'Could not close your account. Please contact support.',
            code: 'ACCOUNT_DELETE_FAILED'
        })

        await page.goto('/profile')
        await settle(page)
        await page.getByRole('button', { name: /^close my account$/i }).click()
        await page.getByLabel(/type delete to confirm/i).fill('DELETE')
        await page.getByRole('button', { name: /close my account permanently/i }).click()

        await expect(page.getByRole('alert').filter({ hasText: /could not close/i })).toBeVisible()
    })
})
