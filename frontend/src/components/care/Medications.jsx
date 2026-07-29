import { useState, useEffect, useCallback } from 'react'
import { api } from '../../services/api'
import { Plus, Trash2, Pencil, X, Save, Clock, Pill } from 'lucide-react'
import ActionButton from '../ActionButton'
import { SectionSkeleton, RowsSkeleton } from '../Skeleton'

/** Presets cover the overwhelming majority of real prescriptions. */
const COMMON_TIMES = ['08:00', '12:00', '18:00', '21:00']

const pretty = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number)
    const period = h < 12 ? 'am' : 'pm'
    const hour12 = h % 12 === 0 ? 12 : h % 12
    return `${hour12}:${String(m).padStart(2, '0')}${period}`
}

function Medications({ patientId }) {
    const [medications, setMedications] = useState([])
    const [adherence, setAdherence] = useState(null)
    const [loading, setLoading] = useState(true)
    const [editing, setEditing] = useState(null)   // medication object or 'new'
    const [confirmStop, setConfirmStop] = useState(null)

    const load = useCallback(async () => {
        if (!patientId) return
        try {
            const [meds, adh] = await Promise.all([
                api.medications.list(patientId),
                api.medications.adherence(patientId, 14)
            ])
            setMedications(meds.medications || [])
            setAdherence(adh)
        } catch (err) {
            console.error('Load medications error:', err)
        } finally {
            setLoading(false)
        }
    }, [patientId])

    useEffect(() => { load() }, [load])

    const stop = async (id) => {
        try {
            await api.medications.stop(id)
            setConfirmStop(null)
            await load()
        } catch (err) {
            console.error('Stop medication error:', err)
        }
    }

    if (loading) {
        return (
            <SectionSkeleton label="Loading medications">
                <RowsSkeleton count={3} />
            </SectionSkeleton>
        )
    }

    const active = medications.filter(m => m.is_active)
    const stopped = medications.filter(m => !m.is_active)

    return (
        <section>
            {adherence?.rate !== null && adherence?.rate !== undefined && (
                <div className="panel panel--pad" style={{ marginBottom: 'var(--s8)' }}>
                    <div className="row row--between row--wrap" style={{ gap: 'var(--s5)' }}>
                        <div>
                            <p className="eyebrow">Last 14 days</p>
                            <p className="display display--m" style={{ marginTop: 'var(--s2)' }}>
                                {adherence.rate}%
                            </p>
                            <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>doses recorded</p>
                        </div>

                        {/* One column per day, oldest to newest. Shape beats a
                            number here: a run of pale columns says "something
                            changed on Tuesday" at a glance. */}
                        <div
                            className="row"
                            style={{ gap: '3px', alignItems: 'flex-end', height: '54px' }}
                            aria-hidden="true"
                        >
                            {[...adherence.history].reverse().map(day => {
                                const pct = day.expected > 0 ? day.taken / day.expected : 0
                                return (
                                    <span
                                        key={day.date}
                                        title={`${day.date}: ${day.taken}/${day.expected}`}
                                        style={{
                                            width: '10px',
                                            height: `${Math.max(10, pct * 54)}px`,
                                            background: pct >= 0.99 ? 'var(--sage)'
                                                : pct >= 0.5 ? 'var(--honey)'
                                                : pct > 0 ? 'var(--clay)' : 'var(--rule)',
                                            borderRadius: '1px'
                                        }}
                                    />
                                )
                            })}
                        </div>
                    </div>
                    <p className="sr-only">
                        {adherence.history.map(d => `${d.date}: ${d.taken} of ${d.expected}`).join('. ')}
                    </p>
                </div>
            )}

            <div className="row row--between" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                <p className="eyebrow">Active</p>
                <button onClick={() => setEditing('new')} className="btn btn--primary btn--sm">
                    <Plus size={15} aria-hidden="true" />
                    Add medicine
                </button>
            </div>

            {active.length === 0 ? (
                <div className="empty">
                    <Pill size={28} className="muted" aria-hidden="true" />
                    <div>
                        <h3 className="display display--s">No medicines yet</h3>
                        <p className="prose" style={{ marginTop: 'var(--s2)' }}>
                            Add each medicine with the times it should be taken. They appear on
                            the patient&rsquo;s home screen when due, with a single button to
                            confirm.
                        </p>
                    </div>
                </div>
            ) : (
                <ul style={{ listStyle: 'none' }}>
                    {active.map(med => (
                        <li
                            key={med.id}
                            className="row row--between row--top row--wrap"
                            style={{ gap: 'var(--s4)', padding: 'var(--s5) 0', borderBottom: '1px solid var(--rule-faint)' }}
                        >
                            <div style={{ minWidth: 0 }}>
                                <h3 style={{ fontSize: 'var(--text-md)', fontWeight: 600 }}>{med.name}</h3>
                                {(med.dosage || med.instructions) && (
                                    <p className="muted" style={{ fontSize: 'var(--text-sm)', marginTop: 2 }}>
                                        {[med.dosage, med.instructions].filter(Boolean).join(' · ')}
                                    </p>
                                )}
                                <p className="row row--wrap" style={{ gap: 'var(--s2)', marginTop: 'var(--s3)' }}>
                                    {med.times.map(t => (
                                        <span key={t} className="tag">
                                            <Clock size={11} aria-hidden="true" /> {pretty(t)}
                                        </span>
                                    ))}
                                </p>
                            </div>

                            <div className="row" style={{ gap: 'var(--s1)' }}>
                                <button onClick={() => setEditing(med)} className="btn btn--quiet btn--icon" aria-label={`Edit ${med.name}`}>
                                    <Pencil size={15} aria-hidden="true" />
                                </button>
                                <button
                                    onClick={() => setConfirmStop(med)}
                                    className="btn btn--quiet btn--icon"
                                    style={{ color: 'var(--signal)' }}
                                    aria-label={`Stop ${med.name}`}
                                >
                                    <Trash2 size={15} aria-hidden="true" />
                                </button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            {stopped.length > 0 && (
                <details style={{ marginTop: 'var(--s8)' }}>
                    <summary className="eyebrow" style={{ cursor: 'pointer' }}>
                        {stopped.length} stopped
                    </summary>
                    <ul style={{ listStyle: 'none', marginTop: 'var(--s4)' }}>
                        {stopped.map(med => (
                            <li key={med.id} className="row row--between" style={{ padding: 'var(--s3) 0', borderBottom: '1px solid var(--rule-faint)' }}>
                                <span className="muted">{med.name}</span>
                                <button
                                    onClick={() => api.medications.update(med.id, { is_active: true }).then(load)}
                                    className="btn btn--quiet btn--sm"
                                >
                                    Restart
                                </button>
                            </li>
                        ))}
                    </ul>
                </details>
            )}

            {editing && (
                <MedicationModal
                    patientId={patientId}
                    medication={editing === 'new' ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); load() }}
                />
            )}

            {confirmStop && (
                <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="stop-title">
                    <div className="modal modal--sm">
                        <div className="modal__body">
                            <p className="eyebrow" style={{ color: 'var(--signal)' }}>Stop medicine</p>
                            <h3 id="stop-title" className="display display--s" style={{ marginTop: 'var(--s3)' }}>
                                Stop {confirmStop.name}?
                            </h3>
                            <p className="prose" style={{ marginTop: 'var(--s3)' }}>
                                It will stop appearing on the patient&rsquo;s screen. The record of
                                doses already taken is kept, and you can restart it later.
                            </p>
                        </div>
                        <div className="modal__foot">
                            <button onClick={() => setConfirmStop(null)} className="btn btn--ghost">Cancel</button>
                            <ActionButton
                                onClick={() => stop(confirmStop.id)}
                                className="btn btn--danger"
                                pendingLabel="Stopping"
                            >
                                Stop it
                            </ActionButton>
                        </div>
                    </div>
                </div>
            )}
        </section>
    )
}

function MedicationModal({ patientId, medication, onClose, onSaved }) {
    const [form, setForm] = useState({
        name: medication?.name || '',
        dosage: medication?.dosage || '',
        instructions: medication?.instructions || ''
    })
    const [times, setTimes] = useState(medication?.times || ['08:00'])
    const [custom, setCustom] = useState('')
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')

    const toggleTime = (t) => {
        setTimes(prev => prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t].sort())
    }

    const addCustom = () => {
        if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(custom)) {
            setError('Enter a time as HH:MM, for example 07:30')
            return
        }
        if (!times.includes(custom)) setTimes([...times, custom].sort())
        setCustom('')
        setError('')
    }

    const submit = async (e) => {
        e.preventDefault()
        if (times.length === 0) {
            setError('Choose at least one time of day')
            return
        }

        setSaving(true)
        setError('')

        try {
            const payload = {
                name: form.name.trim(),
                dosage: form.dosage.trim() || undefined,
                instructions: form.instructions.trim() || undefined,
                times
            }

            if (medication) {
                await api.medications.update(medication.id, payload)
            } else {
                await api.medications.create({ ...payload, patient_id: patientId })
            }
            onSaved()
        } catch (err) {
            console.error('Save medication error:', err)
            setError(err.message || 'Could not save this medicine')
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="med-title">
            <div className="modal">
                <div className="modal__head">
                    <div>
                        <p className="eyebrow">{medication ? 'Edit' : 'New'}</p>
                        <h2 id="med-title" className="display display--s" style={{ marginTop: 'var(--s1)' }}>
                            {medication ? medication.name : 'Add a medicine'}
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
                            <label className="label" htmlFor="med-name">
                                Name <span className="label__req">*</span>
                            </label>
                            <input
                                id="med-name"
                                className="input"
                                value={form.name}
                                onChange={(e) => setForm({ ...form, name: e.target.value })}
                                placeholder="Donepezil"
                                maxLength={120}
                                required
                            />
                        </div>

                        <div className="field">
                            <label className="label" htmlFor="med-dosage">Dose</label>
                            <input
                                id="med-dosage"
                                className="input"
                                value={form.dosage}
                                onChange={(e) => setForm({ ...form, dosage: e.target.value })}
                                placeholder="1 tablet, 10mg"
                                maxLength={120}
                            />
                        </div>

                        <div className="field">
                            <label className="label" htmlFor="med-instructions">Instructions</label>
                            <input
                                id="med-instructions"
                                className="input"
                                value={form.instructions}
                                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                                placeholder="With food"
                                maxLength={500}
                            />
                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                Shown to the patient exactly as written — keep it short and plain.
                            </p>
                        </div>

                        <div className="field">
                            <span className="label">Times <span className="label__req">*</span></span>

                            <div className="row row--wrap" style={{ gap: 'var(--s2)' }}>
                                {[...new Set([...COMMON_TIMES, ...times])].sort().map(t => (
                                    <button
                                        key={t}
                                        type="button"
                                        onClick={() => toggleTime(t)}
                                        aria-pressed={times.includes(t)}
                                        className="btn btn--sm"
                                        style={times.includes(t)
                                            ? { background: 'var(--ink)', color: 'var(--paper)' }
                                            : { border: '1px solid var(--rule-strong)', color: 'var(--ink-secondary)' }}
                                    >
                                        {pretty(t)}
                                    </button>
                                ))}
                            </div>

                            <div className="row" style={{ gap: 'var(--s2)', marginTop: 'var(--s3)' }}>
                                <input
                                    type="time"
                                    className="input"
                                    value={custom}
                                    onChange={(e) => setCustom(e.target.value)}
                                    aria-label="Another time"
                                />
                                <button type="button" onClick={addCustom} className="btn btn--ghost" disabled={!custom}>
                                    Add
                                </button>
                            </div>

                            <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 'var(--s1)' }}>
                                {times.length > 0
                                    ? `${times.length} dose${times.length > 1 ? 's' : ''} a day: ${times.map(pretty).join(', ')}`
                                    : 'No times selected yet'}
                            </p>
                        </div>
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

export default Medications
