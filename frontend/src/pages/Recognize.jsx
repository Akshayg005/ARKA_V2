import { useState, useRef, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { api, recordActivity } from '../services/api'
import { useCamera } from '../hooks/useCamera'
import { Camera, RefreshCw, Volume2, ArrowLeft, CameraOff } from 'lucide-react'

function Recognize() {
    const [status, setStatus] = useState('idle')
    const [result, setResult] = useState(null)
    const [error, setError] = useState(null)
    const audioRef = useRef(null)

    const camera = useCamera({ facingMode: 'user', autoStart: true })

    const captureAndRecognize = async () => {
        if (!camera.isReady) return

        setStatus('capturing')
        setResult(null)
        setError(null)

        try {
            const blob = await camera.capture()
            if (!blob) {
                setError('The camera has not produced a picture yet. Give it a moment and try again.')
                setStatus('error')
                return
            }

            setStatus('recognizing')
            const response = await api.recognize.identify(blob)

            if (response.status === 'success') {
                setResult({
                    name: response.name,
                    relationship: response.relationship,
                    confidence: response.confidence,
                    confidenceTier: response.confidence_tier,
                    audioUrl: response.audio_url
                })
                setStatus('success')

                recordActivity(
                    'recognition',
                    response.relationship
                        ? `Recognised ${response.name} (${response.relationship})`
                        : `Recognised ${response.name}`,
                    {
                        matched: true,
                        person: response.name,
                        relationship: response.relationship || null,
                        confidence_tier: response.confidence_tier || null
                    }
                )

                // Speak the result aloud so the patient hears who it is
                speakResult(response.name, response.relationship, response.confidence_tier)

                if (response.audio_url && audioRef.current) {
                    // Delay audio playback slightly so speech finishes first
                    setTimeout(() => {
                        audioRef.current.src = response.audio_url
                        audioRef.current.play().catch(() => {
                            // Autoplay blocked — the Play memory button covers this
                        })
                    }, 2500)
                }
            } else if (response.status === 'no_face') {
                setStatus('no-face')
                setError(response.message || "I couldn't see a face clearly. Try again in better light.")
            } else if (response.status === 'no_people') {
                setStatus('no-people')
                setError(response.message || "Your caretaker hasn't added anyone yet.")
            } else {
                setStatus('not-found')
            }
        } catch (err) {
            console.error('Recognition error:', err)
            setError("Let's try that again. Make sure the face is looking towards the camera.")
            setStatus('error')
        }
    }

    const reset = () => {
        setStatus('idle')
        setResult(null)
        setError(null)
        // Stop any ongoing speech
        if ('speechSynthesis' in window) {
            window.speechSynthesis.cancel()
        }
        if (audioRef.current) {
            audioRef.current.pause()
            audioRef.current.src = ''
        }
    }

    /**
     * Speak the recognised person's name and relationship aloud.
     * Uses the Web Speech API (SpeechSynthesis), which is supported
     * in all modern browsers including mobile Safari.
     */
    const speakResult = useCallback((name, relationship, tier) => {
        if (!('speechSynthesis' in window)) return

        // Cancel any queued speech first
        window.speechSynthesis.cancel()

        const hedge = tier === 'high' ? 'This is' : 'This might be'
        const text = relationship
            ? `${hedge} ${name}, your ${relationship}.`
            : `${hedge} ${name}.`

        const utterance = new SpeechSynthesisUtterance(text)
        utterance.rate = 0.9
        utterance.pitch = 1.0
        utterance.lang = 'en-IN'

        window.speechSynthesis.speak(utterance)
    }, [])

    const busy = status === 'capturing' || status === 'recognizing'
    const isSure = result?.confidenceTier === 'high'
    const cameraBlocked = camera.status === 'denied' || camera.status === 'error'

    return (
        <main id="main" className="page">
            <div className="shell shell--narrow">

                <Link to="/patient" className="link link--arrow muted" style={{ fontSize: 'var(--text-sm)' }}>
                    <ArrowLeft size={15} aria-hidden="true" />
                    Home
                </Link>

                <h1 className="display display--m" style={{ marginTop: 'var(--s5)' }}>
                    Who is this?
                </h1>

                <div className="panel panel--flush" style={{ marginTop: 'var(--s8)' }}>
                    <div className="viewfinder">
                        <video ref={camera.videoRef} autoPlay playsInline muted className="mirror" />

                        {camera.isStarting && (
                            <div className="viewfinder__scrim">
                                <span className="spinner spinner--lg spinner--onDark" />
                                <p style={{ fontSize: 'var(--text-lg)' }}>Opening the camera</p>
                            </div>
                        )}

                        {cameraBlocked && (
                            <div className="viewfinder__scrim">
                                <CameraOff size={34} aria-hidden="true" />
                                <p style={{ fontSize: 'var(--text-md)', maxWidth: '34ch' }}>{camera.error}</p>
                            </div>
                        )}

                        {status === 'idle' && camera.isReady && (
                            <div className="reticle" aria-hidden="true"><span /></div>
                        )}

                        {busy && (
                            <div className="viewfinder__scrim">
                                <span className="spinner spinner--lg spinner--onDark" />
                                <p style={{ fontSize: 'var(--text-lg)' }}>
                                    {status === 'capturing' ? 'Looking' : 'Recognising'}
                                </p>
                            </div>
                        )}
                    </div>

                    <div className="panel__body" style={{ padding: 'var(--s6)' }}>

                        {status === 'idle' && !cameraBlocked && (
                            <button
                                onClick={captureAndRecognize}
                                disabled={!camera.isReady}
                                className="calm-btn"
                                style={{ background: 'var(--ink)', color: 'var(--paper)' }}
                                aria-label="Take a photo and recognise the face"
                            >
                                <Camera size={26} aria-hidden="true" />
                                {camera.isReady ? 'Recognise this face' : 'Starting camera'}
                            </button>
                        )}

                        {status === 'idle' && cameraBlocked && (
                            <button onClick={camera.start} className="calm-btn"
                                style={{ background: 'var(--ink)', color: 'var(--paper)' }}>
                                <RefreshCw size={24} aria-hidden="true" />
                                Try the camera again
                            </button>
                        )}

                        {status === 'success' && result && (
                            <div className="reveal" role="status">
                                <p className="eyebrow" style={{ color: isSure ? 'var(--sage)' : 'var(--honey)' }}>
                                    {isSure ? 'This is' : 'This might be'}
                                </p>

                                <h2 className="display display--l" style={{ marginTop: 'var(--s3)', lineHeight: 1.05 }}>
                                    {result.name}
                                </h2>

                                {result.relationship && (
                                    <p style={{ marginTop: 'var(--s2)', fontSize: 'var(--text-lg)', color: 'var(--ink-secondary)' }}>
                                        {result.relationship}
                                    </p>
                                )}

                                <p className="row" style={{ marginTop: 'var(--s5)' }}>
                                    <span className={`tag ${isSure ? 'tag--ok' : 'tag--warn'}`}>
                                        {result.confidence}% match
                                    </span>
                                </p>

                                <div className="row row--wrap" style={{ marginTop: 'var(--s6)', gap: 'var(--s3)' }}>
                                    {result.audioUrl && (
                                        <button
                                            onClick={() => audioRef.current?.play()}
                                            className="btn btn--clay btn--lg"
                                            aria-label={`Play the voice memory for ${result.name}`}
                                        >
                                            <Volume2 size={18} aria-hidden="true" />
                                            Play memory
                                        </button>
                                    )}
                                    <button onClick={reset} className="btn btn--ghost btn--lg">
                                        <RefreshCw size={17} aria-hidden="true" />
                                        Try another
                                    </button>
                                </div>
                            </div>
                        )}

                        {status === 'not-found' && (
                            <div className="reveal" role="status">
                                <p className="eyebrow">No match</p>
                                <h2 className="display display--s" style={{ marginTop: 'var(--s3)' }}>
                                    I don&rsquo;t know this person yet.
                                </h2>
                                <p className="prose" style={{ marginTop: 'var(--s3)', fontSize: 'var(--text-md)' }}>
                                    Your caretaker can add them, and then I&rsquo;ll remember.
                                </p>
                                <button onClick={reset} className="btn btn--primary btn--lg" style={{ marginTop: 'var(--s6)' }}>
                                    <RefreshCw size={17} aria-hidden="true" />
                                    Try again
                                </button>
                            </div>
                        )}

                        {(status === 'no-face' || status === 'no-people' || status === 'error') && (
                            <div className="reveal" role="alert">
                                <div className={status === 'error' ? 'notice notice--error' : 'notice notice--warn'}>
                                    {error}
                                </div>
                                <button onClick={reset} className="btn btn--primary btn--lg" style={{ marginTop: 'var(--s5)' }}>
                                    <RefreshCw size={17} aria-hidden="true" />
                                    Try again
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                <p className="muted" style={{ marginTop: 'var(--s6)', fontSize: 'var(--text-md)' }}>
                    Hold still, and make sure the person&rsquo;s face is well lit.
                </p>

                <audio ref={audioRef} hidden />
            </div>
        </main>
    )
}

export default Recognize
