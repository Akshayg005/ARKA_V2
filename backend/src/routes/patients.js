/**
 * The caretaker's roster.
 */
const express = require('express');
const { validate: isUuid } = require('uuid');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateQuery, schemas } = require('../middleware/validateInput');
const { dbFailure } = require('../utils/dbError');
const { syncCaretakerIntoAlbum, removeCaretakerFromAlbum } = require('../services/careLinkService');
const { getAvatarUrl } = require('../services/avatarService');
const { logFromRequest } = require('../utils/piiLog');
const router = express.Router();

/**
 * Whole years, or null when no date of birth is recorded.
 * Age rather than the date itself: it is what a caretaker checks a person
 * against ("Mum is 78"), and it does not hand out a security answer.
 */
function ageFrom(dateOfBirth) {
    if (!dateOfBirth) return null;

    const born = new Date(`${dateOfBirth}T00:00:00Z`);
    if (Number.isNaN(born.getTime())) return null;

    const now = new Date();
    let years = now.getUTCFullYear() - born.getUTCFullYear();
    const monthDelta = now.getUTCMonth() - born.getUTCMonth();
    if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < born.getUTCDate())) {
        years -= 1;
    }

    return years >= 0 && years < 130 ? years : null;
}

/**
 * The last two digits of a phone number, everything else hidden.
 * Someone who already has the number can confirm a match; someone who does not
 * gains nothing they could call.
 */
function maskPhone(phone) {
    if (!phone) return null;

    const digits = String(phone).replace(/\D/g, '');
    if (digits.length < 4) return null;

    return `••• ••• ${digits.slice(-2)}`;
}

/**
 * GET /api/patients
 * Patients assigned to the calling caretaker.
 */
router.get('/', requireRole('caretaker'), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;

        const { data, error } = await supabaseAdmin
            .from('care_relationships')
            .select(`
                relationship,
                care_notes,
                created_at,
                profiles:patient_id (
                    id, public_id, full_name, phone, emergency_contact, emergency_contact_name, emergency_contact_phone, created_at
                )
            `)
            .eq('caretaker_id', user.id);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        // One entry per person, not per link row.
        //
        // Two things went wrong here. A row whose embedded profile came back
        // null still produced an entry — `{...(null || {})}` spreads nothing, so
        // the dashboard rendered a card with no id and no name. And nothing
        // collapsed repeated links to the same patient, so any duplicate row
        // became a duplicate card.
        //
        // The unique constraint on (patient_id, caretaker_id) should make the
        // second impossible, but a roster that renders the same person three
        // times is a worse failure than one that quietly tolerates a bad row —
        // the caretaker cannot tell which card is real.
        const byPatient = new Map();

        for (const row of data || []) {
            const profile = row.profiles;
            if (!profile?.id) {
                console.warn('Skipping care relationship with no patient profile', {
                    caretakerId: user.id,
                    requestId: req.requestId
                });
                continue;
            }

            // Earliest link wins, so the relationship shown is the one the
            // caretaker recorded first rather than whichever row came back last.
            const existing = byPatient.get(profile.id);
            if (existing && existing.care_started_at <= row.created_at) continue;

            byPatient.set(profile.id, {
                ...profile,
                care_relationship: row.relationship,
                care_notes: row.care_notes,
                care_started_at: row.created_at
            });
        }

        const patients = [...byPatient.values()]
            .sort((a, b) => (a.full_name || '').localeCompare(b.full_name || ''));

        res.json({ patients });
    } catch (err) {
        console.error('List patients error:', err);
        res.status(500).json({ error: 'Failed to fetch patients', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/patients/lookup?public_id=ARKA-P-K7M2QX
 * The one patient holding that ID, for the assignment flow.
 *
 * This replaced a search by name, which was wrong in both directions. It missed
 * people — "Meena" does not match "Meenakshi", and a caretaker who cannot
 * remember the exact spelling of a name they have only heard has no way
 * forward. And it found too many: a list of strangers who happen to share a
 * name, with nothing on it to tell them apart, from which the caretaker was
 * invited to pick one and take over their care.
 *
 * The ID is the thing a patient can read out over a phone. It identifies
 * exactly one person, so the answer is a single record rather than a list, and
 * enough of that person is returned for the caretaker to confirm they have the
 * right one *before* claiming them.
 *
 * What comes back is deliberately not the whole profile. Knowing someone's ID
 * is not consent to read their address or their emergency contacts; it is only
 * enough to say "yes, that is Mum". So: the name, the photo, the age and a
 * masked phone number — everything you need to recognise a person you already
 * know, and nothing you could use against one you do not.
 */
router.get('/lookup', requireRole('caretaker'), validateQuery(schemas.patientLookupQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { public_id } = req.query;

        const { data: profile, error } = await supabaseAdmin
            .from('profiles')
            .select('id, public_id, full_name, role, phone, date_of_birth, avatar_path, created_at')
            .eq('public_id', public_id)
            .maybeSingle();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        // A caretaker's ID and a nonexistent one are answered identically. The
        // difference is not useful to whoever is typing, and confirming "that
        // ID belongs to a carer" turns this into an account-enumeration oracle.
        if (!profile || profile.role !== 'patient') {
            return res.status(404).json({
                error: 'No patient has that ID. Check it with them and try again.',
                code: 'NOT_FOUND'
            });
        }

        const [{ data: mine }, { count: carerCount }] = await Promise.all([
            supabaseAdmin
                .from('care_relationships')
                .select('id')
                .eq('patient_id', profile.id)
                .eq('caretaker_id', user.id)
                .maybeSingle(),
            supabaseAdmin
                .from('care_relationships')
                .select('id', { count: 'exact', head: true })
                .eq('patient_id', profile.id)
        ]);

        const avatarUrl = await getAvatarUrl(supabaseAdmin, profile.avatar_path);

        res.json({
            patient: {
                id: profile.id,
                public_id: profile.public_id,
                full_name: profile.full_name,
                avatar_url: avatarUrl,
                age: ageFrom(profile.date_of_birth),
                // Enough to check against a number you already have, never
                // enough to dial one you do not.
                phone_hint: maskPhone(profile.phone),
                member_since: profile.created_at
            },
            already_in_your_care: Boolean(mine),
            // How many people already look after them — but not who they are.
            // "Someone else is already caring for them" is a fact the caretaker
            // needs; the identity of that person is not theirs to have.
            caretaker_count: carerCount || 0
        });
    } catch (err) {
        console.error('Patient lookup error:', err);
        res.status(500).json({ error: 'Failed to look that patient up', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/patients/:id/claim
 * Take an unassigned patient into your care.
 */
router.post('/:id/claim', requireRole('caretaker'), validateBody(schemas.claimPatient), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        if (!isUuid(id)) {
            return res.status(422).json({ error: 'Invalid patient ID', code: 'VALIDATION_ERROR' });
        }

        const { data: patient } = await supabaseAdmin
            .from('profiles')
            .select('id, role')
            .eq('id', id)
            .single();

        if (!patient || patient.role !== 'patient') {
            return res.status(404).json({ error: 'Patient not found', code: 'NOT_FOUND' });
        }

        const { data: existing } = await supabaseAdmin
            .from('care_relationships')
            .select('id')
            .eq('patient_id', id)
            .eq('caretaker_id', user.id)
            .maybeSingle();

        if (existing) {
            return res.status(409).json({
                error: 'This patient is already in your care',
                code: 'ALREADY_ASSIGNED'
            });
        }

        const { data, error } = await supabaseAdmin
            .from('care_relationships')
            .insert({
                patient_id: id,
                caretaker_id: user.id,
                relationship: req.body.care_relationship || null
            })
            .select('relationship');

        if (error) return dbFailure(res, error, req.path, req.requestId);

        let face = { enrolled: false, reason: 'NOT_ATTEMPTED' };
        try {
            ({ face } = await syncCaretakerIntoAlbum(supabaseAdmin, {
                caretakerId: user.id,
                patientId: id,
                relation: req.body.care_relationship || null
            }));
        } catch (syncErr) {
            console.error('Album sync after claim failed:', syncErr.message);
        }

        logFromRequest(req, { subjectId: id, field: 'care_relationship', action: 'write' });

        const { data: patientData } = await supabaseAdmin
            .from('profiles')
            .select('id, public_id, full_name')
            .eq('id', id)
            .single();

        res.json({
            patient: patientData ? { ...patientData, care_relationship: req.body.care_relationship || null } : null,
            face_enrolment: face,
            message: 'Patient assigned to your care'
        });
    } catch (err) {
        console.error('Claim patient error:', err);
        res.status(500).json({ error: 'Failed to assign the patient', code: 'INTERNAL_ERROR' });
    }
});

/**
 * PATCH /api/patients/:id/care
 * The caretaker's own description of this relationship.
 */
router.patch('/:id/care', requireRole('caretaker'), validateBody(schemas.updateCareDetails), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        if (!isUuid(id)) {
            return res.status(422).json({ error: 'Invalid patient ID', code: 'VALIDATION_ERROR' });
        }

        const updates = {};
        if (req.body.care_relationship !== undefined) {
            updates.relationship = req.body.care_relationship || null;
        }
        if (req.body.care_notes !== undefined) {
            updates.care_notes = req.body.care_notes || null;
        }

        const { data, error } = await supabaseAdmin
            .from('care_relationships')
            .update(updates)
            .eq('patient_id', id)
            .eq('caretaker_id', user.id)
            .select('relationship, care_notes, profiles:patient_id(id, public_id, full_name)');

        if (error) return dbFailure(res, error, req.path, req.requestId);

        if (!data || data.length === 0) {
            return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
        }

        let face = { enrolled: false, reason: 'NOT_ATTEMPTED' };
        if (updates.relationship !== undefined) {
            try {
                ({ face } = await syncCaretakerIntoAlbum(supabaseAdmin, {
                    caretakerId: user.id,
                    patientId: id,
                    relation: updates.relationship
                }));
            } catch (syncErr) {
                console.error('Album sync after care update failed:', syncErr.message);
            }

            logFromRequest(req, { subjectId: id, field: 'care_relationship', action: 'write' });
        }

        const row = data[0];
        res.json({ 
            patient: { 
                ...row.profiles, 
                care_relationship: row.relationship, 
                care_notes: row.care_notes 
            }, 
            face_enrolment: face 
        });
    } catch (err) {
        console.error('Update care details error:', err);
        res.status(500).json({ error: 'Failed to save the care details', code: 'INTERNAL_ERROR' });
    }
});

/**
 * DELETE /api/patients/:id/claim
 * Step back from a patient's care.
 */
router.delete('/:id/claim', requireRole('caretaker'), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        if (!isUuid(id)) {
            return res.status(422).json({ error: 'Invalid patient ID', code: 'VALIDATION_ERROR' });
        }

        const { data, error } = await supabaseAdmin
            .from('care_relationships')
            .delete()
            .eq('patient_id', id)
            .eq('caretaker_id', user.id)
            .select('id');

        if (error) return dbFailure(res, error, req.path, req.requestId);

        if (!data || data.length === 0) {
            return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
        }

        await removeCaretakerFromAlbum(supabaseAdmin, { caretakerId: user.id, patientId: id });
        logFromRequest(req, { subjectId: id, field: 'care_relationship', action: 'write' });

        res.json({ message: 'You are no longer looking after this patient', code: 'RELEASED' });
    } catch (err) {
        console.error('Release patient error:', err);
        res.status(500).json({ error: 'Failed to release the patient', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/patients/:id/activity
 * Get aggregated activity feed for a patient.
 */
router.get('/:id/activity', requireRole('caretaker'), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        if (!isUuid(id)) {
            return res.status(422).json({ error: 'Invalid patient ID', code: 'VALIDATION_ERROR' });
        }

        // Verify assignment
        const { data: assignment } = await supabaseAdmin
            .from('care_relationships')
            .select('id')
            .eq('patient_id', id)
            .eq('caretaker_id', user.id)
            .single();

        if (!assignment) {
            return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
        }

        const today = new Date().toISOString().slice(0, 10);

        // Fetch location history (latest 5).
        //
        // This used to embed `geofence_events(event_type)`. No such table has
        // ever existed — the breach table is `geofence_breaches` — so PostgREST
        // rejected the whole select, `data` came back undefined, and the `|| []`
        // below turned that into "no location data" on every dashboard. The
        // caretaker's most important panel was empty and nothing logged an
        // error.
        const locationQuery = supabaseAdmin
            .from('location_history')
            .select('id, lat, lng, accuracy, created_at')
            .eq('patient_id', id)
            .order('created_at', { ascending: false })
            .limit(5);

        // Fetch today's medications
        const medsQuery = supabaseAdmin
            .from('medication_doses')
            .select('id, medication_id, scheduled_time, taken_at, status, medications(name, dosage)')
            .eq('patient_id', id)
            .eq('dose_date', today);

        // Fetch recent recognition logs
        const recQuery = supabaseAdmin
            .from('recognition_logs')
            .select('id, created_at, matched, confidence, person_id, people(name)')
            .eq('patient_id', id)
            .order('created_at', { ascending: false })
            .limit(10);

        // Fetch other caretakers
        const carersQuery = supabaseAdmin
            .from('care_relationships')
            .select('relationship, profiles:caretaker_id(full_name, phone)')
            .eq('patient_id', id)
            .neq('caretaker_id', user.id);

        // Safe zones, so the dashboard can say whether the patient is inside one
        // rather than only printing coordinates a caretaker has to interpret.
        const zonesQuery = supabaseAdmin
            .from('safe_zones')
            .select('id, name, center_lat, center_lng, radius_meters')
            .eq('patient_id', id)
            .eq('is_active', true);

        const breachesQuery = supabaseAdmin
            .from('geofence_breaches')
            .select('id, breach_type, location, acknowledged, created_at')
            .eq('patient_id', id)
            .eq('acknowledged', false)
            .order('created_at', { ascending: false })
            .limit(5);

        const [
            locationsRes,
            medicationsRes,
            recognitionsRes,
            caretakersRes,
            zonesRes,
            breachesRes
        ] = await Promise.all([
            locationQuery, medsQuery, recQuery, carersQuery, zonesQuery, breachesQuery
        ]);

        // Each part is reported rather than silently coerced to an empty list.
        // A query that fails should look different from one that legitimately
        // found nothing — conflating the two is what hid the broken location
        // select for as long as it did.
        const parts = {
            locations: locationsRes,
            medications: medicationsRes,
            recognitions: recognitionsRes,
            other_caretakers: caretakersRes,
            safe_zones: zonesRes,
            open_breaches: breachesRes
        };

        const payload = {};
        const failed = [];
        for (const [key, result] of Object.entries(parts)) {
            if (result?.error) {
                console.error(`Activity feed: ${key} query failed`, result.error);
                failed.push(key);
                payload[key] = [];
            } else {
                payload[key] = result?.data || [];
            }
        }

        const latest = payload.locations[0] || null;
        payload.current_location = latest;
        payload.in_safe_zone = latest ? isInsideAnyZone(latest, payload.safe_zones) : null;
        // The client can tell "nothing to report" from "we could not look".
        payload.unavailable = failed;

        res.json(payload);

    } catch (err) {
        console.error('Activity feed error:', err);
        res.status(500).json({ error: 'Failed to fetch activity feed', code: 'INTERNAL_ERROR' });
    }
});

/**
 * Distance in metres between two points (Haversine).
 * Duplicated from the geofence router deliberately: both are small, and a
 * shared helper module for one formula is not worth the indirection.
 */
function haversineDistance(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = deg => deg * (Math.PI / 180);
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Which safe zone, if any, a position falls inside.
 * Returns the zone's name, or null when outside every zone. `null` is also
 * returned when no zones are configured — "not being tracked" and "outside"
 * are different states and the dashboard words them differently.
 */
function isInsideAnyZone(position, zones) {
    if (!zones || zones.length === 0) return null;

    for (const zone of zones) {
        const distance = haversineDistance(
            position.lat, position.lng, zone.center_lat, zone.center_lng
        );
        if (distance <= zone.radius_meters) return zone.name;
    }
    return false;
}

module.exports = router;
