import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * The patient's day, as a caretaker reads it.
 *
 * The behaviour that matters most here is the difference between "nothing
 * happened" and "we could not find out". Showing an empty timeline when the
 * request failed would tell a caretaker their patient did nothing all day,
 * which is both false and alarming.
 */

const day = vi.fn()

vi.mock('../../../services/api', () => ({
    api: { activity: { day: (...args) => day(...args) } },
    localDate: (d = new Date()) => {
        const pad = n => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    },
    localTime: () => '09:30',
    recordActivity: vi.fn()
}))

const DailySummary = (await import('../DailySummary')).default

const TODAY = (() => {
    const d = new Date()
    const pad = n => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
})()

function aDay(overrides = {}) {
    return {
        date: TODAY,
        patient_id: 'p1',
        events: [],
        groups: [],
        totals: { all: 0 },
        first_at: null,
        last_at: null,
        ...overrides
    }
}

const EVENTS = [
    {
        id: 'e1',
        event_type: 'voice_command',
        summary: 'Asked: “where are my glasses”',
        detail: {},
        event_time: '14:20'
    },
    {
        id: 'e2',
        event_type: 'medication',
        summary: 'Took Donepezil (5mg)',
        detail: {},
        event_time: '08:05'
    },
    {
        id: 'e3',
        event_type: 'sos',
        summary: 'Pressed “Get help now”',
        detail: { note: 'Nobody was assigned to receive this alert' },
        event_time: '16:40'
    }
]

const FULL_DAY = aDay({
    events: EVENTS,
    groups: [
        { type: 'voice_command', label: 'Asked Saathi', count: 1, events: [EVENTS[0]] },
        { type: 'medication', label: 'Medicines', count: 1, events: [EVENTS[1]] },
        { type: 'sos', label: 'Asked for help', count: 1, events: [EVENTS[2]] }
    ],
    totals: { all: 3, voice_command: 1, medication: 1, sos: 1 },
    first_at: '08:05',
    last_at: '16:40'
})

beforeEach(() => {
    day.mockReset().mockResolvedValue(aDay())
})

const renderSummary = () =>
    render(<DailySummary patientId="p1" patientName="Pat Ient" />)

describe('loading the day', () => {
    it('asks for today by default', async () => {
        renderSummary()

        await waitFor(() => expect(day).toHaveBeenCalledWith('p1', TODAY))
    })

    it('shows the day it is displaying', async () => {
        renderSummary()

        expect(await screen.findByText('Today')).toBeInTheDocument()
    })
})

describe('a day with things in it', () => {
    beforeEach(() => day.mockResolvedValue(FULL_DAY))

    it('lists what the patient did', async () => {
        renderSummary()

        expect(await screen.findByText(/where are my glasses/)).toBeInTheDocument()
        expect(screen.getByText(/Took Donepezil/)).toBeInTheDocument()
    })

    it('shows the time of each thing', async () => {
        renderSummary()

        expect(await screen.findByText('2:20pm')).toBeInTheDocument()
        expect(screen.getByText('8:05am')).toBeInTheDocument()
    })

    it('summarises when the day started and ended', async () => {
        renderSummary()

        expect(await screen.findByText(/First at 8:05am/)).toBeInTheDocument()
        expect(screen.getByText(/Last at 4:40pm/)).toBeInTheDocument()
    })

    it('counts the day in total', async () => {
        renderSummary()

        expect(await screen.findByText(/3 things in all/)).toBeInTheDocument()
    })

    it('groups the day by kind, with counts', async () => {
        renderSummary()

        expect(await screen.findByText(/Asked Saathi: 1/)).toBeInTheDocument()
        expect(screen.getByText(/Medicines: 1/)).toBeInTheDocument()
    })

    it('surfaces the note attached to an event', async () => {
        renderSummary()

        expect(await screen.findByText(/nobody was assigned to receive/i)).toBeInTheDocument()
    })
})

describe('a day with nothing in it', () => {
    it('says nothing was recorded, not that the patient was inactive', async () => {
        day.mockResolvedValue(aDay())
        renderSummary()

        expect(await screen.findByText(/nothing recorded today/i)).toBeInTheDocument()
    })

    it('explains that today is still filling in', async () => {
        day.mockResolvedValue(aDay())
        renderSummary()

        expect(await screen.findByText(/fills in as Pat uses SmritiSetu/i)).toBeInTheDocument()
    })
})

describe('when the day cannot be loaded', () => {
    // This is the distinction that matters: a failure must never render as an
    // empty day, which reads as "your patient did nothing".
    it('says so rather than showing an empty timeline', async () => {
        day.mockRejectedValue(new Error('Patient not assigned to you'))
        renderSummary()

        expect(await screen.findByRole('alert')).toHaveTextContent(/not assigned to you/i)
        expect(screen.queryByText(/nothing recorded/i)).not.toBeInTheDocument()
    })
})

describe('moving between days', () => {
    beforeEach(() => day.mockResolvedValue(FULL_DAY))

    it('steps back a day', async () => {
        const user = userEvent.setup()
        renderSummary()
        await screen.findByText('Today')

        await user.click(screen.getByRole('button', { name: /show the day before/i }))

        await waitFor(() => expect(screen.getByText('Yesterday')).toBeInTheDocument())
    })

    it('requests the earlier day from the server', async () => {
        const user = userEvent.setup()
        renderSummary()
        await screen.findByText('Today')

        await user.click(screen.getByRole('button', { name: /show the day before/i }))

        await waitFor(() => {
            const requested = day.mock.calls.map(c => c[1])
            expect(requested.some(d => d < TODAY)).toBe(true)
        })
    })

    // The record is a log of what happened, so there is nothing ahead of today
    // to look at.
    it('cannot step past today', async () => {
        renderSummary()
        await screen.findByText('Today')

        expect(screen.getByRole('button', { name: /show the day after/i })).toBeDisabled()
    })

    it('offers a way back to today once looking at an earlier day', async () => {
        const user = userEvent.setup()
        renderSummary()
        await screen.findByText('Today')
        await user.click(screen.getByRole('button', { name: /show the day before/i }))
        await screen.findByText('Yesterday')

        await user.click(screen.getByRole('button', { name: /^today$/i }))

        await waitFor(() => expect(screen.getByText('Today')).toBeInTheDocument())
    })

    it('does not offer the Today shortcut when already on today', async () => {
        renderSummary()
        await screen.findByText('Today')

        expect(screen.queryByRole('button', { name: /^today$/i })).not.toBeInTheDocument()
    })
})
