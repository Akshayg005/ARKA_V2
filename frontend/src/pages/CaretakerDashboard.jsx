import { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { useRealtimeSOS } from '../hooks/useRealtimeSOS'
import { api } from '../services/api'
import {
    Users, Clock, MapPin, Check, ChevronRight, UserPlus, Bell, BellRing, Pill,
    User, HeartHandshake, Phone, ShieldCheck, ShieldAlert, CreditCard, LifeBuoy,
    Navigation
} from 'lucide-react'
import GoogleMap from '../components/GoogleMap'
import AssignPatient from '../components/AssignPatient'
import ActionButton from '../components/ActionButton'
import DailySummary from '../components/care/DailySummary'
import Reminders from '../components/care/Reminders'
import PageSkeleton, { TableSkeleton, Bar } from '../components/Skeleton'

const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const stamp = (iso) => new Date(iso).toLocaleString([], {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
})

function CaretakerDashboard() {
    const { profile } = useAuth()
    const [alerts, setAlerts] = useState([])
    const [patients, setPatients] = useState([])
    const [activities, setActivities] = useState({})
    const [loading, setLoading] = useState(true)
    const [showAssignModal, setShowAssignModal] = useState(false)
    const [realtimeToast, setRealtimeToast] = useState(null)
    const [alertError, setAlertError] = useState('')

    const loadAlerts = useCallback(async () => {
        try {
            const res = await api.sos.list('active')
            setAlerts(res.alerts || [])
        } catch (err) {
            console.error('Alert refresh error:', err)
        }
    }, [])

    // Real-time SOS subscription
    const { connected: sosConnected } = useRealtimeSOS({
        enabled: true,
        onNewAlert: useCallback((alert) => {
            setRealtimeToast({
                name: alert.patient_name || 'A patient',
                timestamp: new Date().toLocaleTimeString()
            })
            setTimeout(() => setRealtimeToast(null), 10000)
            loadAlerts()
        }, [loadAlerts])
    })

    useEffect(() => {
        loadDashboardData()
    }, [])

    const loadDashboardData = async () => {
        try {
            const [alertsRes, patientsRes] = await Promise.all([
                api.sos.list('active'),
                api.patients.list()
            ])

            setAlerts(alertsRes.alerts || [])
            const pts = patientsRes.patients || []
            setPatients(pts)

            // In parallel, and each patient's failure isolated from the others.
            // Serially awaiting meant one slow patient delayed the whole board,
            // and one failing patient left the rest showing "Loading…" forever.
            const results = await Promise.allSettled(
                pts.map(pt => api.patients.activity(pt.id))
            )

            const acts = {}
            pts.forEach((pt, i) => {
                const result = results[i]
                acts[pt.id] = result.status === 'fulfilled'
                    ? result.value
                    // A marker object rather than undefined, so the panel can
                    // say "could not load" instead of spinning indefinitely.
                    : { failed: true, reason: result.reason?.message || 'Could not load' }
            })
            setActivities(acts)
        } catch (err) {
            console.error('Dashboard load error:', err)
        } finally {
            setLoading(false)
        }
    }

    // Both of these used to fail into the console alone. On this screen that is
    // the worst place for it: the caretaker presses "they're safe now", the
    // alert stays on the list, and there is nothing on screen saying why — so
    // they cannot tell a failed request from a slow one.
    const acknowledgeAlert = async (alertId) => {
        setAlertError('')
        try {
            await api.sos.acknowledge(alertId)
            setAlerts(alerts.map(a => (a.id === alertId ? { ...a, status: 'acknowledged' } : a)))
        } catch (err) {
            console.error('Acknowledge error:', err)
            setAlertError('Could not update that alert. It is still open — please try again.')
        }
    }

    const resolveAlert = async (alertId) => {
        setAlertError('')
        try {
            await api.sos.resolve(alertId)
            setAlerts(alerts.filter(a => a.id !== alertId))
        } catch (err) {
            console.error('Resolve error:', err)
            setAlertError('Could not close that alert. It is still open — please try again.')
        }
    }

    if (loading) {
        return (
            <PageSkeleton label="Loading the dashboard">
                <div className="grid grid--2" style={{ marginTop: 'var(--s5)' }}>
                    <div className="panel panel--pad"><Bar variant="line" w="55%" /></div>
                    <div className="panel panel--pad"><Bar variant="line" w="65%" /></div>
                </div>
                <div style={{ marginTop: 'var(--s16)' }}>
                    <TableSkeleton rows={5} cols={4} />
                </div>
            </PageSkeleton>
        )
    }

    const located = alerts.filter(a => a.location)

    return (
        <main id="main" className="page">
            <div className="shell">

                {realtimeToast && (
                    <div className="toast" onClick={() => setRealtimeToast(null)} role="alert">
                        <BellRing size={20} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
                        <div>
                            <p style={{ fontWeight: 600 }}>{realtimeToast.name} needs help</p>
                            <p className="mono" style={{ opacity: .85, marginTop: 2 }}>
                                {realtimeToast.timestamp}
                            </p>
                        </div>
                    </div>
                )}

                <div className="masthead">
                    <div>
                        <p className="eyebrow">
                            Overview
                        </p>
                        <h1 className="display display--l masthead__title">Dashboard</h1>
                        <p className="masthead__sub">{profile?.full_name}</p>
                    </div>

                    <p className="row mono muted" style={{ gap: 'var(--s2)' }}>
                        <span className={sosConnected ? 'pulse' : 'pulse pulse--off'} aria-hidden="true" />
                        {sosConnected ? 'Live' : 'Reconnecting'}
                    </p>
                </div>

                {/* ---- Active alerts ------------------------------------------- */}
                {alerts.length > 0 && (
                    <section style={{ marginBottom: 'var(--s16)' }}>
                        <p
                            className="eyebrow"
                            style={{
                                color: 'var(--signal)',
                                paddingBottom: 'var(--s4)',
                                borderBottom: '1px solid var(--signal)'
                            }}
                        >
                            {alerts.length === 1 ? '1 active alert' : `${alerts.length} active alerts`}
                        </p>

                        {alertError && (
                            <div
                                className="notice notice--error"
                                role="alert"
                                style={{ marginTop: 'var(--s4)' }}
                            >
                                {alertError}
                            </div>
                        )}

                        {located.length > 0 && (
                            <div className="panel panel--flush" style={{ marginTop: 'var(--s5)' }}>
                                <GoogleMap
                                    center={{ lat: located[0].location.lat, lng: located[0].location.lng }}
                                    zoom={14}
                                    markers={located.map(alert => ({
                                        lat: alert.location.lat,
                                        lng: alert.location.lng,
                                        title: alert.patient?.full_name || 'Patient',
                                        info: `SOS at ${time(alert.created_at)}`,
                                        animate: true
                                    }))}
                                    style={{ width: '100%', height: '320px' }}
                                />
                            </div>
                        )}

                        <ul style={{ listStyle: 'none', marginTop: 'var(--s5)' }}>
                            {alerts.map(alert => (
                                <li
                                    key={alert.id}
                                    className="row row--between row--wrap row--top"
                                    style={{
                                        gap: 'var(--s5)',
                                        padding: 'var(--s5) 0 var(--s5) var(--s5)',
                                        borderLeft: `2px solid ${alert.status === 'acknowledged' ? 'var(--honey)' : 'var(--signal)'}`,
                                        borderBottom: '1px solid var(--rule-faint)'
                                    }}
                                >
                                    <div>
                                        <p className="row" style={{ gap: 'var(--s3)' }}>
                                            <span style={{ fontSize: 'var(--text-md)', fontWeight: 600 }}>
                                                {alert.patient?.full_name || 'Patient'}
                                            </span>
                                            {alert.status === 'acknowledged' && (
                                                <span className="tag tag--warn">Acknowledged</span>
                                            )}
                                        </p>

                                        <p className="row mono muted row--wrap" style={{ marginTop: 'var(--s2)', gap: 'var(--s4)' }}>
                                            <span className="row" style={{ gap: 'var(--s2)' }}>
                                                <Clock size={13} aria-hidden="true" />
                                                {stamp(alert.created_at)}
                                            </span>
                                            {alert.location ? (
                                                <span className="row" style={{ gap: 'var(--s2)' }}>
                                                    <MapPin size={13} aria-hidden="true" />
                                                    {alert.location.lat.toFixed(4)}, {alert.location.lng.toFixed(4)}
                                                </span>
                                            ) : (
                                                <span>Location unavailable</span>
                                            )}
                                        </p>
                                    </div>

                                    {/* "Acknowledge" and "Resolve" are the words
                                        the API uses, and neither says what it
                                        does. Renamed to describe the action, and
                                        each explains itself on hover — a
                                        caretaker deciding between them is doing
                                        so in the middle of an emergency. */}
                                    <div className="row row--wrap" style={{ gap: 'var(--s2)' }}>
                                        {alert.location && (
                                            <a
                                                href={`https://maps.google.com/?q=${alert.location.lat},${alert.location.lng}`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="btn btn--ghost btn--sm"
                                                title={`Open Google Maps with directions to where ${alert.patient?.full_name || 'the patient'} was when they asked for help`}
                                            >
                                                <MapPin size={14} aria-hidden="true" />
                                                Get directions
                                            </a>
                                        )}
                                        {alert.status !== 'acknowledged' && (
                                            <ActionButton
                                                onClick={() => acknowledgeAlert(alert.id)}
                                                className="btn btn--ghost btn--sm"
                                                title="Tell the other caretakers you have seen this and are dealing with it. The alert stays open."
                                                pendingLabel="Letting the others know"
                                            >
                                                <Bell size={14} aria-hidden="true" />
                                                I&rsquo;m on it
                                            </ActionButton>
                                        )}
                                        <ActionButton
                                            onClick={() => resolveAlert(alert.id)}
                                            className="btn btn--primary btn--sm"
                                            title="Close this alert. Use it once you know they are safe — it disappears from the dashboard."
                                            pendingLabel="Closing the alert"
                                        >
                                            <Check size={14} aria-hidden="true" />
                                            They&rsquo;re safe now
                                        </ActionButton>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {/* ---- Actions -------------------------------------------------- */}
                <section style={{ marginBottom: 'var(--s16)' }}>
                    <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                        Manage
                    </p>

                    <div className="grid grid--2 stagger" style={{ marginTop: 'var(--s5)' }}>
                        <Link to="/dashboard/people" className="panel panel--action panel--pad">
                            <div className="row row--between">
                                <div className="row" style={{ gap: 'var(--s4)' }}>
                                    <Users size={20} style={{ color: 'var(--clay)' }} aria-hidden="true" />
                                    <div>
                                        <h2 className="display display--s">People</h2>
                                        <p className="muted" style={{ fontSize: 'var(--text-sm)', marginTop: 2 }}>
                                            Faces and voice memories
                                        </p>
                                    </div>
                                </div>
                                <ChevronRight size={18} className="panel__chev" aria-hidden="true" />
                            </div>
                        </Link>

                        <button
                            type="button"
                            onClick={() => setShowAssignModal(true)}
                            className="panel panel--action panel--pad"
                        >
                            <div className="row row--between">
                                <div className="row" style={{ gap: 'var(--s4)' }}>
                                    <UserPlus size={20} style={{ color: 'var(--clay)' }} aria-hidden="true" />
                                    <div>
                                        <h2 className="display display--s">{patients.length > 0 ? "Add another patient" : "Assign a patient"}</h2>
                                        <p className="muted" style={{ fontSize: 'var(--text-sm)', marginTop: 2 }}>
                                            Link someone to your care
                                        </p>
                                    </div>
                                </div>
                                <ChevronRight size={18} className="panel__chev" aria-hidden="true" />
                            </div>
                        </button>
                    </div>
                </section>

                {/* ---- Each patient, in full ----------------------------------- */}
                <section>
                    <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                        In your care
                    </p>

                    {patients.length === 0 ? (
                        <div className="empty">
                            <p>You have no patients assigned.</p>
                            <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                                Use &ldquo;Assign a patient&rdquo; above to link someone to your care.
                            </p>
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s8)', marginTop: 'var(--s5)' }}>
                            {patients.map(patient => (
                                <PatientCard
                                    key={patient.id}
                                    patient={patient}
                                    activity={activities[patient.id]}
                                />
                            ))}
                        </div>
                    )}
                </section>
            </div>

            {showAssignModal && (
                <AssignPatient
                    onClose={() => setShowAssignModal(false)}
                    onAssigned={() => loadDashboardData()}
                />
            )}
        </main>
    )
}

/**
 * One patient, in full.
 *
 * Ordered by how urgently a caretaker needs it: who this is and how to reach
 * them, then where they are, then how their day has gone, then the detail.
 * Identity comes first because the dashboard previously showed only a name —
 * a caretaker looking after two people with similar names had nothing to tell
 * them apart, and no way to see the relationship they had recorded at signup.
 */
function PatientCard({ patient, activity }) {
    const firstName = (patient.full_name || 'They').split(' ')[0]
    const failed = activity?.failed
    const loading = !activity

    return (
        <div className="panel panel--pad">
            {/* ---- Who ---------------------------------------------------- */}
            <div className="row row--between row--wrap row--top" style={{ gap: 'var(--s4)' }}>
                <div style={{ minWidth: 0 }}>
                    <h2 className="display display--m">{patient.full_name}</h2>

                    <p className="row row--wrap muted" style={{ gap: 'var(--s4)', marginTop: 'var(--s2)', fontSize: 'var(--text-sm)' }}>
                        {/* The relationship the caretaker recorded when they
                            signed up or claimed this patient. It was being
                            stored and returned all along, and simply never
                            rendered — so the dashboard looked like it had
                            forgotten what you told it. */}
                        {patient.care_relationship && (
                            <span className="row" style={{ gap: 'var(--s2)' }}>
                                <HeartHandshake size={13} aria-hidden="true" />
                                Your {patient.care_relationship.toLowerCase()}
                            </span>
                        )}

                        {patient.public_id && (
                            <span className="row mono" style={{ gap: 'var(--s2)' }}>
                                <CreditCard size={13} aria-hidden="true" />
                                {patient.public_id}
                            </span>
                        )}

                        {patient.phone && (
                            <a href={`tel:${patient.phone}`} className="row" style={{ gap: 'var(--s2)' }}>
                                <Phone size={13} aria-hidden="true" />
                                {patient.phone}
                            </a>
                        )}
                    </p>

                    {patient.care_notes && (
                        <p className="muted" style={{ fontSize: 'var(--text-sm)', marginTop: 'var(--s2)' }}>
                            {patient.care_notes}
                        </p>
                    )}
                </div>

                <PresenceBadge activity={activity} />
            </div>

            {(patient.emergency_contact_name || patient.emergency_contact_phone) && (
                <p className="row row--wrap muted" style={{ gap: 'var(--s2)', marginTop: 'var(--s3)', fontSize: 'var(--text-xs)' }}>
                    <LifeBuoy size={12} aria-hidden="true" />
                    Emergency contact: {patient.emergency_contact_name || 'unnamed'}
                    {patient.emergency_contact_phone && (
                        <a href={`tel:${patient.emergency_contact_phone}`}>{patient.emergency_contact_phone}</a>
                    )}
                </p>
            )}

            <hr className="rule" style={{ margin: 'var(--s5) 0' }} />

            {loading && <p className="muted">Loading {firstName}&rsquo;s details&hellip;</p>}

            {failed && (
                <p className="notice notice--error" role="alert" style={{ fontSize: 'var(--text-sm)' }}>
                    Could not load {firstName}&rsquo;s activity. {activity.reason}
                </p>
            )}

            {!loading && !failed && (
                <>
                    <WhereTheyAre activity={activity} firstName={firstName} />

                    <div style={{ marginTop: 'var(--s6)' }}>
                        <DailySummary patientId={patient.id} patientName={patient.full_name} />
                    </div>

                    <div className="grid grid--2" style={{ marginTop: 'var(--s6)' }}>
                        <MedicationPanel medications={activity.medications} firstName={firstName} />
                        {/* Next to the medicines deliberately: both answer
                            "what is this person going to be told today?" */}
                        <Reminders patientId={patient.id} patientName={patient.full_name} />
                        <EncountersPanel recognitions={activity.recognitions} />
                        <CaretakersPanel caretakers={activity.other_caretakers} />
                    </div>
                </>
            )}
        </div>
    )
}

/**
 * At-a-glance safety state.
 *
 * Deliberately three distinct states rather than a boolean. "No safe zones set
 * up" is not the same as "outside their safe zone", and showing the first as if
 * it were the second would have caretakers chasing false alarms until they
 * stopped believing the badge at all.
 */
function PresenceBadge({ activity }) {
    if (!activity || activity.failed) return null

    const openBreaches = activity.open_breaches?.length || 0
    if (openBreaches > 0) {
        return (
            <span className="tag tag--warn row" style={{ gap: 'var(--s2)' }}>
                <ShieldAlert size={13} aria-hidden="true" />
                Left their safe area
            </span>
        )
    }

    if (activity.in_safe_zone === null) {
        return (
            <span className="tag row muted" style={{ gap: 'var(--s2)' }}>
                <MapPin size={13} aria-hidden="true" />
                No safe area set
            </span>
        )
    }

    if (activity.in_safe_zone === false) {
        return (
            <span className="tag tag--warn row" style={{ gap: 'var(--s2)' }}>
                <ShieldAlert size={13} aria-hidden="true" />
                Away from safe area
            </span>
        )
    }

    return (
        <span className="tag tag--ok row" style={{ gap: 'var(--s2)' }}>
            <ShieldCheck size={13} aria-hidden="true" />
            At {activity.in_safe_zone}
        </span>
    )
}

/** Where the patient is now, with a map when there is something to show. */
function WhereTheyAre({ activity, firstName }) {
    const current = activity.current_location
    const history = activity.locations || []

    if (!current) {
        return (
            <div>
                <h3 className="row eyebrow" style={{ gap: 'var(--s2)', marginBottom: 'var(--s3)' }}>
                    <MapPin size={14} aria-hidden="true" /> Where {firstName} is
                </h3>
                <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                    No location yet. {firstName}&rsquo;s phone shares its position while the
                    SmritiSetu app is open and location permission has been granted.
                </p>
            </div>
        )
    }

    return (
        <div>
            <div className="row row--between row--wrap" style={{ gap: 'var(--s3)', marginBottom: 'var(--s3)' }}>
                <h3 className="row eyebrow" style={{ gap: 'var(--s2)' }}>
                    <MapPin size={14} aria-hidden="true" /> Where {firstName} is
                </h3>
                <a
                    href={`https://maps.google.com/?q=${current.lat},${current.lng}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn--ghost btn--sm"
                    title={`Open Google Maps and navigate to where ${firstName} was last seen`}
                >
                    <Navigation size={13} aria-hidden="true" />
                    Get directions
                </a>
            </div>

            <div className="panel panel--flush" style={{ overflow: 'hidden' }}>
                <GoogleMap
                    center={{ lat: current.lat, lng: current.lng }}
                    zoom={15}
                    markers={[{
                        lat: current.lat,
                        lng: current.lng,
                        title: firstName,
                        info: `Last seen ${stamp(current.created_at)}`
                    }]}
                    style={{ width: '100%', height: '240px' }}
                />
            </div>

            <p className="row row--wrap mono muted" style={{ gap: 'var(--s4)', marginTop: 'var(--s3)', fontSize: 'var(--text-xs)' }}>
                <span className="row" style={{ gap: 'var(--s2)' }}>
                    <Clock size={12} aria-hidden="true" />
                    {stamp(current.created_at)}
                </span>
                <span>{current.lat.toFixed(4)}, {current.lng.toFixed(4)}</span>
                {current.accuracy != null && <span>&plusmn;{Math.round(current.accuracy)}m</span>}
                {history.length > 1 && <span>{history.length} recent positions</span>}
            </p>
        </div>
    )
}

function MedicationPanel({ medications, firstName }) {
    const doses = medications || []
    const taken = doses.filter(d => d.status === 'taken').length

    return (
        <div>
            <h3 className="row eyebrow" style={{ gap: 'var(--s2)', marginBottom: 'var(--s3)' }}>
                <Pill size={14} aria-hidden="true" /> Medicines today
                {doses.length > 0 && (
                    <span className="muted">({taken}/{doses.length} taken)</span>
                )}
            </h3>

            {doses.length === 0 ? (
                <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                    Nothing scheduled for {firstName} today.
                </p>
            ) : (
                <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 'var(--s2)' }}>
                    {doses.map(dose => (
                        <li
                            key={dose.id}
                            className="row row--between"
                            style={{ padding: 'var(--s2) 0', borderBottom: '1px solid var(--rule-faint)' }}
                        >
                            <div style={{ minWidth: 0 }}>
                                <span style={{ fontWeight: 500 }}>{dose.medications?.name}</span>
                                {dose.medications?.dosage && (
                                    <span className="muted"> ({dose.medications.dosage})</span>
                                )}
                            </div>
                            <div className="row" style={{ gap: 'var(--s2)', flexShrink: 0 }}>
                                <span className="mono muted">{dose.scheduled_time}</span>
                                <span className={`tag ${dose.status === 'taken' ? 'tag--ok' : 'tag--warn'}`}>
                                    {dose.status}
                                </span>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}

function EncountersPanel({ recognitions }) {
    const logs = recognitions || []

    return (
        <div>
            <h3 className="row eyebrow" style={{ gap: 'var(--s2)', marginBottom: 'var(--s3)' }}>
                <User size={14} aria-hidden="true" /> Recent encounters
            </h3>

            {logs.length === 0 ? (
                <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                    Nobody looked up recently.
                </p>
            ) : (
                <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 'var(--s2)' }}>
                    {logs.slice(0, 5).map(log => (
                        <li
                            key={log.id}
                            className="row row--between"
                            style={{ padding: 'var(--s2) 0', borderBottom: '1px solid var(--rule-faint)' }}
                        >
                            <span>{log.people?.name || 'Someone not recognised'}</span>
                            <div className="row" style={{ gap: 'var(--s2)', flexShrink: 0 }}>
                                <span className="mono muted">{stamp(log.created_at)}</span>
                                <span className={`tag ${log.matched ? 'tag--ok' : 'tag--warn'}`}>
                                    {log.matched ? 'Matched' : 'No match'}
                                </span>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}

function CaretakersPanel({ caretakers }) {
    const others = caretakers || []

    return (
        <div>
            <h3 className="row eyebrow" style={{ gap: 'var(--s2)', marginBottom: 'var(--s3)' }}>
                <HeartHandshake size={14} aria-hidden="true" /> Other caretakers
            </h3>

            {others.length === 0 ? (
                <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                    You are the only caretaker.
                </p>
            ) : (
                <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 'var(--s2)' }}>
                    {others.map((carer, i) => (
                        <li
                            key={carer.profiles?.id || i}
                            className="row row--between"
                            style={{ padding: 'var(--s2) 0', borderBottom: '1px solid var(--rule-faint)' }}
                        >
                            <div className="row" style={{ gap: 'var(--s2)', minWidth: 0 }}>
                                <span style={{ fontWeight: 500 }}>{carer.profiles?.full_name}</span>
                                <span className="muted">({carer.relationship || 'carer'})</span>
                            </div>
                            {carer.profiles?.phone
                                ? <a href={`tel:${carer.profiles.phone}`} className="mono" style={{ flexShrink: 0 }}>
                                    {carer.profiles.phone}
                                </a>
                                : <span className="mono muted" style={{ flexShrink: 0 }}>No phone</span>}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}

export default CaretakerDashboard
