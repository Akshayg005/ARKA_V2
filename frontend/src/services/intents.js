/**
 * Matching a spoken sentence to an intent.
 *
 * Pure functions over the dictionary served by /api/voice/intents — no network,
 * no React, no side effects — so the matching rules can be tested directly and
 * new phrasings are a data change rather than a deployment.
 *
 * Speech recognisers return unpunctuated, lowercase-ish text of variable
 * quality, and the people using this are often mid-sentence or hesitant. So
 * matching is forgiving: filler words are dropped, contractions expanded, and a
 * phrase that merely *contains* the trigger still counts.
 */

/** Words that carry no meaning for dispatch but appear constantly in speech. */
const FILLER = new Set([
    'um', 'uh', 'er', 'erm', 'hmm', 'like', 'just', 'please', 'okay', 'ok',
    'so', 'well', 'now', 'then', 'hey', 'hi', 'hello'
])

/** Forms of the assistant's name, stripped before matching. */
const WAKE_FORMS = ['hey saathi', 'hi saathi', 'hey sathi', 'hey saathe', 'saathi', 'sathi', 'saathe']

const CONTRACTIONS = [
    [/\bwho's\b/g, 'who is'],
    [/\bwhat's\b/g, 'what is'],
    [/\bwhere's\b/g, 'where is'],
    [/\bthat's\b/g, 'that is'],
    [/\bi'm\b/g, 'i am'],
    [/\bcan't\b/g, 'can not'],
    [/\bdon't\b/g, 'do not'],
    [/\bdidn't\b/g, 'did not'],
    [/\bi've\b/g, 'i have']
]

/**
 * Reduce an utterance to comparable words: lowercase, no punctuation,
 * contractions expanded, filler and the wake word removed.
 */
export function normalise(text) {
    let s = (text || '').toLowerCase()

    for (const [pattern, replacement] of CONTRACTIONS) {
        s = s.replace(pattern, replacement)
    }

    // Apostrophes go last so "who's" is expanded before it becomes "whos".
    s = s.replace(/['’]/g, '').replace(/[^a-z0-9\s]/g, ' ')

    for (const form of WAKE_FORMS) {
        s = s.replace(new RegExp(`\\b${form}\\b`, 'g'), ' ')
    }

    return s
        .split(/\s+/)
        .filter(word => word && !FILLER.has(word))
        .join(' ')
        .trim()
}

/** Did the user say the assistant's name? */
export function containsWakeWord(text) {
    const s = (text || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9\s]/g, ' ')
    return WAKE_FORMS.some(form => new RegExp(`\\b${form}\\b`).test(s))
}

/**
 * Turn one dictionary phrase into a matcher.
 *
 * A `{slot}` placeholder becomes a capture group. Everything else is literal,
 * escaped, and allowed to sit anywhere in the sentence — "erm, so where is my
 * walking stick then" has to match "where is my {object}".
 */
function compilePhrase(phrase, slotName) {
    const escaped = phrase
        .toLowerCase()
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\\\{[a-z_]+\\\}/g, '(.+)')

    return {
        regex: new RegExp(escaped),
        // Longer, more specific phrases should win over short generic ones.
        weight: phrase.length,
        hasSlot: Boolean(slotName) && /\(\.\+\)/.test(escaped)
    }
}

/**
 * Best matching intent for an utterance, or null.
 *
 * Ranked by the intent's declared priority first — the dictionary is the
 * authority on precedence — then by how much of the sentence the phrase
 * accounted for, so "who is this person" beats a bare "who is".
 */
export function matchIntent(utterance, intents) {
    const text = normalise(utterance)
    if (!text || !Array.isArray(intents) || intents.length === 0) return null

    let best = null

    for (const intent of intents) {
        for (const phrase of intent.phrases || []) {
            const { regex, weight, hasSlot } = compilePhrase(phrase, intent.slot_name)
            const found = regex.exec(text)
            if (!found) continue

            const slotValue = hasSlot ? (found[1] || '').trim() : null

            // A slot phrase that captured nothing has not really matched:
            // "where is my" on its own names no object.
            if (hasSlot && !slotValue) continue

            const candidate = {
                intent,
                intentKey: intent.intent_key,
                targetFeature: intent.target_feature,
                slotName: intent.slot_name || null,
                slotValue,
                matchedPhrase: phrase,
                priority: intent.priority ?? 100,
                weight,
                transcript: utterance
            }

            if (
                !best ||
                candidate.priority < best.priority ||
                (candidate.priority === best.priority && candidate.weight > best.weight)
            ) {
                best = candidate
            }
        }
    }

    return best
}

/**
 * A spoken list of what can be asked, built from the dictionary itself so it
 * can never drift from what actually works.
 */
export function describeIntents(intents) {
    const examples = (intents || [])
        .filter(i => i.target_feature !== 'help')
        .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100))
        .map(i => (i.phrases || [])[0])
        .filter(Boolean)

    if (examples.length === 0) return 'You can tap any of the buttons on the screen.'

    return `You can ask me: ${examples.join(', or ')}. You can also tap any button on the screen.`
}
