import { useState, useEffect, useCallback } from 'react'
import { api } from '../../services/api'
import { Plus, Trash2, X, Save, Tag } from 'lucide-react'
import ActionButton from '../ActionButton'
import { SectionSkeleton, RowsSkeleton } from '../Skeleton'

/**
 * Labels the detector actually emits (COCO classes), so a caretaker writes a
 * note against something the camera can genuinely recognise. Typing a label the
 * model never produces would create a note that silently never fires.
 */
const DETECTABLE = [
    'bottle', 'cup', 'bowl', 'fork', 'knife', 'spoon', 'chair', 'couch', 'bed',
    'tv', 'laptop', 'cell phone', 'remote', 'book', 'clock', 'keys',
    'refrigerator', 'microwave', 'oven', 'sink', 'toilet', 'toothbrush',
    'scissors', 'handbag', 'backpack', 'umbrella', 'dog', 'cat', 'car'
]

const IMPORTANCE = [
    { level: 5, label: 'Critical' },
    { level: 4, label: 'Important' },
    { level: 3, label: 'Normal' },
    { level: 1, label: 'Minor' }
]

function ObjectNotes({ patientId }) {
    const [notes, setNotes] = useState([])
    const [loading, setLoading] = useState(true)
    const [editing, setEditing] = useState(null)
    const [confirmDelete, setConfirmDelete] = useState(null)

    const load = useCallback(async () => {
        if (!patientId) return
        try {
            const { descriptions } = await api.objects.list(patientId)
            setNotes(descriptions || [])
        } catch (err) {
            console.error('Load object notes error:', err)
        } finally {
            setLoading(false)
        }
    }, [patientId])

    useEffect(() => { load() }, [load])

    const remove = async (id) => {
        try {
            await api.objects.delete(id)
            setConfirmDelete(null)
            await load()
        } catch (err) {
            console.error('Delete note error:', err)
        }
    }

    if (loading) {
        return (
            <SectionSkeleton label="Loading object notes">
                <RowsSkeleton count={3} />
            </SectionSkeleton>
        )
    }

    return (
        <section>
            <div className="row row--between" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                <p className="eyebrow">
                    Object notes
                </p>
                <button onClick={() => setEditing('new')} className="btn btn--primary btn--sm">
                    <Plus size={15} aria-hidden="true" />
                    Add note
                </button>
            </div>

            {notes.length === 0 ? (
                <div className="empty">
                    <Tag size={28} className="muted" aria-hidden="true" />
                    <div>
                        <h3 className="display display--s">No object notes yet</h3>
                        <p className="prose" style={{ marginTop: 'var(--s2)' }}>
                            On its own the camera can only say &ldquo;that is a bottle&rdquo;.
                            A note turns it into &ldquo;that is your blood pressure medicine, one
                            tablet after breakfast&rdquo; — read aloud, in your words.
                        </p>
                    </div>
                </div>
            ) : (
                <ul style={{ listStyle: 'none' }}>
                    {notes.map(note => (
                        <li
                            key={note.id}
                            className="row row--between row--top row--wrap"
                            style={{ gap: 'var(--s4)', padding: 'var(--s5) 0', borderBottom: '1px solid var(--rule-faint)' }}
                        >
                            <div style={{ minWidth: 0, flex: 1 }}>
                                <p className="row row--wrap" style={{ gap: 'var(--s2)' }}>
                                    <span className="tag tag--clay">{note.object_label}</span>
                                    {note.importance_level >= 4 && (
                                        <span className="tag tag--warn">
                                            {IMPORTANCE.find(i => i.level === note.importance_level)?.label}
                                        </span>
                                    )}
                                </p>
                                <p style={{ marginTop: 'var(--s3)', color: 'var(--ink-secondary)' }}>
                                    &ldquo;{note.custom_description}&rdquo;
                                </p>
                            </div>

                            <div className="row" style={{ gap: 'var(--s1)' }}>
                                <button
                                    onClick={() => setEditing(note)}
                                    className="btn btn--quiet btn--sm"
                                    aria-label={`Edit the note for ${note.object_label}`}
                                >
                                    Edit
                                </button>
                                <button
                                    onClick={() => setConfirmDelete(note)}
                                    className="btn btn--quiet btn--icon"
                                    style={{ color: 'var(--signal)' }}
                                    aria-label={`Delete the note for ${note.object_label}`}
                                >
                                    <Trash2 size={15} aria-hidden="true" />
                                </button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            {editing && (
                <NoteModal
                    patientId={patientId}
                    note={editing === 'new' ? null : editing}
                    taken={notes.map(n => n.object_label)}
                    onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); load() }}
                />
            )}

            {confirmDelete && (
                <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="note-del-title">
                    <div className="modal modal--sm">
                        <div className="modal__body">
                            <p className="eyebrow" style={{ color: 'var(--signal)' }}>Remove note</p>
                            <h3 id="note-del-title" className="display display--s" style={{ marginTop: 'var(--s3)' }}>
                                Delete the note for &ldquo;{confirmDelete.object_label}&rdquo;?
                            </h3>
                            <p className="prose" style={{ marginTop: 'var(--s3)' }}>
                                The camera will fall back to a generic description for this object.
                            </p>
                        </div>
                        <div className="modal__foot">
                            <button onClick={() => setConfirmDelete(null)} className="btn btn--ghost">Keep</button>
                            <ActionButton
                                onClick={() => remove(confirmDelete.id)}
                                className="btn btn--danger"
                                pendingLabel="Deleting"
                            >
                                Delete
                            </ActionButton>
                        </div>
                    </div>
                </div>
            )}
        </section>
    )
}

function NoteModal({ patientId, note, taken, onClose, onSaved }) {
    const [label, setLabel] = useState(note?.object_label || '')
    const [text, setText] = useState(note?.custom_description || '')
    const [importance, setImportance] = useState(note?.importance_level || 3)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')

    const normalised = label.trim().toLowerCase()
    const isDuplicate = !note && taken.includes(normalised)

    const submit = async (e) => {
        e.preventDefault()
        if (isDuplicate) {
            setError(`There is already a note for "${normalised}". Edit that one instead.`)
            return
        }

        setSaving(true)
        setError('')

        try {
            await api.objects.save({
                patient_id: patientId,
                object_label: normalised,
                custom_description: text.trim(),
                importance_level: importance
            })
            onSaved()
        } catch (err) {
            console.error('Save note error:', err)
            setError(err.message || 'Could not save this note')
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="note-title">
            <div className="modal">
                <div className="modal__head">
                    <div>
                        <p className="eyebrow">{note ? 'Edit' : 'New'}</p>
                        <h2 id="note-title" className="display display--s" style={{ marginTop: 'var(--s1)' }}>
                            {note ? note.object_label : 'Add an object note'}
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
                            <label className="label" htmlFor="note-label">
                                Object <span className="label__req">*</span>
                            </label>
                            <input
                                id="note-label"
                                className="input"
                                list="detectable-objects"
                                value={label}
                                onChange={(e) => setLabel(e.target.value)}
                                placeholder="bottle"
                                maxLength={80}
                                disabled={!!note}
                                required
                            />
                            <datalist id="detectable-objects">
                                {DETECTABLE.map(o => <option key={o} value={o} />)}
                            </datalist>
                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                {note
                                    ? 'The object cannot be changed — delete the note and add a new one.'
                                    : 'Pick from the list where you can: these are the things the camera can actually name.'}
                            </p>
                            {isDuplicate && (
                                <p style={{ fontSize: 'var(--text-xs)', color: 'var(--signal)' }}>
                                    A note for &ldquo;{normalised}&rdquo; already exists.
                                </p>
                            )}
                        </div>

                        <div className="field">
                            <label className="label" htmlFor="note-text">
                                What should the patient hear? <span className="label__req">*</span>
                            </label>
                            <textarea
                                id="note-text"
                                className="textarea"
                                value={text}
                                onChange={(e) => setText(e.target.value)}
                                placeholder="This is your blood pressure medicine. One tablet after breakfast."
                                maxLength={500}
                                required
                            />
                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                Read out word for word. Write it the way you would say it aloud.
                            </p>
                        </div>

                        <div className="field">
                            <span className="label">Importance</span>
                            <div className="row row--wrap" style={{ gap: 'var(--s2)' }}>
                                {IMPORTANCE.map(i => (
                                    <button
                                        key={i.level}
                                        type="button"
                                        onClick={() => setImportance(i.level)}
                                        aria-pressed={importance === i.level}
                                        className="btn btn--sm"
                                        style={importance === i.level
                                            ? { background: 'var(--ink)', color: 'var(--paper)' }
                                            : { border: '1px solid var(--rule-strong)', color: 'var(--ink-secondary)' }}
                                    >
                                        {i.label}
                                    </button>
                                ))}
                            </div>
                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                More important objects are read out first when several are in view.
                            </p>
                        </div>
                    </div>

                    <div className="modal__foot">
                        <button type="button" onClick={onClose} className="btn btn--ghost">Cancel</button>
                        <button type="submit" className="btn btn--primary" disabled={saving || isDuplicate}>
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

export default ObjectNotes
