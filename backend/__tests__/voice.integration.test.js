/**
 * Voice intent dictionary route tests.
 *
 * The interesting behaviour here is not the query — it is that a patient must
 * never receive caretaker phrasings, and that the ETag actually saves a
 * round trip.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

const INTENTS = [
    {
        id: 'f0000000-0000-4000-8000-000000000001',
        intent_key: 'who_is_this',
        phrases: ['who is this', 'kaun hai'],
        target_feature: 'recognize',
        required_role: 'patient',
        required_permissions: [],
        priority: 10,
        locale: 'en',
        enabled: true
    },
    {
        id: 'f0000000-0000-4000-8000-000000000002',
        intent_key: 'open_dashboard',
        phrases: ['open dashboard'],
        target_feature: 'dashboard',
        required_role: 'caretaker',
        required_permissions: [],
        priority: 20,
        locale: 'en',
        enabled: true
    },
    {
        id: 'f0000000-0000-4000-8000-000000000003',
        intent_key: 'go_home',
        phrases: ['go home'],
        target_feature: 'home',
        required_role: 'any',
        required_permissions: [],
        priority: 5,
        locale: 'en',
        enabled: true
    },
    {
        id: 'f0000000-0000-4000-8000-000000000004',
        intent_key: 'retired',
        phrases: ['old command'],
        target_feature: 'nothing',
        required_role: 'patient',
        required_permissions: [],
        priority: 1,
        locale: 'en',
        enabled: false
    },
    {
        id: 'f0000000-0000-4000-8000-000000000005',
        intent_key: 'kaun_hai_hi',
        phrases: ['यह कौन है'],
        target_feature: 'recognize',
        required_role: 'patient',
        required_permissions: [],
        priority: 10,
        locale: 'hi',
        enabled: true
    }
];

let caretakerToken;
let patientToken;

beforeEach(() => {
    const seed = fixtures.baseSeed();
    seed.voice_intents = INTENTS;
    mockHarness.reset(seed);
    caretakerToken = mockHarness.authenticate(fixtures.caretaker);
    patientToken = mockHarness.authenticate(fixtures.patient);
});

const asCaretaker = req => req.set('Authorization', `Bearer ${caretakerToken}`);
const asPatient = req => req.set('Authorization', `Bearer ${patientToken}`);

describe('GET /api/voice/intents', () => {
    it('gives a patient their own intents plus the role-agnostic ones', async () => {
        const res = await asPatient(request(app).get('/api/voice/intents'));

        expect(res.status).toBe(200);
        const keys = res.body.intents.map(i => i.intent_key);
        expect(keys).toContain('who_is_this');
        expect(keys).toContain('go_home');
        expect(keys).not.toContain('open_dashboard');
    });

    it('never leaks caretaker phrasings to a patient', async () => {
        const res = await asPatient(request(app).get('/api/voice/intents'));

        const everyPhrase = res.body.intents.flatMap(i => i.phrases);
        expect(everyPhrase).not.toContain('open dashboard');
    });

    it('gives a caretaker their intents plus the role-agnostic ones', async () => {
        const res = await asCaretaker(request(app).get('/api/voice/intents'));

        const keys = res.body.intents.map(i => i.intent_key);
        expect(keys).toEqual(expect.arrayContaining(['open_dashboard', 'go_home']));
        expect(keys).not.toContain('who_is_this');
    });

    it('omits disabled intents', async () => {
        const res = await asPatient(request(app).get('/api/voice/intents'));

        expect(res.body.intents.map(i => i.intent_key)).not.toContain('retired');
    });

    it('defaults to the English dictionary', async () => {
        const res = await asPatient(request(app).get('/api/voice/intents'));

        expect(res.body.locale).toBe('en');
        expect(res.body.intents.map(i => i.intent_key)).not.toContain('kaun_hai_hi');
    });

    it('serves another locale when asked', async () => {
        const res = await asPatient(request(app).get('/api/voice/intents?locale=hi'));

        expect(res.body.locale).toBe('hi');
        expect(res.body.intents.map(i => i.intent_key)).toEqual(['kaun_hai_hi']);
    });

    it('returns an empty dictionary for a locale with no rows, not an error', async () => {
        const res = await asPatient(request(app).get('/api/voice/intents?locale=fr'));

        expect(res.status).toBe(200);
        expect(res.body.intents).toEqual([]);
    });

    it('orders by priority so the most specific match is tried first', async () => {
        const res = await asPatient(request(app).get('/api/voice/intents'));

        const priorities = res.body.intents.map(i => i.priority);
        expect([...priorities].sort((a, b) => a - b)).toEqual(priorities);
    });

    it('sends an ETag and a private cache directive', async () => {
        const res = await asPatient(request(app).get('/api/voice/intents'));

        expect(res.headers.etag).toMatch(/^W\//);
        expect(res.headers['cache-control']).toBe('private, max-age=300');
    });

    it('answers 304 when the client already has the current dictionary', async () => {
        const first = await asPatient(request(app).get('/api/voice/intents'));

        const second = await asPatient(request(app).get('/api/voice/intents'))
            .set('If-None-Match', first.headers.etag);

        expect(second.status).toBe(304);
    });

    it('issues a different ETag once the dictionary changes', async () => {
        const first = await asPatient(request(app).get('/api/voice/intents'));

        mockHarness.db.voice_intents.push({
            id: 'f0000000-0000-4000-8000-000000000006',
            intent_key: 'call_family',
            phrases: ['call my daughter'],
            target_feature: 'contacts',
            required_role: 'patient',
            required_permissions: [],
            priority: 15,
            locale: 'en',
            enabled: true
        });

        const second = await asPatient(request(app).get('/api/voice/intents'));

        expect(second.status).toBe(200);
        expect(second.headers.etag).not.toBe(first.headers.etag);
    });

    it('gives different roles different ETags, so one cannot serve the other', async () => {
        const forPatient = await asPatient(request(app).get('/api/voice/intents'));
        const forCaretaker = await asCaretaker(request(app).get('/api/voice/intents'));

        expect(forPatient.headers.etag).not.toBe(forCaretaker.headers.etag);
    });

    it('requires authentication', async () => {
        const res = await request(app).get('/api/voice/intents');

        expect(res.status).toBe(401);
    });

    it('reports a database failure rather than serving an empty dictionary', async () => {
        mockHarness.failOn('voice_intents');

        const res = await asPatient(request(app).get('/api/voice/intents'));

        expect(res.status).toBeGreaterThanOrEqual(500);
    });
});
