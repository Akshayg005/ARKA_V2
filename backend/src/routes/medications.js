/**
 * Medication schedule and adherence.
 *
 * The hardest problem here is not scheduling, it is making a double dose
 * impossible. Someone with Alzheimer's may press "I took it" twice, or take a
 * pill and press it an hour later having forgotten. Two protections:
 *
 *   1. Doses are keyed (medication, date, slot) with a UNIQUE constraint, so a
 *      repeat press is absorbed rather than recorded twice.
 *   2. The API always reports the current state of every slot, so the patient
 *      screen can say "already taken" instead of offering the button again.
 *
 * Times are patient-local. The client sends its own calendar date, so a server
 * in another timezone can never shift an 08:00 dose into the previous day.
 */
const express = require('express');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateParams, validateQuery, schemas } = require('../middleware/validateInput');
const { isAssignedCaretaker } = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

/** Prefix used in `notes` to identify reminders auto-created from a medication. */
const MED_REMINDER_TAG = '[Medication reminder]';

/**
 * Build gentle, spoken-aloud wording for a medication reminder.
 *
 * This is read to an Alzheimer's patient by the device, so plain, warm
 * language matters more than brevity. The name alone is always included;
 * dosage and instructions are appended when present so the patient hears
 * everything they need in one sentence.
 */
function reminderTitle(name, dosage, instructions) {
    let title = `It is time for your medicine \u2014 ${name}`;
    if (dosage) title += `, ${dosage}`;
    if (instructions) title += ` (${instructions})`;
    return title;
}

/**
 * Create one spoken reminder per medication time for today.
 *
 * Reminders are one-shot (date + time), so this creates entries for the
 * current day only. The medication schedule screen handles the daily
 * recurrence; these are supplementary voice nudges. Failures are logged
 * but never propagated — a reminder that did not save must not prevent
 * the medication itself from being recorded.
 */
async function createMedicationReminders(supabaseAdmin, { medicationId, patientId, name, dosage, instructions, times, createdBy }) {
    if (!times || times.length === 0) return;

    const today = new Date().toISOString().slice(0, 10);
    const rows = times.map(t => ({
        patient_id: patientId,
        title: reminderTitle(name, dosage, instructions),
        notes: `${MED_REMINDER_TAG} med:${medicationId}`,
        remind_date: today,
        remind_time: t,
        created_by: createdBy
    }));

    const { error } = await supabaseAdmin
        .from('reminders')
        .insert(rows);

    if (error) {
        console.error('Auto-reminder creation failed (non-blocking):', error.message);
    }
}

/**
 * Remove all auto-generated reminders tied to a specific medication.
 *
 * Uses the tagged `notes` field to scope the delete so manually-created
 * reminders are never touched.
 */
async function removeMedicationReminders(supabaseAdmin, medicationId) {
    const { error } = await supabaseAdmin
        .from('reminders')
        .delete()
        .like('notes', `${MED_REMINDER_TAG} med:${medicationId}%`);

    if (error) {
        console.error('Auto-reminder cleanup failed (non-blocking):', error.message);
    }
}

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

/** "HH:MM" -> minutes since midnight, for ordering and due-ness. */
const toMinutes = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
};

/**
 * Expand active medications into the individual slots of one day and attach
 * whatever has already been recorded.
 */
function buildSchedule(medications, doses, nowMinutes, isToday) {
    const taken = new Map();
    for (const d of doses) {
        taken.set(`${d.medication_id}|${d.scheduled_time}`, d);
    }

    const slots = [];
    for (const med of medications) {
        for (const time of med.times || []) {
            const record = taken.get(`${med.id}|${time}`);
            const minutes = toMinutes(time);

            // A slot is only "missed" once the day is over or the time has
            // passed by a grace period — nagging someone at 08:01 about an
            // 08:00 dose is how a person learns to ignore the screen.
            let state;
            if (record) {
                state = record.status === 'skipped' ? 'skipped' : 'taken';
            } else if (!isToday) {
                state = 'missed';
            } else if (minutes > nowMinutes + 30) {
                state = 'upcoming';
            } else if (minutes < nowMinutes - 90) {
                state = 'missed';
            } else {
                state = 'due';
            }

            slots.push({
                medication_id: med.id,
                name: med.name,
                dosage: med.dosage,
                instructions: med.instructions,
                scheduled_time: time,
                state,
                taken_at: record?.taken_at || null
            });
        }
    }

    slots.sort((a, b) => toMinutes(a.scheduled_time) - toMinutes(b.scheduled_time));
    return slots;
}

/**
 * GET /api/medications/schedule?date=YYYY-MM-DD&now=HH:MM&patient_id=
 * The day's slots with current state. `date` and `now` come from the client so
 * everything stays in the patient's own timezone.
 */
router.get('/schedule', validateQuery(schemas.scheduleQuery), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const { date, now, patient_id } = req.query;

        const patientId = await resolvePatient(req, res, patient_id);
        if (!patientId) return;

        const { data: medications, error } = await supabaseAdmin
            .from('medications')
            .select('id, name, dosage, instructions, times')
            .eq('patient_id', patientId)
            .eq('is_active', true);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        if (!medications || medications.length === 0) {
            return res.json({ date, slots: [], summary: { total: 0, taken: 0, due: 0, missed: 0 } });
        }

        const { data: doses, error: doseError } = await supabaseAdmin
            .from('medication_doses')
            .select('medication_id, scheduled_time, status, taken_at')
            .eq('patient_id', patientId)
            .eq('dose_date', date);

        if (doseError) return dbFailure(res, doseError, req.path, req.requestId);

        const today = new Date().toISOString().slice(0, 10);
        const slots = buildSchedule(
            medications,
            doses || [],
            now ? toMinutes(now) : 24 * 60,
            // Trust the client's date unless it is clearly historical; a future
            // date is treated as today so pre-marking is never possible.
            date >= today
        );

        res.json({
            date,
            slots,
            summary: {
                total: slots.length,
                taken: slots.filter(s => s.state === 'taken').length,
                due: slots.filter(s => s.state === 'due').length,
                missed: slots.filter(s => s.state === 'missed').length
            }
        });
    } catch (err) {
        console.error('Schedule error:', err);
        res.status(500).json({ error: 'Failed to load the medication schedule', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/medications/:id/record
 * Mark one slot taken or skipped. Idempotent: pressing twice returns the
 * original record rather than logging a second dose.
 */
router.post('/:id/record', validateParams(schemas.uuidParam), validateBody(schemas.recordDose), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;
        const { date, scheduled_time, status } = req.body;

        const { data: med } = await supabaseAdmin
            .from('medications')
            .select('id, patient_id, times, is_active')
            .eq('id', id)
            .single();

        if (!med) {
            return res.status(404).json({ error: 'Medication not found', code: 'NOT_FOUND' });
        }

        const patientId = await resolvePatient(req, res, med.patient_id);
        if (!patientId) return;

        if (!med.is_active) {
            return res.status(409).json({ error: 'This medication is no longer active', code: 'MEDICATION_INACTIVE' });
        }

        // Only slots that actually exist on the schedule can be recorded.
        if (!(med.times || []).includes(scheduled_time)) {
            return res.status(422).json({
                error: 'That time is not on this medication\'s schedule',
                code: 'UNKNOWN_SLOT'
            });
        }

        const { data: existing } = await supabaseAdmin
            .from('medication_doses')
            .select('id, status, taken_at')
            .eq('medication_id', id)
            .eq('dose_date', date)
            .eq('scheduled_time', scheduled_time)
            .maybeSingle();

        if (existing) {
            return res.json({
                dose: existing,
                already_recorded: true,
                message: 'This dose was already recorded.'
            });
        }

        const { data, error } = await supabaseAdmin
            .from('medication_doses')
            .insert({
                medication_id: id,
                patient_id: med.patient_id,
                dose_date: date,
                scheduled_time,
                status: status || 'taken',
                recorded_by: user.id
            })
            .select('id, status, taken_at')
            .single();

        if (error) {
            // The unique constraint is the real guard — two taps racing each
            // other both pass the check above, and exactly one insert wins.
            if (error.code === '23505') {
                return res.json({ already_recorded: true, message: 'This dose was already recorded.' });
            }
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.status(201).json({ dose: data, already_recorded: false });
    } catch (err) {
        console.error('Record dose error:', err);
        res.status(500).json({ error: 'Failed to record the dose', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/medications?patient_id=
 */
router.get('/', validateQuery(schemas.medicationListQuery), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const patientId = await resolvePatient(req, res, req.query.patient_id);
        if (!patientId) return;

        const { data, error } = await supabaseAdmin
            .from('medications')
            .select('*')
            .eq('patient_id', patientId)
            .order('created_at', { ascending: true });

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.json({ medications: data });
    } catch (err) {
        console.error('List medications error:', err);
        res.status(500).json({ error: 'Failed to fetch medications', code: 'INTERNAL_ERROR' });
    }
});

router.post('/', requireRole('caretaker'), validateBody(schemas.createMedication), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { patient_id, name, dosage, instructions, times } = req.body;

        if (!await isAssignedCaretaker(supabaseAdmin, user.id, patient_id)) {
            return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
        }

        const { data, error } = await supabaseAdmin
            .from('medications')
            .insert({
                patient_id,
                name,
                dosage: dosage || null,
                instructions: instructions || null,
                times: [...new Set(times)].sort(),
                created_by: user.id
            })
            .select()
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        // Create spoken reminders for each medication time so the voice
        // assistant nudges the patient. Best-effort: a failed reminder
        // must never block the medication from being saved.
        await createMedicationReminders(supabaseAdmin, {
            medicationId: data.id,
            patientId: patient_id,
            name,
            dosage,
            instructions,
            times: data.times,
            createdBy: user.id
        });

        res.status(201).json({ medication: data });
    } catch (err) {
        console.error('Create medication error:', err);
        res.status(500).json({ error: 'Failed to add the medication', code: 'INTERNAL_ERROR' });
    }
});

router.put('/:id', requireRole('caretaker'), validateParams(schemas.uuidParam), validateBody(schemas.updateMedication), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data: existing } = await supabaseAdmin
            .from('medications')
            .select('patient_id')
            .eq('id', id)
            .single();

        if (!existing) {
            return res.status(404).json({ error: 'Medication not found', code: 'NOT_FOUND' });
        }

        if (!await isAssignedCaretaker(supabaseAdmin, user.id, existing.patient_id)) {
            return res.status(403).json({ error: 'Not authorized for this patient', code: 'NOT_AUTHORIZED' });
        }

        const updates = {};
        for (const key of ['name', 'dosage', 'instructions', 'is_active']) {
            if (req.body[key] !== undefined) updates[key] = req.body[key];
        }
        if (req.body.times) updates.times = [...new Set(req.body.times)].sort();

        const { data, error } = await supabaseAdmin
            .from('medications')
            .update(updates)
            .eq('id', id)
            .select()
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        // Refresh spoken reminders: remove old ones and create new ones
        // reflecting the updated name, dosage, instructions or times.
        if (data.is_active) {
            await removeMedicationReminders(supabaseAdmin, id);
            await createMedicationReminders(supabaseAdmin, {
                medicationId: id,
                patientId: existing.patient_id,
                name: data.name,
                dosage: data.dosage,
                instructions: data.instructions,
                times: data.times,
                createdBy: user.id
            });
        }

        res.json({ medication: data });
    } catch (err) {
        console.error('Update medication error:', err);
        res.status(500).json({ error: 'Failed to update the medication', code: 'INTERNAL_ERROR' });
    }
});

/**
 * DELETE /api/medications/:id
 * Deactivates rather than deletes, so the adherence history stays intact.
 */
router.delete('/:id', requireRole('caretaker'), validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data: existing } = await supabaseAdmin
            .from('medications')
            .select('patient_id')
            .eq('id', id)
            .single();

        if (!existing) {
            return res.status(404).json({ error: 'Medication not found', code: 'NOT_FOUND' });
        }

        if (!await isAssignedCaretaker(supabaseAdmin, user.id, existing.patient_id)) {
            return res.status(403).json({ error: 'Not authorized for this patient', code: 'NOT_AUTHORIZED' });
        }

        const { error } = await supabaseAdmin
            .from('medications')
            .update({ is_active: false })
            .eq('id', id);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        // Clean up any outstanding spoken reminders for this medication.
        await removeMedicationReminders(supabaseAdmin, id);

        res.json({ message: 'Medication stopped', code: 'DEACTIVATED' });
    } catch (err) {
        console.error('Delete medication error:', err);
        res.status(500).json({ error: 'Failed to stop the medication', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/medications/adherence?patient_id=&days=14
 * Per-day taken/expected counts for the caretaker.
 */
router.get('/adherence', validateQuery(schemas.adherenceQuery), async (req, res) => {
    try {
        const { supabaseAdmin } = req;
        const { days, patient_id } = req.query;

        const patientId = await resolvePatient(req, res, patient_id);
        if (!patientId) return;

        const since = new Date();
        since.setDate(since.getDate() - (days - 1));
        const sinceDate = since.toISOString().slice(0, 10);

        const [{ data: medications }, { data: doses }] = await Promise.all([
            supabaseAdmin.from('medications')
                .select('id, name, times, is_active')
                .eq('patient_id', patientId)
                .eq('is_active', true),
            supabaseAdmin.from('medication_doses')
                .select('dose_date, status, medication_id, scheduled_time')
                .eq('patient_id', patientId)
                .gte('dose_date', sinceDate)
                .order('dose_date', { ascending: false })
        ]);

        const perDay = (medications || []).reduce((n, m) => n + (m.times?.length || 0), 0);

        const byDate = new Map();
        for (let i = 0; i < days; i++) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            byDate.set(d.toISOString().slice(0, 10), { date: d.toISOString().slice(0, 10), taken: 0, expected: perDay });
        }
        for (const dose of doses || []) {
            const entry = byDate.get(dose.dose_date);
            if (entry && dose.status === 'taken') entry.taken++;
        }

        const history = [...byDate.values()];
        const totalTaken = history.reduce((n, d) => n + d.taken, 0);
        const totalExpected = history.reduce((n, d) => n + d.expected, 0);

        res.json({
            history,
            medications: medications || [],
            rate: totalExpected > 0 ? Math.round((totalTaken / totalExpected) * 100) : null
        });
    } catch (err) {
        console.error('Adherence error:', err);
        res.status(500).json({ error: 'Failed to load adherence history', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
// Exported for tests: this is the state machine that decides what a patient is
// told to do, so it is worth exercising directly rather than through HTTP.
module.exports.buildSchedule = buildSchedule;
module.exports.toMinutes = toMinutes;
