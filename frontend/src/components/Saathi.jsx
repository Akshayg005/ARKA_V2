import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, recordActivity } from '../services/api'
import { useCamera } from '../hooks/useCamera'
import { useSaathi } from '../hooks/useSaathi'
import { matchIntent, describeIntents } from '../services/intents'
import { readVoicePrefs, isSpeechRecognitionSupported } from '../services/voicePrefs'
import { Mic, X, CameraOff } from 'lucide-react'

/**
 * Saathi — "partner" — the patient's voice helper.
 *
 * Speech is one way in, never the only one. Every intent below is also a plain
 * button, because on a bad day speaking is the hard thing, and a screen that
 * can only be operated by voice is a screen that sometimes cannot be operated
 * at all. The buttons are the same code path the voice takes.
 */

const PROMPTS = {
    idle: 'Hold the button and speak, or say “Hey Saathi”',
    waking: 'Yes?',
    listening: 'Listening…',
    working: 'One moment…'
}

function Saathi() {
    const navigate = useNavigate()
    const camera = useCamera({ facingMode: 'environment' })

    const [intents, setIntents] = useState([])
    const [prefs, setPrefs] = useState(readVoicePrefs)

    // Re-read voice prefs when they change (e.g. toggled in Settings).
    useEffect(() => {
        const onStorage = (e) => {
            if (e.key === 'arka.voice.prefs' || e.key === null) {
                setPrefs(readVoicePrefs())
            }
        }
        window.addEventListener('storage', onStorage)
        return () => window.removeEventListener('storage', onStorage)
    }, [])
    const [message, setMessage] = useState('')
    const [busy, setBusy] = useState(false)
    const [cameraOpen, setCameraOpen] = useState(false)

    const cameraRef = useRef(camera)
    useEffect(() => { cameraRef.current = camera })

    useEffect(() => {
        let cancelled = false
        api.voice.intents()
            .then(({ intents: loaded }) => { if (!cancelled) setIntents(loaded || []) })
            .catch(() => { /* buttons still work without the dictionary */ })
        return () => { cancelled = true }
    }, [])

    // ---- Shared camera step -------------------------------------------------

    /**
     * Open the camera, wait for a usable frame, hand back a blob.
     *
     * The wait matters: `start()` resolves before the first frame exists, and
     * capturing immediately yields a black rectangle.
     */
    const captureFrame = useCallback(async () => {
        setCameraOpen(true)
        await cameraRef.current.start()

        for (let attempt = 0; attempt < 24; attempt++) {
            if (cameraRef.current.isReady) break
            if (cameraRef.current.status === 'denied' || cameraRef.current.status === 'error') {
                throw new Error('CAMERA_BLOCKED')
            }
            await new Promise(resolve => setTimeout(resolve, 125))
        }

        if (!cameraRef.current.isReady) throw new Error('CAMERA_SLOW')

        const blob = await cameraRef.current.capture()
        if (!blob) throw new Error('CAPTURE_FAILED')
        return blob
    }, [])

    const closeCamera = useCallback(() => {
        cameraRef.current.stop()
        setCameraOpen(false)
    }, [])

    // ---- Intent handlers ----------------------------------------------------

    const runFaceRecognition = useCallback(async (say) => {
        const blob = await captureFrame()
        const result = await api.recognize.identify(blob)
        closeCamera()

        const name = result?.name
        const relation = result?.relationship

        if (result?.status !== 'success' || !name) {
            recordActivity('recognition', 'Looked at someone SmritiSetu did not recognise', {
                matched: false,
                note: 'No match in their album'
            })
            // A patient with no one enrolled yet needs to be told *why*, not
            // just that it failed.
            return say(
                result?.message ||
                'I do not know who this is yet. Ask whoever looks after you to add them.'
            )
        }

        recordActivity(
            'recognition',
            relation ? `Recognised ${name} (${relation})` : `Recognised ${name}`,
            {
                matched: true,
                person: name,
                relationship: relation || null,
                confidence_tier: result.confidence_tier || null,
                // Worth surfacing to a caretaker: a hesitant match on a close
                // relative is a different signal from a confident one.
                note: result.confidence_tier === 'high' ? undefined : 'SmritiSetu was not certain'
            }
        )

        // Two people in frame means the answer describes one of them, and which
        // one was the detector's choice rather than the patient's.
        const crowd = result.ambiguous ? 'There is more than one person here. ' : ''
        // Below "high" confidence the honest word is "might".
        const hedge = result.confidence_tier === 'high' ? 'This is' : 'This might be'

        return say(
            relation
                ? `${crowd}${hedge} ${name}, your ${relation}.`
                : `${crowd}${hedge} ${name}.`
        )
    }, [captureFrame, closeCamera])

    const runObjectLocation = useCallback(async (say, target) => {
        const blob = await captureFrame()
        const data = await api.ml.detectObjects(blob)
        closeCamera()

        const objects = data?.objects || []
        if (objects.length === 0) {
            recordActivity(
                'object_scan',
                target ? `Looked for their ${target}, found nothing` : 'Looked at something SmritiSetu could not identify',
                { found: false, target: target || null }
            )
            return say('I could not make anything out. Try holding the camera steadier.')
        }

        const describe = (o) => o.description || o.custom_description || o.label

        if (target) {
            const wanted = target.toLowerCase()
            const hit = objects.find(o =>
                (o.label || '').toLowerCase().includes(wanted) ||
                wanted.includes((o.label || '').toLowerCase())
            )
            if (hit) {
                recordActivity('object_scan', `Found their ${hit.label}`, {
                    found: true, target, matched: hit.label
                })
                return say(`I can see your ${hit.label}. ${describe(hit)}`)
            }
            // A patient repeatedly hunting for the same thing is exactly the
            // kind of pattern a caretaker wants to notice.
            recordActivity('object_scan', `Looked for their ${target} but could not find it`, {
                found: false,
                target,
                saw: objects.map(o => o.label),
                note: 'Worth checking whether this item has been mislaid'
            })
            return say(`I cannot see your ${target} here. I can see ${objects.map(o => o.label).join(', ')}.`)
        }

        recordActivity('object_scan', `Looked at: ${objects.map(o => o.label).join(', ')}`, {
            found: true, saw: objects.map(o => o.label)
        })
        return say(`I can see: ${objects.map(describe).join('. ')}`)
    }, [captureFrame, closeCamera])

    // ---- Dispatcher ---------------------------------------------------------

    const dispatch = useCallback(async (targetFeature, slotValue, speak, finish) => {
        const say = (text) => {
            setMessage(text)
            speak(text)
            return text
        }

        setBusy(true)
        try {
            if (targetFeature === 'face_recognition') {
                await runFaceRecognition(say)
            } else if (targetFeature === 'object_location') {
                await runObjectLocation(say, slotValue)
            } else if (targetFeature === 'patient_call') {
                say('Opening contacts.')
                navigate('/patient/call')
            } else if (targetFeature === 'patient_medicines') {
                say('Opening medicines.')
                navigate('/patient/medicines')
            } else if (targetFeature === 'home') {
                say('Going home.')
                navigate('/patient')
            } else if (targetFeature === 'dashboard') {
                say('Opening dashboard.')
                navigate('/dashboard')
            } else if (targetFeature === 'help') {
                say(describeIntents(intents))
            } else {
                say('I cannot do that yet.')
            }
        } catch (err) {
            closeCamera()

            if (err.message === 'CAMERA_BLOCKED') {
                say('I need permission to use the camera. You can allow it in your browser settings.')
            } else if (err.message === 'CAMERA_SLOW' || err.message === 'CAPTURE_FAILED') {
                say('The camera did not start. Please try again.')
            } else if (err.status === 0 || err.code === 'NETWORK_ERROR') {
                say('I could not reach the internet. Please try again in a moment.')
            } else {
                say('Something went wrong. Please try again.')
            }
        } finally {
            setBusy(false)
            finish()
        }
    }, [runFaceRecognition, runObjectLocation, intents, closeCamera])

    const handleCommand = useCallback((utterance) => {
        if (!utterance) {
            const text = 'I did not catch that. Please try again.'
            setMessage(text)
            saathiRef.current?.speak(text)
            saathiRef.current?.finish()
            return
        }

        const match = matchIntent(utterance, intents)

        // Journalled whether or not it was understood. The questions Saathi
        // *fails* to answer are the more useful half for a caretaker: a patient
        // asking the same unrecognised thing five times is telling you
        // something, and it is invisible if only successes are recorded.
        recordActivity(
            'voice_command',
            `Asked: “${utterance}”`,
            {
                transcript: utterance,
                understood: Boolean(match),
                intent: match?.intent?.intent_key || null,
                note: match ? undefined : 'Saathi did not understand this'
            }
        )

        if (!match) {
            const text = `I did not understand “${utterance}”. ${describeIntents(intents)}`
            setMessage(text)
            saathiRef.current?.speak(text)
            saathiRef.current?.finish()
            return
        }

        if (match.intent.speak_on_start) {
            saathiRef.current?.speak(match.intent.speak_on_start)
        }

        dispatch(
            match.targetFeature,
            match.slotValue,
            saathiRef.current.speak,
            saathiRef.current.finish
        )
    }, [intents, dispatch])

    const saathi = useSaathi({
        wakeWordEnabled: prefs.wakeWordEnabled,
        speakResponses: prefs.speakResponses,
        onCommand: handleCommand
    })

    const saathiRef = useRef(saathi)
    useEffect(() => { saathiRef.current = saathi })

    // Tapping a feature runs exactly the same handler the voice would.
    const runDirect = (targetFeature) =>
        dispatch(targetFeature, null, saathi.speak, saathi.finish)

    const listening = saathi.status === 'listening' || saathi.status === 'waking'
    const supported = isSpeechRecognitionSupported()

    return (
        <section className="shell shell--narrow" style={{ paddingBottom: 'var(--s16)' }}>
            {/* ---- The camera, only while something is using it -------------- */}
            {cameraOpen && (
                <div className="panel panel--flush" style={{ marginBottom: 'var(--s6)' }}>
                    <div className="viewfinder">
                        <video ref={camera.videoRef} autoPlay playsInline muted />
                        {camera.isStarting && (
                            <div className="viewfinder__scrim">
                                <span className="spinner spinner--lg spinner--onDark" />
                                <p style={{ fontSize: 'var(--text-lg)' }}>Opening the camera</p>
                            </div>
                        )}
                        {(camera.status === 'denied' || camera.status === 'error') && (
                            <div className="viewfinder__scrim">
                                <CameraOff size={34} aria-hidden="true" />
                                <p style={{ maxWidth: '34ch' }}>{camera.error}</p>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* ---- The microphone -------------------------------------------- */}
            <div style={{ display: 'grid', placeItems: 'center', gap: 'var(--s5)' }}>
                <button
                    type="button"
                    className={`saathi-mic${listening ? ' is-listening' : ''}`}
                    // Press and hold on either input type. Pointer events cover
                    // mouse, touch and stylus without doubling up handlers.
                    onPointerDown={(e) => { e.preventDefault(); saathi.beginPushToTalk() }}
                    onPointerUp={saathi.endPushToTalk}
                    onPointerLeave={() => { if (listening) saathi.endPushToTalk() }}
                    disabled={busy || !supported}
                    aria-label="Hold to speak to Saathi"
                >
                    <Mic size={44} aria-hidden="true" />
                </button>

                <p aria-live="polite" style={{ fontSize: 'var(--text-lg)', textAlign: 'center' }}>
                    {busy ? PROMPTS.working : (PROMPTS[saathi.status] || PROMPTS.idle)}
                </p>

                {saathi.transcript && (
                    <p className="muted" style={{ fontSize: 'var(--text-sm)', textAlign: 'center' }}>
                        You said: “{saathi.transcript}”
                    </p>
                )}

                {!supported && (
                    <p className="notice notice--warn" style={{ maxWidth: '44ch' }}>
                        This browser cannot listen. Use the buttons below — they do the same thing.
                    </p>
                )}

                {saathi.error && (
                    <p className="notice notice--error" role="alert" style={{ maxWidth: '44ch' }}>
                        {saathi.error}
                    </p>
                )}

                {message && (
                    <div className="panel panel--pad" style={{ width: '100%', marginTop: 'var(--s3)' }}>
                        <p style={{ fontSize: 'var(--text-lg)' }} aria-live="polite">{message}</p>
                        <div className="row" style={{ gap: 'var(--s3)', marginTop: 'var(--s4)' }}>
                            <button type="button" className="btn btn--ghost btn--sm"
                                    onClick={() => saathi.speak(message)}>
                                Say it again
                            </button>
                            <button type="button" className="btn btn--ghost btn--sm"
                                    onClick={() => { setMessage(''); saathi.stopSpeaking() }}>
                                <X size={14} aria-hidden="true" /> Clear
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </section>
    )
}

export default Saathi
