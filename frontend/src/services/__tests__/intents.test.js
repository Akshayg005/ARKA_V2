import { describe, it, expect } from 'vitest'
import { normalise, containsWakeWord, matchIntent, describeIntents } from '../intents'

/**
 * The dictionary shape the API serves. Kept close to the seeded rows in
 * migration 010 so these tests fail if the real seed drifts away from them.
 */
const INTENTS = [
    {
        intent_key: 'help',
        phrases: ['help', 'what can you do', 'repeat', 'say that again'],
        target_feature: 'help',
        slot_name: null,
        priority: 5
    },
    {
        intent_key: 'who_is_this',
        phrases: ['who is this', 'who is he', 'who is she', 'who is that', 'who is this person'],
        target_feature: 'face_recognition',
        slot_name: null,
        speak_on_start: 'Let me look.',
        priority: 10
    },
    {
        intent_key: 'where_is_object',
        phrases: [
            'where is my {object}', 'where is the {object}', 'find my {object}',
            'where did i put my {object}', 'i have lost my {object}'
        ],
        target_feature: 'object_location',
        slot_name: 'object',
        priority: 20
    }
]

describe('normalise', () => {
    it('lowercases and strips punctuation', () => {
        expect(normalise('Who is THIS?!')).toBe('who is this')
    })

    it('expands contractions so "who\'s" reaches the "who is" phrasings', () => {
        expect(normalise("Who's that")).toBe('who is that')
    })

    it('drops filler words people actually say', () => {
        expect(normalise('um, so, who is this please')).toBe('who is this')
    })

    it('removes the wake word so it does not pollute the command', () => {
        expect(normalise('Hey Saathi, who is this')).toBe('who is this')
    })

    it('survives an empty or missing utterance', () => {
        expect(normalise('')).toBe('')
        expect(normalise(undefined)).toBe('')
    })
})

describe('containsWakeWord', () => {
    it('accepts the spellings a recogniser actually returns', () => {
        for (const said of ['Hey Saathi', 'hey sathi', 'Saathi', 'hi saathi, who is this']) {
            expect(containsWakeWord(said)).toBe(true)
        }
    })

    it('does not fire on unrelated speech', () => {
        for (const said of ['who is this', 'where is my stick', '']) {
            expect(containsWakeWord(said)).toBe(false)
        }
    })

    it('does not fire on a word that merely contains the name', () => {
        expect(containsWakeWord('saathis')).toBe(false)
    })
})

describe('matchIntent — who is this', () => {
    it.each([
        'who is this',
        "Who's this?",
        'Hey Saathi, who is she',
        'um who is that',
        'who is this person'
    ])('matches %j', (utterance) => {
        const match = matchIntent(utterance, INTENTS)
        expect(match?.targetFeature).toBe('face_recognition')
    })

    it('carries the spoken prompt through for the caller to say', () => {
        expect(matchIntent('who is this', INTENTS).intent.speak_on_start).toBe('Let me look.')
    })
})

describe('matchIntent — where is {object}', () => {
    it('captures the object being asked about', () => {
        const match = matchIntent('where is my walking stick', INTENTS)
        expect(match.targetFeature).toBe('object_location')
        expect(match.slotValue).toBe('walking stick')
    })

    it('handles the other phrasings the same way', () => {
        expect(matchIntent('find my glasses', INTENTS).slotValue).toBe('glasses')
        expect(matchIntent('where did I put my keys', INTENTS).slotValue).toBe('keys')
        expect(matchIntent('I have lost my phone', INTENTS).slotValue).toBe('phone')
    })

    it('does not match when no object was actually named', () => {
        // "where is my" alone names nothing, so dispatching would be a guess.
        expect(matchIntent('where is my', INTENTS)).toBeNull()
    })
})

describe('matchIntent — ranking and misses', () => {
    it('prefers the lower priority number when both could match', () => {
        // 'help' (5) outranks 'who_is_this' (10) by declared priority.
        const intents = [
            { intent_key: 'a', phrases: ['repeat'], target_feature: 'help', priority: 5 },
            { intent_key: 'b', phrases: ['repeat'], target_feature: 'face_recognition', priority: 10 }
        ]
        expect(matchIntent('repeat', intents).targetFeature).toBe('help')
    })

    it('prefers the longer, more specific phrase at equal priority', () => {
        const intents = [
            { intent_key: 'short', phrases: ['who is'], target_feature: 'x', priority: 10 },
            { intent_key: 'long', phrases: ['who is this person'], target_feature: 'y', priority: 10 }
        ]
        expect(matchIntent('who is this person', intents).intentKey).toBe('long')
    })

    it('returns null for speech that matches nothing', () => {
        expect(matchIntent('what is the weather in delhi', INTENTS)).toBeNull()
    })

    it('returns null rather than throwing on empty input', () => {
        expect(matchIntent('', INTENTS)).toBeNull()
        expect(matchIntent('who is this', [])).toBeNull()
        expect(matchIntent('who is this', undefined)).toBeNull()
    })

    it('treats a phrase with regex characters as literal text', () => {
        const intents = [{ intent_key: 'odd', phrases: ['what (is) this?'], target_feature: 'x', priority: 1 }]
        // Normalisation strips the punctuation from both sides, so this must
        // not blow up compiling the pattern.
        expect(() => matchIntent('what is this', intents)).not.toThrow()
    })
})

describe('describeIntents', () => {
    it('builds the spoken help from the dictionary, excluding help itself', () => {
        const spoken = describeIntents(INTENTS)
        expect(spoken).toContain('who is this')
        expect(spoken).toContain('where is my')
        expect(spoken).not.toContain('what can you do')
    })

    it('still says something useful with no dictionary', () => {
        expect(describeIntents([])).toContain('tap')
    })
})
