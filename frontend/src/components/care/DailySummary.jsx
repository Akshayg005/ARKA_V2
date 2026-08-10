import { useState, useEffect, useCallback } from 'react'
import {
    HelpCircle, User, ScanSearch, Pill, LifeBuoy,
    Phone, MapPin, Smartphone, Sunrise, Sunset, ChevronLeft, ChevronRight
} from 'lucide-react'
import { api, localDate } from '../../services/api'

/**
 * What the patient did today.
 *
 * A caretaker's real question is "how was her day?", and until now answering it
 * meant reading four separate panels and holding the timeline in your head.
 * This is that day in one place, in the order it happened, in the patient's own
 * words where there are any.
 *
 * The day resets each morning because the view is scoped to one calendar date
 * and opens on today. The rows are not deleted — a caretaker asked at a
 * six-week appointment whether things have been getting worse needs to be able
 * to look back, and a nightly wipe would make that unanswerable.
 */

const ICONS = {
    voice_command: HelpCircle,
    recognition: User,
    object_scan: ScanSearch,
    medication: Pill,
    sos: LifeBuoy,
    call: Phone,
    place: MapPin,
    screen: Smartphone
}

/** Types worth calling out even when the count is small. */
const NOTABLE = new Set(['sos', 'place'])

const TIME_FORMAT = (hhmm) => {
    if (!hhmm) return ''
    const [h, m] = hhmm.split(':')
    const hour = Number(h)
    const suffix = hour < 12 ? 'am' : 'pm'
    const display = hour % 12 === 0 ? 12 : hour % 12
    return `${display}:${m}${suffix}`
}

/** Turn a YYYY-MM-DD into something a person reads. */
function describeDate(iso) {
    const today = localDate(new Date())
    if (iso === today) return 'Today'

    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    if (iso === localDate(yesterday)) return 'Yesterday'

    const [y, m, d] = iso.split('-').map(Number)
    return new Date(y, m - 1, d).toLocaleDateString([], {
        weekday: 'long', day: 'numeric', month: 'long'
    })
}

function shiftDate(iso, days) {
    const [y, m, d] = iso.split('-').map(Number)
    const date = new Date(y, m - 1, d)
    date.setDate(date.getDate() + days)
    return localDate(date)
}

function DailySummary({ patientId, patientName }) {
    const today = localDate(new Date())
    const [date, setDate] = useState(today)
    const [day, setDay] = useState(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')

    const load = useCallback(async (which) => {
        setLoading(true)
        setError('')
        try {
            setDay(await api.activity.day(patientId, which))
        } catch (err) {
            // Saying so is better than an empty timeline, which reads as
            // "they did nothing today" — a very different and alarming claim.
            setError(err.message || 'Could not load this day.')
            setDay(null)
        } finally {
            setLoading(false)
        }
    }, [patientId])

    useEffect(() => { load(date) }, [load, date])

    const firstName = (patientName || '').split(' ')[0] || 'They'

    return (
        <div>
            <div className="row row--between row--wrap" style={{ gap: 'var(--s3)', marginBottom: 'var(--s4)' }}>
                <h3 className="row eyebrow" style={{ gap: 'var(--s2)' }}>
                    <Sunrise size={14} aria-hidden="true" />
                    {describeDate(date)}
                </h3>

                {/* Worded, not just arrowed.
                    A bare < and > leave the caretaker to work out what moves —
                    the date, the list, the page? — and this panel is read by
                    people who are tired and in a hurry. `title` gives the same
                    explanation on hover for anyone who still wants it. */}
                <div className="row" style={{ gap: 'var(--s2)' }}>
                    {/* Disabled while a day is loading. Changing the date only
                        sets state — the fetch happens in an effect — so without
                        this a caretaker can click through five days faster than
                        the responses arrive, and whichever lands last wins
                        regardless of which day is on screen. */}
                    <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => setDate(shiftDate(date, -1))}
                        disabled={loading}
                        title={`See what ${firstName} did the day before ${describeDate(date).toLowerCase()}`}
                        aria-label={`Show the day before ${describeDate(date)}`}
                    >
                        <ChevronLeft size={15} aria-hidden="true" />
                        Earlier day
                    </button>
                    <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => setDate(shiftDate(date, 1))}
                        disabled={loading || date >= today}
                        title={date >= today
                            ? 'This is the most recent day there is'
                            : `See what ${firstName} did the day after ${describeDate(date).toLowerCase()}`}
                        aria-label={`Show the day after ${describeDate(date)}`}
                    >
                        Later day
                        <ChevronRight size={15} aria-hidden="true" />
                    </button>
                    {date !== today && (
                        <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => setDate(today)}
                            title="Jump back to today"
                        >
                            Today
                        </button>
                    )}
                </div>
            </div>

            {loading && <p className="muted">Loading {firstName}&rsquo;s day&hellip;</p>}

            {error && (
                <p className="notice notice--error" role="alert" style={{ fontSize: 'var(--text-sm)' }}>
                    {error}
                </p>
            )}

            {!loading && !error && day && (
                day.events.length === 0 ? (
                    <div className="empty">
                        <p>Nothing recorded {describeDate(date).toLowerCase()}.</p>
                        <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                            {date === today
                                ? `This fills in as ${firstName} uses SmritiSetu during the day.`
                                : `${firstName} did not use SmritiSetu on this day.`}
                        </p>
                    </div>
                ) : (
                    <>
                        {/* The shape of the day, before the detail of it. */}
                        <p className="row row--wrap muted" style={{ gap: 'var(--s4)', fontSize: 'var(--text-sm)' }}>
                            <span className="row" style={{ gap: 'var(--s2)' }}>
                                <Sunrise size={13} aria-hidden="true" />
                                First at {TIME_FORMAT(day.first_at)}
                            </span>
                            <span className="row" style={{ gap: 'var(--s2)' }}>
                                <Sunset size={13} aria-hidden="true" />
                                Last at {TIME_FORMAT(day.last_at)}
                            </span>
                            <span>{day.totals.all} {day.totals.all === 1 ? 'thing' : 'things'} in all</span>
                        </p>

                        <ul
                            className="row row--wrap"
                            style={{ listStyle: 'none', gap: 'var(--s2)', margin: 'var(--s4) 0' }}
                        >
                            {day.groups.map(group => {
                                const Icon = ICONS[group.type] || Smartphone
                                return (
                                    <li
                                        key={group.type}
                                        className={`tag ${NOTABLE.has(group.type) ? 'tag--warn' : ''}`}
                                    >
                                        <Icon size={12} aria-hidden="true" />
                                        {group.label}: {group.count}
                                    </li>
                                )
                            })}
                        </ul>

                        <ol
                            style={{
                                listStyle: 'none',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 'var(--s1)',
                                maxHeight: '340px',
                                overflowY: 'auto'
                            }}
                        >
                            {day.events.map(event => {
                                const Icon = ICONS[event.event_type] || Smartphone
                                return (
                                    <li
                                        key={event.id}
                                        className="row row--top"
                                        style={{
                                            gap: 'var(--s3)',
                                            padding: 'var(--s3) 0',
                                            borderBottom: '1px solid var(--rule-faint)'
                                        }}
                                    >
                                        <Icon
                                            size={15}
                                            aria-hidden="true"
                                            style={{
                                                flexShrink: 0,
                                                marginTop: 3,
                                                color: event.event_type === 'sos'
                                                    ? 'var(--signal)'
                                                    : 'var(--clay)'
                                            }}
                                        />
                                        <div style={{ minWidth: 0, flex: 1 }}>
                                            <p>{event.summary}</p>
                                            {event.detail?.note && (
                                                <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 2 }}>
                                                    {event.detail.note}
                                                </p>
                                            )}
                                        </div>
                                        <span className="mono muted" style={{ flexShrink: 0, fontSize: 'var(--text-xs)' }}>
                                            {TIME_FORMAT(event.event_time)}
                                        </span>
                                    </li>
                                )
                            })}
                        </ol>
                    </>
                )
            )}
        </div>
    )
}

export default DailySummary
