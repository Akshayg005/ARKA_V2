/**
 * The patient's day.
 *
 * One append-only timeline written by the patient's own device, read by their
 * caretaker. The point is to answer "how was today?" without a caretaker having
 * to assemble it from four different screens.
 *
 * Writes are patient-only and always about themselves — a caretaker cannot
 * author entries in someone else's record, and nobody can edit or delete one.
 * A record of what happened is only worth anything if it cannot be quietly
 * revised afterwards.
 */
const express = require('express');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateQuery, schemas } = require('../middleware/validateInput');
const { isAssignedCaretaker } = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

/**
 * Human wording for each event type, used to title the grouped summary.
 * Kept here rather than in the client so a caretaker and a patient's device
 * that is a version behind still agree on what a group is called.
 */
const TYPE_LABELS = {
    voice_command: 'Asked Saathi',
    recognition: 'People seen',
    object_scan: 'Things looked up',
    medication: 'Medicines',
    sos: 'Asked for help',
    call: 'Calls',
    place: 'Out and about',
    screen: 'Used the app'
};

/**
 * POST /api/activity
 * The patient's device records something that just happened.
 */
router.post('/', requireRole('patient'), validateBody(schemas.recordActivity), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { event_type, summary, detail, date, time } = req.body;

        const { data, error } = await supabaseAdmin
            .from('activity_events')
            .insert({
                patient_id: user.id,
                event_type,
                summary,
                detail,
                event_date: date,
                event_time: time
            })
            .select()
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.status(201).json({ event: data });
    } catch (err) {
        console.error('Record activity error:', err);
        res.status(500).json({ error: 'Failed to record activity', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/activity?patient_id=&date=
 *
 * One day, as a timeline plus a per-type grouping. The caretaker's dashboard
 * opens on today; passing an earlier date reads that day instead, which is what
 * makes "reset each day" a view boundary rather than data loss.
 */
router.get('/', validateQuery(schemas.activityQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        let patientId = req.query.patient_id;

        if (user.role === 'patient') {
            // A patient reads their own day and nobody else's, whatever they ask for.
            patientId = user.id;
        } else {
            if (!patientId) {
                return res.status(422).json({
                    error: 'patient_id is required',
                    code: 'VALIDATION_ERROR'
                });
            }
            if (!await isAssignedCaretaker(supabaseAdmin, user.id, patientId)) {
                return res.status(403).json({
                    error: 'Patient not assigned to you',
                    code: 'NOT_AUTHORIZED'
                });
            }
        }

        // No date means today. Whose today matters: the caller's device sends
        // its own date, and only when it does not do we fall back to the
        // server's — which is a guess, and is why the client always sends one.
        const date = req.query.date || new Date().toISOString().slice(0, 10);

        const { data, error } = await supabaseAdmin
            .from('activity_events')
            .select('id, event_type, summary, detail, event_date, event_time, created_at')
            .eq('patient_id', patientId)
            .eq('event_date', date)
            .order('event_time', { ascending: false })
            .limit(req.query.limit);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        const events = data || [];

        const groups = {};
        for (const event of events) {
            (groups[event.event_type] ||= {
                type: event.event_type,
                label: TYPE_LABELS[event.event_type] || event.event_type,
                count: 0,
                events: []
            });
            groups[event.event_type].count += 1;
            groups[event.event_type].events.push(event);
        }

        res.json({
            date,
            patient_id: patientId,
            events,
            groups: Object.values(groups).sort((a, b) => b.count - a.count),
            totals: {
                all: events.length,
                ...Object.fromEntries(
                    Object.values(groups).map(g => [g.type, g.count])
                )
            },
            // The first and last thing the patient did, which is often the
            // quickest read on whether the day looked normal.
            first_at: events.length ? events[events.length - 1].event_time : null,
            last_at: events.length ? events[0].event_time : null
        });
    } catch (err) {
        console.error('Read activity error:', err);
        res.status(500).json({ error: 'Failed to load the day', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/activity/trend?patient_id=&days=
 *
 * How many events per day over a window. A single day says little; a fortnight
 * shows whether someone is asking for help more often than they used to, which
 * is the kind of change a caretaker notices too late by memory alone.
 */
router.get('/trend', validateQuery(schemas.activityTrendQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        let patientId = req.query.patient_id;

        if (user.role === 'patient') {
            patientId = user.id;
        } else {
            if (!patientId) {
                return res.status(422).json({ error: 'patient_id is required', code: 'VALIDATION_ERROR' });
            }
            if (!await isAssignedCaretaker(supabaseAdmin, user.id, patientId)) {
                return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
            }
        }

        const since = new Date();
        since.setDate(since.getDate() - (req.query.days - 1));
        const sinceDate = since.toISOString().slice(0, 10);

        const { data, error } = await supabaseAdmin
            .from('activity_events')
            .select('event_date, event_type')
            .eq('patient_id', patientId)
            .gte('event_date', sinceDate)
            .order('event_date', { ascending: true });

        if (error) return dbFailure(res, error, req.path, req.requestId);

        const byDay = {};
        for (const row of data || []) {
            (byDay[row.event_date] ||= { date: row.event_date, total: 0, by_type: {} });
            byDay[row.event_date].total += 1;
            byDay[row.event_date].by_type[row.event_type] =
                (byDay[row.event_date].by_type[row.event_type] || 0) + 1;
        }

        // Days with nothing recorded are returned as zero rather than omitted.
        // A gap in a chart reads as "no data"; a zero reads as "nothing
        // happened", and for this product those mean very different things.
        const days = [];
        for (let i = req.query.days - 1; i >= 0; i -= 1) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            const key = d.toISOString().slice(0, 10);
            days.push(byDay[key] || { date: key, total: 0, by_type: {} });
        }

        res.json({ patient_id: patientId, days });
    } catch (err) {
        console.error('Activity trend error:', err);
        res.status(500).json({ error: 'Failed to load the trend', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
module.exports.TYPE_LABELS = TYPE_LABELS;
