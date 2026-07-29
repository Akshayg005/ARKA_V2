import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Camera access that actually survives React.
 *
 * Three things go wrong with the naive version, and all three were happening:
 *
 *  1. **Assigning the stream before the <video> exists.** When the element is
 *     rendered conditionally (`{active && <video/>}`), `videoRef.current` is
 *     still null at the moment getUserMedia resolves, so the stream is dropped
 *     on the floor and the user gets a black rectangle with the camera light
 *     on. Fixed by holding the stream in state and attaching it from an effect
 *     that runs *after* the element mounts.
 *
 *  2. **StrictMode double-invoke.** In development React mounts, unmounts and
 *     remounts every effect. Two getUserMedia calls are in flight; the first
 *     resolves after its own cleanup has already run, so its tracks are never
 *     stopped. The camera stays lit and some browsers then refuse the second
 *     request. Fixed with a generation counter — a stream belonging to a
 *     superseded run is stopped immediately.
 *
 *  3. **Losing the stream reference.** Cleanup read a ref that had been
 *     overwritten, leaking the earlier stream. The active stream is now the
 *     single source of truth for teardown.
 */
export function useCamera({ facingMode = 'user', autoStart = false } = {}) {
    const videoRef = useRef(null)
    const streamRef = useRef(null)
    const runIdRef = useRef(0)

    const [stream, setStream] = useState(null)
    const [status, setStatus] = useState('idle') // idle | starting | ready | denied | error
    const [error, setError] = useState(null)

    const stop = useCallback(() => {
        runIdRef.current += 1          // invalidate any in-flight start
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop())
            streamRef.current = null
        }
        if (videoRef.current) videoRef.current.srcObject = null
        setStream(null)
        setStatus('idle')
    }, [])

    const start = useCallback(async () => {
        if (!navigator.mediaDevices?.getUserMedia) {
            setStatus('error')
            setError('This browser cannot open a camera.')
            return
        }

        // Stop whatever is running before asking for another stream; some
        // browsers reject a second request while the first is still live.
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop())
            streamRef.current = null
        }

        const runId = ++runIdRef.current
        setStatus('starting')
        setError(null)

        try {
            const media = await navigator.mediaDevices.getUserMedia({
                video: { facingMode, width: { ideal: 1280 }, height: { ideal: 960 } },
                audio: false
            })

            // A newer start (or a stop) happened while we were waiting.
            if (runId !== runIdRef.current) {
                media.getTracks().forEach(t => t.stop())
                return
            }

            streamRef.current = media
            setStream(media)
            setStatus('ready')
        } catch (err) {
            if (runId !== runIdRef.current) return

            console.error('Camera error:', err)
            if (err.name === 'NotAllowedError' || err.name === 'SecurityError') {
                setStatus('denied')
                setError('Camera access was blocked. Allow it in your browser, then try again.')
            } else if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') {
                setStatus('error')
                setError('No camera was found on this device.')
            } else if (err.name === 'NotReadableError') {
                setStatus('error')
                setError('The camera is already in use by another app. Close it and try again.')
            } else {
                setStatus('error')
                setError('The camera could not be opened. Please try again.')
            }
        }
    }, [facingMode])

    // Attach after render, so a conditionally-rendered <video> is guaranteed to
    // exist. This is the fix for the black-screen case.
    useEffect(() => {
        const el = videoRef.current
        if (!el) return

        if (stream && el.srcObject !== stream) {
            el.srcObject = stream
            // Safari needs an explicit play() even with the autoPlay attribute.
            el.play().catch(() => { /* autoplay policy — the frame still shows */ })
        } else if (!stream && el.srcObject) {
            el.srcObject = null
        }
    }, [stream])

    useEffect(() => {
        if (autoStart) start()
        // Always release the device on unmount, whatever state we are in.
        return () => {
            runIdRef.current += 1
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(t => t.stop())
                streamRef.current = null
            }
        }
    }, [autoStart, start])

    /** Grab the current frame as a JPEG blob. */
    const capture = useCallback(async (quality = 0.9) => {
        const el = videoRef.current
        if (!el || !el.videoWidth) return null

        const canvas = document.createElement('canvas')
        canvas.width = el.videoWidth
        canvas.height = el.videoHeight
        canvas.getContext('2d').drawImage(el, 0, 0)

        return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
    }, [])

    /** Current frame as a data URL, for showing what was captured. */
    const snapshot = useCallback(() => {
        const el = videoRef.current
        if (!el || !el.videoWidth) return null

        const canvas = document.createElement('canvas')
        canvas.width = el.videoWidth
        canvas.height = el.videoHeight
        canvas.getContext('2d').drawImage(el, 0, 0)
        return canvas.toDataURL('image/jpeg', 0.9)
    }, [])

    return {
        videoRef,
        start,
        stop,
        capture,
        snapshot,
        status,
        error,
        isReady: status === 'ready',
        isStarting: status === 'starting'
    }
}
