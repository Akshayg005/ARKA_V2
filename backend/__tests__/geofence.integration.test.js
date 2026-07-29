/**
 * Geofence route integration tests.
 *
 * Exercised through the real Express app against the in-memory Supabase
 * harness, so authorization lookups, the Haversine check and the breach
 * cooldown all run as they do in production.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

const { CARETAKER_ID, PATIENT_ID, OTHER_CARETAKER_ID, UNASSIGNED_PATIENT_ID } = fixtures;

// Bandra, Mumbai — an arbitrary but fixed home point for the zone maths.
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

function seedZone(overrides = {}) {
    const zone = {
        id: fixtures.ZONE_ID,
        patient_id: PATIENT_ID,
        name: 'Home',
        center_lat: HOME.lat,
        center_lng: HOME.lng,
        radius_meters: 200,
        is_active: true,
        created_by: CARETAKER_ID,
        created_at: new Date().toISOString(),
        ...overrides
    };
    mockHarness.db.safe_zones.push(zone);
    return zone;
}

describe('POST /api/geofence/zones', () => {
    it('creates a zone for an assigned patient', async () => {
        const res = await asCaretaker(request(app).post('/api/geofence/zones')).send({
            patient_id: PATIENT_ID,
            name: 'Home',
            center_lat: HOME.lat,
            center_lng: HOME.lng,
            radius_meters: 250
        });

        expect(res.status).toBe(201);
        expect(res.body.zone).toMatchObject({
            patient_id: PATIENT_ID,
            name: 'Home',
            radius_meters: 250,
            created_by: CARETAKER_ID
        });
        expect(mockHarness.rows('safe_zones')).toHaveLength(1);
    });

    it('defaults the radius to 100m when omitted', async () => {
        const res = await asCaretaker(request(app).post('/api/geofence/zones')).send({
            patient_id: PATIENT_ID,
            name: 'Park',
            center_lat: HOME.lat,
            center_lng: HOME.lng
        });

        expect(res.status).toBe(201);
        expect(res.body.zone.radius_meters).toBe(100);
    });

    it('refuses a patient who is not assigned to this caretaker', async () => {
        const res = await asCaretaker(request(app).post('/api/geofence/zones')).send({
            patient_id: UNASSIGNED_PATIENT_ID,
            name: 'Somewhere',
            center_lat: HOME.lat,
            center_lng: HOME.lng
        });

        expect(res.status).toBe(403);
        expect(mockHarness.rows('safe_zones')).toHaveLength(0);
    });

    it('refuses a patient calling the caretaker-only route', async () => {
        const res = await asPatient(request(app).post('/api/geofence/zones')).send({
            patient_id: PATIENT_ID,
            name: 'Home',
            center_lat: HOME.lat,
            center_lng: HOME.lng
        });

        expect(res.status).toBe(403);
    });

    it.each([
        ['latitude above 90', { center_lat: 91, center_lng: 0 }],
        ['longitude below -180', { center_lat: 0, center_lng: -181 }],
        ['radius under the 10m floor', { center_lat: 0, center_lng: 0, radius_meters: 5 }],
        ['radius over the 50km ceiling', { center_lat: 0, center_lng: 0, radius_meters: 50001 }],
        ['a fractional radius', { center_lat: 0, center_lng: 0, radius_meters: 12.5 }]
    ])('rejects %s', async (_label, coords) => {
        const res = await asCaretaker(request(app).post('/api/geofence/zones')).send({
            patient_id: PATIENT_ID,
            name: 'Bad zone',
            ...coords
        });

        expect(res.status).toBe(422);
    });

    it('rejects coordinates sent as strings rather than numbers', async () => {
        const res = await asCaretaker(request(app).post('/api/geofence/zones')).send({
            patient_id: PATIENT_ID,
            name: 'Stringly typed',
            center_lat: '19.0596',
            center_lng: '72.8295'
        });

        expect(res.status).toBe(422);
    });

    it('surfaces a database failure as a 5xx rather than a 201', async () => {
        mockHarness.failOn('safe_zones.insert');

        const res = await asCaretaker(request(app).post('/api/geofence/zones')).send({
            patient_id: PATIENT_ID,
            name: 'Home',
            center_lat: HOME.lat,
            center_lng: HOME.lng
        });

        expect(res.status).toBeGreaterThanOrEqual(500);
    });
});

describe('GET /api/geofence/zones/:patientId', () => {
    it('returns only active zones for the patient', async () => {
        seedZone();
        seedZone({ id: '77777777-7777-4777-8777-777777777777', name: 'Retired', is_active: false });

        const res = await asCaretaker(request(app).get(`/api/geofence/zones/${PATIENT_ID}`));

        expect(res.status).toBe(200);
        expect(res.body.zones).toHaveLength(1);
        expect(res.body.zones[0].name).toBe('Home');
    });

    it('lets a patient read their own zones', async () => {
        seedZone();
        const res = await asPatient(request(app).get(`/api/geofence/zones/${PATIENT_ID}`));

        expect(res.status).toBe(200);
        expect(res.body.zones).toHaveLength(1);
    });

    it("refuses a patient reading another patient's zones", async () => {
        const res = await asPatient(
            request(app).get(`/api/geofence/zones/${UNASSIGNED_PATIENT_ID}`)
        );

        expect(res.status).toBe(403);
    });

    it('refuses a caretaker who is not assigned to the patient', async () => {
        seedZone();
        const res = await asOtherCaretaker(request(app).get(`/api/geofence/zones/${PATIENT_ID}`));

        expect(res.status).toBe(403);
    });

    it('rejects a non-uuid patient id before touching the database', async () => {
        const res = await asCaretaker(request(app).get('/api/geofence/zones/not-a-uuid'));

        expect(res.status).toBe(422);
    });
});

describe('DELETE /api/geofence/zones/:zoneId', () => {
    it('deletes a zone belonging to an assigned patient', async () => {
        seedZone();
        const res = await asCaretaker(
            request(app).delete(`/api/geofence/zones/${fixtures.ZONE_ID}`)
        );

        expect(res.status).toBe(200);
        expect(res.body.code).toBe('DELETED');
        expect(mockHarness.rows('safe_zones')).toHaveLength(0);
    });

    it('404s on a zone that does not exist', async () => {
        const res = await asCaretaker(
            request(app).delete('/api/geofence/zones/66666666-6666-4666-8666-666666666600')
        );

        expect(res.status).toBe(404);
    });

    it("refuses to delete another caretaker's zone, and leaves it in place", async () => {
        seedZone();
        const res = await asOtherCaretaker(
            request(app).delete(`/api/geofence/zones/${fixtures.ZONE_ID}`)
        );

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('NOT_AUTHORIZED');
        expect(mockHarness.rows('safe_zones')).toHaveLength(1);
    });
});

describe('POST /api/geofence/check-location', () => {
    it('reports safe when no zones are configured', async () => {
        const res = await asPatient(request(app).post('/api/geofence/check-location')).send(HOME);

        expect(res.status).toBe(200);
        expect(res.body.in_safe_zone).toBe(true);
        expect(res.body.message).toMatch(/no safe zones/i);
    });

    it('records every ping in location history', async () => {
        await asPatient(request(app).post('/api/geofence/check-location')).send({
            ...HOME,
            accuracy: 12
        });

        expect(mockHarness.rows('location_history')).toHaveLength(1);
        expect(mockHarness.rows('location_history')[0]).toMatchObject({
            patient_id: PATIENT_ID,
            accuracy: 12
        });
    });

    it('reports inside the zone when the patient is at its centre', async () => {
        seedZone();
        const res = await asPatient(request(app).post('/api/geofence/check-location')).send(HOME);

        expect(res.body.in_safe_zone).toBe(true);
        expect(res.body.current_zone).toBe('Home');
        expect(res.body.breach_recorded).toBe(false);
    });

    it('still reports inside just within the radius', async () => {
        seedZone({ radius_meters: 200 });
        // ~150m north of centre: one degree of latitude is ~111.32km.
        const res = await asPatient(request(app).post('/api/geofence/check-location')).send({
            lat: HOME.lat + 150 / 111320,
            lng: HOME.lng
        });

        expect(res.body.in_safe_zone).toBe(true);
    });

    it('raises a breach and an SOS once the patient is outside every zone', async () => {
        seedZone({ radius_meters: 100 });
        // ~1km north — comfortably outside a 100m radius.
        const res = await asPatient(request(app).post('/api/geofence/check-location')).send({
            lat: HOME.lat + 1000 / 111320,
            lng: HOME.lng
        });

        expect(res.body.in_safe_zone).toBe(false);
        expect(res.body.breach_recorded).toBe(true);
        expect(mockHarness.rows('geofence_breaches')).toHaveLength(1);
        expect(mockHarness.rows('sos_alerts')).toHaveLength(1);
        expect(mockHarness.rows('sos_alerts')[0].message).toMatch(/safe zone/i);
    });

    it('does not re-alert while an unacknowledged breach is still inside the cooldown', async () => {
        seedZone({ radius_meters: 100 });
        const away = { lat: HOME.lat + 1000 / 111320, lng: HOME.lng };

        await asPatient(request(app).post('/api/geofence/check-location')).send(away);
        // The client polls; four more pings must not mint four more alerts.
        for (let i = 0; i < 4; i += 1) {
            await asPatient(request(app).post('/api/geofence/check-location')).send(away);
        }

        expect(mockHarness.rows('geofence_breaches')).toHaveLength(1);
        expect(mockHarness.rows('sos_alerts')).toHaveLength(1);
    });

    it('re-arms once the open breach is acknowledged', async () => {
        seedZone({ radius_meters: 100 });
        const away = { lat: HOME.lat + 1000 / 111320, lng: HOME.lng };

        await asPatient(request(app).post('/api/geofence/check-location')).send(away);
        mockHarness.rows('geofence_breaches')[0].acknowledged = true;

        const res = await asPatient(request(app).post('/api/geofence/check-location')).send(away);

        expect(res.body.breach_recorded).toBe(true);
        expect(mockHarness.rows('geofence_breaches')).toHaveLength(2);
    });

    it('re-arms once the cooldown has elapsed', async () => {
        seedZone({ radius_meters: 100 });
        const away = { lat: HOME.lat + 1000 / 111320, lng: HOME.lng };

        await asPatient(request(app).post('/api/geofence/check-location')).send(away);
        // Age the open breach past the 10 minute window.
        mockHarness.rows('geofence_breaches')[0].created_at =
            new Date(Date.now() - 11 * 60 * 1000).toISOString();

        const res = await asPatient(request(app).post('/api/geofence/check-location')).send(away);

        expect(res.body.breach_recorded).toBe(true);
        expect(mockHarness.rows('geofence_breaches')).toHaveLength(2);
    });

    it('counts the patient as safe if any one of several zones contains them', async () => {
        seedZone({ name: 'Home', radius_meters: 50 });
        seedZone({
            id: '88888888-8888-4888-8888-888888888888',
            name: 'Day centre',
            center_lat: HOME.lat + 0.01,
            center_lng: HOME.lng,
            radius_meters: 300
        });

        const res = await asPatient(request(app).post('/api/geofence/check-location')).send({
            lat: HOME.lat + 0.01,
            lng: HOME.lng
        });

        expect(res.body.in_safe_zone).toBe(true);
        expect(res.body.current_zone).toBe('Day centre');
    });

    it('refuses a caretaker posting a patient location check', async () => {
        const res = await asCaretaker(request(app).post('/api/geofence/check-location')).send(HOME);

        expect(res.status).toBe(403);
    });

    it('rejects out-of-range coordinates', async () => {
        const res = await asPatient(request(app).post('/api/geofence/check-location')).send({
            lat: 200,
            lng: 0
        });

        expect(res.status).toBe(422);
    });
});

describe('GET /api/geofence/breaches', () => {
    function seedBreach(overrides = {}) {
        const breach = {
            id: `99999999-9999-4999-8999-${String(mockHarness.rows('geofence_breaches').length).padStart(12, '0')}`,
            patient_id: PATIENT_ID,
            breach_type: 'exit',
            acknowledged: false,
            created_at: new Date().toISOString(),
            ...overrides
        };
        mockHarness.db.geofence_breaches.push(breach);
        return breach;
    }

    it('scopes a patient to their own breaches', async () => {
        seedBreach();
        seedBreach({ patient_id: UNASSIGNED_PATIENT_ID });

        const res = await asPatient(request(app).get('/api/geofence/breaches'));

        expect(res.status).toBe(200);
        expect(res.body.breaches).toHaveLength(1);
        expect(res.body.breaches[0].patient_id).toBe(PATIENT_ID);
    });

    it('returns breaches across all of a caretaker\'s patients by default', async () => {
        seedBreach();
        seedBreach({ patient_id: UNASSIGNED_PATIENT_ID });

        const res = await asCaretaker(request(app).get('/api/geofence/breaches'));

        expect(res.status).toBe(200);
        expect(res.body.breaches).toHaveLength(1);
    });

    it('returns an empty list for a caretaker with no patients', async () => {
        seedBreach();
        const res = await asOtherCaretaker(request(app).get('/api/geofence/breaches'));

        expect(res.status).toBe(200);
        expect(res.body.breaches).toEqual([]);
    });

    it('filters by acknowledged state', async () => {
        seedBreach();
        seedBreach({ acknowledged: true });

        const open = await asPatient(
            request(app).get('/api/geofence/breaches?acknowledged=false')
        );
        const closed = await asPatient(
            request(app).get('/api/geofence/breaches?acknowledged=true')
        );

        expect(open.body.breaches).toHaveLength(1);
        expect(closed.body.breaches).toHaveLength(1);
        expect(closed.body.breaches[0].acknowledged).toBe(true);
    });

    it('refuses a caretaker filtering by an unassigned patient', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/geofence/breaches?patient_id=${UNASSIGNED_PATIENT_ID}`)
        );

        expect(res.status).toBe(403);
    });

    it('rejects an unexpected acknowledged value', async () => {
        const res = await asPatient(request(app).get('/api/geofence/breaches?acknowledged=maybe'));

        expect(res.status).toBe(422);
    });
});

describe('PATCH /api/geofence/breaches/:id/acknowledge', () => {
    const BREACH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    beforeEach(() => {
        mockHarness.db.geofence_breaches.push({
            id: BREACH_ID,
            patient_id: PATIENT_ID,
            breach_type: 'exit',
            acknowledged: false,
            created_at: new Date().toISOString()
        });
    });

    it('marks the breach acknowledged and stamps who did it', async () => {
        const res = await asCaretaker(
            request(app).patch(`/api/geofence/breaches/${BREACH_ID}/acknowledge`)
        );

        expect(res.status).toBe(200);
        expect(res.body.breach.acknowledged).toBe(true);
        expect(res.body.breach.acknowledged_by).toBe(CARETAKER_ID);
        expect(res.body.breach.acknowledged_at).toBeTruthy();
    });

    it('refuses a caretaker who is not assigned to that patient', async () => {
        const res = await asOtherCaretaker(
            request(app).patch(`/api/geofence/breaches/${BREACH_ID}/acknowledge`)
        );

        expect(res.status).toBe(403);
        expect(mockHarness.rows('geofence_breaches')[0].acknowledged).toBe(false);
    });

    it('refuses the patient acknowledging their own breach', async () => {
        const res = await asPatient(
            request(app).patch(`/api/geofence/breaches/${BREACH_ID}/acknowledge`)
        );

        expect(res.status).toBe(403);
    });

    it('404s on an unknown breach', async () => {
        const res = await asCaretaker(
            request(app).patch('/api/geofence/breaches/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa00/acknowledge')
        );

        expect(res.status).toBe(404);
    });
});

describe('GET /api/geofence/history/:patientId', () => {
    beforeEach(() => {
        for (let i = 0; i < 5; i += 1) {
            mockHarness.db.location_history.push({
                id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12, '0')}`,
                patient_id: PATIENT_ID,
                lat: HOME.lat,
                lng: HOME.lng,
                created_at: new Date(Date.now() - i * 60000).toISOString()
            });
        }
    });

    it('returns history newest first', async () => {
        const res = await asCaretaker(request(app).get(`/api/geofence/history/${PATIENT_ID}`));

        expect(res.status).toBe(200);
        expect(res.body.history).toHaveLength(5);
        const timestamps = res.body.history.map(h => h.created_at);
        expect([...timestamps].sort().reverse()).toEqual(timestamps);
    });

    it('honours the limit parameter', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/geofence/history/${PATIENT_ID}?limit=2`)
        );

        expect(res.body.history).toHaveLength(2);
    });

    it('rejects a limit past the 1000 row ceiling', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/geofence/history/${PATIENT_ID}?limit=99999`)
        );

        expect(res.status).toBe(422);
    });

    it("refuses a patient reading another patient's history", async () => {
        const res = await asPatient(
            request(app).get(`/api/geofence/history/${UNASSIGNED_PATIENT_ID}`)
        );

        expect(res.status).toBe(403);
    });

    it('refuses an unassigned caretaker', async () => {
        const res = await asOtherCaretaker(
            request(app).get(`/api/geofence/history/${PATIENT_ID}`)
        );

        expect(res.status).toBe(403);
    });
});

describe('authentication is required across the whole router', () => {
    it.each([
        ['post', '/api/geofence/zones'],
        ['get', `/api/geofence/zones/${PATIENT_ID}`],
        ['post', '/api/geofence/check-location'],
        ['get', '/api/geofence/breaches'],
        ['get', `/api/geofence/history/${PATIENT_ID}`]
    ])('%s %s returns 401 without a bearer token', async (method, path) => {
        const res = await request(app)[method](path);
        expect(res.status).toBe(401);
    });

    it('rejects a token the auth server does not recognise', async () => {
        const res = await request(app)
            .get('/api/geofence/breaches')
            .set('Authorization', 'Bearer forged-token');

        expect(res.status).toBe(401);
        expect(res.body.code).toBe('AUTH_INVALID');
    });
});
