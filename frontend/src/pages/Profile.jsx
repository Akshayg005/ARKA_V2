import { useState, useEffect, useCallback } from 'react'
import { useAuth } from '../hooks/useAuth'
import { api } from '../services/api'
import PublicId from '../components/PublicId'
import PhotoPicker from '../components/PhotoPicker'
import PageSkeleton, { RowsSkeleton } from '../components/Skeleton'
import {
    User, Phone, LifeBuoy, Save, Users, Pencil, X, Check, HeartHandshake, UserMinus,
    CalendarDays, MapPin, Trash2, AlertTriangle
} from 'lucide-react'

/** Common ways a caretaker relates to someone — free text is still allowed. */
const RELATIONSHIP_SUGGESTIONS = [
    'Daughter', 'Son', 'Spouse', 'Partner', 'Sibling', 'Parent',
    'Grandchild', 'Friend', 'Neighbour', 'Professional carer', 'Care home staff'
]

function Profile() {
    const { profile: authProfile, fetchProfile, user } = useAuth()
    const [data, setData] = useState(null)
    const [patients, setPatients] = useState([])
    const [loading, setLoading] = useState(true)

    const isCaretaker = authProfile?.role === 'caretaker'

    const load = useCallback(async () => {
        try {
            const me = await api.profile.get()
            setData(me)

            if (me.profile.role === 'caretaker') {
                const { patients: list } = await api.patients.list()
                setPatients(list || [])
            }
        } catch (err) {
            console.error('Load profile error:', err)
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => { load() }, [load])

    if (loading) {
        return (
            <PageSkeleton label="Loading your details">
                <RowsSkeleton count={3} />
            </PageSkeleton>
        )
    }

    if (!data) {
        return (
            <main id="main" className="page">
                <div className="shell shell--narrow">
                    <div className="notice notice--error">
                        Your profile could not be loaded. Try signing out and back in.
                    </div>
                </div>
            </main>
        )
    }

    return (
        <main id="main" className="page">
            <div className="shell shell--narrow">

                <div className="masthead">
                    <div>
                        <p className="eyebrow">
                            {isCaretaker ? 'Caretaker account' : 'Patient account'}
                        </p>
                        <h1 className="display display--l masthead__title">
                            {data.profile.full_name}
                        </h1>
                        <div style={{ marginTop: 'var(--s4)' }}>
                            <PublicId value={data.profile.public_id} />
                        </div>
                    </div>
                </div>

                <ContactDetails
                    profile={data.profile}
                    onSaved={(updated) => {
                        setData(d => ({ ...d, profile: updated }))
                        if (user?.id) fetchProfile(user.id)
                    }}
                />

                {/* A patient should be able to see who is looking after them. */}
                {!isCaretaker && (
                    <section style={{ marginTop: 'var(--s12)' }}>
                        <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                            <HeartHandshake size={14} aria-hidden="true" />
                            Who looks after you
                        </p>

                        {data.caretaker ? (
                            <div className="panel panel--pad" style={{ marginTop: 'var(--s5)' }}>
                                <div className="row row--between row--wrap" style={{ gap: 'var(--s4)' }}>
                                    <div>
                                        <p style={{ fontSize: 'var(--text-lg)', fontWeight: 600 }}>
                                            {data.caretaker.full_name}
                                        </p>
                                        {/* Comes from care_relationships now, which is
                                            where the claim and signup flows record it.
                                            The old profiles.care_relationship column is
                                            no longer written, so reading it here showed
                                            nothing for anyone assigned recently. */}
                                        {data.caretaker.care_relationship && (
                                            <p className="muted" style={{ marginTop: 2 }}>
                                                Your {data.caretaker.care_relationship.toLowerCase()}
                                            </p>
                                        )}
                                        {data.caretaker_count > 1 && (
                                            <p className="muted" style={{ marginTop: 2, fontSize: 'var(--text-sm)' }}>
                                                and {data.caretaker_count - 1} other
                                                {data.caretaker_count > 2 ? ' caretakers' : ' caretaker'}
                                            </p>
                                        )}
                                        <div style={{ marginTop: 'var(--s3)' }}>
                                            <PublicId value={data.caretaker.public_id} small />
                                        </div>
                                    </div>

                                    {data.caretaker.phone && (
                                        <a
                                            href={`tel:${data.caretaker.phone.replace(/[^\d+]/g, '')}`}
                                            className="btn btn--clay btn--lg"
                                        >
                                            <Phone size={18} aria-hidden="true" />
                                            Call them
                                        </a>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div className="notice notice--warn" style={{ marginTop: 'var(--s5)' }}>
                                <strong>Nobody is assigned to you yet.</strong>
                                <span style={{ display: 'block', marginTop: 'var(--s2)' }}>
                                    Until a caretaker takes you into their care, an SOS is recorded
                                    but nobody receives it. Give your SmritiSetu ID above to the person
                                    who looks after you so they can find you.
                                </span>
                            </div>
                        )}
                    </section>
                )}

                {isCaretaker && (
                    <CareRoster patients={patients} onChanged={load} />
                )}

                <DangerZone
                    profile={data.profile}
                    patientCount={patients.length}
                />

            </div>
        </main>
    )
}

/**
 * Closing the account.
 *
 * Last on the page and visually separated, because nobody arrives at this
 * screen intending to do it. Three things stand between a stray tap and an
 * irreversible deletion: the section is collapsed by default, it spells out
 * exactly what will be destroyed, and it requires the word DELETE typed in
 * capitals — a phrase that cannot be produced by a mis-tap or an over-eager
 * password manager.
 *
 * The confirmation is deliberately not a checkbox or a second button. For an
 * audience that includes people who find interfaces confusing, the cost of
 * accidental deletion here is someone's medication schedule, their album of
 * faces, and the recordings of their family's voices.
 */
function DangerZone({ profile, patientCount }) {
    const { signOut } = useAuth()
    const [open, setOpen] = useState(false)
    const [confirmation, setConfirmation] = useState('')
    const [deleting, setDeleting] = useState(false)
    const [error, setError] = useState('')

    const REQUIRED = 'DELETE'
    // Exact, case-sensitive. "delete" must not pass.
    const canDelete = confirmation === REQUIRED
    const isCaretaker = profile.role === 'caretaker'

    const close = () => {
        setOpen(false)
        setConfirmation('')
        setError('')
    }

    const handleDelete = async () => {
        if (!canDelete || deleting) return

        setDeleting(true)
        setError('')

        try {
            await api.profile.deleteAccount()

            // The account is gone, so the session on this device is worthless.
            // Signing out locally also clears the cached token that every
            // subsequent request would otherwise send and get 401s for.
            await signOut()
            window.location.assign('/')
        } catch (err) {
            setDeleting(false)
            setError(
                err.message
                || 'Your account could not be closed. Please try again, or contact support.'
            )
        }
    }

    return (
        <section style={{ marginTop: 'var(--s16)' }}>
            <p
                className="eyebrow"
                style={{
                    color: 'var(--signal)',
                    paddingBottom: 'var(--s4)',
                    borderBottom: '1px solid var(--signal)'
                }}
            >
                <AlertTriangle size={14} aria-hidden="true" />
                Closing your account
            </p>

            {!open ? (
                <div className="panel panel--pad" style={{ marginTop: 'var(--s5)' }}>
                    <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                        You can close your SmritiSetu account at any time. Everything belonging
                        to it is erased and cannot be recovered.
                    </p>
                    <button
                        type="button"
                        onClick={() => setOpen(true)}
                        className="btn btn--quiet btn--sm"
                        style={{ color: 'var(--signal)', marginTop: 'var(--s4)' }}
                    >
                        <Trash2 size={14} aria-hidden="true" />
                        Close my account
                    </button>
                </div>
            ) : (
                <div className="panel panel--pad reveal" style={{ marginTop: 'var(--s5)' }}>
                    <h2 className="display display--s">
                        Close {profile.full_name}&rsquo;s account?
                    </h2>

                    {/* Naming what goes, rather than saying "all your data".
                        Someone deciding this deserves to know what they lose. */}
                    <p style={{ marginTop: 'var(--s4)' }}>This permanently erases:</p>
                    <ul className="muted" style={{ marginTop: 'var(--s2)', paddingLeft: 'var(--s6)', fontSize: 'var(--text-sm)' }}>
                        <li>your sign-in and your SmritiSetu ID</li>
                        <li>your profile photo and contact details</li>
                        {!isCaretaker && (
                            <>
                                <li>the people in your album, their photos and voice memories</li>
                                <li>your medicines, safe areas and the record of your days</li>
                            </>
                        )}
                    </ul>

                    {isCaretaker && patientCount > 0 && (
                        <div className="notice notice--warn" style={{ marginTop: 'var(--s5)' }}>
                            <strong>
                                {patientCount === 1
                                    ? 'One person is in your care.'
                                    : `${patientCount} people are in your care.`}
                            </strong>
                            <span style={{ display: 'block', marginTop: 'var(--s2)' }}>
                                They are not deleted — their album, medicines and memories
                                are kept. But they are released from your care, and until
                                another caretaker claims them, an SOS from them will reach
                                nobody.
                            </span>
                        </div>
                    )}

                    <div className="notice notice--error" style={{ marginTop: 'var(--s5)' }}>
                        This cannot be undone. There is no way to recover the account afterwards.
                    </div>

                    <div className="field" style={{ marginTop: 'var(--s5)' }}>
                        <label className="label" htmlFor="delete-confirmation">
                            Type <strong>{REQUIRED}</strong> to confirm
                        </label>
                        <input
                            id="delete-confirmation"
                            type="text"
                            value={confirmation}
                            onChange={(e) => { setConfirmation(e.target.value); setError('') }}
                            className="input"
                            // Every one of these is off on purpose: no browser
                            // should be able to help someone complete this word.
                            autoComplete="off"
                            autoCorrect="off"
                            autoCapitalize="off"
                            spellCheck="false"
                            placeholder={REQUIRED}
                            aria-describedby="delete-confirmation-hint"
                        />
                        <p
                            id="delete-confirmation-hint"
                            className="muted"
                            style={{ fontSize: 'var(--text-xs)' }}
                        >
                            In capital letters, exactly as shown.
                        </p>
                    </div>

                    {error && (
                        <p className="notice notice--error" role="alert" style={{ marginTop: 'var(--s4)' }}>
                            {error}
                        </p>
                    )}

                    <div className="row row--wrap" style={{ gap: 'var(--s3)', marginTop: 'var(--s5)' }}>
                        <button
                            type="button"
                            onClick={close}
                            className="btn btn--ghost"
                            disabled={deleting}
                        >
                            Keep my account
                        </button>
                        <button
                            type="button"
                            onClick={handleDelete}
                            className="btn btn--danger"
                            disabled={!canDelete || deleting}
                        >
                            {deleting
                                ? <><span className="spinner spinner--onDark" /> Closing</>
                                : <><Trash2 size={15} aria-hidden="true" /> Close my account permanently</>}
                        </button>
                    </div>
                </div>
            )}
        </section>
    )
}

/** The editable shape of a profile, normalised so comparisons are trivial. */
const formFromProfile = (profile) => ({
    full_name: profile.full_name || '',
    phone: profile.phone || '',
    // Falls back to the pre-split column so a profile created before the
    // emergency contact became a name/number pair still shows its number.
    emergency_contact_name: profile.emergency_contact_name || '',
    emergency_contact_phone: profile.emergency_contact_phone || profile.emergency_contact || '',
    bio: profile.bio || '',
    date_of_birth: profile.date_of_birth || '',
    address: profile.address || ''
})

function ContactDetails({ profile, onSaved }) {
    const [form, setForm] = useState(() => formFromProfile(profile))
    const [avatar, setAvatar] = useState('')
    const [saving, setSaving] = useState(false)
    const [saved, setSaved] = useState(false)
    const [error, setError] = useState('')

    const baseline = formFromProfile(profile)
    const dirty = Boolean(avatar) ||
        Object.keys(baseline).some(key => form[key] !== baseline[key])

    const set = (key) => (e) => setForm(prev => ({ ...prev, [key]: e.target.value }))

    const submit = async (e) => {
        e.preventDefault()
        setSaving(true)
        setError('')
        setSaved(false)

        try {
            // Only a changed photo is sent — re-uploading an unchanged one on
            // every save would be pure waste.
            const payload = avatar ? { ...form, avatar } : form
            const { profile: updated } = await api.profile.update(payload)
            onSaved(updated)
            setAvatar('')
            setSaved(true)
            setTimeout(() => setSaved(false), 3000)
        } catch (err) {
            setError(err.message || 'Could not save your details')
        } finally {
            setSaving(false)
        }
    }

    return (
        <section>
            <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                <User size={14} aria-hidden="true" />
                Your details
            </p>

            <form onSubmit={submit} className="stack" style={{ '--gap': 'var(--s5)', marginTop: 'var(--s6)' }}>
                {error && <div className="notice notice--error" role="alert">{error}</div>}
                {saved && <div className="notice notice--ok" role="status">Saved.</div>}

                {/* Shows the photo already on file until a new one is picked,
                    so "Change photo" reads against what is actually stored. */}
                <PhotoPicker
                    label="Profile photo"
                    required={false}
                    value={avatar || profile.avatar_url || ''}
                    onChange={setAvatar}
                    onError={setError}
                    disabled={saving}
                />

                <div className="field">
                    <label className="label" htmlFor="pf-name">Full name</label>
                    <input
                        id="pf-name"
                        className="input"
                        value={form.full_name}
                        onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                        maxLength={100}
                        required
                    />
                </div>

                <div className="field">
                    <label className="label" htmlFor="pf-email">Email</label>
                    {/* Read-only: changing the address that signs you in belongs
                        in an account-security flow with re-verification, not a
                        profile form. */}
                    <input id="pf-email" className="input" value={profile.email || ''} disabled />
                </div>

                <div className="field">
                    <label className="label" htmlFor="pf-phone">Phone number</label>
                    <div className="input-affix">
                        <Phone size={16} aria-hidden="true" />
                        <input
                            id="pf-phone"
                            type="tel"
                            className="input"
                            value={form.phone}
                            onChange={(e) => setForm({ ...form, phone: e.target.value })}
                            placeholder="+44 7700 900123"
                            maxLength={20}
                        />
                    </div>
                </div>

                <div className="field">
                    <label className="label" htmlFor="pf-emergency-name">Emergency contact name</label>
                    <div className="input-affix">
                        <User size={16} aria-hidden="true" />
                        <input
                            id="pf-emergency-name"
                            className="input"
                            value={form.emergency_contact_name}
                            onChange={set('emergency_contact_name')}
                            placeholder="Someone to call in an emergency"
                            maxLength={100}
                        />
                    </div>
                </div>

                <div className="field">
                    <label className="label" htmlFor="pf-emergency">Emergency contact number</label>
                    <div className="input-affix">
                        <LifeBuoy size={16} aria-hidden="true" />
                        <input
                            id="pf-emergency"
                            type="tel"
                            className="input"
                            value={form.emergency_contact_phone}
                            onChange={set('emergency_contact_phone')}
                            placeholder="+44 7700 900123"
                            maxLength={20}
                        />
                    </div>
                    <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                        Offered on the help screen when no caretaker is assigned.
                    </p>
                </div>

                {/* Optional throughout. Nothing below is ever required, and the
                    heading says so, so the form does not read as unfinished. */}
                <p className="eyebrow" style={{ paddingTop: 'var(--s5)', borderTop: '1px solid var(--rule-faint)' }}>
                    More about you — all optional
                </p>

                <div className="field">
                    <label className="label" htmlFor="pf-dob">Date of birth</label>
                    <div className="input-affix">
                        <CalendarDays size={16} aria-hidden="true" />
                        <input
                            id="pf-dob"
                            type="date"
                            className="input"
                            value={form.date_of_birth}
                            onChange={set('date_of_birth')}
                            max={new Date().toISOString().slice(0, 10)}
                        />
                    </div>
                </div>

                <div className="field">
                    <label className="label" htmlFor="pf-address">Address</label>
                    <div className="input-affix">
                        <MapPin size={16} aria-hidden="true" />
                        <input
                            id="pf-address"
                            className="input"
                            value={form.address}
                            onChange={set('address')}
                            placeholder="Where you live"
                            maxLength={300}
                        />
                    </div>
                </div>

                <div className="field">
                    <label className="label" htmlFor="pf-bio">About you</label>
                    <textarea
                        id="pf-bio"
                        className="input"
                        rows={4}
                        value={form.bio}
                        onChange={set('bio')}
                        placeholder="Anything that helps someone caring for you know you better."
                        maxLength={1000}
                        style={{ resize: 'vertical' }}
                    />
                </div>

                <button type="submit" className="btn btn--primary" disabled={saving || !dirty}>
                    {saving
                        ? <><span className="spinner spinner--onDark" /> Saving</>
                        : <><Save size={15} aria-hidden="true" /> Save changes</>}
                </button>
            </form>
        </section>
    )
}

function CareRoster({ patients, onChanged }) {
    const [editing, setEditing] = useState(null)

    return (
        <section style={{ marginTop: 'var(--s12)' }}>
            <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                <Users size={14} aria-hidden="true" />
                In your care
            </p>

            {patients.length === 0 ? (
                <div className="empty">
                    <Users size={28} className="muted" aria-hidden="true" />
                    <div>
                        <h2 className="display display--s">Nobody assigned yet</h2>
                        <p className="prose" style={{ marginTop: 'var(--s2)' }}>
                            Use &ldquo;Assign a patient&rdquo; on the dashboard. Ask them for their
                            SmritiSetu ID first — it is the reliable way to pick the right person when
                            names repeat.
                        </p>
                    </div>
                </div>
            ) : (
                <ul className="stagger" style={{ listStyle: 'none', marginTop: 'var(--s5)' }}>
                    {patients.map((p, i) => (
                        <li
                            key={p.id}
                            className="panel panel--pad"
                            style={{ '--i': i, marginBottom: 'var(--s4)' }}
                        >
                            <div className="row row--between row--top row--wrap" style={{ gap: 'var(--s4)' }}>
                                <div style={{ minWidth: 0 }}>
                                    <p style={{ fontSize: 'var(--text-md)', fontWeight: 600 }}>
                                        {p.full_name}
                                    </p>

                                    <p className="row row--wrap" style={{ gap: 'var(--s2)', marginTop: 'var(--s3)' }}>
                                        {p.care_relationship
                                            ? <span className="tag tag--clay">You are their {p.care_relationship.toLowerCase()}</span>
                                            : <span className="tag tag--warn">Relationship not set</span>}
                                        {p.care_started_at && (
                                            <span className="tag">
                                                Since {new Date(p.care_started_at).toLocaleDateString(undefined, {
                                                    month: 'short', year: 'numeric'
                                                })}
                                            </span>
                                        )}
                                    </p>

                                    <div style={{ marginTop: 'var(--s3)' }}>
                                        <PublicId value={p.public_id} small />
                                    </div>

                                    {p.care_notes && (
                                        <p className="prose" style={{ marginTop: 'var(--s3)', fontSize: 'var(--text-sm)' }}>
                                            {p.care_notes}
                                        </p>
                                    )}
                                </div>

                                <button
                                    onClick={() => setEditing(p)}
                                    className="btn btn--ghost btn--sm"
                                    aria-label={`Edit your relationship with ${p.full_name}`}
                                >
                                    <Pencil size={14} aria-hidden="true" />
                                    Edit
                                </button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            {editing && (
                <RelationshipModal
                    patient={editing}
                    onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); onChanged() }}
                />
            )}
        </section>
    )
}

function RelationshipModal({ patient, onClose, onSaved }) {
    const [relationship, setRelationship] = useState(patient.care_relationship || '')
    const [notes, setNotes] = useState(patient.care_notes || '')
    const [saving, setSaving] = useState(false)
    const [releasing, setReleasing] = useState(false)
    const [confirmRelease, setConfirmRelease] = useState(false)
    const [error, setError] = useState('')

    const save = async (e) => {
        e.preventDefault()
        setSaving(true)
        setError('')
        try {
            await api.patients.updateCare(patient.id, {
                care_relationship: relationship.trim(),
                care_notes: notes.trim()
            })
            onSaved()
        } catch (err) {
            setError(err.message || 'Could not save')
        } finally {
            setSaving(false)
        }
    }

    const release = async () => {
        setReleasing(true)
        try {
            await api.patients.release(patient.id)
            onSaved()
        } catch (err) {
            setError(err.message || 'Could not release this patient')
            setReleasing(false)
        }
    }

    return (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="rel-title">
            <div className="modal">
                <div className="modal__head">
                    <div>
                        <p className="eyebrow">Care relationship</p>
                        <h2 id="rel-title" className="display display--s" style={{ marginTop: 'var(--s1)' }}>
                            {patient.full_name}
                        </h2>
                    </div>
                    <button onClick={onClose} className="btn btn--quiet btn--icon" aria-label="Close">
                        <X size={20} aria-hidden="true" />
                    </button>
                </div>

                <form onSubmit={save}>
                    <div className="modal__body stack" style={{ '--gap': 'var(--s5)' }}>
                        {error && <div className="notice notice--error" role="alert">{error}</div>}

                        <div className="field">
                            <label className="label" htmlFor="rel-input">How are you related?</label>
                            <input
                                id="rel-input"
                                className="input"
                                list="relationship-options"
                                value={relationship}
                                onChange={(e) => setRelationship(e.target.value)}
                                placeholder="Daughter"
                                maxLength={80}
                            />
                            <datalist id="relationship-options">
                                {RELATIONSHIP_SUGGESTIONS.map(r => <option key={r} value={r} />)}
                            </datalist>

                            <div className="row row--wrap" style={{ gap: 'var(--s2)', marginTop: 'var(--s2)' }}>
                                {RELATIONSHIP_SUGGESTIONS.slice(0, 6).map(r => (
                                    <button
                                        key={r}
                                        type="button"
                                        onClick={() => setRelationship(r)}
                                        aria-pressed={relationship === r}
                                        className="btn btn--sm"
                                        style={relationship === r
                                            ? { background: 'var(--ink)', color: 'var(--paper)' }
                                            : { border: '1px solid var(--rule-strong)', color: 'var(--ink-secondary)' }}
                                    >
                                        {r}
                                    </button>
                                ))}
                            </div>

                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                Shown to the patient as &ldquo;your daughter&rdquo;, and used on their
                                profile so they can place who is looking after them.
                            </p>
                        </div>

                        <div className="field">
                            <label className="label" htmlFor="rel-notes">Private notes</label>
                            <textarea
                                id="rel-notes"
                                className="textarea"
                                value={notes}
                                onChange={(e) => setNotes(e.target.value)}
                                placeholder="Anything you want to remember about their care."
                                maxLength={1000}
                            />
                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                Only you can see this. The patient never does.
                            </p>
                        </div>

                        <hr className="rule" />

                        {!confirmRelease ? (
                            <button
                                type="button"
                                onClick={() => setConfirmRelease(true)}
                                className="btn btn--quiet btn--sm"
                                style={{ color: 'var(--signal)', alignSelf: 'flex-start' }}
                            >
                                <UserMinus size={14} aria-hidden="true" />
                                Stop looking after {patient.full_name.split(' ')[0]}
                            </button>
                        ) : (
                            <div className="notice notice--error reveal">
                                <strong>Release {patient.full_name}?</strong>
                                <span style={{ display: 'block', marginTop: 'var(--s2)' }}>
                                    They return to the unassigned list and their SOS alerts will
                                    reach nobody until another caretaker claims them. Their people,
                                    medicines and memories are all kept.
                                </span>
                                <div className="row" style={{ gap: 'var(--s2)', marginTop: 'var(--s4)' }}>
                                    <button
                                        type="button"
                                        onClick={() => setConfirmRelease(false)}
                                        className="btn btn--ghost btn--sm"
                                    >
                                        Keep them
                                    </button>
                                    <button
                                        type="button"
                                        onClick={release}
                                        className="btn btn--danger btn--sm"
                                        disabled={releasing}
                                    >
                                        {releasing ? <span className="spinner spinner--onDark" /> : <Check size={14} aria-hidden="true" />}
                                        Yes, release
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="modal__foot">
                        <button type="button" onClick={onClose} className="btn btn--ghost">Cancel</button>
                        <button type="submit" className="btn btn--primary" disabled={saving}>
                            {saving
                                ? <><span className="spinner spinner--onDark" /> Saving</>
                                : <><Save size={15} aria-hidden="true" /> Save</>}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    )
}

export default Profile
