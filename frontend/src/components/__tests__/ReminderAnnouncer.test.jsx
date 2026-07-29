import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * Reminders read aloud.
 *
 * The failure modes here are unusually unkind, which is why they are tested
 * rather than trusted:
 *
 *  - Saying it twice. A reminder repeated every poll is not a reminder.
 *  - Claiming it was said when the browser refused to speak. That tells a
 *    caretaker their message reached someone when nothing left the speaker.
 *  - Showing it to a caretaker. It is spoken *at the patient*, on their device.
 */

const due = vi.fn()
const markAnnounced = vi.fn(async () => ({}))
const acknowledge = vi.fn(async () => ({}))

vi.mock('../../services/api', () => ({
    api: {
        reminders: {
            due: (...args) => due(...args),
            markAnnounced: (...args) => markAnnounced(...args),
            acknowledge: (...args) => acknowledge(...args)
        }
    },
    localDate: () => '2026-07-29',
    localTime: () => '17:00'
}))

let currentProfile = { role: 'patient' }
vi.mock('../../hooks/useAuth', () => ({
    useAuth: () => ({ profile: currentProfile })
}))

const ReminderAnnouncer = (await import('../ReminderAnnouncer')).default

const REMINDER = {
    id: 'rem-1',
    title: 'Deepa is coming to visit',
    notes: 'She will let herself in',
    remind_date: '2026-07-29',
    remind_time: '17:00'
}

/** The utterance handed to the browser by the most recent speak() call. */
const lastUtterance = () => {
    const calls = globalThis.speechSynthesis.speak.mock.calls
    return calls[calls.length - 1]?.[0]
}

beforeEach(() => {
    currentProfile = { role: 'patient' }
    due.mockReset().mockResolvedValue({ reminders: [] })
    markAnnounced.mockClear()
    acknowledge.mockClear()
})

describe('ReminderAnnouncer', () => {
    it('shows nothing when nothing is due', async () => {
        render(<ReminderAnnouncer />)

        await waitFor(() => expect(due).toHaveBeenCalled())
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('never polls for a caretaker — reminders are spoken at the patient', async () => {
        currentProfile = { role: 'caretaker' }
        render(<ReminderAnnouncer />)

        await new Promise(resolve => setTimeout(resolve, 20))
        expect(due).not.toHaveBeenCalled()
    })

    it('reads a due reminder out loud', async () => {
        due.mockResolvedValue({ reminders: [REMINDER] })
        render(<ReminderAnnouncer />)

        await waitFor(() => expect(globalThis.speechSynthesis.speak).toHaveBeenCalled())
        expect(lastUtterance().text).toContain('Deepa is coming to visit')
        expect(lastUtterance().text).toContain('She will let herself in')
    })

    it('also puts it on screen, for a room where nobody heard it', async () => {
        due.mockResolvedValue({ reminders: [REMINDER] })
        render(<ReminderAnnouncer />)

        expect(await screen.findByText('Deepa is coming to visit')).toBeInTheDocument()
    })

    it('reports it as announced only once sound has actually started', async () => {
        due.mockResolvedValue({ reminders: [REMINDER] })
        render(<ReminderAnnouncer />)

        await waitFor(() => expect(globalThis.speechSynthesis.speak).toHaveBeenCalled())

        // The browser has accepted the utterance but not begun speaking. Nothing
        // has reached the patient yet, so nothing may be claimed.
        expect(markAnnounced).not.toHaveBeenCalled()

        lastUtterance().onstart()
        await waitFor(() => expect(markAnnounced).toHaveBeenCalledWith('rem-1'))
    })

    it('does not speak the same reminder twice when the poll repeats it', async () => {
        due.mockResolvedValue({ reminders: [REMINDER] })
        const { rerender } = render(<ReminderAnnouncer />)

        await waitFor(() => expect(globalThis.speechSynthesis.speak).toHaveBeenCalledTimes(1))

        rerender(<ReminderAnnouncer />)
        await new Promise(resolve => setTimeout(resolve, 20))

        expect(globalThis.speechSynthesis.speak).toHaveBeenCalledTimes(1)
    })

    it('offers to say it again, for someone who missed it', async () => {
        const user = userEvent.setup()
        due.mockResolvedValue({ reminders: [REMINDER] })
        render(<ReminderAnnouncer />)

        await screen.findByText('Deepa is coming to visit')
        globalThis.speechSynthesis.speak.mockClear()

        await user.click(screen.getByRole('button', { name: /read it to me/i }))
        expect(globalThis.speechSynthesis.speak).toHaveBeenCalledTimes(1)
    })

    it('clears the reminder and confirms it was heard', async () => {
        const user = userEvent.setup()
        due.mockResolvedValue({ reminders: [REMINDER] })
        render(<ReminderAnnouncer />)

        await screen.findByText('Deepa is coming to visit')
        await user.click(screen.getByRole('button', { name: /i have heard it/i }))

        expect(acknowledge).toHaveBeenCalledWith('rem-1')
        await waitFor(() =>
            expect(screen.queryByText('Deepa is coming to visit')).not.toBeInTheDocument()
        )
    })

    it('keeps the reminder on screen when the browser refuses to speak', async () => {
        // Chrome blocks synthesis until the page has had a user gesture. The
        // reminder must stay visible and stay unannounced, not vanish silently.
        due.mockResolvedValue({ reminders: [REMINDER] })
        render(<ReminderAnnouncer />)

        await waitFor(() => expect(globalThis.speechSynthesis.speak).toHaveBeenCalled())
        lastUtterance().onerror({ error: 'not-allowed' })

        expect(await screen.findByText(/read it to me/i)).toBeInTheDocument()
        expect(markAnnounced).not.toHaveBeenCalled()
    })

    it('says nothing at all when a poll fails', async () => {
        due.mockRejectedValue(new Error('offline'))
        render(<ReminderAnnouncer />)

        await waitFor(() => expect(due).toHaveBeenCalled())
        expect(globalThis.speechSynthesis.speak).not.toHaveBeenCalled()
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
})
