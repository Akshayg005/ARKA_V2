import { useAuth } from '../hooks/useAuth'
import { useSpokenReminders } from '../hooks/useSpokenReminders'
import { BellRing, Check, Volume2 } from 'lucide-react'

/**
 * The reminder, when its time comes.
 *
 * Mounted app-wide rather than on the home screen, because a reminder set for
 * five o'clock has to arrive at five o'clock whatever the patient happens to be
 * doing — looking at their medicines, pointing the camera at someone, or
 * sitting on a page they opened an hour ago and forgot.
 *
 * A sheet rather than a modal, deliberately. Everything this shows is also
 * spoken, so it does not need to seize the screen, and covering the page would
 * mean covering "Get help now" — a reminder about a visitor must never stand
 * between someone and the button they press when they are frightened.
 */
function ReminderAnnouncer() {
    const { profile } = useAuth()
    const isPatient = profile?.role === 'patient'

    const { active, speechBlocked, repeat, dismiss } = useSpokenReminders({
        enabled: isPatient
    })

    if (!isPatient || active.length === 0) return null

    // One at a time. Two reminders side by side is a decision, and this screen
    // should never ask its reader to make one; the next appears once this is
    // dealt with.
    const reminder = active[0]

    return (
        <aside className="reminder-sheet" role="alert" aria-live="assertive">
            <div className="reminder-sheet__inner">
                <p className="eyebrow eyebrow--clay row" style={{ gap: 'var(--s2)' }}>
                    <BellRing size={15} aria-hidden="true" />
                    A reminder for you
                </p>

                <h2 className="display display--m" style={{ marginTop: 'var(--s3)' }}>
                    {reminder.title}
                </h2>

                {reminder.notes && (
                    <p style={{ marginTop: 'var(--s2)', fontSize: 'var(--text-lg)', color: 'var(--ink-secondary)' }}>
                        {reminder.notes}
                    </p>
                )}

                {/* Shown only when the browser refused to speak — usually
                    because the page has not been touched yet this session.
                    Pressing anything at all is the gesture that unblocks it,
                    and "Read it to me" is the obvious thing to press. */}
                {speechBlocked && (
                    <p className="muted" style={{ marginTop: 'var(--s3)', fontSize: 'var(--text-sm)' }}>
                        Press &ldquo;Read it to me&rdquo; to hear this out loud.
                    </p>
                )}

                <div className="reminder-sheet__actions">
                    <button
                        type="button"
                        onClick={() => repeat(reminder)}
                        className="calm-btn"
                        style={{ background: 'var(--paper-sunken)', borderColor: 'var(--rule)' }}
                    >
                        <Volume2 size={26} aria-hidden="true" />
                        Read it to me
                    </button>

                    <button
                        type="button"
                        onClick={() => dismiss(reminder)}
                        className="calm-btn"
                        style={{ background: 'var(--clay)', color: 'var(--paper)' }}
                    >
                        <Check size={28} aria-hidden="true" />
                        I have heard it
                    </button>
                </div>

                {active.length > 1 && (
                    <p className="muted" style={{ marginTop: 'var(--s3)', fontSize: 'var(--text-sm)' }}>
                        {active.length - 1} more after this one.
                    </p>
                )}
            </div>
        </aside>
    )
}

export default ReminderAnnouncer
