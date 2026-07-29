import { useRef, useState, useId, useCallback, useEffect } from 'react'
import { Camera, ImagePlus, X, Check, CameraOff } from 'lucide-react'
import { prepareAvatar, ImageError } from '../services/image'

import { api } from '../services/api'

/**
 * Ask the backend whether this image contains a face.
 *
 * Three outcomes, not two. "The detector found no face" and "the detector could
 * not be reached" call for different things to happen: the first is the user's
 * photo to fix, the second is not their problem at all, and telling them to
 * retake a perfectly good picture because a server is down just sends them
 * round a loop they cannot get out of.
 *
 * @returns {'ok' | 'no-face' | 'unavailable'}
 */
async function checkForFace(dataUrl) {
    try {
        const res = await fetch(dataUrl)
        const blob = await res.blob()

        const result = await api.auth.checkFace(blob)

        if (result.success) return 'ok'
        // The backend distinguishes these; only a genuine detection failure
        // should block the photo.
        return result.available === false ? 'unavailable' : 'no-face'
    } catch (err) {
        // The request itself failed — network, timeout, backend down. Not
        // something the user can fix by choosing a different photo.
        console.error('Face validation unavailable:', err)
        return 'unavailable'
    }
}

/**
 * Profile photo chooser.
 *
 * Offers two ways to pick a photo: browse the gallery or take a selfie with
 * the camera using getUserMedia (works on both desktop and mobile).
 */
function PhotoPicker({ value, onChange, onError, label = 'Profile photo', required = true, disabled }) {
    const inputRef = useRef(null)
    const videoRef = useRef(null)
    const streamRef = useRef(null)
    const canvasRef = useRef(null)

    const [busy, setBusy] = useState(false)
    const [localError, setLocalError] = useState('')
    // Distinct from an error: the photo was accepted, but not verified.
    const [notice, setNotice] = useState('')
    const [cameraOpen, setCameraOpen] = useState(false)
    const [cameraReady, setCameraReady] = useState(false)
    const [cameraError, setCameraError] = useState('')

    const inputId = useId()
    const errorId = `${inputId}-error`

    const fail = (message) => {
        setLocalError(message)
        onError?.(message)
    }

    // ---- Gallery file pick --------------------------------------------------

    const handleFile = async (event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return

        setBusy(true)
        setLocalError('')

        try {
            const { dataUrl } = await prepareAvatar(file)

            const faceCheck = await checkForFace(dataUrl)
            if (faceCheck === 'no-face') {
                fail('No face detected in this photo. Please choose a clear photo of your face.')
                onChange('')
                return
            }

            onChange(dataUrl)

            // Accepted, but say so honestly: the photo was not actually
            // verified, and if it turns out to have no face in it, recognition
            // will not work later.
            if (faceCheck === 'unavailable') {
                setNotice('We could not check this photo just now. It has been accepted — make sure your face is clearly visible.')
            } else {
                setNotice('')
            }

            onError?.('')
        } catch (err) {
            fail(err instanceof ImageError ? err.message : 'That photo could not be used.')
            onChange('')
        } finally {
            setBusy(false)
        }
    }

    // ---- Camera capture -----------------------------------------------------

    const stopCamera = useCallback(() => {
        const stream = streamRef.current
        streamRef.current = null
        if (stream) {
            stream.getTracks().forEach(track => track.stop())
        }
        setCameraOpen(false)
        setCameraReady(false)
        setCameraError('')
    }, [])

    const openCamera = useCallback(async () => {
        setCameraOpen(true)
        setCameraReady(false)
        setCameraError('')
        // Clear the last attempt's verdict. Leaving "No face detected" on screen
        // while the camera reopens reads as though the new attempt has already
        // failed before a frame has even been taken.
        setLocalError('')
        setNotice('')
        onError?.('')

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 640 } },
                audio: false
            })

            streamRef.current = stream

            // Wait for the video ref to be available after render
            requestAnimationFrame(() => {
                const video = videoRef.current
                if (video && streamRef.current) {
                    video.srcObject = stream
                    video.onloadedmetadata = () => {
                        video.play()
                        setCameraReady(true)
                    }
                }
            })
        } catch (err) {
            console.error('Camera error:', err)
            if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
                setCameraError('Camera permission was denied. Please allow camera access in your browser settings.')
            } else if (err.name === 'NotFoundError') {
                setCameraError('No camera found on this device.')
            } else {
                setCameraError('Could not open the camera. Please try again.')
            }
        }
    }, [onError])

    const capturePhoto = useCallback(async () => {
        const video = videoRef.current
        if (!video || !cameraReady) return

        setBusy(true)
        setLocalError('')

        try {
            // Draw current video frame to canvas
            const canvas = canvasRef.current || document.createElement('canvas')
            canvasRef.current = canvas
            canvas.width = video.videoWidth
            canvas.height = video.videoHeight
            const ctx = canvas.getContext('2d')

            // Mirror the image horizontally (selfie cameras show a mirror)
            ctx.translate(canvas.width, 0)
            ctx.scale(-1, 1)
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
            ctx.setTransform(1, 0, 0, 1, 0, 0) // reset

            // Convert to blob, then process through prepareAvatar
            const blob = await new Promise(resolve =>
                canvas.toBlob(resolve, 'image/jpeg', 0.92)
            )

            const file = new File([blob], 'selfie.jpg', { type: 'image/jpeg' })
            const { dataUrl } = await prepareAvatar(file)

            const faceCheck = await checkForFace(dataUrl)
            if (faceCheck === 'no-face') {
                fail('No face detected. Make sure your face is clearly visible and try again.')
                onChange('')
                return
            }

            onChange(dataUrl)
            setNotice(faceCheck === 'unavailable'
                ? 'We could not check this photo just now. It has been accepted — make sure your face is clearly visible.'
                : '')
            onError?.('')
            stopCamera()
        } catch (err) {
            fail(err instanceof ImageError ? err.message : 'Could not capture the photo.')
            onChange('')
        } finally {
            setBusy(false)
        }
    }, [cameraReady, onChange, onError, stopCamera])

    // Clean up camera on unmount
    useEffect(() => () => {
        const stream = streamRef.current
        if (stream) stream.getTracks().forEach(track => track.stop())
    }, [])

    const clear = () => {
        onChange('')
        setLocalError('')
        setNotice('')
        onError?.('')
    }

    const hasCameraSupport = typeof navigator !== 'undefined' &&
        navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'

    return (
        <div className="field">
            <span className="label" id={`${inputId}-label`}>
                {label} {required && <span className="label__req">*</span>}
            </span>

            {/* ---- Camera viewfinder (shown when camera is open) ------------- */}
            {cameraOpen && (
                <div
                    style={{
                        position: 'relative',
                        width: '100%',
                        maxWidth: 320,
                        aspectRatio: '1',
                        borderRadius: 'var(--r-md)',
                        overflow: 'hidden',
                        background: 'var(--paper-invert)',
                        marginBottom: 'var(--s4)'
                    }}
                >
                    <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            transform: 'scaleX(-1)' // mirror for selfie
                        }}
                    />

                    {!cameraReady && !cameraError && (
                        <div style={{
                            position: 'absolute', inset: 0,
                            display: 'grid', placeItems: 'center',
                            color: 'var(--ink-onDark)'
                        }}>
                            <span className="spinner spinner--lg spinner--onDark" />
                        </div>
                    )}

                    {cameraError && (
                        <div style={{
                            position: 'absolute', inset: 0,
                            display: 'grid', placeItems: 'center',
                            color: 'var(--ink-onDark)', padding: 'var(--s4)',
                            textAlign: 'center'
                        }}>
                            <div>
                                <CameraOff size={32} aria-hidden="true" />
                                <p style={{ marginTop: 'var(--s3)', fontSize: 'var(--text-sm)' }}>{cameraError}</p>
                            </div>
                        </div>
                    )}

                    {/* Capture + Cancel buttons overlaid at bottom */}
                    <div style={{
                        position: 'absolute', bottom: 0, left: 0, right: 0,
                        display: 'flex', justifyContent: 'center', gap: 'var(--s3)',
                        padding: 'var(--s4)',
                        background: 'linear-gradient(transparent, rgba(0,0,0,.5))'
                    }}>
                        <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={stopCamera}
                            style={{ color: 'var(--ink)', background: 'rgba(255,255,255,.85)', borderColor: 'var(--rule)' }}
                        >
                            <X size={15} aria-hidden="true" /> Cancel
                        </button>
                        <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            onClick={capturePhoto}
                            disabled={!cameraReady || busy}
                        >
                            {busy
                                ? <><span className="spinner spinner--onDark" /> Saving</>
                                : <><Camera size={15} aria-hidden="true" /> Capture</>}
                        </button>
                    </div>
                </div>
            )}

            {/* ---- Photo preview + buttons ----------------------------------- */}
            <div className="row" style={{ gap: 'var(--s4)', alignItems: 'flex-start' }}>
                <div
                    aria-hidden="true"
                    style={{
                        width: 76, height: 76, flexShrink: 0,
                        borderRadius: 'var(--r-sm)',
                        background: 'var(--paper-sunken)',
                        border: `1px ${value ? 'solid' : 'dashed'} var(--rule-strong)`,
                        overflow: 'hidden',
                        display: 'grid',
                        placeItems: 'center'
                    }}
                >
                    {value
                        ? <img src={value} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        : <Camera size={22} className="muted" />}
                </div>

                <div className="stack" style={{ '--gap': 'var(--s2)', flex: 1 }}>
                    {/* Hidden file input for gallery */}
                    <input
                        ref={inputRef}
                        id={inputId}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handleFile}
                        disabled={disabled || busy}
                        className="sr-only"
                        aria-labelledby={`${inputId}-label`}
                        aria-describedby={localError ? errorId : undefined}
                        aria-invalid={localError ? 'true' : undefined}
                    />

                    <div className="row" style={{ gap: 'var(--s2)', flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => inputRef.current?.click()}
                            disabled={disabled || busy || cameraOpen}
                        >
                            {busy && !cameraOpen
                                ? <><span className="spinner" /> Preparing</>
                                : <><ImagePlus size={15} aria-hidden="true" /> {value ? 'Change' : 'Choose photo'}</>}
                        </button>

                        {hasCameraSupport && (
                            <button
                                type="button"
                                className="btn btn--ghost btn--sm"
                                onClick={openCamera}
                                disabled={disabled || busy || cameraOpen}
                            >
                                <Camera size={15} aria-hidden="true" /> Take selfie
                            </button>
                        )}

                        {value && !busy && (
                            <button
                                type="button"
                                className="btn btn--ghost btn--sm"
                                onClick={clear}
                                disabled={disabled || cameraOpen}
                                aria-label="Remove chosen photo"
                            >
                                <X size={15} aria-hidden="true" />
                            </button>
                        )}
                    </div>

                    {value && !busy && !localError && !notice && (
                        <p className="row muted" style={{ fontSize: 'var(--text-xs)', gap: 'var(--s2)' }}>
                            <Check size={13} aria-hidden="true" />
                            Photo ready
                        </p>
                    )}

                    {/* Accepted but unverified. A warning rather than an error:
                        nothing is wrong with the photo as far as we know, and
                        nothing the user does will change the answer. */}
                    {value && !busy && !localError && notice && (
                        <p className="notice notice--warn" style={{ fontSize: 'var(--text-xs)' }} role="status">
                            {notice}
                        </p>
                    )}

                    {!value && !localError && !cameraOpen && (
                        <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                            A clear photo of your face. Used to help recognise you.
                        </p>
                    )}

                    {localError && (
                        <p id={errorId} className="notice notice--error" style={{ fontSize: 'var(--text-xs)' }} role="alert">
                            {localError}
                        </p>
                    )}
                </div>
            </div>
        </div>
    )
}

export default PhotoPicker
