/**
 * Spoken reminders.
 *
 * The rule worth testing hardest is the one about lateness. A reminder is a
 * sentence read aloud to someone who cannot check it against a clock, so a
 * stale one is not a delayed reminder — it is a false statement delivered with
 * authority. Most of what follows is about making sure nothing is ever said
 * after its moment has gone, and that nothing is said twice.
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
    mockHarness.reset(fixtures.baseSeed());
    caretakerToken = mockHarness.authenticate(fixtures.caretaker);
    patientToken = mockHarness.authenticate(fixtures.patient);
    otherCaretakerToken = mockHarness.authenticate(fixtures.otherCaretaker);
});

const asCaretaker = req => req.set('Authorization', `Bearer ${caretakerToken}`);
const asPatient = req => req.set('Authorization', `Bearer ${patientToken}`);
const asOtherCaretaker = req => req.set('Authorization', `Bearer ${otherCaretakerToken}`);

const TOMORROW = '2026-08-01';

function seedReminder(overrides = {}) {
    const row = {
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        patient_id: PATIENT_ID,
        title: 'Deepa is coming to visit',
        notes: null,
        remind_date: '2026-07-29',
        remind_time: '17:00',
        is_active: true,
        announced_at: null,
        acknowledged_at: null,
        created_by: CARETAKER_ID,
        ...overrides
    };
    mockHarness.db.reminders.push(row);
    return row;
}

describe('POST /api/reminders', () => {
    it('schedules a reminder for an assigned patient', async () => {
        const res = await asCaretaker(request(app).post('/api/reminders')).send({
            patient_id: PATIENT_ID,
            title: 'Deepa is coming to visit',
            notes: 'She will let herself in',
            remind_date: TOMORROW,
            remind_time: '17:00'
        });

        expect(res.status).toBe(201);
        expect(res.body.reminder).toMatchObject({
            patient_id: PATIENT_ID,
            title: 'Deepa is coming to visit',
            remind_date: TOMORROW,
            remind_time: '17:00',
            created_by: CARETAKER_ID
        });
        expect(res.body.reminder.announced_at).toBeNull();
    });

    it('refuses a caretaker who does not look after that patient', async () => {
        const res = await asOtherCaretaker(request(app).post('/api/reminders')).send({
            patient_id: PATIENT_ID,
            title: 'Take the bins out',
            remind_date: TOMORROW,
            remind_time: '09:00'
        });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('NOT_AUTHORIZED');
    });

    it('refuses a patient setting their own reminders', async () => {
        // Not an arbitrary restriction: a patient who could delete or rewrite a
        // reminder could remove the only prompt that was going to reach them,
        // and would have no way to know they had.
        const res = await asPatient(request(app).post('/api/reminders')).send({
            patient_id: PATIENT_ID,
            title: 'Anything',
            remind_date: TOMORROW,
            remind_time: '09:00'
        });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('INSUFFICIENT_ROLE');
    });

    it('rejects a time that is not a 24-hour clock', async () => {
        const res = await asCaretaker(request(app).post('/api/reminders')).send({
            patient_id: PATIENT_ID,
            title: 'Lunch',
            remind_date: TOMORROW,
            remind_time: '5pm'
        });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('rejects a date that does not exist', async () => {
        const res = await asCaretaker(request(app).post('/api/reminders')).send({
            patient_id: PATIENT_ID,
            title: 'Lunch',
            remind_date: '2026-02-31',
            remind_time: '12:00'
        });

        expect(res.status).toBe(422);
    });

    it('rejects an empty reminder', async () => {
        const res = await asCaretaker(request(app).post('/api/reminders')).send({
            patient_id: PATIENT_ID,
            title: '   ',
            remind_date: TOMORROW,
            remind_time: '12:00'
        });

        expect(res.status).toBe(422);
    });
});

describe('GET /api/reminders/due', () => {
    it('returns a reminder whose time has arrived', async () => {
        seedReminder({ remind_date: '2026-07-29', remind_time: '17:00' });

        const res = await asPatient(
            request(app).get('/api/reminders/due?date=2026-07-29&now=17:00')
        );

        expect(res.status).toBe(200);
        expect(res.body.reminders).toHaveLength(1);
        expect(res.body.reminders[0].title).toBe('Deepa is coming to visit');
    });

    it('says nothing before its time', async () => {
        seedReminder({ remind_time: '17:00' });

        const res = await asPatient(
            request(app).get('/api/reminders/due?date=2026-07-29&now=16:59')
        );

        expect(res.body.reminders).toHaveLength(0);
    });

    it('still speaks within the grace window, for a phone that was in a pocket', async () => {
        seedReminder({ remind_time: '17:00' });

        const res = await asPatient(
            request(app).get('/api/reminders/due?date=2026-07-29&now=18:29')
        );

        expect(res.body.reminders).toHaveLength(1);
    });

    it('never speaks a reminder that has gone stale', async () => {
        // "Your daughter arrives at five", said at half past six, is not a late
        // reminder. It is a false one, to someone who cannot check it.
        seedReminder({ remind_time: '17:00' });

        const res = await asPatient(
            request(app).get('/api/reminders/due?date=2026-07-29&now=18:31')
        );

        expect(res.body.reminders).toHaveLength(0);
    });

    it('never speaks a reminder from a previous day', async () => {
        seedReminder({ remind_date: '2026-07-28', remind_time: '17:00' });

        const res = await asPatient(
            request(app).get('/api/reminders/due?date=2026-07-29&now=17:00')
        );

        expect(res.body.reminders).toHaveLength(0);
    });

    it('does not repeat one that has already been spoken', async () => {
        seedReminder({ remind_time: '17:00', announced_at: '2026-07-29T11:30:00.000Z' });

        const res = await asPatient(
            request(app).get('/api/reminders/due?date=2026-07-29&now=17:05')
        );

        expect(res.body.reminders).toHaveLength(0);
    });

    it('ignores a cancelled reminder', async () => {
        seedReminder({ remind_time: '17:00', is_active: false });

        const res = await asPatient(
            request(app).get('/api/reminders/due?date=2026-07-29&now=17:00')
        );

        expect(res.body.reminders).toHaveLength(0);
    });

    it('refuses a patient asking about someone else', async () => {
        const res = await asPatient(
            request(app).get(`/api/reminders/due?date=2026-07-29&now=17:00&patient_id=${UNASSIGNED_PATIENT_ID}`)
        );

        expect(res.status).toBe(403);
    });
});

describe('POST /api/reminders/:id/announced', () => {
    it('records that the device said it out loud', async () => {
        const reminder = seedReminder();

        const res = await asPatient(request(app).post(`/api/reminders/${reminder.id}/announced`));

        expect(res.status).toBe(200);
        expect(res.body.reminder.announced_at).not.toBeNull();
        expect(res.body.already_announced).toBe(false);
    });

    it('is idempotent, and does not move the time it was first said', async () => {
        const first = '2026-07-29T11:30:00.000Z';
        const reminder = seedReminder({ announced_at: first });

        const res = await asPatient(request(app).post(`/api/reminders/${reminder.id}/announced`));

        expect(res.status).toBe(200);
        expect(res.body.already_announced).toBe(true);
        expect(mockHarness.rows('reminders')[0].announced_at).toBe(first);
    });

    it('refuses a caretaker who does not look after that patient', async () => {
        const reminder = seedReminder();

        const res = await asOtherCaretaker(request(app).post(`/api/reminders/${reminder.id}/announced`));

        expect(res.status).toBe(403);
    });
});

describe('POST /api/reminders/:id/acknowledge', () => {
    it('records that the patient confirmed hearing it', async () => {
        const reminder = seedReminder({ announced_at: '2026-07-29T11:30:00.000Z' });

        const res = await asPatient(request(app).post(`/api/reminders/${reminder.id}/acknowledge`));

        expect(res.status).toBe(200);
        expect(res.body.reminder.acknowledged_at).not.toBeNull();
    });

    it('backfills the announcement when a device confirmed but never reported', async () => {
        // Otherwise a crash between speaking and reporting leaves a reminder
        // the patient confirmed hearing marked as never spoken.
        const reminder = seedReminder({ announced_at: null });

        await asPatient(request(app).post(`/api/reminders/${reminder.id}/acknowledge`));

        const stored = mockHarness.rows('reminders')[0];
        expect(stored.announced_at).not.toBeNull();
        expect(stored.acknowledged_at).toBe(stored.announced_at);
    });
});

describe('PATCH /api/reminders/:id', () => {
    it('speaks a corrected reminder again rather than silently cancelling it', async () => {
        const reminder = seedReminder({
            remind_time: '17:00',
            announced_at: '2026-07-29T11:30:00.000Z',
            acknowledged_at: '2026-07-29T11:31:00.000Z'
        });

        const res = await asCaretaker(request(app).patch(`/api/reminders/${reminder.id}`))
            .send({ remind_time: '19:00' });

        expect(res.status).toBe(200);
        expect(res.body.reminder.remind_time).toBe('19:00');
        expect(res.body.reminder.announced_at).toBeNull();
        expect(res.body.reminder.acknowledged_at).toBeNull();
    });

    it('leaves the announcement alone when only cancelling', async () => {
        const said = '2026-07-29T11:30:00.000Z';
        const reminder = seedReminder({ announced_at: said });

        const res = await asCaretaker(request(app).patch(`/api/reminders/${reminder.id}`))
            .send({ is_active: false });

        expect(res.status).toBe(200);
        expect(res.body.reminder.announced_at).toBe(said);
    });

    it('refuses a patient editing their own reminder', async () => {
        const reminder = seedReminder();

        const res = await asPatient(request(app).patch(`/api/reminders/${reminder.id}`))
            .send({ title: 'Nothing is happening today' });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('INSUFFICIENT_ROLE');
    });
});

describe('DELETE /api/reminders/:id', () => {
    it('removes it', async () => {
        const reminder = seedReminder();

        const res = await asCaretaker(request(app).delete(`/api/reminders/${reminder.id}`));

        expect(res.status).toBe(200);
        expect(mockHarness.rows('reminders')).toHaveLength(0);
    });

    it('refuses a caretaker who does not look after that patient', async () => {
        const reminder = seedReminder();

        const res = await asOtherCaretaker(request(app).delete(`/api/reminders/${reminder.id}`));

        expect(res.status).toBe(403);
        expect(mockHarness.rows('reminders')).toHaveLength(1);
    });

    it('answers 404 for a reminder that is not there', async () => {
        const res = await asCaretaker(
            request(app).delete('/api/reminders/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
        );

        expect(res.status).toBe(404);
    });
});

describe('GET /api/reminders', () => {
    it('shows a caretaker what is still to come', async () => {
        seedReminder({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd01', remind_date: '2026-07-30' });
        seedReminder({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd02', remind_date: '2026-07-20' });

        const res = await asCaretaker(
            request(app).get(`/api/reminders?patient_id=${PATIENT_ID}&scope=upcoming&from_date=2026-07-29`)
        );

        expect(res.status).toBe(200);
        expect(res.body.reminders).toHaveLength(1);
        expect(res.body.reminders[0].remind_date).toBe('2026-07-30');
    });

    it('returns the past too when asked for everything', async () => {
        seedReminder({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd01', remind_date: '2026-07-30' });
        seedReminder({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd02', remind_date: '2026-07-20' });

        const res = await asCaretaker(
            request(app).get(`/api/reminders?patient_id=${PATIENT_ID}&scope=all`)
        );

        expect(res.body.reminders).toHaveLength(2);
    });

    it('lets a patient read their own without naming themselves', async () => {
        seedReminder({ remind_date: '2026-07-30' });

        const res = await asPatient(request(app).get('/api/reminders?scope=all'));

        expect(res.status).toBe(200);
        expect(res.body.reminders).toHaveLength(1);
    });

    it('refuses a caretaker asking about an unassigned patient', async () => {
        const res = await asCaretaker(
            request(app).get(`/api/reminders?patient_id=${UNASSIGNED_PATIENT_ID}`)
        );

        expect(res.status).toBe(403);
    });
});
