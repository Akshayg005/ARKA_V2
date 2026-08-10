/**
 * Saathi's local preferences.
 *
 * Kept on the device rather than the account on purpose: whether the
 * microphone should idle open is a property of *this* phone — its battery, its
 * surroundings, who else is in the room — not of the person. A patient's tablet
 * at home and a borrowed handset should not inherit each other's setting.
 */

const STORAGE_KEY = 'arka.voice.prefs'

export const DEFAULT_VOICE_PREFS = {
    // On by default so "Hey Saathi" works immediately.
    // Can be turned off in Settings to save battery.
    wakeWordEnabled: true,
    speakResponses: true
}

export function readVoicePrefs() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (!raw) return { ...DEFAULT_VOICE_PREFS }
        return { ...DEFAULT_VOICE_PREFS, ...JSON.parse(raw) }
    } catch {
        return { ...DEFAULT_VOICE_PREFS }
    }
}

export function writeVoicePrefs(prefs) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
    } catch { /* private browsing — the defaults still apply for this session */ }
}

/** The constructor is prefixed in every browser that has it except Firefox. */
export function getSpeechRecognitionCtor() {
    if (typeof window === 'undefined') return null
    return window.SpeechRecognition || window.webkitSpeechRecognition || null
}

export function isSpeechRecognitionSupported() {
    return Boolean(getSpeechRecognitionCtor())
}

export function isSpeechSynthesisSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window
}

// ---------------------------------------------------------------------------
// Choosing a voice
//
// The browser default is usually the flat, clipped system voice — the one that
// reads out error codes. For a companion that says "This is Deepa, your
// daughter" to someone who is frightened and disoriented, that voice is wrong
// in a way that matters: it sounds like a machine correcting you.
//
// So a warmer voice is picked deliberately, and the delivery is slowed and
// softened. None of this is cosmetic. A calm, unhurried voice is easier to
// follow when your processing is slower than it used to be, and it is the
// difference between SmritiSetu feeling like a person helping and a device reporting.
// ---------------------------------------------------------------------------

/**
 * Voices known to be warm and natural, best first.
 *
 * Matched loosely on name because the exact inventory differs by platform and
 * by what the user has installed. Indian English is preferred first — SmritiSetu's
 * users are in India, and a familiar accent is easier to follow than a
 * technically clearer unfamiliar one.
 */
const PREFERRED_VOICES = [
    // Indian English, natural sounding
    /Google.*(हिन्दी|Hindi)/i,
    /Microsoft (Neerja|Prabhat)/i,
    /Google UK English Female/i,
    // Warm, widely available neural voices
    /Microsoft (Aria|Jenny|Sonia|Libby)/i,
    /(Samantha|Karen|Moira|Fiona|Tessa)/i,
    /Google US English/i,
    // Anything explicitly female tends to be the warmer option in most sets.
    /female/i
]

/** Voices to avoid: robotic, or novelty voices that would be unkind here. */
const AVOID_VOICES = /(Zarvox|Trinoids|Bahh|Boing|Bubbles|Cellos|Deranged|Hysterical|Whisper|Albert|Bad News|Wobble|Jester)/i

/**
 * The friendliest available voice for a locale.
 *
 * Returns null when the voice list is not yet populated — Chrome loads it
 * asynchronously and returns an empty array on first call — in which case the
 * caller should simply let the browser use its default rather than waiting.
 */
export function pickFriendlyVoice(preferredLang = 'en-IN') {
    if (!isSpeechSynthesisSupported()) return null

    const voices = window.speechSynthesis.getVoices()
    if (!voices || voices.length === 0) return null

    const usable = voices.filter(v => !AVOID_VOICES.test(v.name))
    const langRoot = preferredLang.split('-')[0]

    // Same language and region first, then the same language anywhere, then
    // whatever is left — a warm voice with the wrong accent beats a robotic
    // one with the right accent.
    const tiers = [
        usable.filter(v => v.lang?.toLowerCase() === preferredLang.toLowerCase()),
        usable.filter(v => v.lang?.toLowerCase().startsWith(langRoot)),
        usable
    ]

    for (const tier of tiers) {
        for (const pattern of PREFERRED_VOICES) {
            const match = tier.find(v => pattern.test(v.name));
            if (match) return match
        }
    }

    // Nothing matched by name — prefer a local voice, which is generally
    // higher quality and does not need the network.
    return tiers.find(t => t.length > 0)?.find(v => v.localService) || usable[0] || null
}

/**
 * How Saathi speaks.
 *
 * Slower than default because the people using this need time to take it in,
 * and slightly above default pitch because a flat monotone reads as impatient.
 * Volume is full: hearing loss is common in this group and a quiet assistant is
 * an absent one.
 */
export const SPEECH_STYLE = {
    rate: 0.88,
    pitch: 1.08,
    volume: 1
}

/**
 * Run `callback` once the browser has actually loaded its voice list.
 *
 * getVoices() returns [] on first call in Chrome and fills in later via
 * voiceschanged. Without waiting, the first thing Saathi ever says comes out in
 * the default robotic voice, which is precisely the moment a first impression
 * is made.
 *
 * Returns an unsubscribe function.
 */
export function whenVoicesReady(callback) {
    if (!isSpeechSynthesisSupported()) return () => {}

    if (window.speechSynthesis.getVoices().length > 0) {
        callback()
        return () => {}
    }

    const handler = () => callback()
    window.speechSynthesis.addEventListener?.('voiceschanged', handler)
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', handler)
}
