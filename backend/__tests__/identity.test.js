/**
 * Identity, contact details and care relationships.
 *
 * The load-bearing rule here is that a profile's *owner* can edit their contact
 * details but nothing that confers privilege — not their role, not their
 * identifier, not who is assigned to care for them.
 */
const { schemas } = require('../src/middleware/validateInput');

const UUID = '550e8400-e29b-41d4-a716-446655440000';

/** Smallest valid PNG. Real magic bytes, so it survives the format sniffer. */
const TEST_AVATAR =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42m' +
    'P8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('signup contact details', () => {
    // A photo and, for patients, an emergency contact are both required now, so
    // they belong in the baseline every other case builds on.
    const base = {
        email: 'a@b.com',
        password: 'password123',
        full_name: 'A Person',
        avatar: TEST_AVATAR,
        emergency_contact_name: 'Next Of Kin',
        emergency_contact_phone: '020 7946 0958'
    };

    it('accepts a signup with no phone numbers', () => {
        expect(schemas.signup.safeParse(base).success).toBe(true);
    });

    it('accepts phone and emergency contact', () => {
        const r = schemas.signup.safeParse({
            ...base, phone: '+44 7700 900123', emergency_contact: '020 7946 0958'
        });
        expect(r.success).toBe(true);
    });

    it('treats an empty string as "not provided"', () => {
        const r = schemas.signup.safeParse({ ...base, phone: '', emergency_contact: '' });
        expect(r.success).toBe(true);
    });

    it('rejects a phone number that would produce a broken tel: link', () => {
        for (const phone of ['not a number', 'javascript:alert(1)', '12']) {
            expect(schemas.signup.safeParse({ ...base, phone }).success).toBe(false);
        }
    });

    it('still defaults the role to patient', () => {
        expect(schemas.signup.safeParse(base).data.role).toBe('patient');
    });

    it('strips anything not in the schema', () => {
        // A client cannot smuggle its own public_id or caretaker_id through.
        const r = schemas.signup.safeParse({
            ...base, public_id: 'ARKA-C-HACKED', caretaker_id: UUID, role: 'caretaker'
        });
        expect(r.success).toBe(true);
        expect(r.data.public_id).toBeUndefined();
        expect(r.data.caretaker_id).toBeUndefined();
    });
});

describe('signup — role-conditional emergency contact', () => {
    const patient = {
        email: 'p@b.com', password: 'password123', full_name: 'A Patient',
        role: 'patient', avatar: TEST_AVATAR
    };
    const caretaker = {
        email: 'c@b.com', password: 'password123', full_name: 'A Caretaker',
        role: 'caretaker', avatar: TEST_AVATAR
    };

    const fieldsInError = result =>
        result.error.issues.map(i => i.path.join('.'));

    it('requires both name and phone from a patient', () => {
        const r = schemas.signup.safeParse(patient);
        expect(r.success).toBe(false);
        expect(fieldsInError(r)).toEqual(
            expect.arrayContaining(['emergency_contact_name', 'emergency_contact_phone'])
        );
    });

    it('rejects a patient who gives a name but no number', () => {
        const r = schemas.signup.safeParse({ ...patient, emergency_contact_name: 'Kin' });
        expect(r.success).toBe(false);
        expect(fieldsInError(r)).toContain('emergency_contact_phone');
    });

    it('accepts the legacy single emergency_contact field as the number', () => {
        // Older clients send one combined field. They must keep working.
        const r = schemas.signup.safeParse({
            ...patient, emergency_contact_name: 'Kin', emergency_contact: '020 7946 0958'
        });
        expect(r.success).toBe(true);
    });

    it('never requires an emergency contact from a caretaker', () => {
        expect(schemas.signup.safeParse(caretaker).success).toBe(true);
    });

    it('rejects a signup with no photo, whatever the role', () => {
        for (const body of [patient, caretaker]) {
            const { avatar, ...noPhoto } = body;
            const r = schemas.signup.safeParse({
                ...noPhoto,
                emergency_contact_name: 'Kin',
                emergency_contact_phone: '020 7946 0958'
            });
            expect(r.success).toBe(false);
            expect(fieldsInError(r)).toContain('avatar');
        }
    });

    it('rejects a photo that is not an image data URL', () => {
        const r = schemas.signup.safeParse({
            ...caretaker, avatar: 'https://example.com/evil.svg'
        });
        expect(r.success).toBe(false);
        expect(fieldsInError(r)).toContain('avatar');
    });
});

describe('own-profile updates', () => {
    it('allows the fields a person owns', () => {
        const r = schemas.updateOwnProfile.safeParse({
            full_name: 'New Name', phone: '+44 7700 900123', emergency_contact: ''
        });
        expect(r.success).toBe(true);
    });

    it('requires at least one field', () => {
        expect(schemas.updateOwnProfile.safeParse({}).success).toBe(false);
    });

    it('silently drops privilege-bearing fields', () => {
        // Belt and braces: the route only copies known keys, the schema strips
        // the rest, and a database trigger rejects the write regardless.
        const r = schemas.updateOwnProfile.safeParse({
            full_name: 'Fine',
            role: 'caretaker',
            caretaker_id: UUID,
            public_id: 'ARKA-C-000000',
            care_relationship: 'Daughter'
        });
        expect(r.success).toBe(true);
        expect(r.data).toEqual({ full_name: 'Fine' });
    });

    it('allows null to clear a number', () => {
        expect(schemas.updateOwnProfile.safeParse({ phone: null }).success).toBe(true);
    });
});

describe('care relationship', () => {
    it('accepts a relationship and notes', () => {
        const r = schemas.updateCareDetails.safeParse({
            care_relationship: 'Daughter',
            care_notes: 'Prefers morning visits.'
        });
        expect(r.success).toBe(true);
    });

    it('accepts clearing either field', () => {
        expect(schemas.updateCareDetails.safeParse({ care_relationship: null }).success).toBe(true);
        expect(schemas.updateCareDetails.safeParse({ care_notes: '' }).success).toBe(true);
    });

    it('requires at least one field', () => {
        expect(schemas.updateCareDetails.safeParse({}).success).toBe(false);
    });

    it('bounds the free text so a note cannot be used as storage', () => {
        expect(schemas.updateCareDetails.safeParse({ care_notes: 'x'.repeat(1001) }).success).toBe(false);
        expect(schemas.updateCareDetails.safeParse({ care_relationship: 'x'.repeat(81) }).success).toBe(false);
    });

    it('does not let a claim set anything but the relationship', () => {
        const r = schemas.claimPatient.safeParse({
            care_relationship: 'Son',
            caretaker_id: UUID,
            role: 'caretaker'
        });
        expect(r.success).toBe(true);
        expect(r.data).toEqual({ care_relationship: 'Son' });
    });

    it('allows an empty claim — the relationship is optional', () => {
        expect(schemas.claimPatient.safeParse({}).success).toBe(true);
    });
});

describe('public identifier format', () => {
    // Mirrors generate_public_id() in migration 009. The alphabet omits I, O,
    // 0 and 1 because these get read aloud down a phone line.
    const PATTERN = /^ARKA-[PC]-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

    it('matches the documented shape', () => {
        expect('ARKA-P-K7M2QX').toMatch(PATTERN);
        expect('ARKA-C-9WDTRF').toMatch(PATTERN);
    });

    it('excludes the characters people confuse when speaking', () => {
        for (const bad of ['ARKA-P-KI7M2Q', 'ARKA-P-KO7M2Q', 'ARKA-P-K07M2Q', 'ARKA-P-K17M2Q']) {
            expect(bad).not.toMatch(PATTERN);
        }
    });

    it('rejects a wrong prefix or length', () => {
        for (const bad of ['ARKA-X-K7M2QX', 'ARKA-P-K7M2Q', 'ARKA-P-K7M2QXX', 'K7M2QX']) {
            expect(bad).not.toMatch(PATTERN);
        }
    });
});
