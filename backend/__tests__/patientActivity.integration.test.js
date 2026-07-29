/**
 * The caretaker's activity feed for one patient.
 *
 * This is the endpoint behind the dashboard panel that was silently empty: it
 * embedded a `geofence_events` table that has never existed, so PostgREST
 * rejected the select, the error was discarded, and every caretaker was told
 * "No recent location data" regardless of the truth. The location tests below
 * exist so that cannot recur quietly.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

const { PATIENT_ID, CARETAKER_ID, OTHER_CARETAKER_ID } = fixtures;
const HOME = { lat: 19.0596, lng: 72.8295 };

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

const activityUrl = `/api/patients/${PATIENT_ID}/activity`;

function seedLocation(overrides = {}) {
    const row = {
        id: `b0000000-0000-4000-8000-${String(mockHarness.rows('location_history').length).padStart(12, '0')}`,
        patient_id: PATIENT_ID,
        lat: HOME.lat,
        lng: HOME.lng,
        accuracy: 12,
        created_at: new Date().toISOString(),
        ...overrides
    };
    mockHarness.db.location_history.push(row);
    return row;
}

function seedZone(overrides = {}) {
    const zone = {
        id: fixtures.ZONE_ID,
        patient_id: PATIENT_ID,
        name: 'Home',
        center_lat: HOME.lat,
        center_lng: HOME.lng,
        radius_meters: 200,
        is_active: true,
        ...overrides
    };
    mockHarness.db.safe_zones.push(zone);
    return zone;
}

describe('where the patient is', () => {
    it('returns recorded positions rather than an empty list', async () => {
        seedLocation();
        seedLocation({ created_at: new Date(Date.now() - 60000).toISOString() });

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.status).toBe(200);
        expect(res.body.locations).toHaveLength(2);
    });

    it('surfaces the most recent position separately', async () => {
        seedLocation({ created_at: '2026-07-28T08:00:00.000Z', lat: 19.01 });
        seedLocation({ created_at: '2026-07-28T12:00:00.000Z', lat: 19.09 });

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.current_location.lat).toBe(19.09);
    });

    it('keeps the accuracy, so the map can be honest about precision', async () => {
        seedLocation({ accuracy: 45 });

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.current_location.accuracy).toBe(45);
    });

    it('caps the history at five positions', async () => {
        for (let i = 0; i < 12; i += 1) {
            seedLocation({ created_at: new Date(Date.now() - i * 60000).toISOString() });
        }

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.locations).toHaveLength(5);
    });

    it('reports no location rather than failing when none has been recorded', async () => {
        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.status).toBe(200);
        expect(res.body.locations).toEqual([]);
        expect(res.body.current_location).toBeNull();
    });
});

describe('safe zone state', () => {
    it('names the zone the patient is inside', async () => {
        seedZone();
        seedLocation();

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.in_safe_zone).toBe('Home');
    });

    it('reports false when the patient is outside every zone', async () => {
        seedZone({ radius_meters: 100 });
        // ~1km north of the zone centre.
        seedLocation({ lat: HOME.lat + 1000 / 111320 });

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.in_safe_zone).toBe(false);
    });

    // "No zones configured" and "outside their zone" are different situations
    // and the dashboard words them differently. Conflating them would have
    // caretakers chasing alarms for patients who were never being tracked.
    it('reports null when no safe zones are configured at all', async () => {
        seedLocation();

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.in_safe_zone).toBeNull();
    });

    it('returns the configured zones', async () => {
        seedZone();

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.safe_zones).toHaveLength(1);
        expect(res.body.safe_zones[0].name).toBe('Home');
    });

    it('ignores a retired zone', async () => {
        seedZone({ is_active: false });
        seedLocation();

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.safe_zones).toEqual([]);
        expect(res.body.in_safe_zone).toBeNull();
    });

    it('reports unacknowledged breaches', async () => {
        mockHarness.db.geofence_breaches.push({
            id: 'c0000000-0000-4000-8000-000000000001',
            patient_id: PATIENT_ID,
            breach_type: 'exit',
            acknowledged: false,
            location: HOME,
            created_at: new Date().toISOString()
        });

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.open_breaches).toHaveLength(1);
    });

    it('omits breaches that have been acknowledged', async () => {
        mockHarness.db.geofence_breaches.push({
            id: 'c0000000-0000-4000-8000-000000000002',
            patient_id: PATIENT_ID,
            breach_type: 'exit',
            acknowledged: true,
            location: HOME,
            created_at: new Date().toISOString()
        });

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.open_breaches).toEqual([]);
    });
});

describe('a failing sub-query is reported, not swallowed', () => {
    // The original defect was silent: a broken select produced an empty list
    // that read as "nothing to report". Now the client is told which part could
    // not be loaded, so it can say so instead of implying all is well.
    it('names the part that failed', async () => {
        mockHarness.failOn('location_history');

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.status).toBe(200);
        expect(res.body.unavailable).toContain('locations');
    });

    it('still returns the parts that worked', async () => {
        mockHarness.failOn('location_history');
        mockHarness.db.medication_doses.push({
            id: 'd0000000-0000-4000-8000-000000000001',
            patient_id: PATIENT_ID,
            medication_id: '77777777-7777-4777-8777-777777777777',
            scheduled_time: '08:00',
            status: 'taken',
            dose_date: new Date().toISOString().slice(0, 10)
        });

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.medications).toHaveLength(1);
    });

    it('reports nothing unavailable on a healthy request', async () => {
        seedLocation();

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.unavailable).toEqual([]);
    });
});

describe('other caretakers', () => {
    it('lists the patient’s other carers, not the caller', async () => {
        mockHarness.db.care_relationships.push({
            id: 'a0000000-0000-4000-8000-000000000001',
            patient_id: PATIENT_ID,
            caretaker_id: OTHER_CARETAKER_ID,
            relationship: 'Nurse',
            created_at: new Date().toISOString()
        });

        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.other_caretakers).toHaveLength(1);
        expect(res.body.other_caretakers[0].relationship).toBe('Nurse');
    });

    it('is empty when the caller is the only carer', async () => {
        const res = await asCaretaker(request(app).get(activityUrl));

        expect(res.body.other_caretakers).toEqual([]);
    });
});

describe('access control', () => {
    it('refuses a caretaker who is not assigned to this patient', async () => {
        const res = await asOtherCaretaker(request(app).get(activityUrl));

        expect(res.status).toBe(403);
    });

    it('refuses a patient reading the caretaker feed', async () => {
        const res = await asPatient(request(app).get(activityUrl));

        expect(res.status).toBe(403);
    });

    it('rejects a non-uuid patient id', async () => {
        const res = await asCaretaker(request(app).get('/api/patients/not-a-uuid/activity'));

        expect(res.status).toBe(422);
    });

    it('requires authentication', async () => {
        const res = await request(app).get(activityUrl);

        expect(res.status).toBe(401);
    });
});

describe('GET /api/patients returns what the dashboard needs to identify someone', () => {
    it('includes the care relationship recorded at signup or claim', async () => {
        const res = await asCaretaker(request(app).get('/api/patients'));

        expect(res.status).toBe(200);
        expect(res.body.patients[0].care_relationship).toBe('Daughter');
    });

    it('includes the notes the caretaker wrote', async () => {
        const res = await asCaretaker(request(app).get('/api/patients'));

        expect(res.body.patients[0].care_notes).toBe('Prefers to be called Pat.');
    });

    it('includes the identifying details a caretaker needs', async () => {
        const res = await asCaretaker(request(app).get('/api/patients'));

        expect(res.body.patients[0]).toMatchObject({
            id: PATIENT_ID,
            full_name: 'Pat Ient',
            phone: expect.any(String)
        });
    });

    it('does not list a patient belonging to another caretaker', async () => {
        const res = await asOtherCaretaker(request(app).get('/api/patients'));

        expect(res.body.patients).toEqual([]);
    });

    // A caretaker seeing the same person three times cannot tell which card is
    // real. The unique constraint should prevent duplicate links, but the
    // roster collapses them either way.
    it('lists a patient once even if the link is duplicated', async () => {
        mockHarness.db.care_relationships.push({
            id: 'dup-1',
            patient_id: PATIENT_ID,
            caretaker_id: CARETAKER_ID,
            relationship: 'Daughter',
            created_at: '2026-02-01T00:00:00.000Z'
        });
        mockHarness.db.care_relationships.push({
            id: 'dup-2',
            patient_id: PATIENT_ID,
            caretaker_id: CARETAKER_ID,
            relationship: 'Daughter',
            created_at: '2026-03-01T00:00:00.000Z'
        });

        const res = await asCaretaker(request(app).get('/api/patients'));

        expect(res.body.patients).toHaveLength(1);
    });

    it('keeps the relationship from the earliest link', async () => {
        mockHarness.db.care_relationships.push({
            id: 'dup-later',
            patient_id: PATIENT_ID,
            caretaker_id: CARETAKER_ID,
            relationship: 'Something added later',
            created_at: '2026-06-01T00:00:00.000Z'
        });

        const res = await asCaretaker(request(app).get('/api/patients'));

        expect(res.body.patients[0].care_relationship).toBe('Daughter');
    });

    // `{...(null || {})}` spreads nothing, so a link with no profile behind it
    // used to render a nameless card with an undefined id.
    it('skips a link whose patient profile is missing', async () => {
        mockHarness.db.care_relationships.push({
            id: 'orphan',
            patient_id: '00000000-0000-4000-8000-000000000404',
            caretaker_id: CARETAKER_ID,
            relationship: 'Ghost',
            created_at: '2026-01-01T00:00:00.000Z'
        });

        const res = await asCaretaker(request(app).get('/api/patients'));

        expect(res.body.patients).toHaveLength(1);
        expect(res.body.patients.every(p => p.id && p.full_name)).toBe(true);
    });

    it('still lists several distinct patients', async () => {
        mockHarness.db.care_relationships.push({
            id: 'second-patient',
            patient_id: fixtures.UNASSIGNED_PATIENT_ID,
            caretaker_id: CARETAKER_ID,
            relationship: 'Neighbour',
            created_at: '2026-01-01T00:00:00.000Z'
        });

        const res = await asCaretaker(request(app).get('/api/patients'));

        expect(res.body.patients).toHaveLength(2);
    });
});
