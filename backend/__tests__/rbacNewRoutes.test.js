/**
 * Role boundaries on the routes added for voice, consent and care linking.
 *
 * The two roles here are not peers with different menus. A patient must never
 * reach a caretaker's roster, and a caretaker must never be handed a patient's
 * voice vocabulary — a misheard word should not be able to dispatch to a screen
 * the speaker has no business on.
 */
let currentRole = 'patient';

jest.mock('../src/services/supabaseService', () => {
    const mockUser = { id: 'test-user-id', email: 'test@example.com' };

    const query = {
        select: jest.fn(() => query),
        eq: jest.fn(() => query),
        in: jest.fn(() => query),
        order: jest.fn(() => query),
        update: jest.fn(() => query),
        insert: jest.fn(() => query),
        delete: jest.fn(() => query),
        is: jest.fn(() => query),
        ilike: jest.fn(() => query),
        limit: jest.fn(() => query),
        maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
        // The profile lookup in authMiddleware is what sets req.user.role.
        single: jest.fn(() => Promise.resolve({
            data: { id: 'test-user-id', role: global.__ROLE__, full_name: 'Test User' },
            error: null
        })),
        then: (resolve) => resolve({ data: [], error: null, count: 0 })
    };

    return {
        __query: query,
        supabaseClient: {
            auth: {
                getUser: jest.fn().mockResolvedValue({ data: { user: mockUser }, error: null })
            }
        },
        supabaseAdmin: {
            from: jest.fn(() => query),
            auth: { admin: { signOut: jest.fn(), deleteUser: jest.fn() } },
            storage: {
                from: jest.fn(() => ({
                    createSignedUrl: jest.fn().mockResolvedValue({ data: null, error: null }),
                    remove: jest.fn().mockResolvedValue({ data: null, error: null }),
                    upload: jest.fn().mockResolvedValue({ data: null, error: null })
                }))
            }
        },
        supabaseUrl: 'https://test.supabase.co',
        supabaseAnonKey: 'test-key',
        supabaseServiceKey: 'test-service-key'
    };
});

const request = require('supertest');
const app = require('../src/server');
const supabaseService = require('../src/services/supabaseService');

const asRole = (role) => { global.__ROLE__ = role; currentRole = role; };
const auth = (req) => req.set('Authorization', 'Bearer a.test.jwt');

beforeEach(() => {
    jest.clearAllMocks();
    supabaseService.__query.single.mockImplementation(() => Promise.resolve({
        data: { id: 'test-user-id', role: global.__ROLE__, full_name: 'Test User' },
        error: null
    }));
});

describe('caretaker-only routes reject patients', () => {
    const caretakerRoutes = [
        ['get', '/api/patients'],
        ['get', '/api/patients/lookup?public_id=ARKA-P-K7M2QX'],
        ['post', '/api/patients/22222222-2222-4222-8222-222222222222/claim'],
        ['patch', '/api/patients/22222222-2222-4222-8222-222222222222/care'],
        ['delete', '/api/patients/22222222-2222-4222-8222-222222222222/claim']
    ];

    it.each(caretakerRoutes)('blocks a patient from %s %s', async (method, path) => {
        asRole('patient');
        const res = await auth(request(app)[method](path)).send({ care_relationship: 'Daughter' });
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('INSUFFICIENT_ROLE');
    });

    it.each(caretakerRoutes)('lets a caretaker past the role gate on %s %s', async (method, path) => {
        asRole('caretaker');
        const res = await auth(request(app)[method](path)).send({ care_relationship: 'Daughter' });

        // Asserting on the code, not the status: these routes legitimately
        // answer 403 NOT_AUTHORIZED when the patient is not on this
        // caretaker's roster, which is ownership rather than role and must not
        // be mistaken for the role gate rejecting them.
        expect(res.body.code).not.toBe('INSUFFICIENT_ROLE');
    });
});

describe('unauthenticated access', () => {
    it.each([
        ['get', '/api/voice/intents'],
        ['get', '/api/profile'],
        ['post', '/api/profile/face-consent'],
        ['get', '/api/profile/export'],
        ['delete', '/api/profile/face-data'],
        ['get', '/api/patients']
    ])('rejects %s %s with no token', async (method, path) => {
        const res = await request(app)[method](path).send({});
        expect(res.status).toBe(401);
    });
});

describe('voice dictionary is scoped to the caller role', () => {
    it('asks only for intents this role may trigger', async () => {
        asRole('patient');
        await auth(request(app).get('/api/voice/intents'));

        // The route filters server-side: required_role in (caller role, 'any').
        expect(supabaseService.__query.in).toHaveBeenCalledWith(
            'required_role',
            expect.arrayContaining(['patient', 'any'])
        );
        expect(supabaseService.__query.in).not.toHaveBeenCalledWith(
            'required_role',
            expect.arrayContaining(['caretaker'])
        );
    });

    it('scopes a caretaker to their own vocabulary', async () => {
        asRole('caretaker');
        await auth(request(app).get('/api/voice/intents'));

        expect(supabaseService.__query.in).toHaveBeenCalledWith(
            'required_role',
            expect.arrayContaining(['caretaker', 'any'])
        );
    });
});

describe('profile routes are reachable by both roles', () => {
    it.each(['patient', 'caretaker'])('lets a %s record face consent', async (role) => {
        asRole(role);
        const res = await auth(request(app).post('/api/profile/face-consent'))
            .send({ granted: true, version: '1.0' });
        expect(res.status).not.toBe(403);
    });

    it.each(['patient', 'caretaker'])('lets a %s export their own data', async (role) => {
        asRole(role);
        const res = await auth(request(app).get('/api/profile/export'));
        expect(res.status).not.toBe(403);
    });
});

describe('validation still applies to the new endpoints', () => {
    it('rejects a face-consent call with no decision in it', async () => {
        asRole('patient');
        const res = await auth(request(app).post('/api/profile/face-consent')).send({});
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('VALIDATION_ERROR');
    });
});
