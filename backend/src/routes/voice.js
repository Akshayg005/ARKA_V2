/**
 * The voice trigger dictionary.
 *
 * Served rather than bundled so the phrasings a patient actually uses can be
 * added by editing a table, with no deployment. The client caches the result
 * and matches locally — sending every utterance to the server to be classified
 * would put a network round trip in front of the one interaction that most
 * needs to feel immediate.
 */
const express = require('express');
const crypto = require('crypto');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

const FIELDS =
    'intent_key, phrases, target_feature, slot_name, speak_on_start, ' +
    'required_role, required_permissions, priority';

/**
 * GET /api/voice/intents
 *
 * Only the intents this caller's role may actually trigger. A patient never
 * receives caretaker phrasings, so a misheard word cannot dispatch to a screen
 * they have no business on.
 */
router.get('/intents', async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const locale = typeof req.query.locale === 'string' ? req.query.locale : 'en';

        const { data, error } = await supabaseAdmin
            .from('voice_intents')
            .select(FIELDS)
            .eq('enabled', true)
            .eq('locale', locale)
            .in('required_role', [user.role, 'any'])
            .order('priority', { ascending: true });

        if (error) return dbFailure(res, error, req.path, req.requestId);

        const intents = data || [];

        // The dictionary changes rarely, so a client that already has the
        // current version should not pay to download it again on every load.
        const etag = `W/"${crypto
            .createHash('sha1')
            .update(JSON.stringify(intents))
            .digest('hex')}"`;

        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', 'private, max-age=300');

        if (req.headers['if-none-match'] === etag) {
            return res.status(304).end();
        }

        res.json({ intents, locale });
    } catch (err) {
        console.error('Voice intents error:', err);
        res.status(500).json({ error: 'Could not load voice commands', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
