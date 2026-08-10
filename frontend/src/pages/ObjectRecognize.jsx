import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, recordActivity } from '../services/api'
import { pickFriendlyVoice, SPEECH_STYLE } from '../services/voicePrefs'
import { useCamera } from '../hooks/useCamera'
import { Camera, Scan, Volume2, X, ArrowLeft, CameraOff } from 'lucide-react'


// The backend returns the resolved copy on `description` (custom if the
// caretaker wrote one, otherwise a sensible default).
const describe = (obj) => obj.description || obj.custom_description || obj.label

function ObjectRecognize() {
    const [detecting, setDetecting] = useState(false)
    const [results, setResults] = useState([])
    const [error, setError] = useState('')
    const [capturedImage, setCapturedImage] = useState(null)

    // Rear camera: the patient is pointing it at a thing, not at themselves.
    const camera = useCamera({ facingMode: 'environment' })

    const captureAndDetect = async () => {
        const blob = await camera.capture()
        if (!blob) {
            setError('The camera has not produced a picture yet. Give it a moment and try again.')
            return
        }

        setCapturedImage(camera.snapshot())
        setDetecting(true)
        setError('')
        camera.stop()

        try {
            const data = await api.ml.detectObjects(blob)

            if (data.success && data.objects?.length) {
                setResults(data.objects)
                recordActivity(
                    'object_scan',
                    `Looked at: ${data.objects.map(o => o.label).join(', ')}`,
                    { found: true, saw: data.objects.map(o => o.label) }
                )
                speak(`I can see: ${data.objects.map(describe).join('. ')}`)
            } else if (data.success) {
                setResults([])
                recordActivity('object_scan', 'Looked at something SmritiSetu could not identify', {
                    found: false
                })
                setError('I could not make out anything clearly. Try moving closer.')
            } else {
                setError(data.error || 'Nothing was detected.')
            }
        } catch (err) {
            console.error('Detection error:', err)
            setError('Something went wrong. Please try again.')
        } finally {
            setDetecting(false)
        }
    }

    // Same voice and delivery as Saathi. Two different voices reading to the
    // same person on the same device would be disorienting on its own.
    const speak = (text) => {
        if (!('speechSynthesis' in window)) return
        speechSynthesis.cancel()

        const utterance = new SpeechSynthesisUtterance(text)
        const voice = pickFriendlyVoice('en-IN')
        if (voice) {
            utterance.voice = voice
            utterance.lang = voice.lang
        }
        utterance.rate = SPEECH_STYLE.rate
        utterance.pitch = SPEECH_STYLE.pitch
        utterance.volume = SPEECH_STYLE.volume

        speechSynthesis.speak(utterance)
    }

    const lookAgain = () => {
        setResults([])
        setCapturedImage(null)
        setError('')
        camera.start()
    }

    const cameraBlocked = camera.status === 'denied' || camera.status === 'error'
    const showingPhoto = Boolean(capturedImage)

    return (
        <main id="main" className="page">
            <div className="shell shell--narrow">

                <Link to="/patient" className="link link--arrow muted" style={{ fontSize: 'var(--text-sm)' }}>
                    <ArrowLeft size={15} aria-hidden="true" />
                    Home
                </Link>

                <h1 className="display display--m" style={{ marginTop: 'var(--s5)' }}>
                    What is this?
                </h1>

                <div className="panel panel--flush" style={{ marginTop: 'var(--s8)' }}>
                    <div className="viewfinder">
                        {/* The <video> stays mounted whenever it is not showing a
                            captured photo. Rendering it conditionally on "camera
                            is ready" is what made the stream arrive before the
                            element existed, leaving a black rectangle. */}
                        {!showingPhoto && (
                            <video ref={camera.videoRef} autoPlay playsInline muted />
                        )}

                        {showingPhoto && <img src={capturedImage} alt="What the camera saw" />}

                        {!showingPhoto && camera.status === 'idle' && (
                            <div className="viewfinder__empty">
                                <Scan size={44} aria-hidden="true" />
                                <p>The camera is off</p>
                            </div>
                        )}

                        {camera.isStarting && (
                            <div className="viewfinder__scrim">
                                <span className="spinner spinner--lg spinner--onDark" />
                                <p style={{ fontSize: 'var(--text-lg)' }}>Opening the camera</p>
                            </div>
                        )}

                        {cameraBlocked && !showingPhoto && (
                            <div className="viewfinder__scrim">
                                <CameraOff size={34} aria-hidden="true" />
                                <p style={{ fontSize: 'var(--text-md)', maxWidth: '34ch' }}>{camera.error}</p>
                            </div>
                        )}

                        {detecting && (
                            <div className="viewfinder__scrim">
                                <span className="spinner spinner--lg spinner--onDark" />
                                <p style={{ fontSize: 'var(--text-lg)' }}>Looking</p>
                            </div>
                        )}
                    </div>

                    <div className="panel__body" style={{ padding: 'var(--s6)' }}>
                        {error && (
                            <div className="notice notice--warn" style={{ marginBottom: 'var(--s5)' }} role="alert">
                                {error}
                            </div>
                        )}

                        {!showingPhoto && !camera.isReady && !camera.isStarting && (
                            <button
                                onClick={camera.start}
                                className="calm-btn"
                                style={{ background: 'var(--ink)', color: 'var(--paper)' }}
                            >
                                <Camera size={26} aria-hidden="true" />
                                {cameraBlocked ? 'Try the camera again' : 'Turn on the camera'}
                            </button>
                        )}

                        {!showingPhoto && camera.isReady && (
                            <div className="row" style={{ gap: 'var(--s3)' }}>
                                <button
                                    onClick={captureAndDetect}
                                    disabled={detecting}
                                    className="calm-btn"
                                    style={{ background: 'var(--ink)', color: 'var(--paper)', flex: 1 }}
                                >
                                    <Scan size={26} aria-hidden="true" />
                                    Identify
                                </button>
                                <button
                                    onClick={camera.stop}
                                    className="btn btn--ghost"
                                    style={{ minHeight: '88px', width: '64px' }}
                                    aria-label="Turn off the camera"
                                >
                                    <X size={22} aria-hidden="true" />
                                </button>
                            </div>
                        )}

                        {showingPhoto && !detecting && (
                            <button
                                onClick={lookAgain}
                                className="calm-btn"
                                style={{ background: 'var(--ink)', color: 'var(--paper)' }}
                            >
                                <Camera size={26} aria-hidden="true" />
                                Look at something else
                            </button>
                        )}
                    </div>
                </div>

                {results.length > 0 && (
                    <section className="reveal" style={{ marginTop: 'var(--s10)' }}>
                        <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                            {results.length === 1 ? '1 thing found' : `${results.length} things found`}
                        </p>

                        <ul className="stagger" style={{ listStyle: 'none' }}>
                            {results.map((obj, index) => (
                                <li
                                    key={`${obj.label}-${index}`}
                                    className="row row--between row--top"
                                    style={{
                                        '--i': index,
                                        gap: 'var(--s4)',
                                        padding: 'var(--s5) 0',
                                        borderBottom: '1px solid var(--rule-faint)'
                                    }}
                                >
                                    <div>
                                        <p style={{ fontSize: 'var(--text-lg)', textTransform: 'capitalize' }}>
                                            {obj.label}
                                        </p>
                                        <p className="prose" style={{ marginTop: 'var(--s1)', fontSize: 'var(--text-md)' }}>
                                            {describe(obj)}
                                        </p>
                                    </div>

                                    <div className="row" style={{ gap: 'var(--s3)', flexShrink: 0 }}>
                                        <span className="mono muted">{Math.round(obj.confidence * 100)}%</span>
                                        <button
                                            onClick={() => speak(describe(obj))}
                                            className="btn btn--ghost btn--icon"
                                            aria-label={`Read out loud: ${obj.label}`}
                                        >
                                            <Volume2 size={16} aria-hidden="true" />
                                        </button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                <p className="muted" style={{ marginTop: 'var(--s8)', fontSize: 'var(--text-md)' }}>
                    Hold the camera steady and point it straight at the object.
                </p>

            </div>
        </main>
    )
}

export default ObjectRecognize
