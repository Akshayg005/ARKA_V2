const express = require('express');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateParams, validateQuery, schemas } = require('../middleware/validateInput');
const { isAssignedCaretaker } = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

// How long an unacknowledged breach suppresses duplicate alerts for the same
// patient. Long enough to stop poll-driven spam, short enough that a genuine
// second excursion still raises a fresh alert.
const BREACH_COOLDOWN_MS = 10 * 60 * 1000;

// Create safe zone
router.post('/zones', requireRole('caretaker'), validateBody(schemas.createZone), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { patient_id, name, center_lat, center_lng, radius_meters = 100 } = req.body;

        // Verify patient assignment
        if (!await isAssignedCaretaker(supabaseAdmin, user.id, patient_id)) {
            return res.status(403).json({ error: 'Patient not assigned to you' });
        }

        const { data, error } = await supabaseAdmin
            .from('safe_zones')
            .insert({
                patient_id,
                name,
                center_lat,
                center_lng,
                radius_meters,
                created_by: user.id
            })
            .select()
            .single();

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.status(201).json({ zone: data });
    } catch (err) {
        console.error('Create zone error:', err);
        res.status(500).json({ error: 'Failed to create safe zone' });
    }
});

// List safe zones for patient
router.get('/zones/:patientId', validateParams(schemas.patientIdParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { patientId } = req.params;

        // Verify access
        if (user.role === 'patient' && user.id !== patientId) {
            return res.status(403).json({ error: 'Access denied' });
        }

        if (user.role === 'caretaker' && !await isAssignedCaretaker(supabaseAdmin, user.id, patientId)) {
            return res.status(403).json({ error: 'Patient not assigned to you' });
        }

        const { data, error } = await supabaseAdmin
            .from('safe_zones')
            .select('*')
            .eq('patient_id', patientId)
            .eq('is_active', true)
            .order('created_at', { ascending: false });

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ zones: data });
    } catch (err) {
        console.error('List zones error:', err);
        res.status(500).json({ error: 'Failed to fetch safe zones' });
    }
});

// Delete safe zone — with ownership verification
router.delete('/zones/:zoneId', requireRole('caretaker'), validateParams(schemas.zoneIdParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { zoneId } = req.params;

        // First fetch the zone to verify ownership
        const { data: zone } = await supabaseAdmin
            .from('safe_zones')
            .select('id, patient_id')
            .eq('id', zoneId)
            .single();

        if (!zone) {
            return res.status(404).json({ error: 'Zone not found', code: 'NOT_FOUND' });
        }

        // Verify caretaker owns this patient
        if (!await isAssignedCaretaker(supabaseAdmin, user.id, zone.patient_id)) {
            return res.status(403).json({
                error: 'Not authorized to delete this zone',
                code: 'NOT_AUTHORIZED'
            });
        }

        const { error } = await supabaseAdmin
            .from('safe_zones')
            .delete()
            .eq('id', zoneId);

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ message: 'Zone deleted', code: 'DELETED' });
    } catch (err) {
        console.error('Delete zone error:', err);
        res.status(500).json({ error: 'Failed to delete zone', code: 'INTERNAL_ERROR' });
    }
});

// Check location against safe zones
router.post('/check-location', requireRole('patient'), validateBody(schemas.checkLocation), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { lat, lng, accuracy } = req.body;

        // Save location to history
        await supabaseAdmin
            .from('location_history')
            .insert({
                patient_id: user.id,
                lat,
                lng,
                accuracy
            });

        // Get active safe zones
        const { data: zones } = await supabaseAdmin
            .from('safe_zones')
            .select('*')
            .eq('patient_id', user.id)
            .eq('is_active', true);

        if (!zones || zones.length === 0) {
            return res.json({
                in_safe_zone: true,
                message: 'No safe zones configured'
            });
        }

        // Check if in any safe zone using Haversine
        let inSafeZone = false;
        let currentZone = null;

        for (const zone of zones) {
            const distance = haversineDistance(
                lat, lng,
                zone.center_lat, zone.center_lng
            );

            if (distance <= zone.radius_meters) {
                inSafeZone = true;
                currentZone = zone;
                break;
            }
        }

        // If outside all safe zones, create breach alert.
        // The client polls this endpoint continuously, so a patient who stays
        // outside would otherwise mint a breach *and* an SOS on every ping —
        // flooding the table and burying the caretaker's real alerts. One open
        // breach per excursion is enough; it re-arms once acknowledged or after
        // the cooldown.
        let breachRecorded = false;
        if (!inSafeZone) {
            const cooldownStart = new Date(Date.now() - BREACH_COOLDOWN_MS).toISOString();

            const { data: openBreach } = await supabaseAdmin
                .from('geofence_breaches')
                .select('id')
                .eq('patient_id', user.id)
                .eq('acknowledged', false)
                .gte('created_at', cooldownStart)
                .limit(1)
                .maybeSingle();

            if (!openBreach) {
                await supabaseAdmin
                    .from('geofence_breaches')
                    .insert({
                        patient_id: user.id,
                        breach_type: 'exit',
                        location: { lat, lng, accuracy }
                    });

                // Also create SOS alert
                await supabaseAdmin
                    .from('sos_alerts')
                    .insert({
                        patient_id: user.id,
                        location: { lat, lng },
                        message: 'Patient left safe zone',
                        status: 'active'
                    });

                breachRecorded = true;
            }
        }

        res.json({
            in_safe_zone: inSafeZone,
            current_zone: currentZone?.name || null,
            breach_recorded: breachRecorded,
            location: { lat, lng }
        });
    } catch (err) {
        console.error('Check location error:', err);
        res.status(500).json({ error: 'Failed to check location' });
    }
});

// Get breach alerts
router.get('/breaches', validateQuery(schemas.listBreachesQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { acknowledged, patient_id } = req.query;

        let query = supabaseAdmin
            .from('geofence_breaches')
            .select('*, zone:zone_id(name)')
            .order('created_at', { ascending: false })
            .limit(50);

        if (acknowledged !== undefined) {
            query = query.eq('acknowledged', acknowledged === 'true');
        }

        if (user.role === 'patient') {
            query = query.eq('patient_id', user.id);
        } else if (patient_id) {
            if (!await isAssignedCaretaker(supabaseAdmin, user.id, patient_id)) {
                return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
            }
            query = query.eq('patient_id', patient_id);
        } else {
            const { data: patients } = await supabaseAdmin
                .from('care_relationships')
                .select('patient_id')
                .eq('caretaker_id', user.id);

            const patientIds = patients?.map(p => p.patient_id) || [];
            if (patientIds.length === 0) return res.json({ breaches: [] });
            query = query.in('patient_id', patientIds);
        }

        const { data, error } = await query;

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ breaches: data });
    } catch (err) {
        console.error('Get breaches error:', err);
        res.status(500).json({ error: 'Failed to fetch breaches' });
    }
});

// Acknowledge breach
router.patch('/breaches/:id/acknowledge', requireRole('caretaker'), validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data: breach } = await supabaseAdmin
            .from('geofence_breaches')
            .select('patient_id')
            .eq('id', id)
            .single();

        if (!breach) {
            return res.status(404).json({ error: 'Breach not found', code: 'NOT_FOUND' });
        }

        if (!await isAssignedCaretaker(supabaseAdmin, user.id, breach.patient_id)) {
            return res.status(403).json({ error: 'Not authorized to acknowledge this breach', code: 'NOT_AUTHORIZED' });
        }

        const { data, error } = await supabaseAdmin
            .from('geofence_breaches')
            .update({
                acknowledged: true,
                acknowledged_by: user.id,
                acknowledged_at: new Date().toISOString()
            })
            .eq('id', id)
            .select()
            .single();

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ breach: data });
    } catch (err) {
        console.error('Acknowledge breach error:', err);
        res.status(500).json({ error: 'Failed to acknowledge breach' });
    }
});

// Get location history
router.get('/history/:patientId', validateParams(schemas.patientIdParam), validateQuery(schemas.historyQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { patientId } = req.params;
        // limit is already coerced and clamped to 1..1000 by historyQuery
        const { limit } = req.query;

        if (user.role === 'patient' && user.id !== patientId) {
            return res.status(403).json({ error: 'Access denied' });
        }

        if (user.role === 'caretaker' && !await isAssignedCaretaker(supabaseAdmin, user.id, patientId)) {
            return res.status(403).json({ error: 'Patient not assigned to you' });
        }

        const { data, error } = await supabaseAdmin
            .from('location_history')
            .select('*')
            .eq('patient_id', patientId)
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ history: data });
    } catch (err) {
        console.error('Get history error:', err);
        res.status(500).json({ error: 'Failed to fetch location history' });
    }
});

// Haversine formula for distance calculation
function haversineDistance(lat1, lng1, lat2, lng2) {
    const R = 6371000; // Earth radius in meters
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function toRad(deg) {
    return deg * (Math.PI / 180);
}

module.exports = router;
