/**
 * The caretaker -> patient album bridge.
 *
 * The rule under test: declaring a relation must reach the patient's album, so
 * their own assistant can say it aloud. And the link must survive everything
 * that can go wrong on the way — no consent, no photo, no inference service —
 * because losing a care assignment over a failed embedding would be far worse
 * than losing recognition.
 */
jest.mock('../src/services/mlService', () => ({
    embed: jest.fn(),
    detectObjects: jest.fn()
}));

const mlService = require('../src/services/mlService');
const { syncCaretakerIntoAlbum, hasFaceConsent } = require('../src/services/careLinkService');

const CARETAKER_ID = '11111111-1111-4111-8111-111111111111';
const PATIENT_ID = '22222222-2222-4222-8222-222222222222';
const PERSON_ID = '33333333-3333-4333-8333-333333333333';

const consentingCaretaker = {
    id: CARETAKER_ID,
    full_name: 'Priya Gupta',
    phone: '020 7946 0958',
    avatar_path: `${CARETAKER_ID}/avatar.jpg`,
    face_consent_at: '2026-07-01T00:00:00Z',
    face_consent_revoked_at: null
};

/**
 * A supabase double that routes by table name and records what was written.
 * Chainable like PostgREST, thenable where the real client is.
 */
function makeSupabase({
    caretaker = consentingCaretaker,
    existingEntry = null,
    embeddingCount = 0,
    album = []
} = {}) {
    const writes = { peopleInsert: [], peopleUpdate: [], embeddingInsert: [] };

    const from = jest.fn((table) => {
        const chain = {
            _table: table,
            select: jest.fn(() => chain),
            eq: jest.fn(() => chain),
            in: jest.fn(() => chain),
            // Only the duplicate scan calls .not(); it resolves to the album.
            not: jest.fn(async () => ({ data: album, error: null })),

            insert: jest.fn((row) => {
                if (table === 'people') writes.peopleInsert.push(row);
                if (table === 'face_embeddings') writes.embeddingInsert.push(row);
                return chain;
            }),

            update: jest.fn((row) => {
                if (table === 'people') writes.peopleUpdate.push(row);
                return chain;
            }),

            maybeSingle: jest.fn(async () =>
                table === 'people' ? { data: existingEntry, error: null } : { data: null, error: null }
            ),

            single: jest.fn(async () => {
                if (table === 'profiles') return { data: caretaker, error: null };
                return { data: { id: existingEntry?.id || PERSON_ID }, error: null };
            }),

            // face_embeddings count-only probe
            then: (resolve) => resolve({ data: [], error: null, count: embeddingCount })
        };
        return chain;
    });

    const storage = {
        from: jest.fn(() => ({
            download: jest.fn(async () => ({
                data: { arrayBuffer: async () => new ArrayBuffer(64) },
                error: null
            })),
            upload: jest.fn(async () => ({ data: { path: 'x' }, error: null })),
            remove: jest.fn(async () => ({ data: null, error: null }))
        }))
    };

    return { from, storage, __writes: writes };
}

beforeEach(() => {
    jest.clearAllMocks();
    mlService.embed.mockResolvedValue({
        data: { embedding: new Array(512).fill(0.1), model_version: 'ArcFace' }
    });
});

describe('hasFaceConsent', () => {
    it('requires consent that was given and not withdrawn', () => {
        expect(hasFaceConsent({ face_consent_at: 'x', face_consent_revoked_at: null })).toBe(true);
        expect(hasFaceConsent({ face_consent_at: 'x', face_consent_revoked_at: 'y' })).toBe(false);
        expect(hasFaceConsent({ face_consent_at: null })).toBe(false);
        expect(hasFaceConsent(null)).toBe(false);
    });
});

describe('syncCaretakerIntoAlbum — the relation reaches the album', () => {
    it('creates an album entry carrying the declared relation', async () => {
        const supabase = makeSupabase();

        const result = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Daughter'
        });

        const [row] = supabase.__writes.peopleInsert;
        expect(row).toMatchObject({
            patient_id: PATIENT_ID,
            linked_profile_id: CARETAKER_ID,
            name: 'Priya Gupta',
            relationship: 'Daughter'
        });
        expect(result.created).toBe(true);
    });

    it('updates in place instead of duplicating when already linked', async () => {
        const supabase = makeSupabase({ existingEntry: { id: PERSON_ID } });

        const result = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Carer'
        });

        expect(supabase.__writes.peopleInsert).toHaveLength(0);
        expect(supabase.__writes.peopleUpdate[0]).toMatchObject({ relationship: 'Carer' });
        expect(result.created).toBe(false);
    });

    it('enrols the face when consent is in place', async () => {
        const supabase = makeSupabase();

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Daughter'
        });

        expect(face).toEqual({ enrolled: true, reason: 'ENROLLED' });
        expect(mlService.embed).toHaveBeenCalledTimes(1);
        expect(supabase.__writes.embeddingInsert[0]).toMatchObject({ person_id: PERSON_ID });
    });
});

describe('syncCaretakerIntoAlbum — enrolment failures never break the link', () => {
    it('skips enrolment without consent, but still records the relation', async () => {
        const supabase = makeSupabase({
            caretaker: { ...consentingCaretaker, face_consent_at: null }
        });

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Daughter'
        });

        expect(face).toEqual({ enrolled: false, reason: 'NO_CONSENT' });
        expect(mlService.embed).not.toHaveBeenCalled();
        expect(supabase.__writes.peopleInsert[0].relationship).toBe('Daughter');
    });

    it('skips enrolment when consent was withdrawn', async () => {
        const supabase = makeSupabase({
            caretaker: { ...consentingCaretaker, face_consent_revoked_at: '2026-07-20T00:00:00Z' }
        });

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Daughter'
        });

        expect(face.reason).toBe('NO_CONSENT');
        expect(mlService.embed).not.toHaveBeenCalled();
    });

    it('reports a missing photo rather than throwing', async () => {
        const supabase = makeSupabase({
            caretaker: { ...consentingCaretaker, avatar_path: null }
        });

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Son'
        });

        expect(face).toEqual({ enrolled: false, reason: 'NO_PHOTO' });
    });

    it('survives the inference service being down', async () => {
        mlService.embed.mockRejectedValue(new Error('ECONNREFUSED'));
        const supabase = makeSupabase();

        const { face, personId } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Nurse'
        });

        expect(face).toEqual({ enrolled: false, reason: 'ML_UNAVAILABLE' });
        // The link itself still stands.
        expect(personId).toBe(PERSON_ID);
        expect(supabase.__writes.peopleInsert[0].relationship).toBe('Nurse');
    });

    it('reports when no face could be found in the photo', async () => {
        mlService.embed.mockResolvedValue({ data: { embedding: [], model_version: 'ArcFace' } });
        const supabase = makeSupabase();

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Friend'
        });

        expect(face).toEqual({ enrolled: false, reason: 'NO_FACE_DETECTED' });
    });

    it('flags a face already enrolled under another name in the same album', async () => {
        // The same person added manually and then linked as a caretaker: both
        // entries would match, and the patient would be told one name or the
        // other at random.
        const supabase = makeSupabase({
            album: [{
                id: 'other-person-id',
                name: 'Priya (added by hand)',
                face_embedding: JSON.stringify(new Array(512).fill(0.1))
            }]
        });

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Daughter'
        });

        expect(face.enrolled).toBe(true);
        expect(face.reason).toBe('ENROLLED_DUPLICATE');
        expect(face.duplicateOf).toMatchObject({ name: 'Priya (added by hand)' });
    });

    it('does not flag a genuinely different face as a duplicate', async () => {
        const supabase = makeSupabase({
            album: [{
                id: 'other-person-id',
                name: 'Someone Else',
                // Orthogonal to the enrolled vector, so maximally unalike.
                face_embedding: JSON.stringify(
                    new Array(512).fill(0).map((_, i) => (i % 2 ? 0.9 : -0.9))
                )
            }]
        });

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Daughter'
        });

        expect(face.reason).toBe('ENROLLED');
        expect(face.duplicateOf).toBeUndefined();
    });

    it('ignores album entries whose stored vector is unusable', async () => {
        const supabase = makeSupabase({
            album: [
                { id: 'a', name: 'Corrupt', face_embedding: 'not-json' },
                { id: 'b', name: 'Wrong size', face_embedding: JSON.stringify([0.1, 0.2]) }
            ]
        });

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Daughter'
        });

        expect(face.reason).toBe('ENROLLED');
    });

    it('does not re-embed a face that is already enrolled', async () => {
        // Re-running on every relation edit would burn an inference call each
        // time for an identical result.
        const supabase = makeSupabase({ existingEntry: { id: PERSON_ID }, embeddingCount: 1 });

        const { face } = await syncCaretakerIntoAlbum(supabase, {
            caretakerId: CARETAKER_ID, patientId: PATIENT_ID, relation: 'Daughter'
        });

        expect(face).toEqual({ enrolled: true, reason: 'ALREADY_ENROLLED' });
        expect(mlService.embed).not.toHaveBeenCalled();
    });
});
