const express = require('express');
const multer = require('multer');
const mlService = require('../services/mlService');
const { validateFile, validateQuery, schemas } = require('../middleware/validateInput');
const { isAssignedCaretaker } = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const { validate: isUuid } = require('uuid');
const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 } // 5MB for face images
});

const SIMILARITY_THRESHOLD = parseFloat(process.env.SIMILARITY_THRESHOLD || '0.68');

/**
 * POST /api/recognize
 * Face recognition flow:
 * 1. Accept image from patient/caretaker
 * 2. Send to ML service for embedding extraction
 * 3. Perform pgvector similarity search in face_embeddings table
 * 4. Log the recognition attempt
 * 5. Return match result with voice memory URL
 */
router.post('/', upload.single('image'), validateFile('faces'), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;

        if (!req.file) {
            return res.status(400).json({
                error: 'Image file is required',
                code: 'MISSING_IMAGE'
            });
        }

        // Determine which patient this recognition is for
        let patientId = user.id;

        if (user.role === 'caretaker' && req.body.patient_id) {
            if (!isUuid(req.body.patient_id)) {
                return res.status(422).json({
                    error: 'Invalid patient ID',
                    code: 'VALIDATION_ERROR'
                });
            }

            const patient = await isAssignedCaretaker(supabaseAdmin, user.id, req.body.patient_id)
                ? { id: req.body.patient_id }
                : null;

            if (!patient) {
                return res.status(403).json({
                    error: 'Patient not assigned to you',
                    code: 'NOT_AUTHORIZED'
                });
            }
            patientId = req.body.patient_id;
        }

        // ---- Step 1: Get embedding from ML service ----
        let embedding;
        let faceCount;
        try {
            const mlResponse = await mlService.embed(req.file, 30000);
            embedding = mlResponse.data.embedding;
            faceCount = mlResponse.data.face_count;
        } catch (mlErr) {
            // Handle ML service errors with patient-friendly messages
            if (mlErr.response?.status === 400) {
                const errorCode = mlErr.response?.data?.detail?.code;

                // Log the failed attempt
                await supabaseAdmin.from('recognition_logs').insert({
                    patient_id: patientId,
                    person_id: null,
                    confidence: null,
                    matched: false,
                    device_info: extractDeviceInfo(req)
                });

                if (errorCode === 'NO_FACE_DETECTED') {
                    return res.status(200).json({
                        status: 'no_face',
                        message: "I couldn't see a face clearly. Try again in better lighting, and make sure the face is visible.",
                        code: 'NO_FACE_DETECTED'
                    });
                }

                return res.status(200).json({
                    status: 'fail',
                    message: "Let's try again. Make sure you're facing the camera.",
                    code: 'DETECTION_FAILED'
                });
            }

            if (mlErr.code === 'ECONNREFUSED' || mlErr.code === 'ETIMEDOUT') {
                return res.status(503).json({
                    error: 'Recognition service is temporarily unavailable. Please try again in a moment.',
                    code: 'ML_UNAVAILABLE'
                });
            }

            throw mlErr;
        }

        // ---- Step 2: Check if patient has any known people ----
        // Check directly via the people table. PostgREST's `in` filter accepts
        // an array, not a nested query builder, so this keeps the route valid.
        const { data: knownPeople } = await supabaseAdmin
            .from('people')
            .select('id')
            .eq('patient_id', patientId);

        if (!knownPeople || knownPeople.length === 0) {
            await supabaseAdmin.from('recognition_logs').insert({
                patient_id: patientId,
                person_id: null,
                confidence: null,
                matched: false,
                device_info: extractDeviceInfo(req)
            });

            return res.status(200).json({
                status: 'no_people',
                message: "Your caretaker hasn't added any people yet. Ask them to add familiar faces to your memory album.",
                code: 'NO_KNOWN_PEOPLE'
            });
        }

        // ---- Step 3: pgvector similarity search ----
        // Format embedding as a Postgres vector literal
        const embeddingStr = `[${embedding.join(',')}]`;

        const { data: matches, error: matchError } = await supabaseAdmin.rpc(
            'find_face_match',
            {
                query_embedding: embeddingStr,
                target_patient_id: patientId,
                match_threshold: SIMILARITY_THRESHOLD
            }
        );

        if (matchError) {
            console.error('pgvector search error:', matchError);

            // Fallback: manual search via application code
            const match = await fallbackSimilaritySearch(supabaseAdmin, embedding, patientId, SIMILARITY_THRESHOLD);

            if (match) {
                return await handleMatch(supabaseAdmin, match, patientId, req, res, faceCount);
            }

            await logRecognitionAttempt(supabaseAdmin, patientId, null, null, false, req);
            return res.status(200).json({
                status: 'fail',
                message: "I don't recognize this person. They might not be in your memory album yet.",
                code: 'NO_MATCH'
            });
        }

        // ---- Step 4: Process match result ----
        if (matches && matches.length > 0) {
            const bestMatch = matches[0];
            const distance = bestMatch.distance;

            if (distance < SIMILARITY_THRESHOLD) {
                return await handleMatch(supabaseAdmin, {
                    person_id: bestMatch.person_id,
                    name: bestMatch.person_name,
                    relationship: bestMatch.relationship,
                    confidence: bestMatch.confidence,
                    distance: distance
                }, patientId, req, res, faceCount);
            }
        }

        // No match above threshold
        await logRecognitionAttempt(supabaseAdmin, patientId, null, null, false, req);

        return res.status(200).json({
            status: 'fail',
            message: "I don't recognize this person. They might not be in your memory album yet.",
            code: 'NO_MATCH'
        });

    } catch (err) {
        console.error('Recognition error:', err.message);
        res.status(500).json({
            error: "Something went wrong. Let's try again.",
            code: 'RECOGNITION_ERROR'
        });
    }
});

/**
 * Handle a successful face match — fetch voice memory, log, and return.
 */
async function handleMatch(supabaseAdmin, match, patientId, req, res, faceCount = 1) {
    const { person_id, name, relationship, confidence, distance } = match;

    // More than one person in shot means the answer is about whichever
    // face the detector picked, not necessarily the one being asked about.
    // Saying so is the difference between a helpful answer and a
    // confidently wrong one.
    const ambiguous = Number(faceCount) > 1;

    // Determine confidence tier for UI display
    let confidenceTier;
    if (confidence >= 80) {
        confidenceTier = 'high';  // "This is..."
    } else if (confidence >= 60) {
        confidenceTier = 'medium'; // "This might be..."
    } else {
        confidenceTier = 'low'; // Below display threshold — treated as no match
        await logRecognitionAttempt(supabaseAdmin, patientId, null, confidence, false, req);
        return res.status(200).json({
            status: 'fail',
            message: "I don't recognize this person. They might not be in your memory album yet.",
            code: 'NO_MATCH'
        });
    }

    // Fetch primary voice memory
    const { data: memories } = await supabaseAdmin
        .from('voice_memories')
        .select('id, audio_path, description')
        .eq('person_id', person_id)
        .eq('is_primary', true)
        .limit(1);

    let audioUrl = null;
    if (memories && memories.length > 0 && memories[0].audio_path) {
        const { data: signedData } = await supabaseAdmin.storage
            .from('voices')
            .createSignedUrl(memories[0].audio_path, 3600);
        audioUrl = signedData?.signedUrl || null;
    }

    // Log the successful recognition
    await logRecognitionAttempt(supabaseAdmin, patientId, person_id, confidence, true, req);

    // Update last_seen_at
    await supabaseAdmin
        .from('people')
        .update({ last_seen_at: new Date().toISOString() })
        .eq('id', person_id);

    return res.json({
        status: 'success',
        person_id,
        name,
        relationship: relationship || null,
        confidence,
        confidence_tier: confidenceTier,
        audio_url: audioUrl,
        face_count: Number(faceCount) || 1,
        ambiguous,
        message: [
            ambiguous ? 'There is more than one person here.' : null,
            confidenceTier === 'high' ? `This is ${name}` : `This might be ${name}`
        ].filter(Boolean).join(' ')
    });
}

/**
 * Fallback similarity search using application-level cosine distance
 * when the pgvector RPC function is unavailable.
 */
async function fallbackSimilaritySearch(supabaseAdmin, targetEmbedding, patientId, threshold) {
    const { data: people } = await supabaseAdmin
        .from('people')
        .select('id, name, relationship, face_embedding')
        .eq('patient_id', patientId)
        .not('face_embedding', 'is', null);

    if (!people || people.length === 0) return null;

    let bestMatch = null;
    let minDistance = Infinity;

    const targetArr = new Float32Array(targetEmbedding);

    for (const person of people) {
        let stored = person.face_embedding;
        if (!stored) continue;

        // Safely parse embedding — NO eval()
        if (typeof stored === 'string') {
            try {
                stored = JSON.parse(stored);
            } catch {
                continue;
            }
        }

        const storedArr = new Float32Array(stored);

        // A stored vector of a different length (model change, truncated row)
        // would read past the end and yield NaN — which compares false against
        // every threshold and silently drops the person from matching.
        if (storedArr.length !== targetArr.length) continue;

        // Cosine distance
        let dotProduct = 0;
        let normA = 0;
        let normB = 0;
        for (let i = 0; i < targetArr.length; i++) {
            dotProduct += targetArr[i] * storedArr[i];
            normA += targetArr[i] * targetArr[i];
            normB += storedArr[i] * storedArr[i];
        }
        const distance = 1 - (dotProduct / (Math.sqrt(normA) * Math.sqrt(normB)));

        if (distance < minDistance) {
            minDistance = distance;
            bestMatch = {
                person_id: person.id,
                name: person.name,
                relationship: person.relationship,
                distance,
                confidence: Math.max(0, Math.min(100, Math.round(100 - (distance / threshold) * 40)))
            };
        }
    }

    if (bestMatch && minDistance < threshold) {
        return bestMatch;
    }
    return null;
}

/**
 * Log a recognition attempt to the database.
 */
async function logRecognitionAttempt(supabaseAdmin, patientId, personId, confidence, matched, req) {
    try {
        await supabaseAdmin.from('recognition_logs').insert({
            patient_id: patientId,
            person_id: personId || null,
            confidence: confidence || null,
            matched,
            device_info: extractDeviceInfo(req)
        });
    } catch (err) {
        console.error('Failed to log recognition:', err);
    }
}

/**
 * Extract device info from request for logging.
 */
function extractDeviceInfo(req) {
    return {
        userAgent: req.headers['user-agent'] || 'unknown',
        ip: req.clientIP || req.ip || 'unknown',
        timestamp: new Date().toISOString()
    };
}

/**
 * GET /api/recognize/logs
 * Fetch recognition history with pagination.
 */
router.get('/logs', validateQuery(schemas.listLogsQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        // limit is already coerced and clamped to 1..200 by listLogsQuery
        const { limit, patient_id } = req.query;

        let query = supabaseAdmin
            .from('recognition_logs')
            .select('*, person:person_id(name, relationship)')
            .order('created_at', { ascending: false })
            .limit(limit);

        if (user.role === 'patient') {
            query = query.eq('patient_id', user.id);
        } else if (patient_id) {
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
            if (patientIds.length === 0) {
                return res.json({ logs: [] });
            }
            query = query.in('patient_id', patientIds);
        }

        const { data, error } = await query;

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ logs: data });
    } catch (err) {
        console.error('Get logs error:', err);
        res.status(500).json({
            error: 'Failed to fetch recognition logs',
            code: 'INTERNAL_ERROR'
        });
    }
});

module.exports = router;
