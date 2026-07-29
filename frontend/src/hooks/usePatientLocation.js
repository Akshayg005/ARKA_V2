import { useEffect, useRef, useState } from 'react'
import { api } from '../services/api'

/**
 * Quietly reports the patient's location so the backend can tell whether they
 * have left a safe zone.
 *
 * Three deliberate constraints:
 *
 *  - It never shows anything to the patient. Someone with Alzheimer's should
 *    not be asked to interpret "geofence status"; the caretaker is the one who
 *    acts on a breach.
 *  - It reports on an interval rather than on every GPS tick. watchPosition can
 *    fire many times a minute, and each report is a database write.
 *  - A denied permission is not an error. Location is a bonus signal; the SOS
 *    button still works without it, so the hook simply goes dormant.
 */
const REPORT_INTERVAL_MS = 2 * 60 * 1000

export function usePatientLocation({ enabled = true } = {}) {
    const [status, setStatus] = useState('idle') // idle | reporting | denied | unsupported
    const lastReportRef = useRef(0)
    const watchIdRef = useRef(null)
    const inFlightRef = useRef(false)

    useEffect(() => {
        if (!enabled) return
        if (!('geolocation' in navigator)) {
            setStatus('unsupported')
            return
        }

        const report = async (position) => {
            const now = Date.now()
            if (now - lastReportRef.current < REPORT_INTERVAL_MS) return
            if (inFlightRef.current) return

            inFlightRef.current = true
            lastReportRef.current = now

            try {
                await api.geofence.checkLocation(
                    position.coords.latitude,
                    position.coords.longitude,
                    position.coords.accuracy
                )
                setStatus('reporting')
            } catch (err) {
                // A patient with no safe zones configured is the normal case and
                // must not surface as a failure.
                console.debug('Location check-in skipped:', err.message)
            } finally {
                inFlightRef.current = false
            }
        }

        watchIdRef.current = navigator.geolocation.watchPosition(
            report,
            (err) => {
                if (err.code === err.PERMISSION_DENIED) setStatus('denied')
            },
            { enableHighAccuracy: false, maximumAge: 60_000, timeout: 20_000 }
        )

        return () => {
            if (watchIdRef.current !== null) {
                navigator.geolocation.clearWatch(watchIdRef.current)
                watchIdRef.current = null
            }
        }
    }, [enabled])

    return { status }
}
