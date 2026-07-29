const express = require('express');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateParams, validateQuery, schemas } = require('../middleware/validateInput');
const { isAssignedCaretaker } = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

// Idempotency window: ignore duplicate SOS from same patient within 30 seconds
const IDEMPOTENCY_WINDOW_MS = 30 * 1000;
const recentAlerts = new Map(); // patientId -> timestamp

/**
 * POST /api/sos
 * Patient sends an SOS alert.
 * Persists to DB and broadcasts via Supabase Realtime to linked caretaker(s).
 */
router.post('/', requireRole('patient'), validateBody(schemas.createSOS), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { location, message } = req.body;

        // Idempotency check — prevent rapid duplicate taps
        const lastAlert = recentAlerts.get(user.id);
        if (lastAlert && (Date.now() - lastAlert) < IDEMPOTENCY_WINDOW_MS) {
            return res.status(200).json({
                message: 'Your SOS alert has already been sent. Help is on the way.',
                code: 'ALREADY_SENT',
                duplicate: true
            });
        }

        // Who, if anyone, is actually going to see this?
        //
        // The response used to say "your caretaker has been notified"
        // unconditionally. For an unassigned patient that is a false
        // reassurance at the exact moment it matters most — someone in trouble
        // would stop looking for help believing it was already coming. The
        // alert is still recorded either way, but the message tells the truth.
        const { data: profile } = await supabaseAdmin
            .from('profiles')
            .select('emergency_contact')
            .eq('id', user.id)
            .single();

        // Read from care_relationships, not profiles.caretaker_id. The claim
        // flow only ever writes the former, so the legacy column is null for
        // every patient assigned since that change — and this would have told
        // someone mid-emergency that nobody was coming when a caretaker was in
        // fact assigned and being alerted.
        const { count: caretakerCount } = await supabaseAdmin
            .from('care_relationships')
            .select('id', { count: 'exact', head: true })
            .eq('patient_id', user.id);

        const hasCaretaker = (caretakerCount || 0) > 0;

        // Persist the alert
        const insertData = {
            patient_id: user.id,
            location: location || null,
            message: message || 'Emergency SOS triggered',
            status: 'active'
        };

        const { data, error } = await supabaseAdmin
            .from('sos_alerts')
            .insert(insertData)
            .select('*, patient:patient_id(full_name, phone)')
            .single();

        if (error) {
            console.error('SOS insert error:', error);
            return res.status(500).json({
                error: 'Could not send SOS. Please try again or call for help directly.',
                code: 'SOS_FAILED'
            });
        }

        // Mark this alert for idempotency
        recentAlerts.set(user.id, Date.now());

        // Cleanup old entries periodically
        if (recentAlerts.size > 1000) {
            const now = Date.now();
            for (const [key, val] of recentAlerts) {
                if (now - val > IDEMPOTENCY_WINDOW_MS * 2) {
                    recentAlerts.delete(key);
                }
            }
        }

        // Broadcast via Supabase Realtime channel for instant caretaker notification
        try {
            const channel = supabaseAdmin.channel('sos-alerts');
            await channel.send({
                type: 'broadcast',
                event: 'new-sos',
                payload: {
                    alert_id: data.id,
                    patient_id: user.id,
                    patient_name: data.patient?.full_name || 'Patient',
                    location: location || null,
                    message: insertData.message,
                    created_at: data.created_at
                }
            });
            supabaseAdmin.removeChannel(channel);
        } catch (realtimeErr) {
            // Non-fatal — alert is already persisted
            console.error('Realtime broadcast failed (alert still saved):', realtimeErr.message);
        }

        res.status(201).json({
            message: hasCaretaker
                ? 'SOS alert sent. Your caretaker has been notified.'
                : 'Your alert has been recorded, but nobody is assigned to look after you yet. Please call someone directly.',
            delivered: hasCaretaker,
            emergency_contact: hasCaretaker ? null : (profile?.emergency_contact || null),
            alert: data,
            code: hasCaretaker ? 'SOS_SENT' : 'SOS_NO_CARETAKER'
        });
    } catch (err) {
        console.error('Create SOS error:', err);
        res.status(500).json({
            error: 'Could not send SOS. Please try again or call for help directly.',
            code: 'SOS_ERROR'
        });
    }
});

/**
 * GET /api/sos
 * List SOS alerts. Patients see their own, caretakers see linked patients'.
 */
router.get('/', validateQuery(schemas.listSosQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { status, patient_id, resolved } = req.query;

        let query = supabaseAdmin
            .from('sos_alerts')
            .select('*, patient:patient_id(full_name, phone)')
            .order('created_at', { ascending: false });

        // Filter by status (new enum) or resolved (legacy boolean)
        if (status) {
            query = query.eq('status', status);
        } else if (resolved !== undefined) {
            query = query.eq('resolved', resolved === 'true');
        }

        if (user.role === 'patient') {
            query = query.eq('patient_id', user.id);
        } else {
            if (patient_id) {
                if (!await isAssignedCaretaker(supabaseAdmin, user.id, patient_id)) {
                    return res.status(403).json({
                        error: 'Patient not assigned to you',
                        code: 'NOT_AUTHORIZED'
                    });
                }
                query = query.eq('patient_id', patient_id);
            } else {
                const { data: patients } = await supabaseAdmin
                    .from('care_relationships')
                    .select('patient_id')
                    .eq('caretaker_id', user.id);

                const patientIds = patients?.map(p => p.patient_id) || [];
                if (patientIds.length > 0) {
                    query = query.in('patient_id', patientIds);
                } else {
                    return res.json({ alerts: [] });
                }
            }
        }

        const { data, error } = await query;

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ alerts: data });
    } catch (err) {
        console.error('Get SOS alerts error:', err);
        res.status(500).json({
            error: 'Failed to fetch SOS alerts',
            code: 'INTERNAL_ERROR'
        });
    }
});

/**
 * PATCH /api/sos/:id/acknowledge
 * Caretaker acknowledges an SOS alert (status: active → acknowledged).
 */
router.patch('/:id/acknowledge', requireRole('caretaker'), validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data: alert } = await supabaseAdmin
            .from('sos_alerts')
            .select('patient_id, status')
            .eq('id', id)
            .single();

        if (!alert) {
            return res.status(404).json({ error: 'SOS alert not found', code: 'NOT_FOUND' });
        }

        // Verify caretaker owns this patient
        const patient = await isAssignedCaretaker(supabaseAdmin, user.id, alert.patient_id)
            ? { id: alert.patient_id }
            : null;

        if (!patient) {
            return res.status(403).json({
                error: 'Not authorized to manage this alert',
                code: 'NOT_AUTHORIZED'
            });
        }

        const { data, error } = await supabaseAdmin
            .from('sos_alerts')
            .update({ status: 'acknowledged' })
            .eq('id', id)
            .select()
            .single();

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ message: 'SOS alert acknowledged', alert: data });
    } catch (err) {
        console.error('Acknowledge SOS error:', err);
        res.status(500).json({ error: 'Failed to acknowledge SOS alert', code: 'INTERNAL_ERROR' });
    }
});

/**
 * PATCH /api/sos/:id/resolve
 * Caretaker resolves an SOS alert (status: any → resolved).
 */
router.patch('/:id/resolve', requireRole('caretaker'), validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data: alert } = await supabaseAdmin
            .from('sos_alerts')
            .select('patient_id')
            .eq('id', id)
            .single();

        if (!alert) {
            return res.status(404).json({ error: 'SOS alert not found', code: 'NOT_FOUND' });
        }

        const patient = await isAssignedCaretaker(supabaseAdmin, user.id, alert.patient_id)
            ? { id: alert.patient_id }
            : null;

        if (!patient) {
            return res.status(403).json({
                error: 'Not authorized to resolve this alert',
                code: 'NOT_AUTHORIZED'
            });
        }

        const { data, error } = await supabaseAdmin
            .from('sos_alerts')
            .update({
                resolved: true,
                status: 'resolved',
                resolved_by: user.id,
                resolved_at: new Date().toISOString()
            })
            .eq('id', id)
            .select()
            .single();

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ message: 'SOS alert resolved', alert: data });
    } catch (err) {
        console.error('Resolve SOS error:', err);
        res.status(500).json({ error: 'Failed to resolve SOS alert', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
