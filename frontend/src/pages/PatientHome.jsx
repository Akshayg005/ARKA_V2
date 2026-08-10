import { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { usePatientLocation } from '../hooks/usePatientLocation'
import { api, recordActivity } from '../services/api'
import Saathi from '../components/Saathi'
import {
    Camera, Scan, Phone, AlertTriangle, CheckCircle, Pill, Check
} from 'lucide-react'

function greeting(hour) {
    if (hour < 12) return 'Good morning'
    if (hour < 18) return 'Good afternoon'
    return 'Good evening'
}

/** "08:00" -> "8:00 in the morning" — plain language, no 24-hour clock. */
function spokenTime(hhmm) {
    const [h, m] = hhmm.split(':').map(Number)
    const period = h < 12 ? 'in the morning' : h < 18 ? 'in the afternoon' : 'in the evening'
    const hour12 = h % 12 === 0 ? 12 : h % 12
    return `${hour12}:${String(m).padStart(2, '0')} ${period}`
}

function PatientHome() {
    const { profile } = useAuth()
    const [sosLoading, setSosLoading] = useState(false)
    const [sosResult, setSosResult] = useState(null)
    const [sosError, setSosError] = useState(null)
    const [locationDenied, setLocationDenied] = useState(false)

    const [schedule, setSchedule] = useState(null)
    const [recording, setRecording] = useState(null)

    // Runs silently; a breach alerts the caretaker, not the patient.
    usePatientLocation({ enabled: true })

    const now = new Date()
    const firstName = profile?.full_name?.split(' ')[0] || 'there'

    const loadSchedule = useCallback(async () => {
        try {
            setSchedule(await api.medications.schedule())
        } catch (err) {
            console.error('Schedule load error:', err)
            setSchedule({ slots: [] })
        }
    }, [])

    useEffect(() => {
        loadSchedule()
        // The clock moves even when the page does not — re-check so a dose that
        // becomes due while the patient is looking at the screen appears.
        const t = setInterval(loadSchedule, 60_000)
        return () => clearInterval(t)
    }, [loadSchedule])

    const markTaken = async (slot) => {
        setRecording(`${slot.medication_id}|${slot.scheduled_time}`)
        try {
            await api.medications.record(slot.medication_id, slot.scheduled_time)
            recordActivity(
                'medication',
                `Took ${slot.name || 'a medicine'}${slot.dosage ? ` (${slot.dosage})` : ''}`,
                { medication_id: slot.medication_id, scheduled_time: slot.scheduled_time, status: 'taken' }
            )
            await loadSchedule()
        } catch (err) {
            console.error('Record dose error:', err)
        } finally {
            setRecording(null)
        }
    }

    const handleSOS = async () => {
        setSosLoading(true)
        setSosError(null)
        setLocationDenied(false)

        try {
            let location = null

            if (navigator.geolocation) {
                try {
                    const position = await new Promise((resolve, reject) => {
                        navigator.geolocation.getCurrentPosition(resolve, reject, {
                            timeout: 10000,
                            enableHighAccuracy: true
                        })
                    })
                    location = {
                        lat: position.coords.latitude,
                        lng: position.coords.longitude,
                        accuracy: position.coords.accuracy
                    }
                } catch (geoErr) {
                    console.log('Could not get location:', geoErr)
                    setLocationDenied(true)
                    // Don't stop — the alert matters more than the coordinates
                }
            }

            const result = await api.sos.send(location, 'Emergency SOS triggered')

            // Recorded even though the alert itself is already stored, so the
            // day reads in order: a caretaker looking at the timeline sees what
            // happened just before and just after someone asked for help.
            recordActivity('sos', 'Pressed “Get help now”', {
                had_location: Boolean(location),
                delivered: result.delivered !== false,
                note: result.delivered === false
                    ? 'Nobody was assigned to receive this alert'
                    : undefined
            })
            // The server tells us whether anyone is actually assigned to receive
            // this. Saying "help is coming" to an unassigned patient would be a
            // false reassurance at the worst possible moment.
            setSosResult({
                delivered: result.delivered !== false,
                message: result.message,
                emergencyContact: result.emergency_contact || null
            })
            setTimeout(() => setSosResult(null), 12000)
        } catch (err) {
            console.error('SOS error:', err)
            setSosError('Could not send the alert. Please try again, or call someone directly.')
        } finally {
            setSosLoading(false)
        }
    }

    const slots = schedule?.slots || []
    const dueNow = slots.filter(s => s.state === 'due')
    const takenToday = slots.filter(s => s.state === 'taken')
    const nextUp = slots.find(s => s.state === 'upcoming')

    return (
        <main id="main" className="page">
            <div className="shell shell--narrow">

                <p className="eyebrow">
                    {now.toLocaleDateString(undefined, {
                        weekday: 'long', month: 'long', day: 'numeric'
                    })}
                </p>

                <h1 className="display display--l" style={{ marginTop: 'var(--s5)' }}>
                    {greeting(now.getHours())}, {firstName}.
                </h1>

            </div>

            {/* Saathi sits directly under the greeting: it is the first thing
                offered, and everything it can do is also tappable just below
                it. */}
            <Saathi />

            <div className="shell shell--narrow">

                {/* ---- Medicine ------------------------------------------------
                    Placed above everything else only when something is actually
                    due. The rest of the time it is a quiet one-line reassurance,
                    because a permanent red badge teaches people to ignore it. */}
                {dueNow.length > 0 ? (
                    <section
                        className="panel reveal"
                        style={{
                            marginTop: 'var(--s8)',
                            borderColor: 'var(--clay)',
                            borderLeftWidth: '3px'
                        }}
                        aria-labelledby="medicine-heading"
                    >
                        <div className="panel__body" style={{ padding: 'var(--s6)' }}>
                            <p className="eyebrow eyebrow--clay">
                                <Pill size={14} aria-hidden="true" />
                                Time for your medicine
                            </p>

                            {dueNow.map(slot => {
                                const key = `${slot.medication_id}|${slot.scheduled_time}`
                                return (
                                    <div key={key} style={{ marginTop: 'var(--s5)' }}>
                                        <h2 id="medicine-heading" className="display display--m">
                                            {slot.name}
                                        </h2>

                                        <p style={{ marginTop: 'var(--s2)', fontSize: 'var(--text-lg)', color: 'var(--ink-secondary)' }}>
                                            {[slot.dosage, slot.instructions].filter(Boolean).join(' · ') || 'As directed'}
                                        </p>
                                        <p className="muted" style={{ marginTop: 'var(--s1)', fontSize: 'var(--text-md)' }}>
                                            Due at {spokenTime(slot.scheduled_time)}
                                        </p>

                                        <button
                                            onClick={() => markTaken(slot)}
                                            disabled={recording === key}
                                            className="calm-btn"
                                            style={{
                                                marginTop: 'var(--s5)',
                                                background: 'var(--clay)',
                                                color: 'var(--paper)'
                                            }}
                                        >
                                            {recording === key
                                                ? <><span className="spinner spinner--lg spinner--onDark" /> Saving</>
                                                : <><Check size={28} aria-hidden="true" /> I took it</>}
                                        </button>
                                    </div>
                                )
                            })}
                        </div>
                    </section>
                ) : takenToday.length > 0 ? (
                    // The single most valuable line on this screen: it answers
                    // "did I already take it?" without anyone having to remember.
                    <p
                        className="notice notice--ok"
                        style={{ marginTop: 'var(--s8)', fontSize: 'var(--text-md)' }}
                        role="status"
                    >
                        <Check size={16} aria-hidden="true" style={{ verticalAlign: '-2px' }} />
                        {' '}You have taken your medicine today
                        {takenToday.length > 1 ? ` (${takenToday.length} times)` : ''}.
                        {nextUp && ` The next one is at ${spokenTime(nextUp.scheduled_time)}.`}
                    </p>
                ) : nextUp ? (
                    <p className="muted" style={{ marginTop: 'var(--s6)', fontSize: 'var(--text-md)' }}>
                        Your next medicine is at {spokenTime(nextUp.scheduled_time)}.
                    </p>
                ) : null}

                {/* ---- Actions ------------------------------------------------- */}
                <div className="grid grid--2 stagger" style={{ marginTop: 'var(--s10)' }}>
                    <Link to="/patient/recognize" className="calm-action" style={{ '--i': 0 }} aria-label="Recognise a person with the camera">
                        <Camera size={34} className="calm-action__icon" aria-hidden="true" />
                        <span className="calm-action__title">Who is this?</span>
                        <span className="calm-action__hint">Point the camera at a person</span>
                    </Link>

                    <Link to="/patient/call" className="calm-action" style={{ '--i': 1 }} aria-label="Call someone you know">
                        <Phone size={34} className="calm-action__icon" aria-hidden="true" />
                        <span className="calm-action__title">Call someone</span>
                        <span className="calm-action__hint">Tap a face to phone them</span>
                    </Link>

                    <Link to="/patient/objects" className="calm-action" style={{ '--i': 2 }} aria-label="Identify an object with the camera">
                        <Scan size={34} className="calm-action__icon" aria-hidden="true" />
                        <span className="calm-action__title">What is this?</span>
                        <span className="calm-action__hint">Point the camera at a thing</span>
                    </Link>

                    <Link to="/patient/medicines" className="calm-action" style={{ '--i': 3 }} aria-label="See your medicines for today">
                        <Pill size={34} className="calm-action__icon" aria-hidden="true" />
                        <span className="calm-action__title">My medicines</span>
                        <span className="calm-action__hint">
                            {slots.length > 0
                                ? `${takenToday.length} of ${slots.length} taken today`
                                : 'Everything for today'}
                        </span>
                    </Link>
                </div>

                {/* ---- Help ---------------------------------------------------- */}
                <section style={{ marginTop: 'var(--s16)' }}>
                    <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                        If you need help
                    </p>

                    <button
                        onClick={handleSOS}
                        disabled={sosLoading || Boolean(sosResult)}
                        className={`calm-btn ${sosResult?.delivered ? 'calm-btn--sent' : 'calm-btn--sos'}`}
                        style={{ marginTop: 'var(--s6)' }}
                        aria-label={sosResult ? 'Your alert has been sent' : 'Send an alert to your caretaker'}
                    >
                        {sosLoading ? (
                            <><span className="spinner spinner--lg spinner--onDark" /> Sending</>
                        ) : sosResult?.delivered ? (
                            <><CheckCircle size={30} aria-hidden="true" /> Help is coming</>
                        ) : sosResult ? (
                            <><AlertTriangle size={30} aria-hidden="true" /> Please call someone</>
                        ) : (
                            <><AlertTriangle size={30} aria-hidden="true" /> Get help now</>
                        )}
                    </button>

                    {sosResult?.delivered && (
                        <div className="notice notice--ok reveal" style={{ marginTop: 'var(--s4)' }} role="alert">
                            Your caretaker has been told where you are.
                            {locationDenied && (
                                <span style={{ display: 'block', marginTop: 'var(--s2)' }}>
                                    Your exact location could not be shared, but the alert was sent.
                                </span>
                            )}
                        </div>
                    )}

                    {sosResult && !sosResult.delivered && (
                        <div className="notice notice--warn reveal" style={{ marginTop: 'var(--s4)' }} role="alert">
                            <strong>Nobody is looking after you on SmritiSetu yet.</strong>
                            <span style={{ display: 'block', marginTop: 'var(--s2)' }}>
                                Your alert was saved, but there is no caretaker to receive it.
                                Please phone someone you trust, or call your local emergency number.
                            </span>
                            {sosResult.emergencyContact && (
                                <a
                                    href={`tel:${sosResult.emergencyContact.replace(/[^\d+]/g, '')}`}
                                    className="btn btn--danger btn--lg"
                                    style={{ marginTop: 'var(--s4)' }}
                                >
                                    <Phone size={18} aria-hidden="true" />
                                    Call {sosResult.emergencyContact}
                                </a>
                            )}
                        </div>
                    )}

                    {sosError && (
                        <div className="notice notice--error reveal" style={{ marginTop: 'var(--s4)' }} role="alert">
                            {sosError}
                        </div>
                    )}

                    <p className="muted" style={{ marginTop: 'var(--s4)', fontSize: 'var(--text-md)' }}>
                        This tells your caretaker that you need help, and shares where you are.
                    </p>
                </section>

            </div>
        </main>
    )
}

export default PatientHome
