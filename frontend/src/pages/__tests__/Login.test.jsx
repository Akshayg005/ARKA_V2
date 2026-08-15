import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const navigate = vi.fn()
vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal()),
    useNavigate: () => navigate
}))

const auth = { signIn: vi.fn(), signUp: vi.fn() }
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => auth }))

// PhotoPicker opens a file dialog and reads the file. The form's contract with
// it is just "a value comes back", so a stub keeps these tests about the form.
vi.mock('../../components/PhotoPicker', () => ({
    default: ({ onChange }) => (
        <button type="button" onClick={() => onChange('data:image/jpeg;base64,AAAA')}>
            Add photo
        </button>
    )
}))

const Login = (await import('../Login')).default

function renderLogin() {
    return render(<MemoryRouter><Login /></MemoryRouter>)
}

beforeEach(() => {
    navigate.mockReset()
    auth.signIn.mockReset().mockResolvedValue({
        user: { role: 'patient' },
        session: { access_token: 't' }
    })
    auth.signUp.mockReset().mockResolvedValue({
        user: { role: 'patient' },
        session: { access_token: 't' }
    })
})

/** Switch the form into signup mode. */
async function switchToSignup(user) {
    await user.click(screen.getByRole('button', { name: /create one/i }))
}

describe('sign in', () => {
    it('starts in sign-in mode', () => {
        renderLogin()

        expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument()
        expect(screen.queryByLabelText(/full name/i)).not.toBeInTheDocument()
    })

    it('submits the credentials the user typed', async () => {
        const user = userEvent.setup()
        renderLogin()

        await user.type(screen.getByLabelText(/email/i), 'patient@example.com')
        await user.type(screen.getByLabelText('Password'), 'correct horse')
        await user.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => {
            expect(auth.signIn).toHaveBeenCalledWith({
                email: 'patient@example.com',
                password: 'correct horse'
            })
        })
    })

    it('sends a patient to their home screen', async () => {
        const user = userEvent.setup()
        renderLogin()

        await user.type(screen.getByLabelText(/email/i), 'patient@example.com')
        await user.type(screen.getByLabelText('Password'), 'password')
        await user.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => expect(navigate).toHaveBeenCalledWith('/patient'))
    })

    it('sends a caretaker to the dashboard', async () => {
        auth.signIn.mockResolvedValue({
            user: { role: 'caretaker' },
            session: { access_token: 't' }
        })
        const user = userEvent.setup()
        renderLogin()

        await user.type(screen.getByLabelText(/email/i), 'caretaker@example.com')
        await user.type(screen.getByLabelText('Password'), 'password')
        await user.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => expect(navigate).toHaveBeenCalledWith('/dashboard'))
    })

    it('defaults to the patient home when the role is missing', async () => {
        auth.signIn.mockResolvedValue({ user: {}, session: { access_token: 't' } })
        const user = userEvent.setup()
        renderLogin()

        await user.type(screen.getByLabelText(/email/i), 'someone@example.com')
        await user.type(screen.getByLabelText('Password'), 'password')
        await user.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => expect(navigate).toHaveBeenCalledWith('/patient'))
    })

    it('shows the failure and stays put when sign-in is rejected', async () => {
        auth.signIn.mockRejectedValue(new Error('Invalid login credentials'))
        const user = userEvent.setup()
        renderLogin()

        await user.type(screen.getByLabelText(/email/i), 'patient@example.com')
        await user.type(screen.getByLabelText('Password'), 'wrong')
        await user.click(screen.getByRole('button', { name: /sign in/i }))

        expect(await screen.findByRole('alert')).toHaveTextContent(/invalid login credentials/i)
        expect(navigate).not.toHaveBeenCalled()
    })

    it('re-enables the submit button after a failure, so the user can try again', async () => {
        auth.signIn.mockRejectedValue(new Error('Network down'))
        const user = userEvent.setup()
        renderLogin()

        await user.type(screen.getByLabelText(/email/i), 'a@b.com')
        await user.type(screen.getByLabelText('Password'), 'password')
        await user.click(screen.getByRole('button', { name: /sign in/i }))

        await screen.findByRole('alert')
        await waitFor(() => {
            expect(screen.getByRole('button', { name: /sign in/i })).toBeEnabled()
        })
    })

    it('clears a previous error as soon as the user edits a field', async () => {
        auth.signIn.mockRejectedValue(new Error('Invalid login credentials'))
        const user = userEvent.setup()
        renderLogin()

        await user.type(screen.getByLabelText(/email/i), 'a@b.com')
        await user.type(screen.getByLabelText('Password'), 'wrong')
        await user.click(screen.getByRole('button', { name: /sign in/i }))
        await screen.findByRole('alert')

        await user.type(screen.getByLabelText(/email/i), 'x')

        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('marks the password field for a password manager', () => {
        renderLogin()

        expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password')
    })
})

describe('switching modes', () => {
    it('reveals the signup fields', async () => {
        const user = userEvent.setup()
        renderLogin()

        await switchToSignup(user)

        expect(screen.getByLabelText(/full name/i)).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /create account/i })).toBeInTheDocument()
    })

    it('switches back to sign-in', async () => {
        const user = userEvent.setup()
        renderLogin()

        await switchToSignup(user)
        await user.click(screen.getByRole('button', { name: /^sign in$/i }))

        expect(screen.queryByLabelText(/full name/i)).not.toBeInTheDocument()
    })

    it('asks for a new password, not the current one, when signing up', async () => {
        const user = userEvent.setup()
        renderLogin()

        await switchToSignup(user)

        expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'new-password')
    })
})

describe('role selection', () => {
    it('starts on patient', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)

        expect(screen.getByRole('button', { name: /patient/i })).toHaveAttribute('aria-pressed', 'true')
    })

    it('asks a patient for an emergency contact', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)

        expect(screen.getByLabelText(/emergency contact name/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/emergency contact number/i)).toBeInTheDocument()
    })

    it('asks a caretaker for the patient ID instead', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)
        await user.click(screen.getByRole('button', { name: /caretaker/i }))

        expect(screen.getByLabelText(/Patient ID/i)).toBeInTheDocument()
        expect(screen.queryByLabelText(/emergency contact name/i)).not.toBeInTheDocument()
    })

    it('keeps what was already typed when the role changes', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)

        await user.type(screen.getByLabelText(/email/i), 'someone@example.com')
        await user.click(screen.getByRole('button', { name: /caretaker/i }))

        expect(screen.getByLabelText(/email/i)).toHaveValue('someone@example.com')
    })
})

describe('signup validation', () => {
    /** Fill everything a patient signup needs except the parts under test. */
    async function fillPatientSignup(user, { photo = true, emergency = true } = {}) {
        await switchToSignup(user)
        await user.type(screen.getByLabelText(/full name/i), 'Pat Ient')
        await user.type(screen.getByLabelText(/email/i), 'patient@example.com')
        await user.type(screen.getByLabelText('Password'), 'password123')
        if (emergency) {
            await user.type(screen.getByLabelText(/emergency contact name/i), 'Deepa')
            await user.type(screen.getByLabelText(/emergency contact number/i), '+44 7700 900123')
        }
        if (photo) {
            await user.click(screen.getByRole('button', { name: /add photo/i }))
        }
    }

    it('refuses a signup with no profile photo', async () => {
        const user = userEvent.setup()
        renderLogin()
        await fillPatientSignup(user, { photo: false })

        await user.click(screen.getByRole('button', { name: /create account/i }))

        expect(await screen.findByText(/a profile photo is required/i)).toBeInTheDocument()
        expect(auth.signUp).not.toHaveBeenCalled()
    })

    // The emergency contact inputs carry the native `required` attribute, so an
    // empty one is stopped by browser constraint validation before the form's
    // own validateSignup ever runs. What matters is that nothing is submitted;
    // which of the two guards caught it is an implementation detail.
    it('refuses a patient signup with no emergency contact', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)
        await user.type(screen.getByLabelText(/full name/i), 'Pat Ient')
        await user.type(screen.getByLabelText(/email/i), 'patient@example.com')
        await user.type(screen.getByLabelText('Password'), 'password123')
        await user.click(screen.getByRole('button', { name: /add photo/i }))

        await user.click(screen.getByRole('button', { name: /create account/i }))

        expect(auth.signUp).not.toHaveBeenCalled()
        expect(screen.getByLabelText(/emergency contact name/i)).toBeInvalid()
        expect(screen.getByLabelText(/emergency contact number/i)).toBeInvalid()
    })

    it('treats whitespace as an empty emergency contact', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)
        await user.type(screen.getByLabelText(/full name/i), 'Pat Ient')
        await user.type(screen.getByLabelText(/email/i), 'patient@example.com')
        await user.type(screen.getByLabelText('Password'), 'password123')
        await user.type(screen.getByLabelText(/emergency contact name/i), '   ')
        await user.type(screen.getByLabelText(/emergency contact number/i), '   ')
        await user.click(screen.getByRole('button', { name: /add photo/i }))

        await user.click(screen.getByRole('button', { name: /create account/i }))

        expect(await screen.findByText(/name for the emergency contact/i)).toBeInTheDocument()
        expect(auth.signUp).not.toHaveBeenCalled()
    })

    // Whitespace satisfies the native `required` check but not the form's own
    // trim(), so this is the path that actually reaches validateSignup and
    // renders the custom message.
    it('points assistive technology at the field that failed', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)
        await user.type(screen.getByLabelText(/full name/i), 'Pat Ient')
        await user.type(screen.getByLabelText(/email/i), 'patient@example.com')
        await user.type(screen.getByLabelText('Password'), 'password123')
        await user.type(screen.getByLabelText(/emergency contact name/i), '   ')
        await user.type(screen.getByLabelText(/emergency contact number/i), '   ')
        await user.click(screen.getByRole('button', { name: /add photo/i }))
        await user.click(screen.getByRole('button', { name: /create account/i }))

        const field = await screen.findByLabelText(/emergency contact name/i)
        expect(field).toHaveAttribute('aria-invalid', 'true')
        expect(field).toHaveAttribute('aria-describedby', 'err-ecName')
        // The element that aria-describedby points at must actually exist,
        // otherwise the reference dangles and a screen reader announces nothing.
        expect(document.getElementById('err-ecName')).toHaveTextContent(
            /name for the emergency contact/i
        )
    })

    it('does not demand an emergency contact from a caretaker', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)
        await user.click(screen.getByRole('button', { name: /caretaker/i }))
        await user.type(screen.getByLabelText(/full name/i), 'Cara Taker')
        await user.type(screen.getByLabelText(/email/i), 'caretaker@example.com')
        await user.type(screen.getByLabelText('Password'), 'password123')
        await user.type(screen.getByLabelText(/your phone number/i), '+91 98765 43210')
        await user.type(screen.getByLabelText(/Patient ID/i), 'ARKA-P-K7M2QX')
        await user.selectOptions(screen.getByLabelText(/relationship/i), 'Son')
        await user.click(screen.getByRole('button', { name: /add photo/i }))

        await user.click(screen.getByRole('button', { name: /create account/i }))

        await waitFor(() => expect(auth.signUp).toHaveBeenCalled())
    })

    it('clears the photo error once a photo is chosen', async () => {
        const user = userEvent.setup()
        renderLogin()
        await fillPatientSignup(user, { photo: false })
        await user.click(screen.getByRole('button', { name: /create account/i }))
        await screen.findByText(/a profile photo is required/i)

        await user.click(screen.getByRole('button', { name: /add photo/i }))

        expect(screen.queryByText(/a profile photo is required/i)).not.toBeInTheDocument()
    })
})

describe('signup submission', () => {
    async function completePatientSignup(user) {
        await switchToSignup(user)
        await user.type(screen.getByLabelText(/full name/i), 'Pat Ient')
        await user.type(screen.getByLabelText(/email/i), 'patient@example.com')
        await user.type(screen.getByLabelText('Password'), 'password123')
        await user.type(screen.getByLabelText(/your phone number/i), '+44 7700 900000')
        await user.type(screen.getByLabelText(/emergency contact name/i), 'Deepa')
        await user.type(screen.getByLabelText(/emergency contact number/i), '+44 7700 900123')
        await user.click(screen.getByRole('button', { name: /add photo/i }))
        await user.click(screen.getByRole('button', { name: /create account/i }))
    }

    it('sends everything the patient entered', async () => {
        const user = userEvent.setup()
        renderLogin()
        await completePatientSignup(user)

        await waitFor(() => expect(auth.signUp).toHaveBeenCalled())
        expect(auth.signUp.mock.calls[0][0]).toMatchObject({
            email: 'patient@example.com',
            password: 'password123',
            fullName: 'Pat Ient',
            role: 'patient',
            phone: '+44 7700 900000',
            emergencyContactName: 'Deepa',
            emergencyContactPhone: '+44 7700 900123',
            avatar: 'data:image/jpeg;base64,AAAA'
        })
    })

    // Omitted rather than sent blank: a caretaker has no emergency contact of
    // their own, and an empty string would be stored as if they did.
    it('omits the emergency contact entirely for a caretaker', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)
        await user.click(screen.getByRole('button', { name: /caretaker/i }))
        await user.type(screen.getByLabelText(/full name/i), 'Cara Taker')
        await user.type(screen.getByLabelText(/email/i), 'caretaker@example.com')
        await user.type(screen.getByLabelText('Password'), 'password123')
        await user.type(screen.getByLabelText(/your phone number/i), '+91 98765 43210')
        await user.type(screen.getByLabelText(/Patient ID/i), 'ARKA-P-K7M2QX')
        await user.selectOptions(screen.getByLabelText(/relationship/i), 'Son')
        await user.click(screen.getByRole('button', { name: /add photo/i }))
        await user.click(screen.getByRole('button', { name: /create account/i }))

        await waitFor(() => expect(auth.signUp).toHaveBeenCalled())
        const payload = auth.signUp.mock.calls[0][0]
        expect(payload.emergencyContactName).toBeUndefined()
        expect(payload.emergencyContactPhone).toBeUndefined()
        expect(payload.caretakerCode).toBe('ARKA-P-K7M2QX')
    })

    it('asks the user to verify their email when no session comes back', async () => {
        auth.signUp.mockResolvedValue({ user: { role: 'patient' }, session: null })
        const user = userEvent.setup()
        renderLogin()
        await completePatientSignup(user)

        expect(await screen.findByRole('status')).toHaveTextContent(/check your email/i)
    })

    it('returns to sign-in mode after an unverified signup', async () => {
        auth.signUp.mockResolvedValue({ user: { role: 'patient' }, session: null })
        const user = userEvent.setup()
        renderLogin()
        await completePatientSignup(user)

        await screen.findByRole('status')
        expect(screen.queryByLabelText(/full name/i)).not.toBeInTheDocument()
    })

    it('surfaces a rejected patient ID', async () => {
        auth.signUp.mockRejectedValue(new Error('Invalid Patient ID. Please check the code and try again.'))
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)
        await user.click(screen.getByRole('button', { name: /caretaker/i }))
        await user.type(screen.getByLabelText(/full name/i), 'Cara Taker')
        await user.type(screen.getByLabelText(/email/i), 'caretaker@example.com')
        await user.type(screen.getByLabelText('Password'), 'password123')
        await user.type(screen.getByLabelText(/your phone number/i), '+91 98765 43210')
        await user.type(screen.getByLabelText(/Patient ID/i), 'ARKA-P-WRONG0')
        await user.selectOptions(screen.getByLabelText(/relationship/i), 'Son')
        await user.click(screen.getByRole('button', { name: /add photo/i }))
        await user.click(screen.getByRole('button', { name: /create account/i }))

        expect(await screen.findByRole('alert')).toHaveTextContent(/invalid patient id/i)
    })
})

describe('native form constraints', () => {
    it('requires an email address of the right type', () => {
        renderLogin()
        const email = screen.getByLabelText(/email/i)

        expect(email).toBeRequired()
        expect(email).toHaveAttribute('type', 'email')
    })

    it('enforces a minimum password length', () => {
        renderLogin()

        expect(screen.getByLabelText('Password')).toHaveAttribute('minlength', '6')
    })

    it('caps the phone fields so a paste cannot overflow them', async () => {
        const user = userEvent.setup()
        renderLogin()
        await switchToSignup(user)

        expect(screen.getByLabelText(/emergency contact number/i)).toHaveAttribute('maxlength', '20')
    })
})
