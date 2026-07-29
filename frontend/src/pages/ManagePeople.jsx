import { useState, useEffect, useRef } from 'react'
import { api } from '../services/api'
import PageSkeleton, { CardsSkeleton } from '../components/Skeleton'
import {
    Plus, Trash2, Upload, User, Mic, Square, X, Save, Volume2, Pencil, Phone, Star
} from 'lucide-react'

const RELATIONSHIP_SUGGESTIONS = [
    'Daughter', 'Son', 'Spouse', 'Sibling', 'Parent',
    'Friend', 'Neighbour', 'Professional carer'
]


function ManagePeople() {
    const [people, setPeople] = useState([])
    const [loading, setLoading] = useState(true)
    const [showModal, setShowModal] = useState(false)
    const [selectedPerson, setSelectedPerson] = useState(null)
    const [deleteConfirm, setDeleteConfirm] = useState(null)
    const [deleting, setDeleting] = useState(false)

    useEffect(() => {
        loadPeople()
    }, [])

    const loadPeople = async () => {
        try {
            const response = await api.people.list()
            setPeople(response.people || [])
        } catch (err) {
            console.error('Load people error:', err)
        } finally {
            setLoading(false)
        }
    }

    const deletePerson = async (id) => {
        setDeleting(true)
        try {
            await api.people.delete(id)
            setPeople(people.filter(p => p.id !== id))
            setDeleteConfirm(null)
        } catch (err) {
            console.error('Delete error:', err)
        } finally {
            setDeleting(false)
        }
    }

    const openNew = () => {
        setSelectedPerson(null)
        setShowModal(true)
    }

    if (loading) {
        return (
            <PageSkeleton label="Loading known faces">
                <CardsSkeleton count={6} />
            </PageSkeleton>
        )
    }

    return (
        <main id="main" className="page">
            <div className="shell">

                <div className="masthead">
                    <div>
                        <p className="eyebrow">
                            {people.length === 1 ? '1 person' : `${people.length} people`}
                        </p>
                        <h1 className="display display--l masthead__title">Known faces</h1>
                        <p className="masthead__sub">
                            The people your patient should be able to recognise.
                        </p>
                    </div>

                    <button onClick={openNew} className="btn btn--primary">
                        <Plus size={16} aria-hidden="true" />
                        Add person
                    </button>
                </div>

                {people.length === 0 ? (
                    <div className="empty">
                        <User size={32} className="muted" aria-hidden="true" />
                        <div>
                            <h2 className="display display--s">Nobody added yet</h2>
                            <p className="prose" style={{ marginTop: 'var(--s2)' }}>
                                Add a photograph and a short recording for each person your
                                patient knows. Both are used the moment a face is recognised.
                            </p>
                        </div>
                        <button onClick={openNew} className="btn btn--primary">
                            <Plus size={16} aria-hidden="true" />
                            Add the first person
                        </button>
                    </div>
                ) : (
                    <div className="grid grid--cards stagger">
                        {people.map((person, i) => (
                            <PersonCard
                                key={person.id}
                                index={i}
                                person={person}
                                onEdit={() => {
                                    setSelectedPerson(person)
                                    setShowModal(true)
                                }}
                                onDelete={() => setDeleteConfirm(person)}
                            />
                        ))}
                    </div>
                )}
            </div>

            {deleteConfirm && (
                <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="del-title">
                    <div className="modal modal--sm">
                        <div className="modal__body">
                            <p className="eyebrow" style={{ color: 'var(--signal)' }}>Permanent</p>
                            <h2 id="del-title" className="display display--s" style={{ marginTop: 'var(--s3)' }}>
                                Remove {deleteConfirm.name}?
                            </h2>
                            <p className="prose" style={{ marginTop: 'var(--s3)' }}>
                                This deletes their face data and every voice memory recorded for
                                them. It cannot be undone.
                            </p>
                        </div>
                        <div className="modal__foot">
                            <button onClick={() => setDeleteConfirm(null)} className="btn btn--ghost">
                                Keep
                            </button>
                            <button
                                onClick={() => deletePerson(deleteConfirm.id)}
                                className="btn btn--danger"
                                disabled={deleting}
                            >
                                {deleting ? <span className="spinner spinner--onDark" /> : <Trash2 size={15} aria-hidden="true" />}
                                Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {showModal && (
                <PersonModal
                    person={selectedPerson}
                    onClose={() => {
                        setShowModal(false)
                        setSelectedPerson(null)
                    }}
                    onSave={() => {
                        setShowModal(false)
                        setSelectedPerson(null)
                        loadPeople()
                    }}
                />
            )}
        </main>
    )
}

function PersonCard({ person, index = 0, onEdit, onDelete }) {
    const memoryCount = person.voice_memories?.length || 0
    const [playing, setPlaying] = useState(false)
    const audioRef = useRef(null)

    const playVoiceMemory = async () => {
        const primary = person.voice_memories?.find(m => m.is_primary) || person.voice_memories?.[0]
        if (!primary?.audio_path) return

        try {
            setPlaying(true)
            const { signedUrl } = await api.upload.getDownloadUrl('voices', primary.audio_path)

            if (audioRef.current) {
                audioRef.current.src = signedUrl
                audioRef.current.play()
                audioRef.current.onended = () => setPlaying(false)
            }
        } catch (err) {
            console.error('Play memory error:', err)
            setPlaying(false)
        }
    }

    return (
        <article className="panel" style={{ display: 'flex', flexDirection: 'column', '--i': index }}>
            <div className="row row--top" style={{ gap: 'var(--s4)', padding: 'var(--s5)' }}>
                <div
                    style={{
                        width: 64, height: 64, flexShrink: 0,
                        borderRadius: 'var(--r-sm)',
                        background: 'var(--paper-sunken)',
                        overflow: 'hidden',
                        display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}
                >
                    {person.image_path
                        ? <FaceImage path={person.image_path} name={person.name} />
                        : <User size={22} className="muted" aria-hidden="true" />}
                </div>

                <div style={{ minWidth: 0, flex: 1 }}>
                    <h2
                        className="display display--s"
                        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        title={person.name}
                    >
                        {person.name}
                    </h2>
                    {person.relationship && (
                        <p className="muted" style={{ fontSize: 'var(--text-sm)', marginTop: 2 }}>
                            {person.relationship}
                        </p>
                    )}

                    <div className="row row--wrap" style={{ gap: 'var(--s2)', marginTop: 'var(--s3)' }}>
                        <span className={`tag ${person.face_embedding ? 'tag--ok' : 'tag--warn'}`}>
                            {person.face_embedding ? 'Face on file' : 'No face'}
                        </span>
                        {memoryCount > 0 && (
                            <span className="tag tag--clay">
                                {memoryCount} {memoryCount === 1 ? 'memory' : 'memories'}
                            </span>
                        )}
                        {person.phone && (
                            <span className="tag" title={person.phone}>
                                {person.is_emergency_contact
                                    ? <Star size={10} aria-hidden="true" />
                                    : <Phone size={10} aria-hidden="true" />}
                                Callable
                            </span>
                        )}
                    </div>
                </div>
            </div>

            <div
                className="row row--between"
                style={{ marginTop: 'auto', padding: 'var(--s3) var(--s5)', borderTop: '1px solid var(--rule-faint)' }}
            >
                {memoryCount > 0 ? (
                    <button
                        onClick={playVoiceMemory}
                        disabled={playing}
                        className="btn btn--quiet btn--sm"
                        style={{ paddingLeft: 0 }}
                    >
                        <Volume2 size={14} aria-hidden="true" />
                        {playing ? 'Playing' : 'Play memory'}
                    </button>
                ) : (
                    <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>No recording</span>
                )}

                <div className="row" style={{ gap: 'var(--s1)' }}>
                    <button onClick={onEdit} className="btn btn--quiet btn--icon" aria-label={`Edit ${person.name}`}>
                        <Pencil size={15} aria-hidden="true" />
                    </button>
                    <button
                        onClick={onDelete}
                        className="btn btn--quiet btn--icon"
                        style={{ color: 'var(--signal)' }}
                        aria-label={`Remove ${person.name}`}
                    >
                        <Trash2 size={15} aria-hidden="true" />
                    </button>
                </div>
            </div>

            <audio ref={audioRef} hidden />
        </article>
    )
}

/** Loads a face image via a short-lived signed URL from the backend. */
function FaceImage({ path, name }) {
    const [src, setSrc] = useState(null)
    const [failed, setFailed] = useState(false)

    useEffect(() => {
        let cancelled = false
        async function loadImage() {
            try {
                const { signedUrl } = await api.upload.getDownloadUrl('faces', path)
                if (!cancelled) setSrc(signedUrl)
            } catch {
                if (!cancelled) setFailed(true)
            }
        }
        loadImage()
        return () => { cancelled = true }
    }, [path])

    if (failed || !src) {
        return <User size={22} className="muted" aria-hidden="true" />
    }

    return (
        <img
            src={src}
            alt={name}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            onError={() => setFailed(true)}
        />
    )
}

function PersonModal({ person, onClose, onSave }) {
    const [formData, setFormData] = useState({
        name: person?.name || '',
        relationship: person?.relationship || '',
        notes: person?.notes || '',
        phone: person?.phone || '',
        is_emergency_contact: person?.is_emergency_contact || false,
        patient_id: person?.patient_id || ''
    })
    const [faceFile, setFaceFile] = useState(null)
    const [facePreview, setFacePreview] = useState(null)
    const [recording, setRecording] = useState(false)
    const [audioBlob, setAudioBlob] = useState(null)
    const [audioUrl, setAudioUrl] = useState(null)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [patients, setPatients] = useState([])

    const mediaRecorderRef = useRef(null)
    const audioChunksRef = useRef([])
    const fileInputRef = useRef(null)

    useEffect(() => {
        loadPatients()
    }, [])

    // Object URLs must be revoked or every re-record leaks one.
    useEffect(() => {
        if (!audioBlob) return
        const url = URL.createObjectURL(audioBlob)
        setAudioUrl(url)
        return () => URL.revokeObjectURL(url)
    }, [audioBlob])

    const loadPatients = async () => {
        try {
            // The API returns only patients actually assigned to this caretaker.
            // RLS additionally exposes *unassigned* patients so they can be
            // claimed, so a raw profiles query here would offer people the
            // create call would then reject.
            const { patients: list } = await api.patients.list()
            setPatients(list || [])

            if (list?.length === 1 && !person) {
                setFormData(prev => ({ ...prev, patient_id: list[0].id }))
            }
        } catch (err) {
            console.error('Load patients error:', err)
        }
    }

    const handleFaceSelect = (e) => {
        const file = e.target.files[0]
        if (file) {
            setFaceFile(file)
            const reader = new FileReader()
            reader.onload = (ev) => setFacePreview(ev.target.result)
            reader.readAsDataURL(file)
        }
    }

    const startRecording = async () => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
            mediaRecorderRef.current = new MediaRecorder(stream)
            audioChunksRef.current = []

            mediaRecorderRef.current.ondataavailable = (e) => {
                audioChunksRef.current.push(e.data)
            }

            mediaRecorderRef.current.onstop = () => {
                setAudioBlob(new Blob(audioChunksRef.current, { type: 'audio/webm' }))
                stream.getTracks().forEach(track => track.stop())
            }

            mediaRecorderRef.current.start()
            setRecording(true)
        } catch (err) {
            console.error('Recording error:', err)
            setError('The microphone could not be opened. Please allow microphone access.')
        }
    }

    const stopRecording = () => {
        if (mediaRecorderRef.current) {
            mediaRecorderRef.current.stop()
            setRecording(false)
        }
    }

    const handleSubmit = async (e) => {
        e.preventDefault()
        if (!formData.name || (!person && !formData.patient_id)) return

        setLoading(true)
        setError('')

        try {
            let personId = person?.id

            if (!person) {
                const response = await api.people.create({
                    patient_id: formData.patient_id,
                    name: formData.name,
                    relationship: formData.relationship,
                    notes: formData.notes,
                    phone: formData.phone,
                    is_emergency_contact: formData.is_emergency_contact
                })
                personId = response.person.id
            } else {
                await api.people.update(person.id, {
                    name: formData.name,
                    relationship: formData.relationship,
                    notes: formData.notes,
                    phone: formData.phone,
                    is_emergency_contact: formData.is_emergency_contact
                })
            }

            if (faceFile && personId) {
                try {
                    await api.ml.register(personId, faceFile)
                } catch (err) {
                    throw new Error(err.message || 'The photo could not be registered')
                }
            }

            if (audioBlob && personId) {
                try {
                    await api.ml.uploadVoice(personId, audioBlob)
                } catch (err) {
                    throw new Error(err.message || 'The recording could not be uploaded')
                }
            }

            onSave()
        } catch (err) {
            console.error('Save error:', err)
            setError(err.message || 'Could not save. Please try again.')
        } finally {
            setLoading(false)
        }
    }

    return (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="person-title">
            <div className="modal">
                <div className="modal__head">
                    <div>
                        <p className="eyebrow">{person ? 'Edit' : 'New'}</p>
                        <h2 id="person-title" className="display display--s" style={{ marginTop: 'var(--s1)' }}>
                            {person ? person.name : 'Add a person'}
                        </h2>
                    </div>
                    <button onClick={onClose} className="btn btn--quiet btn--icon" aria-label="Close">
                        <X size={20} aria-hidden="true" />
                    </button>
                </div>

                <form onSubmit={handleSubmit}>
                    <div className="modal__body stack" style={{ '--gap': 'var(--s5)' }}>

                        {error && <div className="notice notice--error" role="alert">{error}</div>}

                        {!person && (
                            <div className="field">
                                <label className="label" htmlFor="patient">
                                    Patient <span className="label__req">*</span>
                                </label>
                                {patients.length === 0 ? (
                                    <div className="notice notice--warn">
                                        No patients are assigned to you yet. Use &ldquo;Assign a
                                        patient&rdquo; on the dashboard first.
                                    </div>
                                ) : patients.length === 1 ? (
                                    // Carries the id the label points at. Without it the
                                    // <label htmlFor="patient"> above referred to nothing
                                    // in the single-patient case, so a screen reader
                                    // announced an unlabelled field.
                                    <input
                                        id="patient"
                                        className="input"
                                        value={patients[0].full_name}
                                        disabled
                                        readOnly
                                    />
                                ) : (
                                    <select
                                        id="patient"
                                        value={formData.patient_id}
                                        onChange={(e) => setFormData({ ...formData, patient_id: e.target.value })}
                                        className="select"
                                        required
                                    >
                                        <option value="">Choose a patient</option>
                                        {patients.map(p => (
                                            <option key={p.id} value={p.id}>{p.full_name}</option>
                                        ))}
                                    </select>
                                )}
                            </div>
                        )}

                        <div className="field">
                            <label className="label" htmlFor="name">
                                Name <span className="label__req">*</span>
                            </label>
                            <input
                                id="name"
                                type="text"
                                value={formData.name}
                                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                                className="input"
                                placeholder="Margaret Hale"
                                maxLength={100}
                                required
                            />
                        </div>

                        <div className="field reveal">
                            <label className="label" htmlFor="relationship">Relationship</label>
                            <select
                                id="relationship"
                                value={formData.relationship === 'Other' || RELATIONSHIP_SUGGESTIONS.includes(formData.relationship) ? formData.relationship : (formData.relationship ? 'Other' : '')}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    setFormData({ ...formData, relationship: val === 'Other' ? '' : val, _isOther: val === 'Other' });
                                }}
                                className="input"
                            >
                                <option value="" disabled>Select relationship...</option>
                                {RELATIONSHIP_SUGGESTIONS.map(r => (
                                    <option key={r} value={r}>{r}</option>
                                ))}
                                <option value="Other">Other</option>
                            </select>
                            
                            {(formData._isOther || (!RELATIONSHIP_SUGGESTIONS.includes(formData.relationship) && formData.relationship !== '')) && (
                                <div style={{ marginTop: 'var(--s2)' }}>
                                    <input
                                        type="text"
                                        className="input"
                                        value={formData.relationship === 'Other' ? '' : formData.relationship}
                                        onChange={(e) => setFormData({ ...formData, relationship: e.target.value })}
                                        placeholder="Please specify"
                                        maxLength={100}
                                    />
                                </div>
                            )}
                        </div>

                        <div className="field">
                            <label className="label" htmlFor="phone">Phone number</label>
                            <input
                                id="phone"
                                type="tel"
                                value={formData.phone}
                                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                                className="input"
                                placeholder="+44 7700 900123"
                                maxLength={20}
                            />
                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                Adding a number puts this person on the patient&rsquo;s
                                &ldquo;Call someone&rdquo; screen, where one tap dials them.
                            </p>
                        </div>

                        {formData.phone && (
                            <label
                                className="row reveal"
                                style={{ gap: 'var(--s3)', cursor: 'pointer', alignItems: 'flex-start' }}
                            >
                                <input
                                    type="checkbox"
                                    checked={formData.is_emergency_contact}
                                    onChange={(e) => setFormData({ ...formData, is_emergency_contact: e.target.checked })}
                                    style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--clay)' }}
                                />
                                <span>
                                    <span style={{ fontWeight: 500 }}>Emergency contact</span>
                                    <span className="muted" style={{ display: 'block', fontSize: 'var(--text-xs)' }}>
                                        Pinned to the top of the call list.
                                    </span>
                                </span>
                            </label>
                        )}

                        <div className="field">
                            <label className="label" htmlFor="notes">Notes</label>
                            <textarea
                                id="notes"
                                value={formData.notes}
                                onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                                className="textarea"
                                placeholder="Anything that helps a caretaker place this person."
                                maxLength={500}
                            />
                        </div>

                        <div className="field">
                            <span className="label">Photograph</span>
                            <button
                                type="button"
                                className="dropzone"
                                onClick={() => fileInputRef.current?.click()}
                            >
                                {facePreview ? (
                                    <img src={facePreview} alt="Selected face" />
                                ) : (
                                    <>
                                        <Upload size={22} aria-hidden="true" />
                                        <span style={{ fontSize: 'var(--text-sm)' }}>
                                            {person?.image_path ? 'Replace the photograph' : 'Choose a clear photograph of their face'}
                                        </span>
                                    </>
                                )}
                            </button>
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/jpeg,image/png,image/webp"
                                onChange={handleFaceSelect}
                                hidden
                            />
                        </div>

                        <div className="field">
                            <span className="label">Voice memory</span>
                            <div className="row row--wrap" style={{ gap: 'var(--s3)' }}>
                                <button
                                    type="button"
                                    onClick={recording ? stopRecording : startRecording}
                                    className={recording ? 'btn btn--danger' : 'btn btn--ghost'}
                                >
                                    {recording
                                        ? <><Square size={14} aria-hidden="true" /> Stop</>
                                        : <><Mic size={16} aria-hidden="true" /> Record</>}
                                </button>

                                {audioUrl && <audio src={audioUrl} controls style={{ height: 36, flex: 1, minWidth: 180 }} />}
                            </div>
                            <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 'var(--s1)' }}>
                                A short message in a familiar voice. It plays the moment this
                                person is recognised.
                            </p>
                        </div>
                    </div>

                    <div className="modal__foot">
                        <button type="button" onClick={onClose} className="btn btn--ghost">
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="btn btn--primary"
                            disabled={loading || (!person && patients.length === 0)}
                        >
                            {loading
                                ? <><span className="spinner spinner--onDark" /> Saving</>
                                : <><Save size={15} aria-hidden="true" /> Save</>}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    )
}

export default ManagePeople
