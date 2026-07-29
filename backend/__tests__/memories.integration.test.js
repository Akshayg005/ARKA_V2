/**
 * Voice memory route integration tests.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

const { CARETAKER_ID, PATIENT_ID, PERSON_ID, UNASSIGNED_PATIENT_ID } = fixtures;
const AUDIO_PATH = `${PATIENT_ID}/memory.webm`;

let caretakerToken;
let patientToken;
let otherCaretakerToken;

beforeEach(() => {
    mockHarness.reset(fixtures.baseSeed());
    caretakerToken = mockHarness.authenticate(fixtures.caretaker);
    patientToken = mockHarness.authenticate(fixtures.patient);
    otherCaretakerToken = mockHarness.authenticate(fixtures.otherCaretaker);
});

const asCaretaker = req => req.set('Authorization', `Bearer ${caretakerToken}`);
const asPatient = req => req.set('Authorization', `Bearer ${patientToken}`);
const asOtherCaretaker = req => req.set('Authorization', `Bearer ${otherCaretakerToken}`);

function seedMemory(overrides = {}) {
    const row = {
        id: '10000000-0000-4000-8000-000000000001',
        person_id: PERSON_ID,
        audio_path: AUDIO_PATH,
        description: 'She used to sing this on the way to school.',
        is_primary: false,
        created_by: CARETAKER_ID,
        created_at: new Date().toISOString(),
        ...overrides
    };
    mockHarness.db.voice_memories.push(row);
    return row;
}

describe('POST /api/memories', () => {
    it('creates a memory for a person the caretaker owns', async () => {
        const res = await asCaretaker(request(app).post('/api/memories')).send({
            person_id: PERSON_ID,
            audio_path: AUDIO_PATH,
            description: 'Her voice on a good day.'
        });

        expect(res.status).toBe(201);
        expect(res.body.memory).toMatchObject({
            person_id: PERSON_ID,
            audio_path: AUDIO_PATH,
            created_by: CARETAKER_ID,
            is_primary: false
        });
    });

    it('demotes the previous primary when a new one is set', async () => {
        seedMemory({ is_primary: true });

        await asCaretaker(request(app).post('/api/memories')).send({
            person_id: PERSON_ID,
            audio_path: AUDIO_PATH,
            description: 'A better recording.',
            is_primary: true
        });

        const primaries = mockHarness.rows('voice_memories').filter(m => m.is_primary);
        expect(primaries).toHaveLength(1);
        expect(primaries[0].description).toBe('A better recording.');
    });

    it('leaves an existing primary alone when the new memory is not primary', async () => {
        const existing = seedMemory({ is_primary: true });

        await asCaretaker(request(app).post('/api/memories')).send({
            person_id: PERSON_ID,
            audio_path: AUDIO_PATH,
            description: 'A secondary clip.'
        });

        expect(mockHarness.rows('voice_memories').find(m => m.id === existing.id).is_primary).toBe(true);
    });

    it('refuses an audio path belonging to a different patient', async () => {
        const res = await asCaretaker(request(app).post('/api/memories')).send({
            person_id: PERSON_ID,
            audio_path: `${UNASSIGNED_PATIENT_ID}/memory.webm`,
            description: 'Wrong owner.'
        });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('INVALID_AUDIO_PATH');
        expect(mockHarness.rows('voice_memories')).toHaveLength(0);
    });

    it.each([
        ['a traversal path', `${fixtures.PATIENT_ID}/../evil.webm`],
        ['a nested path', `${fixtures.PATIENT_ID}/sub/memory.webm`],
        ['a bare filename', 'memory.webm']
    ])('refuses %s', async (_label, audio_path) => {
        const res = await asCaretaker(request(app).post('/api/memories')).send({
            person_id: PERSON_ID,
            audio_path,
            description: 'Nope.'
        });

        expect(res.status).toBe(422);
    });

    it('refuses a person the caretaker does not own', async () => {
        mockHarness.db.people.push({
            id: '20000000-0000-4000-8000-000000000001',
            patient_id: UNASSIGNED_PATIENT_ID,
            name: 'Stranger'
        });

        const res = await asCaretaker(request(app).post('/api/memories')).send({
            person_id: '20000000-0000-4000-8000-000000000001',
            audio_path: `${UNASSIGNED_PATIENT_ID}/memory.webm`,
            description: 'Not mine.'
        });

        expect(res.status).toBe(403);
    });

    it('refuses a patient creating memories', async () => {
        const res = await asPatient(request(app).post('/api/memories')).send({
            person_id: PERSON_ID,
            audio_path: AUDIO_PATH
        });

        expect(res.status).toBe(403);
    });

    it('rejects a non-uuid person id', async () => {
        const res = await asCaretaker(request(app).post('/api/memories')).send({
            person_id: 'not-a-uuid',
            audio_path: AUDIO_PATH
        });

        expect(res.status).toBe(422);
    });

    it('rejects a description over the 500 char limit', async () => {
        const res = await asCaretaker(request(app).post('/api/memories')).send({
            person_id: PERSON_ID,
            audio_path: AUDIO_PATH,
            description: 'x'.repeat(501)
        });

        expect(res.status).toBe(422);
    });
});

describe('GET /api/memories/:personId', () => {
    it('lists memories with the primary one first', async () => {
        seedMemory({ id: '10000000-0000-4000-8000-000000000001', description: 'Secondary' });
        seedMemory({
            id: '10000000-0000-4000-8000-000000000002',
            description: 'Primary',
            is_primary: true
        });

        const res = await asCaretaker(request(app).get(`/api/memories/${PERSON_ID}`));

        expect(res.status).toBe(200);
        expect(res.body.memories[0].description).toBe('Primary');
    });

    it('lets the patient hear memories about their own people', async () => {
        seedMemory();
        const res = await asPatient(request(app).get(`/api/memories/${PERSON_ID}`));

        expect(res.status).toBe(200);
        expect(res.body.memories).toHaveLength(1);
    });

    it("refuses a patient reading another patient's person", async () => {
        mockHarness.db.people.push({
            id: '20000000-0000-4000-8000-000000000002',
            patient_id: UNASSIGNED_PATIENT_ID,
            name: 'Stranger'
        });

        const res = await asPatient(
            request(app).get('/api/memories/20000000-0000-4000-8000-000000000002')
        );

        expect(res.status).toBe(403);
    });

    it('refuses an unassigned caretaker', async () => {
        seedMemory();
        const res = await asOtherCaretaker(request(app).get(`/api/memories/${PERSON_ID}`));

        expect(res.status).toBe(403);
    });

    it('404s on an unknown person', async () => {
        const res = await asCaretaker(
            request(app).get('/api/memories/20000000-0000-4000-8000-000000000099')
        );

        expect(res.status).toBe(404);
    });

    it('rejects a non-uuid person id', async () => {
        const res = await asCaretaker(request(app).get('/api/memories/abc'));

        expect(res.status).toBe(422);
    });
});

describe('DELETE /api/memories/:id', () => {
    it('deletes a memory the caretaker owns', async () => {
        const row = seedMemory();
        const res = await asCaretaker(request(app).delete(`/api/memories/${row.id}`));

        expect(res.status).toBe(200);
        expect(mockHarness.rows('voice_memories')).toHaveLength(0);
    });

    it('404s on an unknown memory', async () => {
        const res = await asCaretaker(
            request(app).delete('/api/memories/10000000-0000-4000-8000-000000000099')
        );

        expect(res.status).toBe(404);
    });

    it("refuses another caretaker's memory and leaves it in place", async () => {
        const row = seedMemory();
        const res = await asOtherCaretaker(request(app).delete(`/api/memories/${row.id}`));

        expect(res.status).toBe(403);
        expect(mockHarness.rows('voice_memories')).toHaveLength(1);
    });

    it('refuses a patient deleting a memory', async () => {
        const row = seedMemory();
        const res = await asPatient(request(app).delete(`/api/memories/${row.id}`));

        expect(res.status).toBe(403);
    });
});
