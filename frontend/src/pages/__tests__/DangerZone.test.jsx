import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * Closing an account.
 *
 * The confirmation is the whole point of these tests. This action destroys a
 * patient's album, their medicines and the recordings of their family's voices,
 * with no way back — so the bar for triggering it has to be a deliberate,
 * typed, exactly-cased word, and every near miss has to be rejected.
 */

const deleteAccount = vi.fn()
const signOut = vi.fn()

vi.mock('../../services/api', () => ({
    api: {
        profile: {
            get: vi.fn(async () => ({ profile: {}, caretaker: null })),
            deleteAccount: (...args) => deleteAccount(...args)
        },
        patients: { list: vi.fn(async () => ({ patients: [] })) }
    },
    localDate: () => '2026-07-28',
    localTime: () => '09:30',
    recordActivity: vi.fn()
}))

vi.mock('../../hooks/useAuth', () => ({
    useAuth: () => ({ signOut, profile: { role: 'patient' }, user: { id: 'p1' }, fetchProfile: vi.fn() })
}))

const Profile = await import('../Profile')
// DangerZone is not exported; it is reached through the page, which is also how
// a user reaches it. Rendering the page keeps the test honest about placement:
// the section must actually be on the profile screen.
const ProfilePage = Profile.default

const PATIENT = {
    id: 'p1',
    role: 'patient',
    full_name: 'Pat Ient',
    public_id: 'ARKA-P-K7M2QX'
}

const CARETAKER = {
    id: 'c1',
    role: 'caretaker',
    full_name: 'Cara Taker',
    public_id: 'ARKA-C-99ZZ11'
}

/** Render the profile page for a role and open the danger zone. */
async function openDangerZone(user, { profile = PATIENT, patients = [] } = {}) {
    const { api } = await import('../../services/api')
    api.profile.get.mockResolvedValue({ profile, caretaker: null, patient_count: patients.length })
    api.patients.list.mockResolvedValue({ patients })

    render(<ProfilePage />)

    await screen.findByRole('button', { name: /close my account$/i })
    await user.click(screen.getByRole('button', { name: /close my account$/i }))
}

beforeEach(() => {
    deleteAccount.mockReset().mockResolvedValue({ message: 'closed' })
    signOut.mockReset().mockResolvedValue(undefined)
    // jsdom refuses a real navigation; the component calls assign() after a
    // successful delete, so it is replaced with a spy.
    delete window.location
    window.location = { assign: vi.fn(), href: '' }
})

describe('finding it', () => {
    it('is collapsed until the user asks for it', async () => {
        const user = userEvent.setup()
        const { api } = await import('../../services/api')
        api.profile.get.mockResolvedValue({ profile: PATIENT, caretaker: null })
        api.patients.list.mockResolvedValue({ patients: [] })

        render(<ProfilePage />)

        await screen.findByRole('button', { name: /close my account$/i })
        expect(screen.queryByLabelText(/type delete to confirm/i)).not.toBeInTheDocument()
    })

    it('opens to a confirmation form', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)

        expect(screen.getByLabelText(/type delete to confirm/i)).toBeInTheDocument()
    })

    it('warns that it cannot be undone', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)

        expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument()
    })
})

describe('the confirmation word', () => {
    it('keeps the delete button disabled until DELETE is typed', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)

        expect(screen.getByRole('button', { name: /close my account permanently/i })).toBeDisabled()
    })

    it('enables the delete button once DELETE is typed', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)

        await user.type(screen.getByLabelText(/type delete to confirm/i), 'DELETE')

        expect(screen.getByRole('button', { name: /close my account permanently/i })).toBeEnabled()
    })

    // Case sensitivity is the point: a phone that helpfully autocapitalises, or
    // a user who types the word casually, must not clear this bar by accident.
    it.each(['delete', 'Delete', 'DeLeTe', 'dELETE'])('rejects %s', async (word) => {
        const user = userEvent.setup()
        await openDangerZone(user)

        await user.type(screen.getByLabelText(/type delete to confirm/i), word)

        expect(screen.getByRole('button', { name: /close my account permanently/i })).toBeDisabled()
    })

    it.each([
        ['leading whitespace', ' DELETE'],
        ['trailing whitespace', 'DELETE '],
        ['a partial word', 'DELET'],
        ['extra characters', 'DELETE!'],
        ['a different word', 'REMOVE'],
        ['the word twice', 'DELETEDELETE']
    ])('rejects %s', async (_label, word) => {
        const user = userEvent.setup()
        await openDangerZone(user)

        await user.type(screen.getByLabelText(/type delete to confirm/i), word)

        expect(screen.getByRole('button', { name: /close my account permanently/i })).toBeDisabled()
    })

    it('re-disables the button if the word is then edited', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)
        const field = screen.getByLabelText(/type delete to confirm/i)

        await user.type(field, 'DELETE')
        expect(screen.getByRole('button', { name: /close my account permanently/i })).toBeEnabled()

        await user.type(field, 'X')
        expect(screen.getByRole('button', { name: /close my account permanently/i })).toBeDisabled()
    })

    it('does not let the browser autocomplete or autocapitalise the word', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)
        const field = screen.getByLabelText(/type delete to confirm/i)

        expect(field).toHaveAttribute('autocomplete', 'off')
        expect(field).toHaveAttribute('autocapitalize', 'off')
        expect(field).toHaveAttribute('spellcheck', 'false')
    })
})

describe('performing the deletion', () => {
    it('calls the API once DELETE is confirmed', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)

        await user.type(screen.getByLabelText(/type delete to confirm/i), 'DELETE')
        await user.click(screen.getByRole('button', { name: /close my account permanently/i }))

        await waitFor(() => expect(deleteAccount).toHaveBeenCalledTimes(1))
    })

    it('signs the user out afterwards, so no dead session is left behind', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)

        await user.type(screen.getByLabelText(/type delete to confirm/i), 'DELETE')
        await user.click(screen.getByRole('button', { name: /close my account permanently/i }))

        await waitFor(() => expect(signOut).toHaveBeenCalled())
    })

    it('never calls the API while the confirmation is wrong', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)

        await user.type(screen.getByLabelText(/type delete to confirm/i), 'delete')
        await user.click(screen.getByRole('button', { name: /close my account permanently/i }))

        expect(deleteAccount).not.toHaveBeenCalled()
    })

    it('reports a failure and keeps the user signed in', async () => {
        deleteAccount.mockRejectedValue(new Error('Could not close your account.'))
        const user = userEvent.setup()
        await openDangerZone(user)

        await user.type(screen.getByLabelText(/type delete to confirm/i), 'DELETE')
        await user.click(screen.getByRole('button', { name: /close my account permanently/i }))

        expect(await screen.findByRole('alert')).toHaveTextContent(/could not close your account/i)
        expect(signOut).not.toHaveBeenCalled()
    })

    it('lets the user try again after a failure', async () => {
        deleteAccount.mockRejectedValue(new Error('Network down'))
        const user = userEvent.setup()
        await openDangerZone(user)

        await user.type(screen.getByLabelText(/type delete to confirm/i), 'DELETE')
        await user.click(screen.getByRole('button', { name: /close my account permanently/i }))
        await screen.findByRole('alert')

        await waitFor(() => {
            expect(screen.getByRole('button', { name: /close my account permanently/i })).toBeEnabled()
        })
    })

    it('backs out without deleting anything', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)
        await user.type(screen.getByLabelText(/type delete to confirm/i), 'DELETE')

        await user.click(screen.getByRole('button', { name: /keep my account/i }))

        expect(deleteAccount).not.toHaveBeenCalled()
        expect(screen.queryByLabelText(/type delete to confirm/i)).not.toBeInTheDocument()
    })

    it('forgets a typed confirmation when reopened', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)
        await user.type(screen.getByLabelText(/type delete to confirm/i), 'DELETE')
        await user.click(screen.getByRole('button', { name: /keep my account/i }))

        await user.click(screen.getByRole('button', { name: /close my account$/i }))

        expect(screen.getByLabelText(/type delete to confirm/i)).toHaveValue('')
        expect(screen.getByRole('button', { name: /close my account permanently/i })).toBeDisabled()
    })
})

describe('what the user is told will happen', () => {
    it('names what a patient loses', async () => {
        const user = userEvent.setup()
        await openDangerZone(user)

        expect(screen.getByText(/people in your album/i)).toBeInTheDocument()
        expect(screen.getByText(/medicines, safe areas/i)).toBeInTheDocument()
    })

    it('warns a caretaker about the patients they leave behind', async () => {
        const user = userEvent.setup()
        await openDangerZone(user, {
            profile: CARETAKER,
            patients: [{ id: 'p1', full_name: 'Pat Ient' }, { id: 'p2', full_name: 'Sam Ple' }]
        })

        expect(screen.getByText(/2 people are in your care/i)).toBeInTheDocument()
        expect(screen.getByText(/an sos from them will reach\s+nobody/i)).toBeInTheDocument()
    })

    it('does not claim a caretaker’s patients are deleted', async () => {
        const user = userEvent.setup()
        await openDangerZone(user, {
            profile: CARETAKER,
            patients: [{ id: 'p1', full_name: 'Pat Ient' }]
        })

        expect(screen.getByText(/they are not deleted/i)).toBeInTheDocument()
    })

    it('says nothing about patients when a caretaker has none', async () => {
        const user = userEvent.setup()
        await openDangerZone(user, { profile: CARETAKER, patients: [] })

        expect(screen.queryByText(/in your care/i)).not.toBeInTheDocument()
    })
})
