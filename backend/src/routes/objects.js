/**
 * Custom object descriptions.
 *
 * Object detection alone tells a patient "that is a bottle". What actually
 * helps is "that is your blood pressure medicine — one tablet after breakfast".
 * This lets a caretaker attach that sentence to the labels the detector emits
 * for one specific patient's belongings.
 */
const express = require('express');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateParams, validateQuery, schemas } = require('../middleware/validateInput');
const { isAssignedCaretaker } = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

/**
 * GET /api/objects?patient_id=
 */
router.get('/', validateQuery(schemas.objectDescriptionQuery), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        let patientId = req.query.patient_id;

        if (user.role === 'patient') {
            patientId = user.id;
        } else {
            if (!patientId) {
                return res.status(422).json({ error: 'patient_id is required', code: 'VALIDATION_ERROR' });
            }
            if (!await isAssignedCaretaker(supabaseAdmin, user.id, patientId)) {
                return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
            }
        }

        const { data, error } = await supabaseAdmin
            .from('object_descriptions')
            .select('*')
            .eq('patient_id', patientId)
            .order('importance_level', { ascending: false })
            .order('object_label', { ascending: true });

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.json({ descriptions: data });
    } catch (err) {
        console.error('List object descriptions error:', err);
        res.status(500).json({ error: 'Failed to fetch object descriptions', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/objects
 * Create or replace the description for one label. Upsert rather than insert:
 * a caretaker correcting the wording for "keys" means the same thing as
 * editing it, and a duplicate would break the single-row lookup at detection.
 */
router.post('/', requireRole('caretaker'), validateBody(schemas.upsertObjectDescription), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { patient_id, object_label, custom_description, importance_level } = req.body;

        if (!await isAssignedCaretaker(supabaseAdmin, user.id, patient_id)) {
            return res.status(403).json({ error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' });
        }

        const { data, error } = await supabaseAdmin
            .from('object_descriptions')
            .upsert({
                patient_id,
                object_label,
                custom_description,
                importance_level,
                created_by: user.id
            }, { onConflict: 'patient_id,object_label' })
            .select()
            .single();

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.status(201).json({ description: data });
    } catch (err) {
        console.error('Upsert object description error:', err);
        res.status(500).json({ error: 'Failed to save the description', code: 'INTERNAL_ERROR' });
    }
});

/**
 * DELETE /api/objects/:id
 */
router.delete('/:id', requireRole('caretaker'), validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data: existing } = await supabaseAdmin
            .from('object_descriptions')
            .select('patient_id')
            .eq('id', id)
            .single();

        if (!existing) {
            return res.status(404).json({ error: 'Description not found', code: 'NOT_FOUND' });
        }

        if (!await isAssignedCaretaker(supabaseAdmin, user.id, existing.patient_id)) {
            return res.status(403).json({ error: 'Not authorized for this patient', code: 'NOT_AUTHORIZED' });
        }

        const { error } = await supabaseAdmin
            .from('object_descriptions')
            .delete()
            .eq('id', id);

        if (error) return dbFailure(res, error, req.path, req.requestId);

        res.json({ message: 'Description removed', code: 'DELETED' });
    } catch (err) {
        console.error('Delete object description error:', err);
        res.status(500).json({ error: 'Failed to remove the description', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
