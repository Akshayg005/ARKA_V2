/**
 * Input hardening tests.
 *
 * These cover the boundaries that keep unvalidated request data out of
 * PostgREST: query limits, enum filters, UUID params and storage paths.
 */
const { schemas } = require('../src/middleware/validateInput');
const {
    getPatientIdFromStoragePath,
    canAccessStoragePath
} = require('../src/middleware/authorization');

const PATIENT_ID = '550e8400-e29b-41d4-a716-446655440000';
const OTHER_ID = '660e8400-e29b-41d4-a716-446655440111';

describe('listLogsQuery', () => {
    it('defaults limit when absent', () => {
        const result = schemas.listLogsQuery.safeParse({});
        expect(result.success).toBe(true);
        expect(result.data.limit).toBe(50);
    });

    it('coerces a numeric string', () => {
        const result = schemas.listLogsQuery.safeParse({ limit: '25' });
        expect(result.success).toBe(true);
        expect(result.data.limit).toBe(25);
    });

    it('rejects a non-numeric limit instead of passing NaN to the driver', () => {
        expect(schemas.listLogsQuery.safeParse({ limit: 'abc' }).success).toBe(false);
    });

    it('rejects a limit large enough to dump the table', () => {
        expect(schemas.listLogsQuery.safeParse({ limit: '999999' }).success).toBe(false);
    });

    it('rejects a limit of zero or below', () => {
        expect(schemas.listLogsQuery.safeParse({ limit: '0' }).success).toBe(false);
        expect(schemas.listLogsQuery.safeParse({ limit: '-5' }).success).toBe(false);
    });

    it('rejects a non-UUID patient_id', () => {
        expect(schemas.listLogsQuery.safeParse({ patient_id: 'not-a-uuid' }).success).toBe(false);
    });

    it('strips unknown query keys', () => {
        const result = schemas.listLogsQuery.safeParse({ limit: '10', evil: 'x' });
        expect(result.success).toBe(true);
        expect(result.data.evil).toBeUndefined();
    });
});

describe('listSosQuery', () => {
    it('accepts the three valid statuses', () => {
        for (const status of ['active', 'acknowledged', 'resolved']) {
            expect(schemas.listSosQuery.safeParse({ status }).success).toBe(true);
        }
    });

    it('rejects a status outside the enum', () => {
        // An arbitrary literal here reaches Postgres as an invalid enum cast,
        // which surfaces as a 500 carrying the type name.
        expect(schemas.listSosQuery.safeParse({ status: 'bogus' }).success).toBe(false);
    });

    it('rejects a non-boolean resolved flag', () => {
        expect(schemas.listSosQuery.safeParse({ resolved: 'maybe' }).success).toBe(false);
    });
});

describe('historyQuery', () => {
    it('clamps the upper bound at 1000', () => {
        expect(schemas.historyQuery.safeParse({ limit: '1000' }).success).toBe(true);
        expect(schemas.historyQuery.safeParse({ limit: '1001' }).success).toBe(false);
    });
});

describe('downloadUrlQuery', () => {
    it('rejects a bucket outside the allowlist', () => {
        const result = schemas.downloadUrlQuery.safeParse({ bucket: 'secrets', path: 'a/b' });
        expect(result.success).toBe(false);
    });

    it('requires a path', () => {
        expect(schemas.downloadUrlQuery.safeParse({ bucket: 'faces' }).success).toBe(false);
    });
});

describe('UUID params', () => {
    it('accepts a well-formed UUID', () => {
        expect(schemas.uuidParam.safeParse({ id: PATIENT_ID }).success).toBe(true);
        expect(schemas.personIdParam.safeParse({ personId: PATIENT_ID }).success).toBe(true);
        expect(schemas.patientIdParam.safeParse({ patientId: PATIENT_ID }).success).toBe(true);
        expect(schemas.zoneIdParam.safeParse({ zoneId: PATIENT_ID }).success).toBe(true);
    });

    it('rejects anything else', () => {
        for (const bad of ['1', 'abc', '../../etc/passwd', `${PATIENT_ID}'--`]) {
            expect(schemas.uuidParam.safeParse({ id: bad }).success).toBe(false);
        }
    });
});

describe('getPatientIdFromStoragePath', () => {
    it('accepts exactly patientId/filename', () => {
        expect(getPatientIdFromStoragePath(`${PATIENT_ID}/photo.jpg`)).toBe(PATIENT_ID);
    });

    it('rejects traversal and nested paths', () => {
        const bad = [
            `${PATIENT_ID}/../${OTHER_ID}/photo.jpg`,
            `${PATIENT_ID}/sub/photo.jpg`,
            `../${PATIENT_ID}/photo.jpg`,
            'not-a-uuid/photo.jpg',
            `${PATIENT_ID}/`,
            PATIENT_ID,
            '',
            null,
            undefined,
            42
        ];

        for (const path of bad) {
            expect(getPatientIdFromStoragePath(path)).toBeNull();
        }
    });
});

describe('canAccessStoragePath', () => {
    // Stands in for the assigned-caretaker lookup, which reads
    // care_relationships and filters on (patient_id, caretaker_id). It returns a
    // row only when the patient is genuinely linked to the caretaker.
    const adminFor = (assignments) => ({
        from: () => ({
            select: function () { return this; },
            eq: function (col, val) {
                this._filters = { ...this._filters, [col]: val };
                return this;
            },
            single: function () {
                const { patient_id: patientId, caretaker_id: caretakerId } = this._filters;
                const linked = assignments[patientId] === caretakerId;
                return Promise.resolve(
                    linked ? { data: { patient_id: patientId }, error: null }
                           : { data: null, error: { message: 'no rows' } }
                );
            }
        })
    });

    const admin = adminFor({ [PATIENT_ID]: 'caretaker-1' });

    it('lets a patient reach their own folder', async () => {
        const user = { id: PATIENT_ID, role: 'patient' };
        await expect(canAccessStoragePath(admin, user, `${PATIENT_ID}/a.jpg`)).resolves.toBe(true);
    });

    it("blocks a patient from another patient's folder", async () => {
        const user = { id: PATIENT_ID, role: 'patient' };
        await expect(canAccessStoragePath(admin, user, `${OTHER_ID}/a.jpg`)).resolves.toBe(false);
    });

    it('lets an assigned caretaker reach their patient', async () => {
        const user = { id: 'caretaker-1', role: 'caretaker' };
        await expect(canAccessStoragePath(admin, user, `${PATIENT_ID}/a.jpg`)).resolves.toBe(true);
    });

    it('blocks an unassigned caretaker', async () => {
        const user = { id: 'caretaker-2', role: 'caretaker' };
        await expect(canAccessStoragePath(admin, user, `${PATIENT_ID}/a.jpg`)).resolves.toBe(false);
    });

    it('blocks a traversal path even for the owning patient', async () => {
        const user = { id: PATIENT_ID, role: 'patient' };
        await expect(
            canAccessStoragePath(admin, user, `${PATIENT_ID}/../${OTHER_ID}/a.jpg`)
        ).resolves.toBe(false);
    });
});
