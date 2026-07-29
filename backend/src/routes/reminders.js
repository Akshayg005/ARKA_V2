/**
 * Reminders a caretaker schedules and the patient's device speaks aloud.
 *
 * The thing being scheduled is a *sentence*, not a notification. Nobody here is
 * going to see a badge, unlock a phone and read a banner; the reminder works
 * only if it is said out loud, in the room, at the time. So the patient's own
 * device polls this while the app is open, speaks what is due, and reports back
 * that it did — which is also the only honest answer the caretaker can be given
 * about whether the reminder actually reached anyone.
 *
 * Two rules follow from that:
 *
 *   1. Times are patient-local, sent by the client, exactly as medication
 *      schedules are. A reminder shifted into the middle of the night by a
 *      server's timezone would be worse than no reminder at all.
 *
 *   2. A reminder that has been missed is never spoken late. Announcing "your
 *      daughter arrives at five" at nine in the evening is not a delayed
 *      reminder, it is a false one, and this is precisely the population that
 *      cannot check it against the clock. Anything more than the grace window
 *      past its time is left unspoken and shown to the caretaker as missed.
 */
const express = require('express');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateParams, validateQuery, schemas } = require('../middleware/validateInput');
const { isAssignedCaretaker } = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

/**
 * How long after its time a reminder may still be spoken.
 *
 * Matches the medication schedule's "missed" threshold, so the two features
 * agree about what counts as late. Long enough to cover a phone that was in a
 * pocket or a page that was reloaded; short enough that what is said is still
 * true when it is said.
 */
const GRACE_MINUTES = 90;

/** Resolve which patient this request is about, enforcing access. */
async function resolvePatient(req, res, requested) {
    const { supabaseAdmin, user } = req;

    if (user.role === 'patient') {
        if (requested && requested !== user.id) {
            res.status(403).json({ error: 'Access denied', code: 'NOT_AUTHORIZED' });
            return null;
        }
        return user.id;
    }

    if (!requested) {
        res.status(422).json({ error: 'patient_id is required', code: 'VALIDATION_ERROR' });
        return null;
    }

    if (!await isAssignedCaretaker(supabaseAdmin, user.id, requested)) {
        res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
        return null;
    }

    return requested;
}

/** "HH:MM" -> minutes since midnight. */
const toMinutes = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
};

/** "HH:MM" from minutes since midnight, clamped into the day. */
const toClock = (minutes) => {
    const clamped = Math.max(0, Math.min(24 * 60 - 1, minutes));
    const pad = n => String(n).padStart(2, '0');
    return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
};

/**
 * Load one reminder and confirm the caller may act on it.
 * Returns the row, or null having already answered the request.
 */
async function loadOwned(req, res, id) {
    const { supabaseAdmin } = req;

    const { data: reminder, error } = await supabaseAdmin
        .from('reminders')
        .select('*')
        .eq('id', id)
        .maybeSingle();

    if (error) {
        dbFailure(res, error, req.path, req.requestId);
        return null;
    }

    if (!reminder) {
        res.status(404).json({ error: 'Reminder not found', code: 'NOT_FOUND' });
        return null;
    }

    const patientId = await resolvePatient(req, res, reminder.patient_id);
    if (!patientId) return null;

    return reminder;
}

/**
 * GET /api/reminders/due?date=YYYY-MM-DD&now=HH:MM&patient_id=
 *
 * What the patient's device should say right now. `date` and `now` come from
 * that device so the whole thing stays on the patient's own clock.
 */
router.get('/due', validateQuery(schemas.dueRemindersQuery), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const { date, now, patient_id } = req.query;

        const patientId = await resolvePatient(req, res, patient_id);
        if (!patientId) return;

        const nowMinutes = toMinutes(now);
        const earliest = toClock(nowMinutes - GRACE_MINUTES);

        const { data, error } = await supabaseAdmin
            .from('reminders')
            .select('id, title, notes, remind_date, remind_time')
            .eq('patient_id', patientId)
            .eq('is_active', true)
            .is('announced_at', null)
            .eq('remind_date', date)
            .lte('remind_time', now)
            // Text comparison is safe here because 'HH:MM' is zero-padded and
            // fixed-width, so it sorts identically to the clock.
            .gte('remind_time', earliest)
            .order('remind_time', { ascending: true })
            .limit(5);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.json({ reminders: data || [] });
    } catch (err) {
        console.error('Due reminders error:', err);
        res.status(500).json({ error: 'Failed to load reminders', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/reminders?patient_id=&scope=upcoming|all&from_date=&limit=
 */
router.get('/', validateQuery(schemas.reminderListQuery), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const { patient_id, scope, from_date, limit } = req.query;

        const patientId = await resolvePatient(req, res, patient_id);
        if (!patientId) return;

        let query = supabaseAdmin
            .from('reminders')
            .select('*')
            .eq('patient_id', patientId);

        if (scope === 'upcoming') {
            // "From today" is the caller's today. Falling back to the server's
            // date only matters for a client that did not send one.
            query = query
                .eq('is_active', true)
                .gte('remind_date', from_date || new Date().toISOString().slice(0, 10))
                .order('remind_date', { ascending: true })
                .order('remind_time', { ascending: true });
        } else {
            query = query
                .order('remind_date', { ascending: false })
                .order('remind_time', { ascending: false });
        }

        const { data, error } = await query.limit(limit);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.json({ reminders: data || [] });
    } catch (err) {
        console.error('List reminders error:', err);
        res.status(500).json({ error: 'Failed to load reminders', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/reminders
 * Caretakers only: a reminder is something one person sets for another.
 */
router.post('/', requireRole('caretaker'), validateBody(schemas.createReminder), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { patient_id, title, notes, remind_date, remind_time } = req.body;

        if (!await isAssignedCaretaker(supabaseAdmin, user.id, patient_id)) {
            return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
        }

        const { data, error } = await supabaseAdmin
            .from('reminders')
            .insert({
                patient_id,
                title,
                notes: notes || null,
                remind_date,
                remind_time,
                created_by: user.id
            })
            .select()
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.status(201).json({ reminder: data });
    } catch (err) {
        console.error('Create reminder error:', err);
        res.status(500).json({ error: 'Failed to save the reminder', code: 'INTERNAL_ERROR' });
    }
});

/**
 * PATCH /api/reminders/:id
 *
 * Changing when or what a reminder says clears the announcement, so a corrected
 * reminder is spoken again. Otherwise a caretaker who fixed a wrong time would
 * have silently cancelled it — the worst possible outcome of an edit.
 */
router.patch('/:id', requireRole('caretaker'), validateParams(schemas.uuidParam), validateBody(schemas.updateReminder), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const reminder = await loadOwned(req, res, req.params.id);
        if (!reminder) return;

        const updates = {};
        for (const key of ['title', 'notes', 'remind_date', 'remind_time', 'is_active']) {
            if (req.body[key] !== undefined) updates[key] = req.body[key];
        }

        const rescheduled = ['title', 'notes', 'remind_date', 'remind_time']
            .some(key => updates[key] !== undefined && updates[key] !== reminder[key]);

        if (rescheduled) {
            updates.announced_at = null;
            updates.acknowledged_at = null;
        }

        const { data, error } = await supabaseAdmin
            .from('reminders')
            .update(updates)
            .eq('id', reminder.id)
            .select()
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.json({ reminder: data });
    } catch (err) {
        console.error('Update reminder error:', err);
        res.status(500).json({ error: 'Failed to update the reminder', code: 'INTERNAL_ERROR' });
    }
});

/**
 * DELETE /api/reminders/:id
 * A genuine delete: unlike a medication, nothing downstream depends on the
 * history of a one-off reminder, and leaving cancelled ones on the caretaker's
 * list would bury the ones still to come.
 */
router.delete('/:id', requireRole('caretaker'), validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const reminder = await loadOwned(req, res, req.params.id);
        if (!reminder) return;

        const { error } = await supabaseAdmin
            .from('reminders')
            .delete()
            .eq('id', reminder.id);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.json({ message: 'Reminder removed', code: 'DELETED' });
    } catch (err) {
        console.error('Delete reminder error:', err);
        res.status(500).json({ error: 'Failed to remove the reminder', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/reminders/:id/announced
 * The patient's device reporting that it has just said this out loud.
 *
 * Idempotent, and the first report wins: two devices in the same house both
 * speaking is a small annoyance, but a second write moving the timestamp would
 * make the caretaker's "said at" wrong.
 */
router.post('/:id/announced', validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const reminder = await loadOwned(req, res, req.params.id);
        if (!reminder) return;

        if (reminder.announced_at) {
            return res.json({ reminder, already_announced: true });
        }

        const { data, error } = await supabaseAdmin
            .from('reminders')
            .update({ announced_at: new Date().toISOString() })
            .eq('id', reminder.id)
            .is('announced_at', null)
            .select()
            .maybeSingle();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        // Null means another device won the race, which is a success here.
        res.json({ reminder: data || reminder, already_announced: !data });
    } catch (err) {
        console.error('Announce reminder error:', err);
        res.status(500).json({ error: 'Failed to record the announcement', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/reminders/:id/acknowledge
 * The patient pressing "I heard that" — the only signal the caretaker gets that
 * it landed with a person rather than an empty room.
 */
router.post('/:id/acknowledge', validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const reminder = await loadOwned(req, res, req.params.id);
        if (!reminder) return;

        if (reminder.acknowledged_at) {
            return res.json({ reminder, already_acknowledged: true });
        }

        const now = new Date().toISOString();
        const { data, error } = await supabaseAdmin
            .from('reminders')
            .update({
                acknowledged_at: now,
                // A reminder can only be confirmed heard if it was said, and a
                // device that crashed between speaking and reporting would
                // otherwise leave a confirmed reminder marked as never spoken.
                announced_at: reminder.announced_at || now
            })
            .eq('id', reminder.id)
            .select()
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.json({ reminder: data });
    } catch (err) {
        console.error('Acknowledge reminder error:', err);
        res.status(500).json({ error: 'Failed to record that', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
// Exported for tests: the grace window is the rule that decides whether a
// patient is told something true or something stale.
module.exports.GRACE_MINUTES = GRACE_MINUTES;
module.exports.toClock = toClock;
