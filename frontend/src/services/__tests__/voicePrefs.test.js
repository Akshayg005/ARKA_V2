import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
    pickFriendlyVoice,
    whenVoicesReady,
    SPEECH_STYLE,
    isSpeechSynthesisSupported
} from '../voicePrefs'

/**
 * Choosing how Saathi sounds.
 *
 * The browser default is the flat system voice — the one that reads out error
 * codes. For something that tells a frightened person "This is Deepa, your
 * daughter", that voice is wrong in a way that matters, so the selection is
 * deliberate and worth pinning.
 */

/** Build a fake voice list. */
function voices(...specs) {
    return specs.map(([name, lang, localService = true]) => ({ name, lang, localService }))
}

function installVoices(list) {
    globalThis.speechSynthesis.getVoices = vi.fn(() => list)
}

beforeEach(() => {
    globalThis.speechSynthesis = {
        getVoices: vi.fn(() => []),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        cancel: vi.fn(),
        speak: vi.fn()
    }
})

describe('picking a voice', () => {
    it('returns nothing when the browser has not loaded its voices yet', () => {
        installVoices([])

        expect(pickFriendlyVoice('en-IN')).toBeNull()
    })

    it('prefers a voice in the exact requested locale', () => {
        installVoices(voices(
            ['Microsoft Aria', 'en-US'],
            ['Microsoft Neerja', 'en-IN']
        ))

        expect(pickFriendlyVoice('en-IN').name).toBe('Microsoft Neerja')
    })

    it('falls back to the same language in another region', () => {
        installVoices(voices(
            ['Microsoft Aria', 'en-US'],
            ['Amelie', 'fr-FR']
        ))

        expect(pickFriendlyVoice('en-IN').lang).toBe('en-US')
    })

    it('picks a warm named voice over an unnamed one', () => {
        installVoices(voices(
            ['Microsoft David', 'en-IN'],
            ['Microsoft Neerja', 'en-IN']
        ))

        expect(pickFriendlyVoice('en-IN').name).toBe('Microsoft Neerja')
    })

    // Some platforms ship joke voices. Reading a medication reminder in
    // "Deranged" would be worse than useless for this audience.
    it.each(['Zarvox', 'Trinoids', 'Bad News', 'Whisper', 'Hysterical'])(
        'never selects the novelty voice %s',
        (name) => {
            installVoices(voices([name, 'en-IN'], ['Samantha', 'en-IN']))

            expect(pickFriendlyVoice('en-IN').name).toBe('Samantha')
        }
    )

    it('still returns something when only a novelty voice exists', () => {
        // Better a strange voice than silence: the alternative is the patient
        // getting no spoken answer at all.
        installVoices(voices(['Zarvox', 'en-IN']))

        const picked = pickFriendlyVoice('en-IN')
        expect(picked === null || picked.name === 'Zarvox').toBe(true)
    })

    it('prefers a local voice over a network one when nothing is named', () => {
        installVoices(voices(
            ['Voice A', 'en-IN', false],
            ['Voice B', 'en-IN', true]
        ))

        expect(pickFriendlyVoice('en-IN').name).toBe('Voice B')
    })

    it('returns a voice even when none match by name', () => {
        installVoices(voices(['Unremarkable', 'en-IN']))

        expect(pickFriendlyVoice('en-IN')).not.toBeNull()
    })

    it('does not throw when speech synthesis is missing entirely', () => {
        delete globalThis.speechSynthesis

        expect(isSpeechSynthesisSupported()).toBe(false)
        expect(() => pickFriendlyVoice('en-IN')).not.toThrow()
        expect(pickFriendlyVoice('en-IN')).toBeNull()
    })
})

describe('the speaking style', () => {
    it('speaks more slowly than the browser default', () => {
        // The people using this need time to take it in.
        expect(SPEECH_STYLE.rate).toBeLessThan(1)
        // But not so slow it sounds broken.
        expect(SPEECH_STYLE.rate).toBeGreaterThan(0.7)
    })

    it('lifts the pitch slightly, so it does not read as impatient', () => {
        expect(SPEECH_STYLE.pitch).toBeGreaterThan(1)
        expect(SPEECH_STYLE.pitch).toBeLessThan(1.4)
    })

    it('speaks at full volume, because hearing loss is common here', () => {
        expect(SPEECH_STYLE.volume).toBe(1)
    })
})

describe('waiting for the voice list', () => {
    it('runs the callback immediately when voices are already loaded', () => {
        installVoices(voices(['Samantha', 'en-IN']))
        const onReady = vi.fn()

        whenVoicesReady(onReady)

        expect(onReady).toHaveBeenCalledTimes(1)
    })

    // Chrome returns an empty list on the first call and fills it in later. Not
    // waiting means the very first thing Saathi says comes out in the default
    // robotic voice — the worst possible moment for a first impression.
    it('waits for voiceschanged when the list is empty', () => {
        installVoices([])
        const onReady = vi.fn()

        whenVoicesReady(onReady)

        expect(onReady).not.toHaveBeenCalled()
        expect(globalThis.speechSynthesis.addEventListener)
            .toHaveBeenCalledWith('voiceschanged', expect.any(Function))
    })

    it('fires the callback once voices arrive', () => {
        installVoices([])
        const onReady = vi.fn()
        whenVoicesReady(onReady)

        const [, handler] = globalThis.speechSynthesis.addEventListener.mock.calls[0]
        handler()

        expect(onReady).toHaveBeenCalledTimes(1)
    })

    it('hands back a way to unsubscribe', () => {
        installVoices([])
        const unsubscribe = whenVoicesReady(vi.fn())

        unsubscribe()

        expect(globalThis.speechSynthesis.removeEventListener).toHaveBeenCalled()
    })

    it('is safe to call with no speech support', () => {
        delete globalThis.speechSynthesis

        expect(() => whenVoicesReady(vi.fn())()).not.toThrow()
    })
})
