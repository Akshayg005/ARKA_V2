import { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { api, recordActivity } from '../services/api'
import PageSkeleton, { RowsSkeleton } from '../components/Skeleton'
import { ArrowLeft, Check, Clock, Pill } from 'lucide-react'

/** "08:00" -> "8:00 in the morning" — plain language, no 24-hour clock. */
function spokenTime(hhmm) {
    const [h, m] = hhmm.split(':').map(Number)
    const period = h < 12 ? 'in the morning' : h < 18 ? 'in the afternoon' : 'in the evening'
    const hour12 = h % 12 === 0 ? 12 : h % 12
    return `${hour12}:${String(m).padStart(2, '0')} ${period}`
}

// Every state says what it means in words. A colour alone is not a message.
const STATE_COPY = {
    taken:    { label: 'Taken',        tag: 'tag--ok' },
    due:      { label: 'Take it now',  tag: 'tag--clay' },
    upcoming: { label: 'Later today',  tag: '' },
    missed:   { label: 'Not taken',    tag: 'tag--warn' },
    skipped:  { label: 'Skipped',      tag: 'tag--warn' }
}

function Medicines() {
    const [schedule, setSchedule] = useState(null)
    const [loading, setLoading] = useState(true)
    const [recording, setRecording] = useState(null)

    const load = useCallback(async () => {
        try {
            setSchedule(await api.medications.schedule())
        } catch (err) {
            console.error('Schedule load error:', err)
            setSchedule({ slots: [] })
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => {
        load()
        const t = setInterval(load, 60_000)
        return () => clearInterval(t)
    }, [load])

    const markTaken = async (slot) => {
        const key = `${slot.medication_id}|${slot.scheduled_time}`
        setRecording(key)
        try {
            await api.medications.record(slot.medication_id, slot.scheduled_time)
            recordActivity(
                'medication',
                `Took ${slot.name || 'a medicine'}${slot.dosage ? ` (${slot.dosage})` : ''}`,
                { medication_id: slot.medication_id, scheduled_time: slot.scheduled_time, status: 'taken' }
            )
            await load()
        } catch (err) {
            console.error('Record dose error:', err)
        } finally {
            setRecording(null)
        }
    }

    if (loading) {
        return (
            <PageSkeleton label="Loading your medicines">
                <RowsSkeleton count={4} />
            </PageSkeleton>
        )
    }

    const slots = schedule?.slots || []
    const taken = slots.filter(s => s.state === 'taken').length

    return (
        <main id="main" className="page">
            <div className="shell shell--narrow">

                <Link to="/patient" className="link link--arrow muted" style={{ fontSize: 'var(--text-sm)' }}>
                    <ArrowLeft size={15} aria-hidden="true" />
                    Home
                </Link>

                <h1 className="display display--m" style={{ marginTop: 'var(--s5)' }}>
                    My medicines
                </h1>

                {slots.length > 0 && (
                    <p className="lead" style={{ marginTop: 'var(--s3)' }}>
                        You have taken {taken} of {slots.length} today.
                    </p>
                )}

                {slots.length === 0 ? (
                    <div className="empty">
                        <Pill size={30} className="muted" aria-hidden="true" />
                        <div>
                            <h2 className="display display--s">No medicines yet</h2>
                            <p className="prose" style={{ marginTop: 'var(--s2)' }}>
                                Your caretaker has not added any medicines for you. Nothing to do
                                right now.
                            </p>
                        </div>
                    </div>
                ) : (
                    <ul style={{ listStyle: 'none', marginTop: 'var(--s8)' }}>
                        {slots.map(slot => {
                            const key = `${slot.medication_id}|${slot.scheduled_time}`
                            const copy = STATE_COPY[slot.state] || STATE_COPY.upcoming
                            const isDue = slot.state === 'due' || slot.state === 'missed'

                            return (
                                <li
                                    key={key}
                                    style={{
                                        padding: 'var(--s6) 0',
                                        borderBottom: '1px solid var(--rule)',
                                        opacity: slot.state === 'taken' ? 0.72 : 1
                                    }}
                                >
                                    <div className="row row--between row--top" style={{ gap: 'var(--s4)' }}>
                                        <div>
                                            <p className="row muted" style={{ gap: 'var(--s2)', fontSize: 'var(--text-md)' }}>
                                                <Clock size={15} aria-hidden="true" />
                                                {spokenTime(slot.scheduled_time)}
                                            </p>

                                            <h2 className="display display--s" style={{ marginTop: 'var(--s2)' }}>
                                                {slot.name}
                                            </h2>

                                            {(slot.dosage || slot.instructions) && (
                                                <p style={{ marginTop: 'var(--s1)', fontSize: 'var(--text-md)', color: 'var(--ink-secondary)' }}>
                                                    {[slot.dosage, slot.instructions].filter(Boolean).join(' · ')}
                                                </p>
                                            )}
                                        </div>

                                        <span className={`tag ${copy.tag}`}>{copy.label}</span>
                                    </div>

                                    {isDue && (
                                        <button
                                            onClick={() => markTaken(slot)}
                                            disabled={recording === key}
                                            className="calm-btn"
                                            style={{
                                                marginTop: 'var(--s4)',
                                                background: 'var(--clay)',
                                                color: 'var(--paper)'
                                            }}
                                        >
                                            {recording === key
                                                ? <><span className="spinner spinner--lg spinner--onDark" /> Saving</>
                                                : <><Check size={26} aria-hidden="true" /> I took it</>}
                                        </button>
                                    )}

                                    {slot.state === 'taken' && slot.taken_at && (
                                        <p className="muted" style={{ marginTop: 'var(--s3)', fontSize: 'var(--text-md)' }}>
                                            You took this at{' '}
                                            {new Date(slot.taken_at).toLocaleTimeString([], {
                                                hour: 'numeric', minute: '2-digit'
                                            })}.
                                        </p>
                                    )}
                                </li>
                            )
                        })}
                    </ul>
                )}

                <p className="muted" style={{ marginTop: 'var(--s8)', fontSize: 'var(--text-md)' }}>
                    If you are unsure whether you have taken something, this page is the record.
                    Ask your caretaker before taking anything twice.
                </p>

            </div>
        </main>
    )
}

export default Medicines
