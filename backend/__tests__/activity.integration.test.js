/**
 * Daily activity log integration tests.
 *
 * Two things carry the weight here: a caretaker must only ever see their own
 * patient's day, and the day boundary must be the patient's, not the server's.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

const { PATIENT_ID, UNASSIGNED_PATIENT_ID } = fixtures;
const TODAY = '2026-07-28';
const YESTERDAY = '2026-07-27';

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

function seedEvent(overrides = {}) {
    const row = {
        id: `e0000000-0000-4000-8000-${String(mockHarness.rows('activity_events').length).padStart(12, '0')}`,
        patient_id: PATIENT_ID,
        event_type: 'voice_command',
        summary: 'Asked: where are my glasses',
        detail: {},
        event_date: TODAY,
        event_time: '09:30',
        created_at: new Date().toISOString(),
        ...overrides
    };
    mockHarness.db.activity_events.push(row);
    return row;
}

describe('POST /api/activity', () => {
    it('records something the patient did', async () => {
        const res = await asPatient(request(app).post('/api/activity')).send({
            event_type: 'voice_command',
            summary: 'Asked: what day is it',
            detail: { transcript: 'what day is it' },
            date: TODAY,
            time: '09:30'
        });

        expect(res.status).toBe(201);
        expect(res.body.event).toMatchObject({
            patient_id: PATIENT_ID,
            event_type: 'voice_command',
            summary: 'Asked: what day is it',
            event_date: TODAY
        });
    });

    it('files the event under the day the patient sent, not the server clock', async () => {
        await asPatient(request(app).post('/api/activity')).send({
            event_type: 'medication',
            summary: 'Took Donepezil',
            date: YESTERDAY,
            time: '23:45'
        });

        expect(mockHarness.rows('activity_events')[0].event_date).toBe(YESTERDAY);
    });

    it('always attributes the event to the caller, ignoring any patient_id sent', async () => {
        await asPatient(request(app).post('/api/activity')).send({
            event_type: 'sos',
            summary: 'Asked for help',
            patient_id: UNASSIGNED_PATIENT_ID,
            date: TODAY,
            time: '10:00'
        });

        expect(mockHarness.rows('activity_events')[0].patient_id).toBe(PATIENT_ID);
    });

    it('defaults detail to an empty object', async () => {
        const res = await asPatient(request(app).post('/api/activity')).send({
            event_type: 'screen',
            summary: 'Opened medicines',
            date: TODAY,
            time: '08:00'
        });

        expect(res.body.event.detail).toEqual({});
    });

    it('refuses a caretaker writing into a patient record', async () => {
        const res = await asCaretaker(request(app).post('/api/activity')).send({
            event_type: 'voice_command',
            summary: 'Something the caretaker made up',
            date: TODAY,
            time: '09:30'
        });

        expect(res.status).toBe(403);
        expect(mockHarness.rows('activity_events')).toHaveLength(0);
    });

    it.each([
        ['an unknown event type', { event_type: 'gossip', summary: 'x', date: TODAY, time: '09:30' }],
        ['an empty summary', { event_type: 'sos', summary: '', date: TODAY, time: '09:30' }],
        ['a summary over 500 chars', { event_type: 'sos', summary: 'x'.repeat(501), date: TODAY, time: '09:30' }],
        ['a malformed date', { event_type: 'sos', summary: 'x', date: '28-07-2026', time: '09:30' }],
        ['a malformed time', { event_type: 'sos', summary: 'x', date: TODAY, time: '9am' }],
        ['a missing date', { event_type: 'sos', summary: 'x', time: '09:30' }]
    ])('rejects %s', async (_label, body) => {
        const res = await asPatient(request(app).post('/api/activity')).send(body);

        expect(res.status).toBe(422);
    });

    it('requires authentication', async () => {
        const res = await request(app).post('/api/activity').send({
            event_type: 'sos', summary: 'x', date: TODAY, time: '09:30'
        });

        expect(res.status).toBe(401);
    });
});

describe('GET /api/activity', () => {
    it('gives a caretaker their patient’s day', async () => {
        seedEvent();
        seedEvent({ event_type: 'medication', summary: 'Took Donepezil', event_time: '08:05' });

        const res = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${TODAY}`)
        );

        expect(res.status).toBe(200);
        expect(res.body.events).toHaveLength(2);
        expect(res.body.totals.all).toBe(2);
    });

    it('groups the day by what kind of thing happened', async () => {
        seedEvent();
        seedEvent({ summary: 'Asked: what day is it', event_time: '10:00' });
        seedEvent({ event_type: 'medication', summary: 'Took Donepezil', event_time: '08:05' });

        const res = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${TODAY}`)
        );

        const voice = res.body.groups.find(g => g.type === 'voice_command');
        expect(voice.count).toBe(2);
        expect(voice.label).toBe('Asked Saathi');
        expect(res.body.totals.voice_command).toBe(2);
    });

    it('orders the timeline newest first', async () => {
        seedEvent({ event_time: '08:00', summary: 'first' });
        seedEvent({ event_time: '15:00', summary: 'last' });

        const res = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${TODAY}`)
        );

        expect(res.body.events[0].summary).toBe('last');
    });

    it('reports when the day started and ended', async () => {
        seedEvent({ event_time: '08:00' });
        seedEvent({ event_time: '19:30' });

        const res = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${TODAY}`)
        );

        expect(res.body.first_at).toBe('08:00');
        expect(res.body.last_at).toBe('19:30');
    });

    // This is what "resets each day" means: yesterday's entries do not bleed
    // into today's view, but they are still there if the caretaker looks back.
    it('shows only the requested day', async () => {
        seedEvent({ summary: 'today thing' });
        seedEvent({ event_date: YESTERDAY, summary: 'yesterday thing' });

        const today = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${TODAY}`)
        );

        expect(today.body.events).toHaveLength(1);
        expect(today.body.events[0].summary).toBe('today thing');
    });

    it('can still look back at an earlier day', async () => {
        seedEvent({ event_date: YESTERDAY, summary: 'yesterday thing' });

        const res = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${YESTERDAY}`)
        );

        expect(res.body.events).toHaveLength(1);
        expect(res.body.date).toBe(YESTERDAY);
    });

    it('returns an empty day rather than an error when nothing happened', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${TODAY}`)
        );

        expect(res.status).toBe(200);
        expect(res.body.events).toEqual([]);
        expect(res.body.groups).toEqual([]);
        expect(res.body.first_at).toBeNull();
    });

    it('lets a patient read their own day without naming themselves', async () => {
        seedEvent();

        const res = await asPatient(request(app).get(`/api/activity?date=${TODAY}`));

        expect(res.status).toBe(200);
        expect(res.body.patient_id).toBe(PATIENT_ID);
    });

    it("ignores a patient_id a patient supplies for someone else", async () => {
        seedEvent();
        seedEvent({ patient_id: UNASSIGNED_PATIENT_ID, summary: 'not theirs' });

        const res = await asPatient(
            request(app).get(`/api/activity?patient_id=${UNASSIGNED_PATIENT_ID}&date=${TODAY}`)
        );

        expect(res.body.patient_id).toBe(PATIENT_ID);
        expect(res.body.events.every(e => e.patient_id === PATIENT_ID)).toBe(true);
    });

    it('refuses a caretaker asking about someone else’s patient', async () => {
        seedEvent();

        const res = await asOtherCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${TODAY}`)
        );

        expect(res.status).toBe(403);
    });

    it('requires a caretaker to name a patient', async () => {
        const res = await asCaretaker(request(app).get(`/api/activity?date=${TODAY}`));

        expect(res.status).toBe(422);
    });

    it('rejects a malformed date', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=yesterday`)
        );

        expect(res.status).toBe(422);
    });

    it('caps how much of a day can be pulled at once', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/activity?patient_id=${PATIENT_ID}&date=${TODAY}&limit=9999`)
        );

        expect(res.status).toBe(422);
    });
});

describe('GET /api/activity/trend', () => {
    it('returns one entry per day in the window, including quiet days', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/activity/trend?patient_id=${PATIENT_ID}&days=7`)
        );

        expect(res.status).toBe(200);
        expect(res.body.days).toHaveLength(7);
        // A day with nothing recorded is a zero, not a gap — "we have no data"
        // and "nothing happened" mean different things to a caretaker.
        expect(res.body.days.every(d => typeof d.total === 'number')).toBe(true);
    });

    it('counts today’s events', async () => {
        const today = new Date().toISOString().slice(0, 10);
        seedEvent({ event_date: today });
        seedEvent({ event_date: today, event_type: 'sos', summary: 'Asked for help' });

        const res = await asCaretaker(
            request(app).get(`/api/activity/trend?patient_id=${PATIENT_ID}&days=3`)
        );

        const todayEntry = res.body.days.find(d => d.date === today);
        expect(todayEntry.total).toBe(2);
        expect(todayEntry.by_type.sos).toBe(1);
    });

    it('refuses an unassigned caretaker', async () => {
        const res = await asOtherCaretaker(
            request(app).get(`/api/activity/trend?patient_id=${PATIENT_ID}`)
        );

        expect(res.status).toBe(403);
    });

    it('rejects a window longer than 90 days', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/activity/trend?patient_id=${PATIENT_ID}&days=365`)
        );

        expect(res.status).toBe(422);
    });
});
