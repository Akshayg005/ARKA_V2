const express = require('express');
const router = express.Router();
const multer = require('multer');
const mlService = require('../services/mlService');
const { validateFile } = require('../middleware/validateInput');
const { requireRole } = require('../middleware/rbacMiddleware');
const { getOwnedPerson } = require('../middleware/authorization');
const { v4: uuidv4 } = require('uuid');

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }
});

// Extension per accepted audio MIME type, so a stored file's name matches what
// is actually in it. Playback in Safari depends on this being right.
const VOICE_EXTENSIONS = {
    'audio/webm': 'webm',
    'audio/mp3': 'mp3',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/ogg': 'ogg'
};

/**
 * POST /api/ml/detect-objects
 * Proxy object detection to ML service, then enrich with custom descriptions.
 */
router.post('/detect-objects', upload.single('file'), validateFile('faces'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, error: 'No image provided', code: 'MISSING_FILE' });
        }

        // Forward to ML service
        const mlResponse = await mlService.detectObjects(req.file);

        const rawObjects = mlResponse.data.objects || [];

        // Enrich with custom descriptions from DB if patient_id available
        const patientId = req.user?.id;
        const enrichedObjects = [];

        for (const obj of rawObjects) {
            let enriched = { ...obj };

            if (patientId) {
                try {
                    const { data: customDesc } = await req.supabaseAdmin
                        .from('object_descriptions')
                        .select('custom_description, audio_path, importance_level')
                        .eq('patient_id', patientId)
                        .eq('object_label', obj.label.toLowerCase())
                        .single();

                    if (customDesc) {
                        enriched.description = customDesc.custom_description;
                        enriched.importance = customDesc.importance_level;
                        enriched.source = 'custom';

                        // Generate signed URL for audio if available
                        if (customDesc.audio_path) {
                            const { data: signedData } = await req.supabaseAdmin.storage
                                .from('voices')
                                .createSignedUrl(customDesc.audio_path, 3600);
                            enriched.audio_url = signedData?.signedUrl || null;
                        }
                    }
                } catch {
                    // No custom description — use default
                }
            }

            if (!enriched.description) {
                enriched.description = getDefaultDescription(obj.label);
                enriched.source = 'default';
                enriched.importance = 1;
            }

            enrichedObjects.push(enriched);
        }

        // Sort by importance
        enrichedObjects.sort((a, b) => (b.importance || 1) - (a.importance || 1));

        res.json({
            success: true,
            objects: enrichedObjects,
            count: enrichedObjects.length
        });

    } catch (error) {
        console.error('Object detection error:', error.message);

        if (error.code === 'ECONNREFUSED') {
            return res.status(503).json({
                success: false,
                error: 'Object detection service unavailable',
                code: 'ML_UNAVAILABLE'
            });
        }

        res.status(500).json({
            success: false,
            error: 'Object detection failed',
            code: 'DETECTION_FAILED'
        });
    }
});

/**
 * POST /api/ml/register
 * Register a face: get embedding from ML service, store in DB + storage.
 */
router.post('/register', requireRole('caretaker'), upload.single('file'), validateFile('faces'), async (req, res) => {
    try {
        const { person_id } = req.body;

        if (!req.file || !person_id) {
            return res.status(400).json({ success: false, error: 'Missing file or person_id', code: 'VALIDATION_ERROR' });
        }

        const person = await getOwnedPerson(req.supabaseAdmin, req.user.id, person_id);
        if (!person) {
            return res.status(403).json({ success: false, error: 'Not authorized for this person', code: 'NOT_AUTHORIZED' });
        }

        // Get embedding from ML service
        const mlResponse = await mlService.embed(req.file);

        const { embedding, model_version } = mlResponse.data;

        // Upload image to storage
        const storagePath = `${person.patient_id}/${person_id}_${uuidv4()}.jpg`;

        await req.supabaseAdmin.storage.from('faces').upload(
            storagePath,
            req.file.buffer,
            { contentType: 'image/jpeg' }
        );

        // Store embedding in face_embeddings table
        const embeddingStr = `[${embedding.join(',')}]`;

        await req.supabaseAdmin.from('face_embeddings').insert({
            person_id,
            embedding: embeddingStr,
            model_version: model_version || 'ArcFace',
            source_image_path: storagePath
        });

        // Also update legacy column for backward compat
        await req.supabaseAdmin.from('people').update({
            face_embedding: embeddingStr,
            image_path: storagePath
        }).eq('id', person_id);

        res.json({
            success: true,
            message: 'Face registered successfully',
            person_id,
            path: storagePath
        });

    } catch (error) {
        console.error('Registration error:', error.message);

        if (error.response?.status === 400) {
            return res.status(400).json({
                success: false,
                error: error.response?.data?.detail?.message || 'Could not detect a face in the photo',
                code: error.response?.data?.detail?.code || 'FACE_DETECTION_FAILED'
            });
        }

        res.status(500).json({
            success: false,
            error: 'Face registration failed',
            code: 'REGISTRATION_FAILED'
        });
    }
});

/**
 * POST /api/ml/upload-voice
 * Upload a voice memory and store in DB + storage.
 */
router.post('/upload-voice', requireRole('caretaker'), upload.single('file'), validateFile('voices'), async (req, res) => {
    try {
        const { person_id, description, is_primary } = req.body;

        if (!req.file || !person_id) {
            return res.status(400).json({ success: false, error: 'Missing file or person_id', code: 'VALIDATION_ERROR' });
        }

        // Look up the person's patient_id
        const { data: person } = await req.supabaseAdmin
            .from('people')
            .select('patient_id')
            .eq('id', person_id)
            .single();

        if (!person) {
            return res.status(404).json({ success: false, error: 'Person not found', code: 'NOT_FOUND' });
        }

        const ownedPerson = await getOwnedPerson(req.supabaseAdmin, req.user.id, person_id);
        if (!ownedPerson) {
            return res.status(403).json({ success: false, error: 'Not authorized for this person', code: 'NOT_AUTHORIZED' });
        }

        // Upload to storage
        const ext = VOICE_EXTENSIONS[req.file.mimetype] || 'webm';
        const storagePath = `${person.patient_id}/${person_id}_${uuidv4()}.${ext}`;

        await req.supabaseAdmin.storage.from('voices').upload(
            storagePath,
            req.file.buffer,
            { contentType: req.file.mimetype || 'audio/webm' }
        );

        // If marking as primary, unset existing primaries
        const isPrimary = is_primary === 'true' || is_primary === true;
        if (isPrimary) {
            await req.supabaseAdmin
                .from('voice_memories')
                .update({ is_primary: false })
                .eq('person_id', person_id);
        }

        // Insert voice memory record
        await req.supabaseAdmin.from('voice_memories').insert({
            person_id,
            audio_path: storagePath,
            description: description || 'Voice memory',
            is_primary: isPrimary,
            created_by: req.user.id
        });

        res.json({
            success: true,
            message: 'Voice memory uploaded',
            path: storagePath
        });

    } catch (error) {
        console.error('Voice upload error:', error.message);
        res.status(500).json({
            success: false,
            error: 'Voice upload failed',
            code: 'VOICE_UPLOAD_FAILED'
        });
    }
});

// Default object descriptions (moved from ML service to backend)
const COMMON_OBJECTS = {
    "person": "A person is nearby",
    "cell phone": "This is a mobile phone",
    "remote": "This is a remote control",
    "book": "This is a book",
    "clock": "This is a clock showing the time",
    "cup": "This is a cup or mug for drinking",
    "fork": "This is a fork for eating",
    "knife": "This is a knife - handle carefully",
    "spoon": "This is a spoon for eating",
    "bowl": "This is a bowl",
    "chair": "This is a chair for sitting",
    "couch": "This is a couch or sofa",
    "bed": "This is a bed for sleeping",
    "tv": "This is a television",
    "laptop": "This is a laptop computer",
    "bottle": "This is a bottle",
    "car": "This is a car",
    "dog": "This is a dog",
    "cat": "This is a cat",
    "medicine bottle": "This could be medication - check with your caretaker",
    "keys": "These are keys"
};

function getDefaultDescription(label) {
    return COMMON_OBJECTS[label.toLowerCase()] || `This is a ${label}`;
}

module.exports = router;
