import { useState } from 'react'
import { api } from '../services/api'
import PublicId from './PublicId'
import { Search, Check, X, User, ArrowLeft, ShieldCheck, Users } from 'lucide-react'

const RELATIONSHIPS = [
    'Daughter', 'Son', 'Spouse', 'Sibling', 'Parent',
    'Friend', 'Neighbour', 'Professional carer'
]

const OTHER = '__other__'

/**
 * Take a patient into your care.
 *
 * Finding them is done by ID rather than by name. A name search was wrong in
 * both directions: it missed people whose spelling the caretaker had only ever
 * heard, and it returned strangers who happened to share a name — a list with
 * nothing on it to tell one Meena from another, from which you were invited to
 * pick someone and take over their care.
 *
 * The ID resolves to exactly one person, so instead of a list this shows that
 * one person in enough detail — photo, name, age — to confirm they are who you
 * meant *before* anything is claimed.
 */
function AssignPatient({ onClose, onAssigned }) {
    const [query, setQuery] = useState('')
    const [match, setMatch] = useState(null)      // { patient, already_in_your_care, caretaker_count }
    const [looking, setLooking] = useState(false)
    const [confirmed, setConfirmed] = useState(false)

    const [relationship, setRelationship] = useState('')
    const [otherChosen, setOtherChosen] = useState(false)

    const [assigning, setAssigning] = useState(false)
    const [error, setError] = useState('')
    const [success, setSuccess] = useState('')

    const lookUpPatient = async (e) => {
        e?.preventDefault()
        if (!query.trim()) return

        setLooking(true)
        setError('')
        setMatch(null)

        try {
            setMatch(await api.patients.lookup(query.trim()))
        } catch (err) {
            // A mistyped ID is the ordinary case here, not an exception, so the
            // server's own wording ("No patient has that ID") is shown as-is
            // rather than replaced with something about a failed request.
            setError(err.message || 'That ID could not be checked. Please try again.')
        } finally {
            setLooking(false)
        }
    }

    const assignPatient = async () => {
        const patient = match?.patient
        if (!patient) return

        setAssigning(true)
        setError('')

        try {
            // Goes through the API so the claim is conditional server-side: if
            // two caretakers pick the same person at once, exactly one wins and
            // the other is told, instead of silently overwriting.
            await api.patients.claim(patient.id, relationship.trim() || undefined)

            setSuccess(`${patient.full_name} is now in your care.`)
            setTimeout(() => {
                onAssigned?.()
                onClose?.()
            }, 1400)
        } catch (err) {
            console.error('Assign error:', err)
            setError(err.message || 'That patient could not be assigned to you.')
            setConfirmed(false)
            setAssigning(false)
        }
    }

    const patient = match?.patient
    const blocked = Boolean(match?.already_in_your_care)

    return (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="assign-title">
            <div className="modal">
                <div className="modal__head">
                    <div>
                        <p className="eyebrow">Care assignment</p>
                        <h2 id="assign-title" className="display display--s" style={{ marginTop: 'var(--s1)' }}>
                            {confirmed ? 'How are you related?' : 'Find a patient'}
                        </h2>
                    </div>
                    <button onClick={onClose} className="btn btn--quiet btn--icon" aria-label="Close">
                        <X size={20} aria-hidden="true" />
                    </button>
                </div>

                <div className="modal__body stack" style={{ '--gap': 'var(--s5)' }}>
                    {error && <div className="notice notice--error" role="alert">{error}</div>}
                    {success && <div className="notice notice--ok" role="status">{success}</div>}

                    {/* ---- Step 1: their ID ---------------------------------- */}
                    {!confirmed && !success && (
                        <>
                            <form onSubmit={lookUpPatient} className="field">
                                <label className="label" htmlFor="patient-id">Patient ID</label>
                                <div className="row" style={{ gap: 'var(--s2)' }}>
                                    <input
                                        id="patient-id"
                                        type="text"
                                        value={query}
                                        onChange={(e) => setQuery(e.target.value)}
                                        className="input mono"
                                        placeholder="ARKA-P-K7M2QX"
                                        autoComplete="off"
                                        autoCapitalize="characters"
                                        spellCheck="false"
                                        aria-describedby="patient-id-help"
                                    />
                                    <button
                                        type="submit"
                                        className="btn btn--primary"
                                        disabled={looking || !query.trim()}
                                        aria-label="Look up this ID"
                                    >
                                        {looking
                                            ? <span className="spinner spinner--onDark" />
                                            : <Search size={16} aria-hidden="true" />}
                                    </button>
                                </div>
                                <p id="patient-id-help" className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                    The patient can read this to you from their own profile screen.
                                    Capitals and hyphens do not matter.
                                </p>
                            </form>

                            {patient && (
                                <div className="reveal">
                                    <p
                                        className="eyebrow"
                                        style={{ paddingBottom: 'var(--s3)', borderBottom: '1px solid var(--rule)' }}
                                    >
                                        This ID belongs to
                                    </p>

                                    <PatientMatch match={match} />

                                    {blocked ? (
                                        <div className="notice notice--warn" style={{ marginTop: 'var(--s5)' }} role="status">
                                            {patient.full_name} is already in your care. You can find
                                            them on your dashboard.
                                        </div>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => setConfirmed(true)}
                                            className="btn btn--primary btn--block btn--lg"
                                            style={{ marginTop: 'var(--s5)' }}
                                        >
                                            <Check size={16} aria-hidden="true" />
                                            Yes, this is them
                                        </button>
                                    )}
                                </div>
                            )}
                        </>
                    )}

                    {/* ---- Step 2: say how you are related -------------------- */}
                    {confirmed && !success && (
                        <div className="reveal">
                            <button
                                type="button"
                                onClick={() => { setConfirmed(false); setRelationship(''); setOtherChosen(false) }}
                                className="btn btn--quiet btn--sm"
                                style={{ paddingLeft: 0 }}
                            >
                                <ArrowLeft size={14} aria-hidden="true" />
                                Back
                            </button>

                            <div style={{ marginTop: 'var(--s4)' }}>
                                <PatientMatch match={match} />
                            </div>

                            <div className="field" style={{ marginTop: 'var(--s5)' }}>
                                <label className="label" htmlFor="assign-rel">Your relationship</label>

                                {/* `otherChosen` is tracked separately from the value.
                                    Without it there is no way to distinguish "picked
                                    Other, has not typed yet" from "picked nothing" —
                                    both are the empty string — so the free-text box
                                    never appeared and Other was a dead end. */}
                                <select
                                    id="assign-rel"
                                    value={otherChosen ? OTHER : relationship}
                                    onChange={(e) => {
                                        const value = e.target.value
                                        setOtherChosen(value === OTHER)
                                        setRelationship(value === OTHER ? '' : value)
                                    }}
                                    className="input"
                                >
                                    <option value="">Select relationship&hellip;</option>
                                    {RELATIONSHIPS.map(r => (
                                        <option key={r} value={r}>{r}</option>
                                    ))}
                                    <option value={OTHER}>Other</option>
                                </select>

                                {otherChosen && (
                                    <input
                                        type="text"
                                        className="input"
                                        style={{ marginTop: 'var(--s2)' }}
                                        value={relationship}
                                        onChange={(e) => setRelationship(e.target.value)}
                                        placeholder="Please specify"
                                        maxLength={80}
                                        aria-label="Your relationship to this patient"
                                    />
                                )}

                                <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 'var(--s2)' }}>
                                    Optional, and editable later. It shows on their profile as
                                    &ldquo;your daughter&rdquo;, which helps them place who you are.
                                </p>
                            </div>

                            <button
                                onClick={assignPatient}
                                className="btn btn--primary btn--block btn--lg"
                                style={{ marginTop: 'var(--s5)' }}
                                disabled={assigning}
                            >
                                {assigning
                                    ? <><span className="spinner spinner--onDark" /> Assigning</>
                                    : <><Check size={16} aria-hidden="true" /> Take into my care</>}
                            </button>
                        </div>
                    )}

                    {!success && (
                        <p className="prose" style={{ fontSize: 'var(--text-sm)' }}>
                            Once assigned you manage their known faces, medicines, reminders and
                            safe zones — and their SOS alerts reach you.
                        </p>
                    )}
                </div>
            </div>
        </div>
    )
}

/**
 * The person behind an ID, in enough detail to recognise them.
 *
 * Every field here exists to answer one question — "is this the person I mean?"
 * — for someone who already knows them. Hence the photo and the age, and hence
 * the phone number arriving pre-masked from the server: it confirms a number
 * you already have without handing out one you do not.
 */
function PatientMatch({ match }) {
    const { patient, caretaker_count: carers } = match

    return (
        <div className="panel panel--pad" style={{ marginTop: 'var(--s4)' }}>
            <div className="row row--top" style={{ gap: 'var(--s4)' }}>
                {patient.avatar_url ? (
                    <img
                        src={patient.avatar_url}
                        alt={`Photograph of ${patient.full_name}`}
                        width={56}
                        height={56}
                        style={{
                            width: 56, height: 56, borderRadius: '50%',
                            objectFit: 'cover', flexShrink: 0
                        }}
                    />
                ) : (
                    <span
                        className="row"
                        style={{
                            width: 56, height: 56, borderRadius: '50%', flexShrink: 0,
                            justifyContent: 'center', background: 'var(--rule-faint)'
                        }}
                        aria-hidden="true"
                    >
                        <User size={22} className="muted" />
                    </span>
                )}

                <div style={{ minWidth: 0 }}>
                    <p style={{ fontSize: 'var(--text-md)', fontWeight: 600 }}>
                        {patient.full_name}
                    </p>

                    <p className="row row--wrap muted" style={{ gap: 'var(--s3)', marginTop: 'var(--s1)', fontSize: 'var(--text-sm)' }}>
                        {patient.age != null && <span>{patient.age} years old</span>}
                        {patient.phone_hint && <span className="mono">{patient.phone_hint}</span>}
                    </p>

                    <div style={{ marginTop: 'var(--s2)' }}>
                        <PublicId value={patient.public_id} small />
                    </div>
                </div>
            </div>

            <p
                className="row row--wrap muted"
                style={{ gap: 'var(--s2)', marginTop: 'var(--s4)', fontSize: 'var(--text-xs)' }}
            >
                {carers > 0
                    ? <><Users size={12} aria-hidden="true" />
                        {carers === 1 ? 'One other person' : `${carers} other people`} already
                        {carers === 1 ? ' looks' : ' look'} after them. Care can be shared.</>
                    : <><ShieldCheck size={12} aria-hidden="true" />
                        Nobody is looking after them on SmritiSetu yet.</>}
            </p>
        </div>
    )
}

export default AssignPatient
