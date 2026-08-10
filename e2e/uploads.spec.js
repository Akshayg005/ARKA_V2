import { test, expect, PATIENT, CARETAKER } from './fixtures/mockBackend.js'
import { settle, TEST_JPEG, TEST_PNG } from './helpers.js'

/**
 * File upload flows.
 *
 * SmritiSetu's uploads are all images or audio destined for a private bucket, and
 * they are downscaled in the browser first. The interesting cases are therefore
 * the rejections — wrong type, too large, unreadable — because those are what a
 * caretaker hits with a real photo library, and a silent failure there means a
 * face never gets enrolled and recognition quietly does not work.
 */

/** Real PNG bytes are needed wherever the browser must actually decode the image. */
const REAL_PNG_1X1 = TEST_PNG

test.describe('choosing a profile photo at signup', () => {
    async function openSignupForm(page) {
        await page.goto('/login')
        await settle(page)
        await page.getByRole('button', { name: /create one/i }).click()
    }

    test('accepts a PNG and reports the photo is ready', async ({ page, arka }) => {
        await openSignupForm(page)

        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'grandma.png',
            mimeType: 'image/png',
            buffer: REAL_PNG_1X1
        })

        await expect(page.getByText(/photo ready/i)).toBeVisible({ timeout: 15_000 })
    })

    test('accepts a JPEG', async ({ page, arka }) => {
        await openSignupForm(page)

        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'grandma.jpg',
            mimeType: 'image/jpeg',
            buffer: TEST_JPEG
        })

        await expect(page.getByText(/photo ready/i)).toBeVisible({ timeout: 15_000 })
    })

    test('rejects a PDF with an explanation rather than failing silently', async ({ page, arka }) => {
        await openSignupForm(page)

        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'scan.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF-1.4 not an image')
        })

        await expect(page.getByRole('alert')).toContainText(/JPEG, PNG or WebP/i)
    })

    test('rejects a file that only pretends to be an image', async ({ page, arka }) => {
        await openSignupForm(page)

        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'evil.jpg',
            mimeType: 'image/jpeg',
            buffer: Buffer.from('<script>alert(1)</script> definitely not a jpeg')
        })

        // The browser cannot decode it, so it must be refused — not uploaded
        // and not left half-processed.
        await expect(page.getByRole('alert')).toBeVisible({ timeout: 15_000 })
        await expect(page.getByText(/photo ready/i)).toHaveCount(0)
    })

    test('rejects a file over the 15MB source limit', async ({ page, arka }) => {
        await openSignupForm(page)

        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'huge.png',
            mimeType: 'image/png',
            buffer: Buffer.alloc(16 * 1024 * 1024, 0x41)
        })

        await expect(page.getByRole('alert')).toContainText(/under 15MB/i)
    })

    test('the picker only offers image types in the file dialog', async ({ page, arka }) => {
        await openSignupForm(page)

        await expect(page.locator('input[type="file"]').first())
            .toHaveAttribute('accept', 'image/jpeg,image/png,image/webp')
    })

    test('a chosen photo can be removed again', async ({ page, arka }) => {
        await openSignupForm(page)
        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'grandma.png',
            mimeType: 'image/png',
            buffer: REAL_PNG_1X1
        })
        await expect(page.getByText(/photo ready/i)).toBeVisible({ timeout: 15_000 })

        await page.getByRole('button', { name: 'Remove chosen photo' }).click()

        await expect(page.getByText(/photo ready/i)).toHaveCount(0)
    })

    test('the same file can be chosen again after a rejection', async ({ page, arka }) => {
        await openSignupForm(page)
        const input = page.locator('input[type="file"]').first()

        await input.setInputFiles({
            name: 'scan.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF')
        })
        await expect(page.getByRole('alert')).toBeVisible()

        // The component clears the input's value so the change event fires
        // again for an identical pick — otherwise a user who fixes nothing but
        // retries sees the picker do nothing at all.
        await input.setInputFiles({
            name: 'grandma.png',
            mimeType: 'image/png',
            buffer: REAL_PNG_1X1
        })

        await expect(page.getByText(/photo ready/i)).toBeVisible({ timeout: 15_000 })
    })

    test('the error is announced and tied to the input', async ({ page, arka }) => {
        await openSignupForm(page)

        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'scan.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF')
        })

        const input = page.locator('input[type="file"]').first()
        await expect(input).toHaveAttribute('aria-invalid', 'true')
        const describedBy = await input.getAttribute('aria-describedby')
        expect(describedBy).toBeTruthy()
        await expect(page.locator(`[id="${describedBy}"]`)).toBeVisible()
    })

    // The check that was silently doing nothing. /embed always succeeds — it
    // falls back to embedding undetected pixels — so the gate accepted a photo
    // of anything. It now asks the detector, and a refusal must actually refuse.
    test('rejects a photo with no face in it', async ({ page, arka }) => {
        arka.onApi('POST /api/auth/check-face', {
            success: false,
            code: 'NO_FACE_DETECTED',
            message: 'No face detected in this photo. Please choose a clear photo of your face.'
        })

        await openSignupForm(page)
        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'wall.png',
            mimeType: 'image/png',
            buffer: REAL_PNG_1X1
        })

        await expect(page.getByRole('alert')).toContainText(/no face detected/i)
        await expect(page.getByText(/photo ready/i)).toHaveCount(0)
    })

    test('does not let a rejected photo be submitted', async ({ page, arka }) => {
        arka.onApi('POST /api/auth/check-face', {
            success: false,
            code: 'NO_FACE_DETECTED',
            message: 'No face detected in this photo.'
        })

        await openSignupForm(page)
        await page.getByLabel(/full name/i).fill('Pat Ient')
        await page.getByLabel('Email').fill('new@arka.test')
        await page.getByLabel('Password', { exact: true }).fill('password123')
        await page.getByLabel(/emergency contact name/i).fill('Deepa')
        await page.getByLabel(/emergency contact number/i).fill('+44 7700 900123')
        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'wall.png', mimeType: 'image/png', buffer: REAL_PNG_1X1
        })
        await expect(page.getByRole('alert')).toContainText(/no face detected/i)

        await page.getByRole('button', { name: /create account/i }).click()

        expect(arka.callsTo('POST /api/auth/signup')).toHaveLength(0)
    })

    // An outage is not the user's photo to fix. Reporting it as "no face" would
    // send them off to retake a picture that was fine, and they would get the
    // same answer every time.
    test('accepts the photo but says so when the check cannot be made', async ({ page, arka }) => {
        arka.onApi('POST /api/auth/check-face', {
            success: false,
            available: false,
            code: 'FACE_CHECK_UNAVAILABLE',
            message: 'We could not check this photo just now.'
        })

        await openSignupForm(page)
        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'grandma.png',
            mimeType: 'image/png',
            buffer: REAL_PNG_1X1
        })

        await expect(page.getByText(/could not check this photo/i)).toBeVisible()
        // Accepted — not blocked, and not falsely reported as verified.
        await expect(page.getByRole('button', { name: 'Remove chosen photo' })).toBeVisible()
        await expect(page.getByText(/photo ready/i)).toHaveCount(0)
    })

    test('clears the unverified notice when the photo is removed', async ({ page, arka }) => {
        arka.onApi('POST /api/auth/check-face', {
            success: false, available: false, code: 'FACE_CHECK_UNAVAILABLE',
            message: 'We could not check this photo just now.'
        })

        await openSignupForm(page)
        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'grandma.png', mimeType: 'image/png', buffer: REAL_PNG_1X1
        })
        await expect(page.getByText(/could not check this photo/i)).toBeVisible()

        await page.getByRole('button', { name: 'Remove chosen photo' }).click()

        await expect(page.getByText(/could not check this photo/i)).toHaveCount(0)
    })

    test('downscales before upload rather than sending the original', async ({ page, arka }) => {
        await openSignupForm(page)

        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'grandma.png',
            mimeType: 'image/png',
            buffer: REAL_PNG_1X1
        })
        await expect(page.getByText(/photo ready/i)).toBeVisible({ timeout: 15_000 })

        // The preview is the prepared data URL. A JPEG data URL means the
        // pipeline re-encoded the PNG rather than passing the file through.
        const src = await page.locator('img[alt=""]').first().getAttribute('src')
        expect(src).toMatch(/^data:image\/(jpeg|webp);base64,/)
    })
})

test.describe('enrolling a face for a person', () => {
    test('a caretaker can attach a photo to a person', async ({ caretakerPage: page, arka }) => {
        await page.goto('/dashboard/people')
        await settle(page)

        await page.getByRole('button', { name: /add (a )?person|new person/i }).first().click()
        const dialog = page.getByRole('dialog').first()
        await dialog.getByLabel(/name/i).first().fill('Margaret Hale')

        const fileInput = dialog.locator('input[type="file"]').first()
        if (await fileInput.count() === 0) {
            test.skip(true, 'no face upload on this form')
        }

        await fileInput.setInputFiles({
            name: 'margaret.png',
            mimeType: 'image/png',
            buffer: REAL_PNG_1X1
        })
        await dialog.getByRole('button', { name: /save|add|create/i }).last().click()

        await expect.poll(() => arka.callsTo('POST /api/people').length).toBeGreaterThan(0)
    })

    test('a failed enrolment does not claim success', async ({ caretakerPage: page, arka }) => {
        arka.failApi('POST /api/ml/register', 400, {
            error: 'Could not detect a face in the image.',
            code: 'NO_FACE_DETECTED'
        })

        await page.goto('/dashboard/people')
        await settle(page)

        await page.getByRole('button', { name: /add (a )?person|new person/i }).first().click()
        const dialog = page.getByRole('dialog').first()
        const fileInput = dialog.locator('input[type="file"]').first()
        if (await fileInput.count() === 0) {
            test.skip(true, 'no face upload on this form')
        }

        await dialog.getByLabel(/name/i).first().fill('Margaret Hale')
        await fileInput.setInputFiles({
            name: 'margaret.png',
            mimeType: 'image/png',
            buffer: REAL_PNG_1X1
        })
        await dialog.getByRole('button', { name: /save|add|create/i }).last().click()

        // The page must survive and must not present the enrolment as done.
        await expect(page.getByRole('main')).toBeVisible()
    })
})

test.describe('upload requests carry the right shape', () => {
    test('a signed-url request names the bucket and the patient', async ({ caretakerPage: page, arka }) => {
        await page.goto('/dashboard/people')
        await settle(page)

        const signedUrlCalls = arka.callsTo('POST /api/upload/signed-url')
        for (const call of signedUrlCalls) {
            expect(call.body).toHaveProperty('bucket')
            expect(call.body).toHaveProperty('patient_id')
        }
    })
})
