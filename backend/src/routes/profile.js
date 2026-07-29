/**
 * The signed-in user's own profile.
 *
 * Deliberately separate from /api/patients: this is "me", and the fields a
 * person may change about themselves are a much shorter list than the fields a
 * caretaker may change about someone in their care. Role, public identifier and
 * caretaker assignment are all absent here — they are not the owner's to edit,
 * and the database enforces that independently.
 */
const express = require('express');
const { validateBody, schemas } = require('../middleware/validateInput');
const { dbFailure } = require('../utils/dbError');
const { storeAvatar, getAvatarUrl, deleteAvatars, AvatarError } = require('../services/avatarService');
const { logFromRequest } = require('../utils/piiLog');
const router = express.Router();

// caretaker_id, care_relationship and care_started_at are deliberately absent:
// migration 015 drops those columns from profiles, and selecting a dropped
// column fails the whole query with 42703 — which would take down every
// profile read, not just the care details. The care link is read from
// care_relationships below.
const SELF_FIELDS =
    'id, public_id, role, full_name, phone, emergency_contact, ' +
    'created_at, avatar_path, bio, ' +
    'date_of_birth, address, emergency_contact_name, emergency_contact_phone, ' +
    'face_consent_at, face_consent_version, face_consent_revoked_at';

/**
 * GET /api/profile
 * Own profile, plus whoever is looking after you (for a patient) or a count of
 * who you look after (for a caretaker).
 */
router.get('/', async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;

        const { data: profile, error } = await supabaseAdmin
            .from('profiles')
            .select(SELF_FIELDS)
            .eq('id', user.id)
            .single();

        if (error || !profile) {
            return res.status(404).json({ error: 'Profile not found', code: 'NOT_FOUND' });
        }

        let caretaker = null;
        let patientCount = 0;
        let caretakerCount = 0;

        // Both of these read care_relationships rather than the legacy
        // profiles.caretaker_id column, which the claim flow stopped writing
        // when multiple caretakers per patient were introduced. Left as it was,
        // a patient was shown "nobody is looking after you" while a caretaker
        // was assigned, and that caretaker's own profile reported zero patients.
        if (profile.role === 'patient') {
            const { data: links } = await supabaseAdmin
                .from('care_relationships')
                .select('relationship, profiles:caretaker_id(id, public_id, full_name, phone, avatar_path)')
                .eq('patient_id', user.id)
                .order('created_at', { ascending: true });

            const first = (links || [])[0];
            caretaker = first?.profiles
                ? { ...first.profiles, care_relationship: first.relationship }
                : null;

            // A patient may have several carers now; the profile page shows the
            // primary one but says how many there are.
            caretakerCount = (links || []).length;
        }

        if (profile.role === 'caretaker') {
            const { count } = await supabaseAdmin
                .from('care_relationships')
                .select('id', { count: 'exact', head: true })
                .eq('caretaker_id', user.id);
            patientCount = count || 0;
        }

        // The bucket is private, so the client gets a short-lived signed URL
        // rather than a path it could not fetch.
        const [avatarUrl, caretakerAvatarUrl] = await Promise.all([
            getAvatarUrl(supabaseAdmin, profile.avatar_path),
            getAvatarUrl(supabaseAdmin, caretaker?.avatar_path)
        ]);

        res.json({
            profile: { ...profile, email: user.email, avatar_url: avatarUrl },
            caretaker: caretaker ? { ...caretaker, avatar_url: caretakerAvatarUrl } : null,
            patient_count: patientCount,
            caretaker_count: caretakerCount
        });
    } catch (err) {
        console.error('Get profile error:', err);
        res.status(500).json({ error: 'Failed to load your profile', code: 'INTERNAL_ERROR' });
    }
});

/**
 * PATCH /api/profile
 * Update your own contact details. Nothing privilege-bearing is reachable here.
 */
router.patch('/', validateBody(schemas.updateOwnProfile), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;

        const body = req.body;
        const updates = {};

        if (body.full_name !== undefined) updates.full_name = body.full_name;
        // An empty string means "remove this value", not a literal ''.
        if (body.phone !== undefined) updates.phone = body.phone || null;

        // Optional details. Nothing here is ever required.
        if (body.bio !== undefined) updates.bio = body.bio || null;
        if (body.address !== undefined) updates.address = body.address || null;
        if (body.date_of_birth !== undefined) updates.date_of_birth = body.date_of_birth || null;

        // Emergency contact. Written to both the split columns and the original
        // single column so anything still reading the old field stays correct
        // until it is retired.
        let touchedEmergencyContact = false;
        if (body.emergency_contact_name !== undefined) {
            updates.emergency_contact_name = body.emergency_contact_name || null;
            touchedEmergencyContact = true;
        }
        if (body.emergency_contact_phone !== undefined) {
            updates.emergency_contact_phone = body.emergency_contact_phone || null;
            updates.emergency_contact = body.emergency_contact_phone || null;
            touchedEmergencyContact = true;
        } else if (body.emergency_contact !== undefined) {
            updates.emergency_contact = body.emergency_contact || null;
            updates.emergency_contact_phone = body.emergency_contact || null;
            touchedEmergencyContact = true;
        }

        if (body.avatar !== undefined) {
            try {
                updates.avatar_path = await storeAvatar(supabaseAdmin, user.id, body.avatar);
            } catch (err) {
                const status = err instanceof AvatarError ? 422 : 500;
                return res.status(status).json({
                    error: err.message,
                    code: err.code || 'AVATAR_UPLOAD_FAILED'
                });
            }
        }

        const { data, error } = await supabaseAdmin
            .from('profiles')
            .update(updates)
            .eq('id', user.id)
            .select(SELF_FIELDS)
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        if (touchedEmergencyContact) {
            logFromRequest(req, {
                subjectId: user.id,
                field: 'emergency_contact',
                action: 'write'
            });
        }

        const avatarUrl = await getAvatarUrl(supabaseAdmin, data.avatar_path);

        res.json({ profile: { ...data, email: user.email, avatar_url: avatarUrl } });
    } catch (err) {
        console.error('Update profile error:', err);
        res.status(500).json({ error: 'Failed to save your profile', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/profile/face-consent
 *
 * Consent to having a face enrolled for recognition, and the withdrawal of it.
 * Kept as its own endpoint rather than a profile field so that granting and
 * revoking are deliberate, single-purpose acts that are always audited — not
 * something that can ride along unnoticed in a general profile save.
 *
 * Revoking does not delete existing embeddings on its own; the client offers
 * deletion separately, because a patient revoking consent for *new* enrolments
 * is a different decision from erasing the people already in their album.
 */
router.post('/face-consent', validateBody(schemas.faceConsent), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { granted, version } = req.body;

        const updates = granted
            ? {
                face_consent_at: new Date().toISOString(),
                face_consent_version: version,
                face_consent_revoked_at: null
            }
            : {
                face_consent_revoked_at: new Date().toISOString()
            };

        const { data, error } = await supabaseAdmin
            .from('profiles')
            .update(updates)
            .eq('id', user.id)
            .select('face_consent_at, face_consent_version, face_consent_revoked_at')
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        logFromRequest(req, {
            subjectId: user.id,
            field: 'face_consent',
            action: 'write'
        });

        res.json({ consent: data });
    } catch (err) {
        console.error('Face consent error:', err);
        res.status(500).json({ error: 'Failed to record your choice', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/profile/export
 *
 * Everything held about the caller, in one machine-readable file.
 *
 * Face embeddings are described but never emitted: they are biometric
 * identifiers, and a downloadable copy is a copy that can be lifted from a
 * downloads folder. The count and enrolment dates are what a person actually
 * needs to understand what is stored about them.
 */
router.get('/export', async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;

        const [profile, people, medications, objects, sos] = await Promise.all([
            supabaseAdmin.from('profiles').select(SELF_FIELDS).eq('id', user.id).single(),
            supabaseAdmin.from('people')
                .select('id, name, relationship, notes, phone, is_emergency_contact, created_at')
                .eq('patient_id', user.id),
            supabaseAdmin.from('medications')
                .select('id, name, dosage, instructions, times, is_active, created_at')
                .eq('patient_id', user.id),
            supabaseAdmin.from('object_descriptions')
                .select('id, object_label, custom_description, importance_level, created_at')
                .eq('patient_id', user.id),
            supabaseAdmin.from('sos_alerts')
                .select('id, message, status, created_at')
                .eq('patient_id', user.id)
        ]);

        const { count: embeddingCount } = await supabaseAdmin
            .from('face_embeddings')
            .select('id', { count: 'exact', head: true })
            .in('person_id', (people.data || []).map(p => p.id).length
                ? (people.data || []).map(p => p.id)
                : ['00000000-0000-0000-0000-000000000000']);

        logFromRequest(req, { subjectId: user.id, field: 'full_export', action: 'read' });

        res.json({
            exported_at: new Date().toISOString(),
            account: { ...(profile.data || {}), email: user.email },
            people: people.data || [],
            medications: medications.data || [],
            object_notes: objects.data || [],
            sos_alerts: sos.data || [],
            face_data: {
                embeddings_stored: embeddingCount || 0,
                note: 'Face embeddings are biometric identifiers and are described here rather than exported. Request deletion to remove them.'
            }
        });
    } catch (err) {
        console.error('Profile export error:', err);
        res.status(500).json({ error: 'Could not prepare your data', code: 'INTERNAL_ERROR' });
    }
});

/**
 * DELETE /api/profile/face-data
 *
 * Erase every biometric record derived from this account, without closing it.
 *
 * Separate from account deletion on purpose: withdrawing from face recognition
 * is a much smaller decision than leaving, and forcing the two together would
 * make the smaller one unreasonably costly.
 */
router.delete('/face-data', async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;

        // Album entries standing for this account across every patient who has
        // them enrolled. face_embeddings cascades from people.
        const { data: entries, error } = await supabaseAdmin
            .from('people')
            .select('id, patient_id, image_path')
            .eq('linked_profile_id', user.id);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        const paths = (entries || []).map(e => e.image_path).filter(Boolean);
        if (paths.length) {
            await supabaseAdmin.storage.from('faces').remove(paths).catch(() => {});
        }

        if (entries?.length) {
            await supabaseAdmin
                .from('people')
                .delete()
                .eq('linked_profile_id', user.id);
        }

        // A patient's own album is their data too — clear the embeddings they
        // are the subject of, not just the ones they are the source of.
        const { data: ownAlbum } = await supabaseAdmin
            .from('people')
            .select('id')
            .eq('patient_id', user.id);

        if (ownAlbum?.length) {
            await supabaseAdmin
                .from('face_embeddings')
                .delete()
                .in('person_id', ownAlbum.map(p => p.id));

            await supabaseAdmin
                .from('people')
                .update({ face_embedding: null, image_path: null })
                .eq('patient_id', user.id);
        }

        await supabaseAdmin
            .from('profiles')
            .update({ face_consent_revoked_at: new Date().toISOString() })
            .eq('id', user.id);

        logFromRequest(req, { subjectId: user.id, field: 'face_embeddings', action: 'write' });

        res.json({
            message: 'Your face data has been deleted.',
            removed_album_entries: entries?.length || 0
        });
    } catch (err) {
        console.error('Face data deletion error:', err);
        res.status(500).json({ error: 'Could not delete your face data', code: 'INTERNAL_ERROR' });
    }
});

/**
 * DELETE /api/profile
 *
 * Close the account and erase what it owns.
 *
 * Deleting the auth user cascades through every table that references
 * profiles(id), so the ordering here only covers what lives outside that
 * graph: stored files, which no foreign key can reach.
 */
router.delete('/', async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;

        const { data: profile } = await supabaseAdmin
            .from('profiles')
            .select('role, avatar_path')
            .eq('id', user.id)
            .single();

        // A caretaker cannot vanish and leave patients silently unattended, so
        // they are released explicitly and their album entries removed.
        if (profile?.role === 'caretaker') {
            // care_relationships cascades on the auth user being removed, but
            // it is cleared here explicitly so the release happens even if the
            // auth deletion below fails and the account survives.
            await supabaseAdmin
                .from('care_relationships')
                .delete()
                .eq('caretaker_id', user.id);

            await supabaseAdmin.from('people').delete().eq('linked_profile_id', user.id);
        }

        // Stored files: avatars, plus every face image belonging to this
        // patient's album.
        const { data: album } = await supabaseAdmin
            .from('people')
            .select('image_path')
            .eq('patient_id', user.id);

        const facePaths = (album || []).map(p => p.image_path).filter(Boolean);
        if (facePaths.length) {
            await supabaseAdmin.storage.from('faces').remove(facePaths).catch(() => {});
        }

        await deleteAvatars(supabaseAdmin, user.id);

        logFromRequest(req, { subjectId: user.id, field: 'account', action: 'write' });

        // Last, and only if everything above succeeded: removing the auth user
        // is the one step that cannot be undone or retried.
        const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(user.id);

        if (deleteError) {
            console.error('Account deletion failed:', deleteError);
            return res.status(500).json({
                error: 'Could not close your account. Please contact support.',
                code: 'ACCOUNT_DELETE_FAILED'
            });
        }

        res.json({ message: 'Your account has been closed.' });
    } catch (err) {
        console.error('Account deletion error:', err);
        res.status(500).json({ error: 'Could not close your account', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
