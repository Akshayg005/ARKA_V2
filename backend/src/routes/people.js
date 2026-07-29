const express = require('express');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const mlService = require('../services/mlService');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateFile, validateParams, schemas } = require('../middleware/validateInput');
const { isAssignedCaretaker } = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }
});

/**
 * GET /api/people
 * List known people. Patients see their own, caretakers see linked patients'.
 */
router.get('/', async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;

        let query = supabaseAdmin
            .from('people')
            .select('*, voice_memories(id, audio_path, description, is_primary)')
            .order('updated_at', { ascending: false });

        if (user.role === 'patient') {
            query = query.eq('patient_id', user.id);
        } else {
            const { data: patients } = await supabaseAdmin
                .from('care_relationships')
                .select('patient_id')
                .eq('caretaker_id', user.id);

            const patientIds = patients?.map(p => p.patient_id) || [];
            if (patientIds.length === 0) {
                return res.json({ people: [] });
            }
            query = query.in('patient_id', patientIds);
        }

        const { data, error } = await query;

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ people: data });
    } catch (err) {
        console.error('Get people error:', err);
        res.status(500).json({ error: 'Failed to fetch people', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/people/:id
 * Get a single person by ID with access control.
 */
router.get('/:id', validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data, error } = await supabaseAdmin
            .from('people')
            .select('*, voice_memories(*)')
            .eq('id', id)
            .single();

        if (error || !data) {
            return res.status(404).json({ error: 'Person not found', code: 'NOT_FOUND' });
        }

        // Access control
        if (user.role === 'patient' && data.patient_id !== user.id) {
            return res.status(403).json({ error: 'Access denied', code: 'NOT_AUTHORIZED' });
        }

        if (user.role === 'caretaker') {
            const { data: patient } = await supabaseAdmin
                .from('care_relationships')
                .select('patient_id')
                .eq('patient_id', data.patient_id)
                .eq('caretaker_id', user.id)
                .single();

            if (!patient) {
                return res.status(403).json({ error: 'Access denied', code: 'NOT_AUTHORIZED' });
            }
        }

        res.json({ person: data });
    } catch (err) {
        console.error('Get person error:', err);
        res.status(500).json({ error: 'Failed to fetch person', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/people
 * Create a new person. Caretakers only.
 * Optionally accepts face photo (multipart) to register embedding immediately.
 */
router.post('/', requireRole('caretaker'), upload.single('photo'), validateFile('faces'), validateBody(schemas.createPerson), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { patient_id, name, relationship, notes, phone, is_emergency_contact } = req.body;

        if (!patient_id || !name) {
            return res.status(422).json({
                error: 'Patient ID and name are required',
                code: 'VALIDATION_ERROR'
            });
        }

        // Verify patient assignment
        const patient = await isAssignedCaretaker(supabaseAdmin, user.id, patient_id)
            ? { id: patient_id }
            : null;

        if (!patient) {
            return res.status(403).json({
                error: 'Patient not assigned to you',
                code: 'NOT_AUTHORIZED'
            });
        }

        // Create person record
        const { data: person, error } = await supabaseAdmin
            .from('people')
            .insert({
                patient_id,
                name,
                relationship: relationship || null,
                notes: notes || null,
                phone: phone || null,
                is_emergency_contact: is_emergency_contact === true,
                created_by: user.id
            })
            .select()
            .single();

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        // If a face photo was uploaded, register the embedding
        let embeddingResult = null;
        if (req.file) {
            try {
                embeddingResult = await registerFaceEmbedding(
                    supabaseAdmin, req.file, person.id, patient_id
                );
            } catch (embErr) {
                console.error('Face registration failed (person still created):', embErr.message);
                // Non-fatal — person is created, face can be registered later
            }
        }

        res.status(201).json({
            person,
            embedding_registered: !!embeddingResult,
            code: 'CREATED'
        });
    } catch (err) {
        console.error('Create person error:', err);
        res.status(500).json({ error: 'Failed to create person', code: 'INTERNAL_ERROR' });
    }
});

/**
 * PUT /api/people/:id
 * Update a person. Caretakers only.
 */
router.put('/:id', requireRole('caretaker'), validateParams(schemas.uuidParam), validateBody(schemas.updatePerson), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;
        const { name, relationship, notes, phone, is_emergency_contact } = req.body;

        const { data: existing } = await supabaseAdmin
            .from('people')
            .select('patient_id')
            .eq('id', id)
            .single();

        if (!existing) {
            return res.status(404).json({ error: 'Person not found', code: 'NOT_FOUND' });
        }

        const patient = await isAssignedCaretaker(supabaseAdmin, user.id, existing.patient_id)
            ? { id: existing.patient_id }
            : null;

        if (!patient) {
            return res.status(403).json({
                error: 'Not authorized to update this person',
                code: 'NOT_AUTHORIZED'
            });
        }

        const updates = {};
        if (name) updates.name = name;
        if (relationship !== undefined) updates.relationship = relationship;
        if (notes !== undefined) updates.notes = notes;
        // An empty string clears the number rather than storing ''.
        if (phone !== undefined) updates.phone = phone || null;
        if (is_emergency_contact !== undefined) updates.is_emergency_contact = is_emergency_contact;

        const { data, error } = await supabaseAdmin
            .from('people')
            .update(updates)
            .eq('id', id)
            .select()
            .single();

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ person: data });
    } catch (err) {
        console.error('Update person error:', err);
        res.status(500).json({ error: 'Failed to update person', code: 'INTERNAL_ERROR' });
    }
});

/**
 * DELETE /api/people/:id
 * Delete a person and cascade-clean embeddings + storage files.
 */
router.delete('/:id', requireRole('caretaker'), validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data: existing } = await supabaseAdmin
            .from('people')
            .select('patient_id, image_path')
            .eq('id', id)
            .single();

        if (!existing) {
            return res.status(404).json({ error: 'Person not found', code: 'NOT_FOUND' });
        }

        const patient = await isAssignedCaretaker(supabaseAdmin, user.id, existing.patient_id)
            ? { id: existing.patient_id }
            : null;

        if (!patient) {
            return res.status(403).json({
                error: 'Not authorized to delete this person',
                code: 'NOT_AUTHORIZED'
            });
        }

        // Collect storage paths for cleanup
        const storagePaths = { faces: [], voices: [] };

        // Get voice memory paths before deletion
        const { data: memories } = await supabaseAdmin
            .from('voice_memories')
            .select('audio_path')
            .eq('person_id', id);

        if (memories) {
            for (const m of memories) {
                if (m.audio_path) storagePaths.voices.push(m.audio_path);
            }
        }

        // Get face embedding image paths
        const { data: embeddings } = await supabaseAdmin
            .from('face_embeddings')
            .select('source_image_path')
            .eq('person_id', id);

        if (embeddings) {
            for (const e of embeddings) {
                if (e.source_image_path) storagePaths.faces.push(e.source_image_path);
            }
        }

        if (existing.image_path) {
            storagePaths.faces.push(existing.image_path);
        }

        // Delete person (cascades to face_embeddings and voice_memories via FK)
        const { error } = await supabaseAdmin
            .from('people')
            .delete()
            .eq('id', id);

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        // Cleanup storage files (non-fatal if these fail)
        try {
            if (storagePaths.faces.length > 0) {
                await supabaseAdmin.storage.from('faces').remove(storagePaths.faces);
            }
            if (storagePaths.voices.length > 0) {
                await supabaseAdmin.storage.from('voices').remove(storagePaths.voices);
            }
        } catch (storageErr) {
            console.error('Storage cleanup warning:', storageErr.message);
        }

        res.json({ message: 'Person deleted successfully', code: 'DELETED' });
    } catch (err) {
        console.error('Delete person error:', err);
        res.status(500).json({ error: 'Failed to delete person', code: 'INTERNAL_ERROR' });
    }
});

/**
 * Register a face embedding via ML service and store in face_embeddings table.
 */
async function registerFaceEmbedding(supabaseAdmin, file, personId, patientId) {
    // Get embedding from ML service
    const mlResponse = await mlService.embed(file);

    const { embedding, model_version } = mlResponse.data;

    // Upload image to storage
    const storagePath = `${patientId}/${personId}_${uuidv4()}.jpg`;

    await supabaseAdmin.storage.from('faces').upload(
        storagePath,
        file.buffer,
        { contentType: 'image/jpeg' }
    );

    // Store embedding in face_embeddings table
    const embeddingStr = `[${embedding.join(',')}]`;

    await supabaseAdmin.from('face_embeddings').insert({
        person_id: personId,
        embedding: embeddingStr,
        model_version: model_version || 'ArcFace',
        source_image_path: storagePath
    });

    // Also update the legacy face_embedding column on people for backward compat
    await supabaseAdmin.from('people').update({
        face_embedding: embeddingStr,
        image_path: storagePath
    }).eq('id', personId);

    return { storagePath, model_version };
}

module.exports = router;
