/**
 * Recording a dose must be idempotent end-to-end.
 *
 * The realistic failure is a patient who taps "I took it", sees nothing happen
 * for a moment, and taps again. Two requests then race: both read "no dose
 * recorded", both try to insert. Exactly one may win, and the loser must be
 * reported to the patient as success — not as an error, and never as a second
 * dose.
 */
const request = require('supertest');

const PATIENT = '550e8400-e29b-41d4-a716-446655440000';
const MED = '660e8400-e29b-41d4-a716-446655440111';

// One shared store so the mock behaves like a table with a unique constraint.
const store = { doses: [], failNextInsertWithConflict: false };

jest.mock('../src/services/supabaseService', () => {
    const PATIENT_ID = '550e8400-e29b-41d4-a716-446655440000';
    const MED_ID = '660e8400-e29b-41d4-a716-446655440111';

    const medication = {
        id: MED_ID,
        patient_id: PATIENT_ID,
        times: ['08:00', '20:00'],
        is_active: true
    };

    const makeBuilder = (table) => {
        const filters = {};
        const builder = {
            select: () => builder,
            eq: (col, val) => { filters[col] = val; return builder; },
            gte: () => builder,
            order: () => builder,
            limit: () => builder,

            single: () => {
                if (table === 'medications') {
                    return Promise.resolve({ data: medication, error: null });
                }
                return Promise.resolve({ data: null, error: { message: 'no rows' } });
            },

            maybeSingle: () => {
                if (table === 'medication_doses') {
                    const hit = global.__doseStore.doses.find(d =>
                        d.medication_id === filters.medication_id &&
                        d.dose_date === filters.dose_date &&
                        d.scheduled_time === filters.scheduled_time);
                    return Promise.resolve({ data: hit || null, error: null });
                }
                return Promise.resolve({ data: null, error: null });
            },

            insert: (row) => ({
                select: () => ({
                    single: () => {
                        // Simulate the UNIQUE(medication, date, slot) constraint.
                        const clash = global.__doseStore.doses.some(d =>
                            d.medication_id === row.medication_id &&
                            d.dose_date === row.dose_date &&
                            d.scheduled_time === row.scheduled_time);

                        if (clash || global.__doseStore.failNextInsertWithConflict) {
                            global.__doseStore.failNextInsertWithConflict = false;
                            return Promise.resolve({
                                data: null,
                                error: { code: '23505', message: 'duplicate key value violates unique constraint' }
                            });
                        }

                        const saved = { id: 'dose-' + global.__doseStore.doses.length, ...row };
                        global.__doseStore.doses.push(saved);
                        return Promise.resolve({ data: saved, error: null });
                    }
                })
            }),

            then: (resolve, reject) =>
                Promise.resolve({ data: [], error: null }).then(resolve, reject)
        };
        return builder;
    };

    return {
        supabaseClient: {
            auth: {
                getUser: jest.fn().mockResolvedValue({
                    data: { user: { id: PATIENT_ID, email: 'p@example.com' } },
                    error: null
                })
            }
        },
        supabaseAdmin: {
            from: jest.fn((table) => {
                if (table === 'profiles') {
                    return {
                        select: function () { return this; },
                        eq: function () { return this; },
                        single: () => Promise.resolve({
                            data: { id: PATIENT_ID, role: 'patient', full_name: 'Test Patient' },
                            error: null
                        })
                    };
                }
                return makeBuilder(table);
            })
        },
        supabaseUrl: 'https://test.supabase.co',
        supabaseAnonKey: 'k',
        supabaseServiceKey: 'k'
    };
});

global.__doseStore = store;

const app = require('../src/server');
const auth = { Authorization: 'Bearer test-token' };

beforeEach(() => {
    store.doses = [];
    store.failNextInsertWithConflict = false;
});

describe('POST /api/medications/:id/record', () => {
    const body = { date: '2026-07-27', scheduled_time: '08:00' };

    it('records a dose the first time', async () => {
        const res = await request(app).post(`/api/medications/${MED}/record`).set(auth).send(body);

        expect(res.status).toBe(201);
        expect(res.body.already_recorded).toBe(false);
        expect(store.doses).toHaveLength(1);
    });

    it('absorbs a second press instead of logging a second dose', async () => {
        await request(app).post(`/api/medications/${MED}/record`).set(auth).send(body);
        const res = await request(app).post(`/api/medications/${MED}/record`).set(auth).send(body);

        expect(res.status).toBe(200);
        expect(res.body.already_recorded).toBe(true);
        expect(store.doses).toHaveLength(1);
    });

    it('reports success, not an error, when the unique constraint fires', async () => {
        // The race: the pre-check passed but another request inserted first.
        // The patient must be told the dose is recorded.
        store.failNextInsertWithConflict = true;

        const res = await request(app).post(`/api/medications/${MED}/record`).set(auth).send(body);

        expect(res.status).toBe(200);
        expect(res.body.already_recorded).toBe(true);
        expect(res.body.error).toBeUndefined();
    });

    it('keeps separate slots of the same medication independent', async () => {
        await request(app).post(`/api/medications/${MED}/record`).set(auth).send(body);
        const res = await request(app).post(`/api/medications/${MED}/record`).set(auth)
            .send({ ...body, scheduled_time: '20:00' });

        expect(res.status).toBe(201);
        expect(store.doses).toHaveLength(2);
    });

    it('keeps the same slot on different days independent', async () => {
        await request(app).post(`/api/medications/${MED}/record`).set(auth).send(body);
        const res = await request(app).post(`/api/medications/${MED}/record`).set(auth)
            .send({ ...body, date: '2026-07-28' });

        expect(res.status).toBe(201);
        expect(store.doses).toHaveLength(2);
    });

    it('refuses a time that is not on the schedule', async () => {
        const res = await request(app).post(`/api/medications/${MED}/record`).set(auth)
            .send({ ...body, scheduled_time: '13:37' });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('UNKNOWN_SLOT');
        expect(store.doses).toHaveLength(0);
    });

    it('rejects a malformed medication id before touching the database', async () => {
        const res = await request(app).post('/api/medications/not-a-uuid/record').set(auth).send(body);
        expect(res.status).toBe(422);
    });

    it('rejects an impossible date', async () => {
        const res = await request(app).post(`/api/medications/${MED}/record`).set(auth)
            .send({ ...body, date: '2026-02-31' });
        expect(res.status).toBe(422);
    });

    it('requires authentication', async () => {
        const res = await request(app).post(`/api/medications/${MED}/record`).send(body);
        expect(res.status).toBe(401);
    });
});
