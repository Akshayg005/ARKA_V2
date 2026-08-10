/**
 * Medication scheduling.
 *
 * This is the part of SmritiSetu where a bug has physical consequences: telling
 * someone with Alzheimer's that a dose is due when they already took it can
 * cause a double dose. The state machine is tested directly.
 */
const { buildSchedule, toMinutes } = require('../src/routes/medications');
const { schemas } = require('../src/middleware/validateInput');

const MED = {
    id: 'med-1',
    name: 'Donepezil',
    dosage: '1 tablet',
    instructions: 'with food',
    times: ['08:00', '20:00']
};

const at = (hhmm) => toMinutes(hhmm);
const stateAt = (time, doses = [], isToday = true) =>
    buildSchedule([MED], doses, at(time), isToday)
        .reduce((acc, s) => ({ ...acc, [s.scheduled_time]: s.state }), {});

describe('toMinutes', () => {
    it('converts a 24-hour clock to minutes', () => {
        expect(toMinutes('00:00')).toBe(0);
        expect(toMinutes('08:30')).toBe(510);
        expect(toMinutes('23:59')).toBe(1439);
    });
});

describe('schedule state machine', () => {
    it('marks a far-off dose as upcoming', () => {
        expect(stateAt('06:00')['08:00']).toBe('upcoming');
    });

    it('opens the window 30 minutes early so the patient is never rushed', () => {
        expect(stateAt('07:29')['08:00']).toBe('upcoming');
        expect(stateAt('07:30')['08:00']).toBe('due');
    });

    it('keeps a dose due through a 90-minute grace period', () => {
        expect(stateAt('08:00')['08:00']).toBe('due');
        expect(stateAt('09:29')['08:00']).toBe('due');
    });

    it('only calls a dose missed after the grace period', () => {
        // Nagging at 08:01 about an 08:00 dose teaches people to ignore the app.
        expect(stateAt('09:31')['08:00']).toBe('missed');
    });

    it('reports a recorded dose as taken regardless of the clock', () => {
        const doses = [{ medication_id: 'med-1', scheduled_time: '08:00', status: 'taken', taken_at: '2026-07-27T08:05:00Z' }];
        expect(stateAt('08:00', doses)['08:00']).toBe('taken');
        expect(stateAt('23:00', doses)['08:00']).toBe('taken');
    });

    it('never shows a taken dose as due again — the double-dose guard', () => {
        const doses = [{ medication_id: 'med-1', scheduled_time: '08:00', status: 'taken', taken_at: '2026-07-27T08:05:00Z' }];
        for (const t of ['08:00', '08:30', '09:00', '09:29', '12:00']) {
            expect(stateAt(t, doses)['08:00']).not.toBe('due');
        }
    });

    it('distinguishes a skipped dose from a taken one', () => {
        const doses = [{ medication_id: 'med-1', scheduled_time: '08:00', status: 'skipped', taken_at: null }];
        expect(stateAt('12:00', doses)['08:00']).toBe('skipped');
    });

    it('treats every unrecorded slot on a past day as missed', () => {
        const states = stateAt('23:59', [], false);
        expect(states['08:00']).toBe('missed');
        expect(states['20:00']).toBe('missed');
    });

    it('tracks each slot of the same medication independently', () => {
        const doses = [{ medication_id: 'med-1', scheduled_time: '08:00', status: 'taken', taken_at: 'x' }];
        const states = stateAt('20:00', doses);
        expect(states['08:00']).toBe('taken');
        expect(states['20:00']).toBe('due');
    });

    it('sorts slots through the day across medications', () => {
        const second = { id: 'med-2', name: 'Vitamin D', times: ['12:00', '06:00'] };
        const slots = buildSchedule([MED, second], [], at('09:00'), true);
        expect(slots.map(s => s.scheduled_time)).toEqual(['06:00', '08:00', '12:00', '20:00']);
    });

    it('carries the dosage and instructions through to the patient', () => {
        const [slot] = buildSchedule([MED], [], at('08:00'), true);
        expect(slot).toMatchObject({ name: 'Donepezil', dosage: '1 tablet', instructions: 'with food' });
    });

    it('returns nothing for a medication with no times', () => {
        expect(buildSchedule([{ id: 'x', name: 'Empty', times: [] }], [], at('08:00'), true)).toEqual([]);
    });
});

describe('medication validation', () => {
    const PATIENT = '550e8400-e29b-41d4-a716-446655440000';

    it('accepts a well-formed medication', () => {
        const r = schemas.createMedication.safeParse({
            patient_id: PATIENT, name: 'Donepezil', times: ['08:00', '20:00']
        });
        expect(r.success).toBe(true);
    });

    it('requires at least one time', () => {
        const r = schemas.createMedication.safeParse({ patient_id: PATIENT, name: 'X', times: [] });
        expect(r.success).toBe(false);
    });

    it('rejects malformed or impossible times', () => {
        for (const t of ['24:00', '8:00', '08:60', '0800', 'morning', '08:00:00']) {
            const r = schemas.createMedication.safeParse({ patient_id: PATIENT, name: 'X', times: [t] });
            expect(r.success).toBe(false);
        }
    });

    it('accepts the edges of the clock', () => {
        const r = schemas.createMedication.safeParse({
            patient_id: PATIENT, name: 'X', times: ['00:00', '23:59']
        });
        expect(r.success).toBe(true);
    });
});

describe('dose recording validation', () => {
    it('accepts a real date and slot', () => {
        const r = schemas.recordDose.safeParse({ date: '2026-07-27', scheduled_time: '08:00' });
        expect(r.success).toBe(true);
        expect(r.data.status).toBe('taken');
    });

    it('rejects a date that does not exist', () => {
        // A calendar-shaped string is not enough; 31 February would silently
        // create a dose row nothing could ever match.
        expect(schemas.recordDose.safeParse({ date: '2026-02-31', scheduled_time: '08:00' }).success).toBe(false);
        expect(schemas.recordDose.safeParse({ date: '2026-13-01', scheduled_time: '08:00' }).success).toBe(false);
    });

    it('rejects a malformed date', () => {
        for (const d of ['27-07-2026', '2026/07/27', '2026-7-7', 'today']) {
            expect(schemas.recordDose.safeParse({ date: d, scheduled_time: '08:00' }).success).toBe(false);
        }
    });

    it('only allows taken or skipped', () => {
        expect(schemas.recordDose.safeParse({ date: '2026-07-27', scheduled_time: '08:00', status: 'maybe' }).success).toBe(false);
    });
});

describe('contact phone validation', () => {
    const PATIENT = '550e8400-e29b-41d4-a716-446655440000';
    const parse = (phone) => schemas.createPerson.safeParse({ patient_id: PATIENT, name: 'A', phone });

    it('accepts realistic international formats', () => {
        for (const p of ['+44 7700 900123', '+1 (555) 010-9999', '07700900123', '555-0199']) {
            expect(parse(p).success).toBe(true);
        }
    });

    it('accepts an empty string as "no number"', () => {
        expect(parse('').success).toBe(true);
    });

    it('rejects text that would produce a broken tel: link', () => {
        for (const p of ['call me', 'javascript:alert(1)', '123']) {
            expect(parse(p).success).toBe(false);
        }
    });
});

describe('object description validation', () => {
    const PATIENT = '550e8400-e29b-41d4-a716-446655440000';

    it('lowercases the label so it matches what the detector emits', () => {
        const r = schemas.upsertObjectDescription.safeParse({
            patient_id: PATIENT, object_label: '  Cell Phone ', custom_description: 'Your phone'
        });
        expect(r.success).toBe(true);
        expect(r.data.object_label).toBe('cell phone');
    });

    it('defaults importance to the middle of the range', () => {
        const r = schemas.upsertObjectDescription.safeParse({
            patient_id: PATIENT, object_label: 'keys', custom_description: 'House keys'
        });
        expect(r.data.importance_level).toBe(3);
    });

    it('rejects an importance outside 1..5', () => {
        for (const level of [0, 6, 99]) {
            const r = schemas.upsertObjectDescription.safeParse({
                patient_id: PATIENT, object_label: 'keys', custom_description: 'x', importance_level: level
            });
            expect(r.success).toBe(false);
        }
    });

    it('requires a description', () => {
        const r = schemas.upsertObjectDescription.safeParse({
            patient_id: PATIENT, object_label: 'keys', custom_description: ''
        });
        expect(r.success).toBe(false);
    });
});
