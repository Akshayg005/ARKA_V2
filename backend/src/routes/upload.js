const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { validateBody, validateQuery, schemas, ALLOWED_MIME_TYPES } = require('../middleware/validateInput');
const { isAssignedCaretaker, canAccessStoragePath } = require('../middleware/authorization');
const router = express.Router();

/**
 * POST /api/upload/signed-url
 * Generate a signed upload URL for Supabase Storage.
 */
router.post('/signed-url', validateBody(schemas.signedUrl), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { bucket, filename, contentType, patient_id } = req.body;

        if (user.role !== 'caretaker' || !await isAssignedCaretaker(supabaseAdmin, user.id, patient_id)) {
            return res.status(403).json({
                error: 'Only the assigned caretaker can upload files for this patient',
                code: 'NOT_AUTHORIZED'
            });
        }

        // Validate MIME type if provided
        if (contentType) {
            const allowedTypes = ALLOWED_MIME_TYPES[bucket];
            if (allowedTypes && !allowedTypes.includes(contentType)) {
                return res.status(422).json({
                    error: `Invalid file type for ${bucket} bucket. Allowed: ${allowedTypes.join(', ')}`,
                    code: 'INVALID_FILE_TYPE'
                });
            }
        }

        // The basename first, then the extension.
        //
        // `filename.split('.').pop()` returns the whole string when there is no
        // dot, so "noextension" became the extension and the guard below never
        // fired. Worse, "../../etc/passwd" has dots in the traversal, so its
        // "extension" was "/etc/passwd" — sanitised to "etcpasswd" and used.
        // Neither was exploitable, because what follows strips the result to at
        // most ten alphanumeric characters, but the check was not doing what it
        // reads as doing.
        const basename = filename.split(/[\\/]/).pop();
        const lastDot = basename.lastIndexOf('.');
        // `> 0`, not `>= 0`: a leading dot makes a hidden file, not an extension.
        const rawExt = lastDot > 0 ? basename.slice(lastDot + 1) : '';

        const fileExt = rawExt.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10);
        if (!fileExt) {
            return res.status(422).json({ error: 'Filename must include a valid extension', code: 'INVALID_FILENAME' });
        }
        const uniqueFilename = `${patient_id}/${uuidv4()}.${fileExt}`;

        const { data, error } = await supabaseAdmin.storage
            .from(bucket)
            .createSignedUploadUrl(uniqueFilename, {
                upsert: false
            });

        if (error) {
            console.error('Signed URL error:', error);
            return res.status(500).json({
                error: 'Failed to create upload URL',
                code: 'UPLOAD_URL_FAILED'
            });
        }

        res.json({
            signedUrl: data.signedUrl,
            path: uniqueFilename,
            token: data.token
        });
    } catch (err) {
        console.error('Upload URL error:', err);
        res.status(500).json({ error: 'Failed to generate upload URL', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/upload/confirm
 * Confirm an upload and get the file URL.
 */
router.post('/confirm', validateBody(schemas.confirmUpload), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { bucket, path } = req.body;

        if (!await canAccessStoragePath(supabaseAdmin, user, path)) {
            return res.status(403).json({ error: 'Access denied', code: 'NOT_AUTHORIZED' });
        }

        const { data, error } = await supabaseAdmin.storage
            .from(bucket)
            .createSignedUrl(path, 3600);

        if (error) {
            return res.status(404).json({ error: 'Uploaded file not found', code: 'FILE_NOT_FOUND' });
        }

        res.json({
            signedUrl: data.signedUrl,
            path
        });
    } catch (err) {
        console.error('Confirm upload error:', err);
        res.status(500).json({ error: 'Failed to confirm upload', code: 'INTERNAL_ERROR' });
    }
});

/**
 * GET /api/upload/download-url
 * Generate a signed download URL (1 hour expiry).
 */
router.get('/download-url', validateQuery(schemas.downloadUrlQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { bucket, path } = req.query;

        if (!await canAccessStoragePath(supabaseAdmin, user, path)) {
            return res.status(403).json({ error: 'Access denied', code: 'NOT_AUTHORIZED' });
        }

        const { data, error } = await supabaseAdmin.storage
            .from(bucket)
            .createSignedUrl(path, 3600); // 1 hour expiry

        if (error) {
            console.error('Download URL error:', error);
            return res.status(500).json({
                error: 'Failed to create download URL',
                code: 'DOWNLOAD_URL_FAILED'
            });
        }

        res.json({ signedUrl: data.signedUrl });
    } catch (err) {
        console.error('Download URL error:', err);
        res.status(500).json({ error: 'Failed to generate download URL', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
