/**
 * Custom object description route integration tests.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

const { CARETAKER_ID, PATIENT_ID, UNASSIGNED_PATIENT_ID } = fixtures;

let caretakerToken;
let patientToken;
let otherCaretakerToken;

beforeEach(() => {
    const seed = fixtures.baseSeed();
    seed.object_descriptions = [];
    mockHarness.reset(seed);
    caretakerToken = mockHarness.authenticate(fixtures.caretaker);
    patientToken = mockHarness.authenticate(fixtures.patient);
    otherCaretakerToken = mockHarness.authenticate(fixtures.otherCaretaker);
});

const asCaretaker = req => req.set('Authorization', `Bearer ${caretakerToken}`);
const asPatient = req => req.set('Authorization', `Bearer ${patientToken}`);
const asOtherCaretaker = req => req.set('Authorization', `Bearer ${otherCaretakerToken}`);

function seedDescription(overrides = {}) {
    const row = {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        patient_id: PATIENT_ID,
        object_label: 'bottle',
        custom_description: 'Your blood pressure medicine.',
        importance_level: 5,
        created_by: CARETAKER_ID,
        ...overrides
    };
    mockHarness.db.object_descriptions.push(row);
    return row;
}

describe('POST /api/objects', () => {
    it('creates a description for an assigned patient', async () => {
        const res = await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: 'bottle',
            custom_description: 'Your blood pressure medicine — one tablet after breakfast.',
            importance_level: 5
        });

        expect(res.status).toBe(201);
        expect(res.body.description).toMatchObject({
            patient_id: PATIENT_ID,
            object_label: 'bottle',
            importance_level: 5,
            created_by: CARETAKER_ID
        });
    });

    it('lowercases and trims the label so it matches what the detector emits', async () => {
        const res = await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: '  Keys  ',
            custom_description: 'Front door keys, kept in the blue bowl.'
        });

        expect(res.status).toBe(201);
        expect(res.body.description.object_label).toBe('keys');
    });

    it('defaults importance to 3 when unspecified', async () => {
        const res = await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: 'cup',
            custom_description: 'Your favourite mug.'
        });

        expect(res.body.description.importance_level).toBe(3);
    });

    it('replaces rather than duplicates when the same label is saved again', async () => {
        await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: 'keys',
            custom_description: 'First wording.'
        });
        const res = await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: 'keys',
            custom_description: 'Corrected wording.'
        });

        expect(res.status).toBe(201);
        expect(mockHarness.rows('object_descriptions')).toHaveLength(1);
        expect(mockHarness.rows('object_descriptions')[0].custom_description).toBe('Corrected wording.');
    });

    it('treats a differently-cased label as the same object', async () => {
        await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: 'keys',
            custom_description: 'First wording.'
        });
        await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: 'KEYS',
            custom_description: 'Second wording.'
        });

        expect(mockHarness.rows('object_descriptions')).toHaveLength(1);
    });

    it('refuses an unassigned patient', async () => {
        const res = await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: UNASSIGNED_PATIENT_ID,
            object_label: 'bottle',
            custom_description: 'Not mine to annotate.'
        });

        expect(res.status).toBe(403);
        expect(mockHarness.rows('object_descriptions')).toHaveLength(0);
    });

    it('refuses a patient writing their own descriptions', async () => {
        const res = await asPatient(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: 'bottle',
            custom_description: 'Self-serve.'
        });

        expect(res.status).toBe(403);
    });

    it.each([
        ['an empty description', { object_label: 'x', custom_description: '' }],
        ['an empty label', { object_label: '', custom_description: 'text' }],
        ['a label over 80 chars', { object_label: 'x'.repeat(81), custom_description: 'text' }],
        ['a description over 500 chars', { object_label: 'x', custom_description: 'y'.repeat(501) }],
        ['importance 0', { object_label: 'x', custom_description: 'y', importance_level: 0 }],
        ['importance 6', { object_label: 'x', custom_description: 'y', importance_level: 6 }]
    ])('rejects %s', async (_label, body) => {
        const res = await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            ...body
        });

        expect(res.status).toBe(422);
    });

    it('drops unexpected fields rather than persisting them', async () => {
        const res = await asCaretaker(request(app).post('/api/objects')).send({
            patient_id: PATIENT_ID,
            object_label: 'bottle',
            custom_description: 'Legit.',
            created_by: UNASSIGNED_PATIENT_ID,
            is_admin: true
        });

        expect(res.status).toBe(201);
        expect(res.body.description.created_by).toBe(CARETAKER_ID);
        expect(res.body.description.is_admin).toBeUndefined();
    });
});

describe('GET /api/objects', () => {
    it('returns a patient their own descriptions without needing a query param', async () => {
        seedDescription();
        const res = await asPatient(request(app).get('/api/objects'));

        expect(res.status).toBe(200);
        expect(res.body.descriptions).toHaveLength(1);
    });

    it('ignores a patient_id a patient tries to supply', async () => {
        seedDescription();
        seedDescription({
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            patient_id: UNASSIGNED_PATIENT_ID,
            object_label: 'someone-elses'
        });

        const res = await asPatient(
            request(app).get(`/api/objects?patient_id=${UNASSIGNED_PATIENT_ID}`)
        );

        expect(res.status).toBe(200);
        expect(res.body.descriptions).toHaveLength(1);
        expect(res.body.descriptions[0].patient_id).toBe(PATIENT_ID);
    });

    it('requires a caretaker to name a patient', async () => {
        const res = await asCaretaker(request(app).get('/api/objects'));

        expect(res.status).toBe(422);
    });

    it('refuses a caretaker asking about an unassigned patient', async () => {
        const res = await asOtherCaretaker(
            request(app).get(`/api/objects?patient_id=${PATIENT_ID}`)
        );

        expect(res.status).toBe(403);
    });

    it('orders by importance, highest first', async () => {
        seedDescription({ id: 'e0000000-0000-4000-8000-000000000001', object_label: 'a-low', importance_level: 1 });
        seedDescription({ id: 'e0000000-0000-4000-8000-000000000002', object_label: 'z-high', importance_level: 5 });

        const res = await asPatient(request(app).get('/api/objects'));

        expect(res.body.descriptions.map(d => d.object_label)).toEqual(['z-high', 'a-low']);
    });

    it('rejects a malformed patient_id', async () => {
        const res = await asCaretaker(request(app).get('/api/objects?patient_id=nope'));

        expect(res.status).toBe(422);
    });
});

describe('DELETE /api/objects/:id', () => {
    it('removes a description for an assigned patient', async () => {
        const row = seedDescription();
        const res = await asCaretaker(request(app).delete(`/api/objects/${row.id}`));

        expect(res.status).toBe(200);
        expect(res.body.code).toBe('DELETED');
        expect(mockHarness.rows('object_descriptions')).toHaveLength(0);
    });

    it('404s on an unknown id', async () => {
        const res = await asCaretaker(
            request(app).delete('/api/objects/cccccccc-cccc-4ccc-8ccc-ccccccccccc0')
        );

        expect(res.status).toBe(404);
    });

    it("refuses another caretaker's row and leaves it intact", async () => {
        const row = seedDescription();
        const res = await asOtherCaretaker(request(app).delete(`/api/objects/${row.id}`));

        expect(res.status).toBe(403);
        expect(mockHarness.rows('object_descriptions')).toHaveLength(1);
    });

    it('refuses a patient deleting their own description', async () => {
        const row = seedDescription();
        const res = await asPatient(request(app).delete(`/api/objects/${row.id}`));

        expect(res.status).toBe(403);
    });

    it('rejects a non-uuid id', async () => {
        const res = await asCaretaker(request(app).delete('/api/objects/1'));

        expect(res.status).toBe(422);
    });
});
