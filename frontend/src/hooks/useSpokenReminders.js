import { useState, useEffect, useRef, useCallback } from 'react'
import { api } from '../services/api'
import {
    isSpeechSynthesisSupported,
    pickFriendlyVoice,
    whenVoicesReady,
    readVoicePrefs,
    SPEECH_STYLE
} from '../services/voicePrefs'

/** How often to ask whether anything is due. */
const POLL_MS = 30_000

/**
 * Reminders, spoken aloud when their time comes.
 *
 * The thing a caretaker schedules is a sentence to be *said*, not a
 * notification to be read. Nobody here is going to notice a badge, unlock a
 * phone and interpret a banner — so this polls for what is due and speaks it,
 * and the visible card exists as the fallback rather than the other way round.
 *
 * Three things this has to get right:
 *
 *  - **Say it once.** A reminder repeated every thirty seconds is not a
 *    reminder, it is harassment. The server is told the moment speech actually
 *    begins, and stops returning it.
 *
 *  - **Do not lie about having said it.** Browsers refuse speech synthesis
 *    until the page has had a user gesture, so the very first reminder of a
 *    session may be silent. Marking it spoken anyway would tell the caretaker
 *    it reached someone when nothing came out of the speaker. So the report is
 *    sent from the utterance's own `onstart`, and a reminder that could not be
 *    spoken stays on screen, stays unannounced, and can be played by hand.
 *
 *  - **Never lose it.** Once a reminder is on screen it stays there until the
 *    patient says they have heard it, regardless of what the poll returns next.
 */
export function useSpokenReminders({ enabled = true } = {}) {
    const [active, setActive] = useState([])
    const [speechBlocked, setSpeechBlocked] = useState(false)

    const voiceRef = useRef(null)
    const announcedRef = useRef(new Set())
    const speakingRef = useRef(false)
    // Every reminder this session has already picked up. Kept outside React
    // state because it decides whether to *speak*, and a set that StrictMode
    // replays would say everything twice.
    const seenRef = useRef(new Set())

    // The chosen voice, resolved once the browser has loaded its list. A ref
    // rather than state: it only matters at the moment of speaking, and
    // re-rendering the whole app when it arrives would be pointless.
    useEffect(() => {
        if (!enabled) return
        const choose = () => { voiceRef.current = pickFriendlyVoice('en-IN') }
        choose()
        return whenVoicesReady(choose)
    }, [enabled])

    const markAnnounced = useCallback((id) => {
        if (announcedRef.current.has(id)) return
        announcedRef.current.add(id)

        api.reminders.markAnnounced(id).catch(err => {
            // Let the next poll try again: a reminder we cannot report is
            // better said twice than recorded as delivered when it was not.
            announcedRef.current.delete(id)
            console.debug('Reminder announcement not recorded:', err?.message)
        })
    }, [])

    /**
     * Say one reminder out loud.
     *
     * Resolves false when nothing came out — either because synthesis is
     * unavailable, because the patient has turned speech off, or because the
     * browser rejected it for want of a user gesture.
     */
    const speak = useCallback((reminder) => {
        if (!isSpeechSynthesisSupported()) return false
        if (!readVoicePrefs().speakResponses) return false

        const sentence = [reminder.title, reminder.notes].filter(Boolean).join('. ')
        const utterance = new SpeechSynthesisUtterance(`A reminder for you. ${sentence}`)

        if (voiceRef.current) {
            utterance.voice = voiceRef.current
            utterance.lang = voiceRef.current.lang
        }
        utterance.rate = SPEECH_STYLE.rate
        utterance.pitch = SPEECH_STYLE.pitch
        utterance.volume = SPEECH_STYLE.volume

        // Sound actually left the device — this, and only this, is what makes a
        // reminder "announced".
        utterance.onstart = () => {
            speakingRef.current = true
            setSpeechBlocked(false)
            markAnnounced(reminder.id)
        }
        utterance.onend = () => { speakingRef.current = false }
        utterance.onerror = (event) => {
            speakingRef.current = false
            // 'interrupted' and 'canceled' are our own cancel() landing, not a
            // failure — treating them as blocked would flash the warning every
            // time a second reminder follows the first.
            if (event?.error === 'interrupted' || event?.error === 'canceled') return
            setSpeechBlocked(true)
        }

        // Anything Saathi was mid-sentence about matters less than this.
        window.speechSynthesis.cancel()
        window.speechSynthesis.speak(utterance)
        return true
    }, [markAnnounced])

    /** Play a reminder again, at the patient's request. */
    const repeat = useCallback((reminder) => {
        if (!speak(reminder)) setSpeechBlocked(true)
    }, [speak])

    /** The patient has heard it: stop showing it and tell the caretaker. */
    const dismiss = useCallback((reminder) => {
        if (speakingRef.current) {
            window.speechSynthesis?.cancel()
            speakingRef.current = false
        }

        // Computed from the rendered list rather than inside a state updater:
        // StrictMode replays updaters, and this one speaks.
        const rest = active.filter(r => r.id !== reminder.id)
        setActive(rest)

        // Whatever was queued behind this one is now the thing on screen, so it
        // is read out — otherwise a second reminder arriving in the same poll
        // would sit there in silence.
        if (rest.length > 0 && rest[0].id !== active[0]?.id) speak(rest[0])

        // Confirming implies it was announced, so the server records both — see
        // the acknowledge route. Failure here costs the caretaker a tick on
        // their screen, so it is logged rather than shown to the patient.
        api.reminders.acknowledge(reminder.id).catch(err => {
            console.debug('Reminder acknowledgement not recorded:', err?.message)
        })
    }, [active, speak])

    // ---- The poll ----------------------------------------------------------

    useEffect(() => {
        if (!enabled) return

        let cancelled = false

        const check = async () => {
            if (document.visibilityState === 'hidden') return

            try {
                const { reminders } = await api.reminders.due()
                if (cancelled || !reminders?.length) return

                const fresh = reminders.filter(r => !seenRef.current.has(r.id))
                if (fresh.length === 0) return
                fresh.forEach(r => seenRef.current.add(r.id))

                setActive(prev => [...prev, ...fresh])

                // Only the first is spoken now. Two voices overlapping is
                // unintelligible, and the rest are on screen and get read out
                // when this one has been dealt with.
                speak(fresh[0])
            } catch (err) {
                // A failed poll is invisible on purpose: the patient can do
                // nothing about it, and the next one is thirty seconds away.
                console.debug('Reminder poll failed:', err?.message)
            }
        }

        check()
        const timer = setInterval(check, POLL_MS)

        // Coming back to the app is the most likely moment for something to be
        // waiting, and the interval may have been throttled while hidden.
        const onVisible = () => { if (document.visibilityState === 'visible') check() }
        document.addEventListener('visibilitychange', onVisible)

        return () => {
            cancelled = true
            clearInterval(timer)
            document.removeEventListener('visibilitychange', onVisible)
        }
    }, [enabled, speak])

    return { active, speechBlocked, repeat, dismiss }
}
