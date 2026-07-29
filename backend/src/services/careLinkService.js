/**
 * The bridge between a caretaker's account and a patient's recognisable album.
 *
 * Relation used to live in two places that never met. `profiles.care_relationship`
 * recorded what a caretaker declared themselves to be; `people.relationship` is
 * what face recognition actually speaks aloud. A caretaker's own face was never
 * in the patient's album at all, so a patient asking "who is this" could never
 * be told "your daughter" — the system knew it, and had no way to say it.
 *
 * Linking now writes through: declaring a relation puts the caretaker into the
 * patient's album, with their name, their relation, and an embedding of the
 * photo they signed up with.
 */
const { v4: uuidv4 } = require('uuid');
const mlService = require('./mlService');

const AVATAR_BUCKET = 'avatars';
const FACES_BUCKET = 'faces';

/** True when this account has agreed to face enrolment and not withdrawn. */
function hasFaceConsent(profile) {
    return Boolean(profile?.face_consent_at) && !profile?.face_consent_revoked_at;
}

/**
 * Create or update the album entry standing for this caretaker.
 *
 * Keyed on (patient_id, linked_profile_id), so re-linking or renaming updates
 * the same row rather than leaving the patient with two entries for one person.
 */
async function upsertAlbumEntry(supabaseAdmin, { caretakerId, patientId, caretaker, relation }) {
    const { data: existing } = await supabaseAdmin
        .from('people')
        .select('id')
        .eq('patient_id', patientId)
        .eq('linked_profile_id', caretakerId)
        .maybeSingle();

    const fields = {
        patient_id: patientId,
        linked_profile_id: caretakerId,
        name: caretaker.full_name,
        relationship: relation || null,
        phone: caretaker.phone || null,
        created_by: caretakerId
    };

    if (existing) {
        const { data, error } = await supabaseAdmin
            .from('people')
            .update({
                name: fields.name,
                relationship: fields.relationship,
                phone: fields.phone
            })
            .eq('id', existing.id)
            .select('id')
            .single();

        if (error) throw error;
        return { personId: data.id, created: false };
    }

    const { data, error } = await supabaseAdmin
        .from('people')
        .insert(fields)
        .select('id')
        .single();

    if (error) throw error;
    return { personId: data.id, created: true };
}

/**
 * Cosine distance between two equal-length vectors. Lower is more alike.
 * Mirrors the measure the recognition search uses, so "duplicate" here means
 * the same thing it will mean at match time.
 */
function cosineDistance(a, b) {
    let dot = 0;
    let magA = 0;
    let magB = 0;

    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        magA += a[i] * a[i];
        magB += b[i] * b[i];
    }

    const denominator = Math.sqrt(magA) * Math.sqrt(magB);
    return denominator === 0 ? 1 : 1 - dot / denominator;
}

/** Parse the `[0.1,0.2,...]` text form pgvector returns. */
function parseEmbedding(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return null;
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * Another entry in the same album that already wears this face, if any.
 *
 * Stricter than the recognition threshold on purpose: this is asking "is this
 * the same person twice", not "who might this be", and a false accusation of
 * duplication is more annoying than a missed one.
 */
const DUPLICATE_DISTANCE = 0.35;

async function findDuplicateFace(supabaseAdmin, { patientId, embedding, excludePersonId }) {
    const { data: album } = await supabaseAdmin
        .from('people')
        .select('id, name, face_embedding')
        .eq('patient_id', patientId)
        .not('face_embedding', 'is', null);

    for (const entry of album || []) {
        if (entry.id === excludePersonId) continue;

        const other = parseEmbedding(entry.face_embedding);
        if (!other || other.length !== embedding.length) continue;

        if (cosineDistance(embedding, other) < DUPLICATE_DISTANCE) {
            return { person_id: entry.id, name: entry.name };
        }
    }

    return null;
}

/**
 * Enrol the caretaker's profile photo as a face for this album entry.
 *
 * The photo is fetched, converted to an embedding and stored; a copy is kept in
 * the faces bucket only because the existing recognition flow records a source
 * path alongside every embedding. Returns a short reason string rather than
 * throwing when enrolment is not possible, because a failure to enrol must not
 * undo a link the caretaker has legitimately made.
 */
async function enrolCaretakerFace(supabaseAdmin, { caretakerId, patientId, personId, caretaker }) {
    if (!hasFaceConsent(caretaker)) return { enrolled: false, reason: 'NO_CONSENT' };
    if (!caretaker.avatar_path) return { enrolled: false, reason: 'NO_PHOTO' };

    // Already enrolled for this album entry — re-embedding the same photo on
    // every relation edit would be pure waste.
    const { count } = await supabaseAdmin
        .from('face_embeddings')
        .select('id', { count: 'exact', head: true })
        .eq('person_id', personId);

    if (count > 0) return { enrolled: true, reason: 'ALREADY_ENROLLED' };

    const { data: blob, error: downloadError } = await supabaseAdmin.storage
        .from(AVATAR_BUCKET)
        .download(caretaker.avatar_path);

    if (downloadError || !blob) return { enrolled: false, reason: 'PHOTO_UNREADABLE' };

    const buffer = Buffer.from(await blob.arrayBuffer());
    const file = { buffer, originalname: 'avatar.jpg', mimetype: 'image/jpeg' };

    let embedding;
    let modelVersion;
    try {
        const response = await mlService.embed(file);
        embedding = response.data?.embedding;
        modelVersion = response.data?.model_version;
    } catch (err) {
        // "No face in the photo" and "the service is down" call for opposite
        // responses from the caretaker — choose a different picture, or wait and
        // retry. Collapsing both into ML_UNAVAILABLE sent people after the wrong
        // one.
        const status = err.response?.status;
        const code = err.response?.data?.detail?.code;

        if (status === 400 && code === 'NO_FACE_DETECTED') {
            return { enrolled: false, reason: 'NO_FACE_DETECTED' };
        }
        if (status === 400 || status === 413 || status === 422) {
            return { enrolled: false, reason: 'PHOTO_UNUSABLE' };
        }

        console.error('Caretaker face embedding failed:', err.message);
        return { enrolled: false, reason: 'ML_UNAVAILABLE' };
    }

    if (!Array.isArray(embedding) || embedding.length === 0) {
        return { enrolled: false, reason: 'NO_FACE_DETECTED' };
    }

    // Two album entries sharing a face make every match between them a coin
    // toss, and the patient is told a name with full confidence either way.
    // Enrolment still proceeds — the caretaker is genuinely this person — but
    // the caller is told so the duplicate can be merged.
    const duplicateOf = await findDuplicateFace(supabaseAdmin, {
        patientId, embedding, excludePersonId: personId
    });

    const storagePath = `${patientId}/${personId}_${uuidv4()}.jpg`;
    await supabaseAdmin.storage
        .from(FACES_BUCKET)
        .upload(storagePath, buffer, { contentType: 'image/jpeg', upsert: false })
        .catch(() => { /* the embedding is what matters; the copy is incidental */ });

    const embeddingStr = `[${embedding.join(',')}]`;

    const { error: insertError } = await supabaseAdmin
        .from('face_embeddings')
        .insert({
            person_id: personId,
            embedding: embeddingStr,
            model_version: modelVersion || 'ArcFace',
            source_image_path: storagePath
        });

    if (insertError) {
        console.error('Caretaker embedding insert failed:', insertError.message);
        return { enrolled: false, reason: 'STORE_FAILED' };
    }

    await supabaseAdmin
        .from('people')
        .update({ face_embedding: embeddingStr, image_path: storagePath })
        .eq('id', personId);

    return duplicateOf
        ? { enrolled: true, reason: 'ENROLLED_DUPLICATE', duplicateOf }
        : { enrolled: true, reason: 'ENROLLED' };
}

/**
 * Write a declared relation through to the patient's album, enrolling the
 * caretaker's face where consent allows.
 *
 * Never throws for enrolment problems: the link and the relation are the
 * caretaker's decision and must stand even if the inference service is down.
 * The caller surfaces `face.reason` so the caretaker can be told plainly that
 * recognition is not yet ready.
 */
async function syncCaretakerIntoAlbum(supabaseAdmin, { caretakerId, patientId, relation }) {
    const { data: caretaker, error } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, phone, avatar_path, face_consent_at, face_consent_revoked_at')
        .eq('id', caretakerId)
        .single();

    if (error || !caretaker) throw error || new Error('Caretaker profile not found');

    const { personId, created } = await upsertAlbumEntry(supabaseAdmin, {
        caretakerId, patientId, caretaker, relation
    });

    const face = await enrolCaretakerFace(supabaseAdmin, {
        caretakerId, patientId, personId, caretaker
    });

    return { personId, created, face };
}

/** Remove the album entry for a caretaker when the care link ends. */
async function removeCaretakerFromAlbum(supabaseAdmin, { caretakerId, patientId }) {
    // face_embeddings cascades from people, so the biometric data goes with it.
    const { error } = await supabaseAdmin
        .from('people')
        .delete()
        .eq('patient_id', patientId)
        .eq('linked_profile_id', caretakerId);

    if (error) console.error('Album unlink failed:', error.message);
}

module.exports = {
    syncCaretakerIntoAlbum,
    removeCaretakerFromAlbum,
    hasFaceConsent
};
