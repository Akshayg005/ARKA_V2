import { useState, useEffect, useCallback } from 'react'
import { api, localDate, localTime } from '../../services/api'
import { Plus, Trash2, X, Save, BellRing, Check, Volume2 } from 'lucide-react'
import { RowsSkeleton } from '../Skeleton'

/** "17:30" -> "5:30pm". The 24-hour clock is for the database, not for people. */
const prettyTime = (hhmm) => {
    if (!hhmm) return ''
    const [h, m] = hhmm.split(':').map(Number)
    const period = h < 12 ? 'am' : 'pm'
    const hour12 = h % 12 === 0 ? 12 : h % 12
    return `${hour12}:${String(m).padStart(2, '0')}${period}`
}

/** "Today", "Tomorrow", or "Tue 4 Aug" — relative to the caretaker's own day. */
const prettyDate = (iso) => {
    const today = localDate(new Date())
    if (iso === today) return 'Today'

    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    if (iso === localDate(tomorrow)) return 'Tomorrow'

    return new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, {
        weekday: 'short', day: 'numeric', month: 'short'
    })
}

/**
 * Where a reminder has got to.
 *
 * Three states rather than two, for the same reason the safety badge has three:
 * "scheduled", "said out loud" and "the patient confirmed they heard it" are
 * genuinely different, and collapsing the last two would tell a caretaker
 * someone had heard something when all that is known is that a speaker made a
 * noise in an empty room.
 */
function ReminderState({ reminder }) {
    if (reminder.acknowledged_at) {
        return (
            <span className="tag tag--ok row" style={{ gap: 'var(--s1)' }}>
                <Check size={11} aria-hidden="true" /> Heard
            </span>
        )
    }
    if (reminder.announced_at) {
        return (
            <span className="tag row" style={{ gap: 'var(--s1)' }}>
                <Volume2 size={11} aria-hidden="true" /> Said aloud
            </span>
        )
    }
    return <span className="tag">Scheduled</span>
}

/**
 * Reminders a caretaker schedules for one patient.
 *
 * What is being written here is a sentence that will be *spoken* in the
 * patient's room at a given moment — so the form asks for it in those terms
 * ("what should they hear?") rather than as a title and a description, and the
 * list afterwards reports whether it actually reached them.
 */
function Reminders({ patientId, patientName }) {
    const [reminders, setReminders] = useState([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')
    const [composing, setComposing] = useState(false)

    const firstName = (patientName || 'they').split(' ')[0]

    const load = useCallback(async () => {
        if (!patientId) return
        try {
            const { reminders: list } = await api.reminders.list(patientId, 'upcoming')
            setReminders(list || [])
            setError('')
        } catch (err) {
            console.error('Load reminders error:', err)
            setError('Could not load reminders.')
        } finally {
            setLoading(false)
        }
    }, [patientId])

    useEffect(() => { load() }, [load])

    const remove = async (reminder) => {
        setError('')
        try {
            await api.reminders.remove(reminder.id)
            setReminders(prev => prev.filter(r => r.id !== reminder.id))
        } catch (err) {
            console.error('Delete reminder error:', err)
            setError('Could not remove that reminder — it is still scheduled.')
        }
    }

    return (
        <div>
            <div className="row row--between" style={{ gap: 'var(--s3)', marginBottom: 'var(--s3)' }}>
                <h3 className="row eyebrow" style={{ gap: 'var(--s2)' }}>
                    <BellRing size={14} aria-hidden="true" /> Reminders
                </h3>
                <button
                    type="button"
                    onClick={() => setComposing(true)}
                    className="btn btn--ghost btn--sm"
                    title={`Schedule something to be read aloud to ${firstName}`}
                >
                    <Plus size={14} aria-hidden="true" />
                    Add reminder
                </button>
            </div>

            {error && (
                <p className="notice notice--error" role="alert" style={{ fontSize: 'var(--text-sm)' }}>
                    {error}
                </p>
            )}

            {loading ? (
                <RowsSkeleton count={2} />
            ) : reminders.length === 0 ? (
                <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                    Nothing scheduled. A reminder is read aloud to {firstName} at the
                    time you set, on whichever device they have open.
                </p>
            ) : (
                <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 'var(--s2)' }}>
                    {reminders.map(reminder => (
                        <li
                            key={reminder.id}
                            className="row row--between row--top"
                            style={{ gap: 'var(--s3)', padding: 'var(--s2) 0', borderBottom: '1px solid var(--rule-faint)' }}
                        >
                            <div style={{ minWidth: 0 }}>
                                <span style={{ fontWeight: 500 }}>{reminder.title}</span>
                                {reminder.notes && (
                                    <span className="muted" style={{ display: 'block', fontSize: 'var(--text-sm)' }}>
                                        {reminder.notes}
                                    </span>
                                )}
                                <span
                                    className="row row--wrap mono muted"
                                    style={{ gap: 'var(--s2)', marginTop: 2, fontSize: 'var(--text-xs)' }}
                                >
                                    {prettyDate(reminder.remind_date)} at {prettyTime(reminder.remind_time)}
                                    <ReminderState reminder={reminder} />
                                </span>
                            </div>

                            <button
                                type="button"
                                onClick={() => remove(reminder)}
                                className="btn btn--quiet btn--icon"
                                style={{ color: 'var(--signal)', flexShrink: 0 }}
                                aria-label={`Remove the reminder “${reminder.title}”`}
                            >
                                <Trash2 size={14} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            {composing && (
                <ReminderModal
                    patientId={patientId}
                    patientName={patientName}
                    onClose={() => setComposing(false)}
                    onSaved={() => { setComposing(false); load() }}
                />
            )}
        </div>
    )
}

function ReminderModal({ patientId, patientName, onClose, onSaved }) {
    const [title, setTitle] = useState('')
    const [notes, setNotes] = useState('')
    const [date, setDate] = useState(() => localDate(new Date()))
    const [time, setTime] = useState('')
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')

    const today = localDate(new Date())
    const firstName = (patientName || 'them').split(' ')[0]

    const submit = async (e) => {
        e.preventDefault()

        if (!title.trim()) {
            setError('Say what the reminder should tell them.')
            return
        }
        if (!time) {
            setError('Choose a time for it to be read out.')
            return
        }

        // A reminder in the past is never spoken — the announcer refuses
        // anything more than ninety minutes stale, because saying "your
        // daughter arrives at five" at nine in the evening is not a late
        // reminder, it is a false one. Caught here so the caretaker finds out
        // now rather than by its silence.
        if (date < today || (date === today && time < localTime(new Date()))) {
            setError('That time has already passed. Choose a time still to come.')
            return
        }

        setSaving(true)
        setError('')

        try {
            await api.reminders.create({
                patient_id: patientId,
                title: title.trim(),
                notes: notes.trim() || undefined,
                remind_date: date,
                remind_time: time
            })
            onSaved()
        } catch (err) {
            console.error('Create reminder error:', err)
            setError(err.message || 'Could not save this reminder')
            setSaving(false)
        }
    }

    return (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="reminder-title">
            <div className="modal">
                <div className="modal__head">
                    <div>
                        <p className="eyebrow">New reminder</p>
                        <h2 id="reminder-title" className="display display--s" style={{ marginTop: 'var(--s1)' }}>
                            What should {firstName} hear?
                        </h2>
                    </div>
                    <button onClick={onClose} className="btn btn--quiet btn--icon" aria-label="Close">
                        <X size={20} aria-hidden="true" />
                    </button>
                </div>

                <form onSubmit={submit}>
                    <div className="modal__body stack" style={{ '--gap': 'var(--s5)' }}>
                        {error && <div className="notice notice--error" role="alert">{error}</div>}

                        <div className="field">
                            <label className="label" htmlFor="reminder-text">
                                The reminder <span className="label__req">*</span>
                            </label>
                            <input
                                id="reminder-text"
                                className="input"
                                value={title}
                                onChange={(e) => setTitle(e.target.value)}
                                placeholder="Deepa is coming to visit"
                                maxLength={200}
                                required
                            />
                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                Read out word for word, so write it as you would say it in the
                                room. One short sentence carries best.
                            </p>
                        </div>

                        <div className="field">
                            <label className="label" htmlFor="reminder-notes">Anything to add</label>
                            <input
                                id="reminder-notes"
                                className="input"
                                value={notes}
                                onChange={(e) => setNotes(e.target.value)}
                                placeholder="She will let herself in"
                                maxLength={500}
                            />
                        </div>

                        <div className="row row--wrap" style={{ gap: 'var(--s4)' }}>
                            <div className="field" style={{ flex: '1 1 160px' }}>
                                <label className="label" htmlFor="reminder-date">
                                    Date <span className="label__req">*</span>
                                </label>
                                <input
                                    id="reminder-date"
                                    type="date"
                                    className="input"
                                    value={date}
                                    min={today}
                                    onChange={(e) => setDate(e.target.value)}
                                    required
                                />
                            </div>

                            <div className="field" style={{ flex: '1 1 140px' }}>
                                <label className="label" htmlFor="reminder-time">
                                    Time <span className="label__req">*</span>
                                </label>
                                <input
                                    id="reminder-time"
                                    type="time"
                                    className="input"
                                    value={time}
                                    onChange={(e) => setTime(e.target.value)}
                                    required
                                />
                            </div>
                        </div>

                        <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                            {date && time
                                ? `${firstName} will hear this ${prettyDate(date).toLowerCase()} at ${prettyTime(time)}, on whichever device they have open. You will see here whether it reached them.`
                                : 'This is spoken on the patient’s own device, in their own time zone.'}
                        </p>
                    </div>

                    <div className="modal__foot">
                        <button type="button" onClick={onClose} className="btn btn--ghost">Cancel</button>
                        <button type="submit" className="btn btn--primary" disabled={saving}>
                            {saving
                                ? <><span className="spinner spinner--onDark" /> Saving</>
                                : <><Save size={15} aria-hidden="true" /> Schedule it</>}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    )
}

export default Reminders
