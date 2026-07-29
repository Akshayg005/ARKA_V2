import { useState, useEffect, useRef, useCallback } from 'react'
import {
    getSpeechRecognitionCtor,
    isSpeechSynthesisSupported,
    pickFriendlyVoice,
    whenVoicesReady,
    SPEECH_STYLE
} from '../services/voicePrefs'
import { containsWakeWord } from '../services/intents'

/**
 * Saathi's ears and voice.
 *
 * Same two stages as a desktop wake-word loop — idle until called, then listen
 * properly for a command — but the browser imposes constraints a Python script
 * does not:
 *
 *  - SpeechRecognition stops itself after a few seconds of silence, so
 *    "always listening" is really "restart it every time it gives up".
 *  - Only one recogniser may hold the microphone, so the wake listener has to
 *    stand down before the command listener starts, and be restarted after.
 *  - A restart storm is a genuine risk: if start() throws repeatedly the loop
 *    would spin the CPU, so restarts are spaced and give up after a while.
 *
 * States: idle -> waking (heard the name) -> listening (taking the command)
 *         -> working (dispatching) -> idle
 */
export function useSaathi({ wakeWordEnabled, speakResponses, onCommand, enabled = true }) {
    const [status, setStatus] = useState('idle')
    const [transcript, setTranscript] = useState('')
    const [error, setError] = useState('')
    const [permission, setPermission] = useState('unknown') // unknown | granted | denied

    const wakeRef = useRef(null)
    const commandRef = useRef(null)
    const restartTimer = useRef(null)
    const consecutiveFailures = useRef(0)
    const wantWakeRef = useRef(false)
    const statusRef = useRef('idle')
    const onCommandRef = useRef(onCommand)

    useEffect(() => { onCommandRef.current = onCommand }, [onCommand])
    useEffect(() => { statusRef.current = status }, [status])

    // ---- Speech out --------------------------------------------------------

    // The chosen voice, resolved once the browser has loaded its list. Held in
    // a ref rather than state because changing it must not re-render anything —
    // it only matters at the moment of speaking.
    const voiceRef = useRef(null)

    useEffect(() => {
        const choose = () => { voiceRef.current = pickFriendlyVoice('en-IN') }
        choose()
        return whenVoicesReady(choose)
    }, [])

    const speak = useCallback((text) => {
        if (!text || !speakResponses || !isSpeechSynthesisSupported()) return

        window.speechSynthesis.cancel()
        const utterance = new SpeechSynthesisUtterance(text)

        // A warm voice rather than the flat system default. See voicePrefs for
        // why this is not cosmetic.
        if (voiceRef.current) {
            utterance.voice = voiceRef.current
            utterance.lang = voiceRef.current.lang
        }

        utterance.rate = SPEECH_STYLE.rate
        utterance.pitch = SPEECH_STYLE.pitch
        utterance.volume = SPEECH_STYLE.volume

        window.speechSynthesis.speak(utterance)
    }, [speakResponses])

    const stopSpeaking = useCallback(() => {
        if (isSpeechSynthesisSupported()) window.speechSynthesis.cancel()
    }, [])

    // ---- Shared recogniser construction ------------------------------------

    const build = useCallback((handlers) => {
        const Ctor = getSpeechRecognitionCtor()
        if (!Ctor) return null

        const recognition = new Ctor()
        recognition.lang = 'en-IN'
        recognition.interimResults = false
        recognition.maxAlternatives = 3
        recognition.continuous = false
        Object.assign(recognition, handlers)
        return recognition
    }, [])

    const stopWakeListener = useCallback(() => {
        clearTimeout(restartTimer.current)
        const recognition = wakeRef.current
        wakeRef.current = null
        if (recognition) {
            recognition.onend = null
            recognition.onerror = null
            recognition.onresult = null
            try { recognition.stop() } catch { /* already stopped */ }
        }
    }, [])

    // ---- Stage 2: take the command -----------------------------------------

    const listenForCommand = useCallback(() => {
        stopWakeListener()
        stopSpeaking()

        const recognition = build({
            onresult: (event) => {
                // Consider every alternative: the wake word and the command
                // often arrive in one breath and the top guess is not always
                // the most useful one.
                const heard = Array.from(event.results[0] || [])
                    .map(alt => alt.transcript)
                    .filter(Boolean)

                const best = heard[0] || ''
                setTranscript(best)
                setStatus('working')
                onCommandRef.current?.(best, heard)
            },
            onerror: (event) => {
                if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
                    setPermission('denied')
                    setError('I need permission to use the microphone.')
                } else if (event.error === 'no-speech') {
                    setError('')
                    onCommandRef.current?.('', [])
                } else if (event.error === 'network') {
                    setError('I could not reach the speech service.')
                }
                setStatus('idle')
            },
            onend: () => {
                commandRef.current = null
                // Only fall back to idle if nothing moved us on to 'working'.
                setStatus(current => (current === 'listening' ? 'idle' : current))
            }
        })

        if (!recognition) return

        commandRef.current = recognition
        setTranscript('')
        setError('')
        setStatus('listening')

        try {
            recognition.start()
            setPermission('granted')
        } catch {
            setStatus('idle')
        }
    }, [build, stopWakeListener, stopSpeaking])

    // ---- Stage 1: wait for the name ----------------------------------------

    const startWakeListener = useCallback(() => {
        if (!wantWakeRef.current || wakeRef.current) return
        if (statusRef.current === 'listening' || statusRef.current === 'working') return

        const recognition = build({
            onresult: (event) => {
                const heard = Array.from(event.results[0] || [])
                    .map(alt => alt.transcript)
                    .join(' ')

                if (containsWakeWord(heard)) {
                    consecutiveFailures.current = 0
                    setStatus('waking')
                    speak('Yes?')
                    // Let the acknowledgement finish before opening the mic
                    // again, or Saathi hears itself.
                    setTimeout(listenForCommand, 700)
                }
            },
            onerror: (event) => {
                if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
                    setPermission('denied')
                    wantWakeRef.current = false
                    setError('I need permission to use the microphone.')
                }
            },
            onend: () => {
                wakeRef.current = null
                if (!wantWakeRef.current) return

                // The recogniser ends on its own every few seconds. Restart it,
                // but back off if it is failing so a broken microphone cannot
                // spin this into a hot loop.
                consecutiveFailures.current += 1
                const delay = Math.min(400 * consecutiveFailures.current, 5000)

                if (consecutiveFailures.current > 12) {
                    wantWakeRef.current = false
                    return
                }
                restartTimer.current = setTimeout(startWakeListener, delay)
            }
        })

        if (!recognition) return

        wakeRef.current = recognition
        try {
            recognition.start()
        } catch {
            // Already running, or the mic is busy — the onend handler retries.
            wakeRef.current = null
        }
    }, [build, speak, listenForCommand])

    // ---- Public controls ---------------------------------------------------

    /** Hold-to-talk. Skips the wake word entirely. */
    const beginPushToTalk = useCallback(() => {
        consecutiveFailures.current = 0
        listenForCommand()
    }, [listenForCommand])

    const endPushToTalk = useCallback(() => {
        const recognition = commandRef.current
        if (recognition) {
            // stop() still delivers whatever was captured, unlike abort().
            try { recognition.stop() } catch { /* already stopped */ }
        }
    }, [])

    const cancel = useCallback(() => {
        stopSpeaking()
        const recognition = commandRef.current
        commandRef.current = null
        if (recognition) {
            recognition.onresult = null
            try { recognition.abort() } catch { /* already stopped */ }
        }
        setStatus('idle')
    }, [stopSpeaking])

    /** Called by the dispatcher once it has finished acting on a command. */
    const finish = useCallback(() => {
        setStatus('idle')
    }, [])

    // ---- Wake listener lifecycle -------------------------------------------

    useEffect(() => {
        const shouldWake = Boolean(enabled && wakeWordEnabled && permission !== 'denied')
        wantWakeRef.current = shouldWake

        if (shouldWake) {
            consecutiveFailures.current = 0
            startWakeListener()
        } else {
            stopWakeListener()
        }

        return () => {
            wantWakeRef.current = false
            stopWakeListener()
        }
    }, [enabled, wakeWordEnabled, permission, startWakeListener, stopWakeListener])

    // Resume listening once idle again, so one command does not end the session.
    useEffect(() => {
        if (status === 'idle' && wantWakeRef.current && !wakeRef.current) {
            restartTimer.current = setTimeout(startWakeListener, 500)
        }
        return () => clearTimeout(restartTimer.current)
    }, [status, startWakeListener])

    // Tear everything down on unmount — a live microphone must not outlive the
    // screen that opened it.
    useEffect(() => () => {
        wantWakeRef.current = false
        clearTimeout(restartTimer.current)
        stopSpeaking()
        for (const ref of [wakeRef, commandRef]) {
            const recognition = ref.current
            ref.current = null
            if (recognition) {
                recognition.onend = null
                recognition.onerror = null
                recognition.onresult = null
                try { recognition.abort() } catch { /* already stopped */ }
            }
        }
    }, [stopSpeaking])

    return {
        status,
        transcript,
        error,
        permission,
        speak,
        stopSpeaking,
        beginPushToTalk,
        endPushToTalk,
        cancel,
        finish
    }
}
