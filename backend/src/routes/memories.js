const express = require('express');
const { requireRole } = require('../middleware/rbacMiddleware');
const { validateBody, validateParams, schemas } = require('../middleware/validateInput');
const {
    getOwnedPerson,
    getPatientIdFromStoragePath,
    isAssignedCaretaker
} = require('../middleware/authorization');
const { dbFailure } = require('../utils/dbError');
const router = express.Router();

router.get('/:personId', validateParams(schemas.personIdParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { personId } = req.params;

        const { data: person } = await supabaseAdmin
            .from('people')
            .select('patient_id')
            .eq('id', personId)
            .single();

        if (!person) {
            return res.status(404).json({ error: 'Person not found' });
        }

        if (user.role === 'patient' && person.patient_id !== user.id) {
            return res.status(403).json({ error: 'Access denied' });
        }

        if (user.role === 'caretaker'
            && !await isAssignedCaretaker(supabaseAdmin, user.id, person.patient_id)) {
            return res.status(403).json({ error: 'Access denied' });
        }

        const { data, error } = await supabaseAdmin
            .from('voice_memories')
            .select('*')
            .eq('person_id', personId)
            .order('is_primary', { ascending: false })
            .order('created_at', { ascending: false });

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ memories: data });
    } catch (err) {
        console.error('Get memories error:', err);
        res.status(500).json({ error: 'Failed to fetch memories' });
    }
});

router.post('/', requireRole('caretaker'), validateBody(schemas.createMemory), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { person_id, audio_path, description, is_primary = false } = req.body;

        const person = await getOwnedPerson(supabaseAdmin, user.id, person_id);
        if (!person) {
            return res.status(403).json({ error: 'Not authorized' });
        }

        if (getPatientIdFromStoragePath(audio_path) !== person.patient_id) {
            return res.status(422).json({ error: 'Audio path does not belong to this patient', code: 'INVALID_AUDIO_PATH' });
        }

        if (is_primary) {
            await supabaseAdmin
                .from('voice_memories')
                .update({ is_primary: false })
                .eq('person_id', person_id);
        }

        const { data, error } = await supabaseAdmin
            .from('voice_memories')
            .insert({
                person_id,
                audio_path,
                description,
                is_primary,
                created_by: user.id
            })
            .select()
            .single();

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.status(201).json({ memory: data });
    } catch (err) {
        console.error('Create memory error:', err);
        res.status(500).json({ error: 'Failed to create memory' });
    }
});

router.delete('/:id', requireRole('caretaker'), validateParams(schemas.uuidParam), async (req, res) => {
    try {
        const { supabaseAdmin, user } = req;
        const { id } = req.params;

        const { data: memory } = await supabaseAdmin
            .from('voice_memories')
            .select('person_id')
            .eq('id', id)
            .single();

        if (!memory) {
            return res.status(404).json({ error: 'Memory not found' });
        }

        const person = await getOwnedPerson(supabaseAdmin, user.id, memory.person_id);
        if (!person) {
            return res.status(403).json({ error: 'Not authorized' });
        }

        const { error } = await supabaseAdmin
            .from('voice_memories')
            .delete()
            .eq('id', id);

        if (error) {
            return dbFailure(res, error, req.path, req.requestId);
        }

        res.json({ message: 'Memory deleted successfully' });
    } catch (err) {
        console.error('Delete memory error:', err);
        res.status(500).json({ error: 'Failed to delete memory' });
    }
});

module.exports = router;
