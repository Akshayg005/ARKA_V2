import { useState, useEffect, useCallback } from 'react'
import { api } from '../services/api'
import Medications from '../components/care/Medications'
import SafeZones from '../components/care/SafeZones'
import ObjectNotes from '../components/care/ObjectNotes'
import PageSkeleton, { RowsSkeleton } from '../components/Skeleton'
import { Users } from 'lucide-react'

const SECTIONS = [
    { id: 'medications', label: 'Medicines' },
    { id: 'zones',       label: 'Safe zones' },
    { id: 'objects',     label: 'Object notes' }
]

/**
 * Everything a caretaker maintains for one patient, in one place.
 *
 * Care work is per-person, not per-feature: you sit down thinking "let me sort
 * out Mum's week", not "let me go to the medications screen". So the patient is
 * chosen once at the top and every section below inherits it.
 */
function CarePlan() {
    const [patients, setPatients] = useState([])
    const [patientId, setPatientId] = useState('')
    const [section, setSection] = useState('medications')
    const [loading, setLoading] = useState(true)

    const loadPatients = useCallback(async () => {
        try {
            const { patients: list } = await api.patients.list()
            setPatients(list)
            setPatientId(prev => prev || list[0]?.id || '')
        } catch (err) {
            console.error('Load patients error:', err)
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => { loadPatients() }, [loadPatients])

    if (loading) {
        return (
            <PageSkeleton label="Loading the care plan">
                <RowsSkeleton count={4} />
            </PageSkeleton>
        )
    }

    if (patients.length === 0) {
        return (
            <main id="main" className="page">
                <div className="shell">
                    <div className="empty">
                        <Users size={30} className="muted" aria-hidden="true" />
                        <div>
                            <h1 className="display display--s">No patients in your care yet</h1>
                            <p className="prose" style={{ marginTop: 'var(--s2)' }}>
                                Use &ldquo;Assign a patient&rdquo; on the dashboard to link
                                someone to your care. Their medicines, safe zones and object
                                notes will then be managed here.
                            </p>
                        </div>
                    </div>
                </div>
            </main>
        )
    }

    const patient = patients.find(p => p.id === patientId)

    return (
        <main id="main" className="page">
            <div className="shell">

                <div className="masthead">
                    <div>
                        <p className="eyebrow">Care plan</p>
                        <h1 className="display display--l masthead__title">
                            {patient?.full_name || 'Care plan'}
                        </h1>
                        <p className="masthead__sub">
                            Medicines, safe zones and the notes read aloud to this patient.
                        </p>
                    </div>

                    {patients.length > 1 && (
                        <div className="field" style={{ minWidth: '220px' }}>
                            <label className="label" htmlFor="patient-select">Patient</label>
                            <select
                                id="patient-select"
                                className="select"
                                value={patientId}
                                onChange={(e) => setPatientId(e.target.value)}
                            >
                                {patients.map(p => (
                                    <option key={p.id} value={p.id}>{p.full_name}</option>
                                ))}
                            </select>
                        </div>
                    )}
                </div>

                <nav
                    className="row row--wrap"
                    style={{ gap: 0, borderBottom: '1px solid var(--rule)', marginBottom: 'var(--s10)' }}
                    aria-label="Care plan sections"
                >
                    {SECTIONS.map(s => (
                        <button
                            key={s.id}
                            type="button"
                            onClick={() => setSection(s.id)}
                            aria-current={section === s.id ? 'true' : undefined}
                            className="eyebrow"
                            style={{
                                padding: 'var(--s3) var(--s5) var(--s4) 0',
                                marginRight: 'var(--s6)',
                                marginBottom: '-1px',
                                borderBottom: `1px solid ${section === s.id ? 'var(--clay)' : 'transparent'}`,
                                color: section === s.id ? 'var(--ink)' : 'var(--ink-muted)'
                            }}
                        >
                            {s.label}
                        </button>
                    ))}
                </nav>

                {/* Remounting on patient change keeps each section's internal
                    state from leaking across patients — a stale medication list
                    under the wrong name would be a serious error here. */}
                {section === 'medications' && <Medications key={`m-${patientId}`} patientId={patientId} />}
                {section === 'zones'       && <SafeZones   key={`z-${patientId}`} patientId={patientId} />}
                {section === 'objects'     && <ObjectNotes key={`o-${patientId}`} patientId={patientId} />}

            </div>
        </main>
    )
}

export default CarePlan
