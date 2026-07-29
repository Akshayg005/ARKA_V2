/**
 * Finding a patient by their ID.
 *
 * This replaced a search by name, and the two things it has to get right are in
 * tension. It must be forgiving about *how* the ID is typed — it arrives having
 * been read down a phone line by someone with Alzheimer's and typed back by
 * someone flustered — while giving away nothing about the person behind it
 * beyond what is needed to say "yes, that is Mum".
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');
const { normalisePublicId } = require('../src/middleware/validateInput');

const { PATIENT_ID, UNASSIGNED_PATIENT_ID } = fixtures;

let caretakerToken;
let otherCaretakerToken;

beforeEach(() => {
    mockHarness.reset(fixtures.baseSeed());
    caretakerToken = mockHarness.authenticate(fixtures.caretaker);
    otherCaretakerToken = mockHarness.authenticate(fixtures.otherCaretaker);
});

const asCaretaker = req => req.set('Authorization', `Bearer ${caretakerToken}`);
const asOtherCaretaker = req => req.set('Authorization', `Bearer ${otherCaretakerToken}`);

const lookup = (id, as = asCaretaker) =>
    as(request(app).get(`/api/patients/lookup?public_id=${encodeURIComponent(id)}`));

describe('normalisePublicId', () => {
    it('accepts the canonical form', () => {
        expect(normalisePublicId('ARKA-P-K7M2QX')).toBe('ARKA-P-K7M2QX');
    });

    it.each([
        ['arka-p-k7m2qx', 'lowercased'],
        ['ARKAPK7M2QX', 'typed without hyphens'],
        ['  ARKA-P-K7M2QX  ', 'pasted with whitespace'],
        ['K7M2QX', 'only the part that varies'],
        ['P-K7M2QX', 'without the ARKA prefix'],
        ['arka p k7m2qx', 'read out with spaces']
    ])('normalises %s (%s)', (input) => {
        expect(normalisePublicId(input)).toBe('ARKA-P-K7M2QX');
    });

    it('does not eat a leading P that is part of the code itself', () => {
        // "PK2M3Q" is six characters — a whole body — and stripping the P would
        // silently look up a five-character code that belongs to nobody.
        expect(normalisePublicId('PK2M3Q')).toBe('ARKA-P-PK2M3Q');
    });
});

describe('GET /api/patients/lookup', () => {
    it('finds the patient behind an ID', async () => {
        const res = await lookup('ARKA-P-K7M2QX');

        expect(res.status).toBe(200);
        expect(res.body.patient).toMatchObject({
            id: PATIENT_ID,
            public_id: 'ARKA-P-K7M2QX',
            full_name: 'Pat Ient'
        });
    });

    it('finds them however the ID was typed', async () => {
        const res = await lookup('arka p k7m2qx');

        expect(res.status).toBe(200);
        expect(res.body.patient.id).toBe(PATIENT_ID);
    });

    it('returns an age rather than a date of birth', async () => {
        const res = await lookup('ARKA-P-K7M2QX');

        // Enough to recognise someone you already know; not a security answer.
        expect(typeof res.body.patient.age).toBe('number');
        expect(res.body.patient.date_of_birth).toBeUndefined();
    });

    it('masks the phone number down to a check digit or two', async () => {
        const res = await lookup('ARKA-P-K7M2QX');

        expect(res.body.patient.phone_hint).toBe('••• ••• 00');
        expect(res.body.patient.phone).toBeUndefined();
    });

    it('gives away no address, emergency contact or email', async () => {
        const res = await lookup('ARKA-P-K7M2QX');

        for (const field of ['address', 'email', 'emergency_contact_name', 'emergency_contact_phone', 'avatar_path']) {
            expect(res.body.patient[field]).toBeUndefined();
        }
    });

    it('says when the patient is already in your care', async () => {
        const res = await lookup('ARKA-P-K7M2QX');

        expect(res.body.already_in_your_care).toBe(true);
    });

    it('says how many people already look after them, but not who', async () => {
        const res = await lookup('ARKA-P-K7M2QX', asOtherCaretaker);

        expect(res.body.already_in_your_care).toBe(false);
        expect(res.body.caretaker_count).toBe(1);
        expect(JSON.stringify(res.body)).not.toContain('Cara Taker');
    });

    it('finds a patient nobody is looking after yet', async () => {
        const res = await lookup('ARKA-P-R4T8WY');

        expect(res.status).toBe(200);
        expect(res.body.patient.id).toBe(UNASSIGNED_PATIENT_ID);
        expect(res.body.caretaker_count).toBe(0);
    });

    it('answers 404 for an ID nobody holds', async () => {
        const res = await lookup('ARKA-P-ZZZZZZ');

        expect(res.status).toBe(404);
        expect(res.body.code).toBe('NOT_FOUND');
    });

    it('answers a caretaker ID identically to a nonexistent one', async () => {
        // Confirming "that ID belongs to a carer" would make this an
        // account-enumeration oracle, and the difference helps nobody typing.
        mockHarness.db.profiles.push({
            id: '77777777-7777-4777-8777-777777777777',
            role: 'caretaker',
            full_name: 'Carer Person',
            public_id: 'ARKA-P-CCCCCC'
        });

        const res = await lookup('ARKA-P-CCCCCC');

        expect(res.status).toBe(404);
        expect(res.body.code).toBe('NOT_FOUND');
    });

    it('rejects something that is not an ID at all', async () => {
        const res = await lookup('Meenakshi');

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('requires an ID', async () => {
        const res = asCaretaker(request(app).get('/api/patients/lookup'));

        expect((await res).status).toBe(422);
    });
});
