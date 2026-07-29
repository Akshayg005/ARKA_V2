import { useState, useEffect, useCallback } from 'react'
import { api } from '../../services/api'
import GoogleMap from '../GoogleMap'
import { Plus, Trash2, X, Save, MapPin, Check, ShieldAlert } from 'lucide-react'
import ActionButton from '../ActionButton'
import { SectionSkeleton, RowsSkeleton } from '../Skeleton'

const RADIUS_PRESETS = [
    { m: 100,  label: 'House and garden' },
    { m: 300,  label: 'The street' },
    { m: 1000, label: 'The neighbourhood' },
    { m: 3000, label: 'The wider area' }
]

function SafeZones({ patientId }) {
    const [zones, setZones] = useState([])
    const [breaches, setBreaches] = useState([])
    const [loading, setLoading] = useState(true)
    const [adding, setAdding] = useState(false)
    const [confirmDelete, setConfirmDelete] = useState(null)

    const load = useCallback(async () => {
        if (!patientId) return
        try {
            const [z, b] = await Promise.all([
                api.geofence.getZones(patientId),
                api.geofence.getBreaches().catch(() => ({ breaches: [] }))
            ])
            setZones(z.zones || [])
            setBreaches((b.breaches || []).filter(x => x.patient_id === patientId))
        } catch (err) {
            console.error('Load zones error:', err)
        } finally {
            setLoading(false)
        }
    }, [patientId])

    useEffect(() => { load() }, [load])

    const remove = async (id) => {
        try {
            await api.geofence.deleteZone(id)
            setConfirmDelete(null)
            await load()
        } catch (err) {
            console.error('Delete zone error:', err)
        }
    }

    const acknowledge = async (id) => {
        try {
            await api.geofence.acknowledgeBreach(id)
            await load()
        } catch (err) {
            console.error('Acknowledge breach error:', err)
        }
    }

    if (loading) {
        return (
            <SectionSkeleton label="Loading safe zones">
                <RowsSkeleton count={3} />
            </SectionSkeleton>
        )
    }

    const openBreaches = breaches.filter(b => !b.acknowledged)

    return (
        <section>
            {openBreaches.length > 0 && (
                <div className="panel panel--pad" style={{ marginBottom: 'var(--s8)', borderLeft: '2px solid var(--signal)' }}>
                    <p className="eyebrow" style={{ color: 'var(--signal)' }}>
                        <ShieldAlert size={14} aria-hidden="true" />
                        {openBreaches.length === 1 ? 'Left the safe zone' : `${openBreaches.length} zone alerts`}
                    </p>
                    <ul style={{ listStyle: 'none', marginTop: 'var(--s4)' }}>
                        {openBreaches.slice(0, 5).map(b => (
                            <li key={b.id} className="row row--between row--wrap" style={{ gap: 'var(--s3)', padding: 'var(--s3) 0' }}>
                                <span className="mono muted">
                                    {new Date(b.created_at).toLocaleString([], {
                                        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                                    })}
                                    {b.location && ` · ${b.location.lat.toFixed(4)}, ${b.location.lng.toFixed(4)}`}
                                </span>
                                <span className="row" style={{ gap: 'var(--s2)' }}>
                                    {b.location && (
                                        <a
                                            href={`https://maps.google.com/?q=${b.location.lat},${b.location.lng}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="btn btn--ghost btn--sm"
                                        >
                                            <MapPin size={13} aria-hidden="true" /> Map
                                        </a>
                                    )}
                                    <ActionButton
                                        onClick={() => acknowledge(b.id)}
                                        className="btn btn--primary btn--sm"
                                        title="Mark this as seen so other caretakers know it has been noticed"
                                        pendingLabel="Marking as seen"
                                    >
                                        <Check size={13} aria-hidden="true" /> Seen
                                    </ActionButton>
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <div className="row row--between" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                <p className="eyebrow">
                    Safe zones
                </p>
                <button onClick={() => setAdding(true)} className="btn btn--primary btn--sm">
                    <Plus size={15} aria-hidden="true" />
                    Add zone
                </button>
            </div>

            {zones.length === 0 ? (
                <div className="empty">
                    <MapPin size={28} className="muted" aria-hidden="true" />
                    <div>
                        <h3 className="display display--s">No safe zones set</h3>
                        <p className="prose" style={{ marginTop: 'var(--s2)' }}>
                            A safe zone is an area the patient normally stays within. If they
                            leave it while the app is open, you get an alert with their location.
                            Repeat alerts are held back for ten minutes so one walk does not
                            become twenty notifications.
                        </p>
                    </div>
                </div>
            ) : (
                <>
                    <div className="panel panel--flush" style={{ marginTop: 'var(--s5)' }}>
                        <GoogleMap
                            center={{ lat: zones[0].center_lat, lng: zones[0].center_lng }}
                            zoom={14}
                            markers={zones.map(z => ({
                                lat: z.center_lat,
                                lng: z.center_lng,
                                title: z.name,
                                info: `${z.radius_meters} m radius`
                            }))}
                            circles={zones.map(z => ({
                                lat: z.center_lat,
                                lng: z.center_lng,
                                radius: z.radius_meters
                            }))}
                            style={{ width: '100%', height: '320px' }}
                        />
                    </div>

                    <ul style={{ listStyle: 'none', marginTop: 'var(--s5)' }}>
                        {zones.map(zone => (
                            <li
                                key={zone.id}
                                className="row row--between row--wrap"
                                style={{ gap: 'var(--s4)', padding: 'var(--s4) 0', borderBottom: '1px solid var(--rule-faint)' }}
                            >
                                <div>
                                    <h3 style={{ fontSize: 'var(--text-md)', fontWeight: 600 }}>{zone.name}</h3>
                                    <p className="mono muted" style={{ marginTop: 2 }}>
                                        {zone.radius_meters} m · {zone.center_lat.toFixed(4)}, {zone.center_lng.toFixed(4)}
                                    </p>
                                </div>
                                <button
                                    onClick={() => setConfirmDelete(zone)}
                                    className="btn btn--quiet btn--icon"
                                    style={{ color: 'var(--signal)' }}
                                    aria-label={`Delete ${zone.name}`}
                                >
                                    <Trash2 size={15} aria-hidden="true" />
                                </button>
                            </li>
                        ))}
                    </ul>
                </>
            )}

            {adding && (
                <ZoneModal
                    patientId={patientId}
                    existing={zones}
                    onClose={() => setAdding(false)}
                    onSaved={() => { setAdding(false); load() }}
                />
            )}

            {confirmDelete && (
                <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="zone-del-title">
                    <div className="modal modal--sm">
                        <div className="modal__body">
                            <p className="eyebrow" style={{ color: 'var(--signal)' }}>Remove zone</p>
                            <h3 id="zone-del-title" className="display display--s" style={{ marginTop: 'var(--s3)' }}>
                                Delete {confirmDelete.name}?
                            </h3>
                            <p className="prose" style={{ marginTop: 'var(--s3)' }}>
                                You will stop being alerted when the patient leaves this area.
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

function ZoneModal({ patientId, existing, onClose, onSaved }) {
    const [name, setName] = useState('')
    const [radius, setRadius] = useState(300)
    const [point, setPoint] = useState(null)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const [locating, setLocating] = useState(false)

    // Start where the caretaker already has zones, otherwise wherever they are.
    const initialCenter = existing[0]
        ? { lat: existing[0].center_lat, lng: existing[0].center_lng }
        : undefined

    const useMyLocation = () => {
        if (!navigator.geolocation) {
            setError('This device cannot report a location')
            return
        }
        setLocating(true)
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setPoint({ lat: pos.coords.latitude, lng: pos.coords.longitude })
                setLocating(false)
                setError('')
            },
            () => {
                setError('Could not get your location. Tap the map instead.')
                setLocating(false)
            },
            { enableHighAccuracy: true, timeout: 10000 }
        )
    }

    const submit = async (e) => {
        e.preventDefault()
        if (!point) {
            setError('Tap the map to choose the centre of the zone')
            return
        }

        setSaving(true)
        setError('')

        try {
            await api.geofence.createZone({
                patient_id: patientId,
                name: name.trim(),
                center_lat: point.lat,
                center_lng: point.lng,
                radius_meters: radius
            })
            onSaved()
        } catch (err) {
            console.error('Create zone error:', err)
            setError(err.message || 'Could not save this zone')
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="zone-title">
            <div className="modal">
                <div className="modal__head">
                    <div>
                        <p className="eyebrow">New</p>
                        <h2 id="zone-title" className="display display--s" style={{ marginTop: 'var(--s1)' }}>
                            Add a safe zone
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
                            <label className="label" htmlFor="zone-name">
                                Name <span className="label__req">*</span>
                            </label>
                            <input
                                id="zone-name"
                                className="input"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="Home"
                                maxLength={100}
                                required
                            />
                        </div>

                        <div className="field">
                            <span className="label">Centre <span className="label__req">*</span></span>

                            <div className="panel panel--flush">
                                <GoogleMap
                                    center={point || initialCenter}
                                    zoom={15}
                                    markers={point ? [{ lat: point.lat, lng: point.lng, title: name || 'Safe zone' }] : []}
                                    circles={point ? [{ lat: point.lat, lng: point.lng, radius }] : []}
                                    onMapClick={(latLng) => { setPoint(latLng); setError('') }}
                                    style={{ width: '100%', height: '260px' }}
                                />
                            </div>

                            <div className="row row--between row--wrap" style={{ gap: 'var(--s3)', marginTop: 'var(--s2)' }}>
                                <span className="mono muted">
                                    {point
                                        ? `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`
                                        : 'Tap the map to place the centre'}
                                </span>
                                <button type="button" onClick={useMyLocation} className="btn btn--ghost btn--sm" disabled={locating}>
                                    {locating ? <span className="spinner" /> : <MapPin size={13} aria-hidden="true" />}
                                    Use my location
                                </button>
                            </div>
                        </div>

                        <div className="field">
                            <span className="label">How far can they go?</span>
                            <div className="row row--wrap" style={{ gap: 'var(--s2)' }}>
                                {RADIUS_PRESETS.map(p => (
                                    <button
                                        key={p.m}
                                        type="button"
                                        onClick={() => setRadius(p.m)}
                                        aria-pressed={radius === p.m}
                                        className="btn btn--sm"
                                        style={radius === p.m
                                            ? { background: 'var(--ink)', color: 'var(--paper)' }
                                            : { border: '1px solid var(--rule-strong)', color: 'var(--ink-secondary)' }}
                                    >
                                        {p.label}
                                    </button>
                                ))}
                            </div>

                            <input
                                type="range"
                                min="50" max="5000" step="50"
                                value={radius}
                                onChange={(e) => setRadius(Number(e.target.value))}
                                style={{ width: '100%', marginTop: 'var(--s3)', accentColor: 'var(--clay)' }}
                                aria-label="Zone radius in metres"
                            />
                            <p className="mono muted">{radius} m across the ground</p>
                        </div>
                    </div>

                    <div className="modal__foot">
                        <button type="button" onClick={onClose} className="btn btn--ghost">Cancel</button>
                        <button type="submit" className="btn btn--primary" disabled={saving}>
                            {saving
                                ? <><span className="spinner spinner--onDark" /> Saving</>
                                : <><Save size={15} aria-hidden="true" /> Save zone</>}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    )
}

export default SafeZones
