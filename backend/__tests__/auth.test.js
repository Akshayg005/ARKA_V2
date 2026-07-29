/**
 * Auth route tests
 */
const request = require('supertest');

// Mock supabase service
jest.mock('../src/services/supabaseService', () => {
    const mockUser = {
        id: 'test-user-id',
        email: 'test@example.com',
        user_metadata: { role: 'caretaker', full_name: 'Test User' }
    };

    const mockSession = {
        access_token: 'test-token',
        refresh_token: 'test-refresh',
        expires_at: Date.now() + 3600000
    };

    const profileRow = { id: 'test-user-id', role: 'caretaker', full_name: 'Test User' };

    // Chainable PostgREST-style query builder. It is thenable so that awaiting
    // the chain (e.g. `.update(...).eq(...).select('id')`) resolves to a rows
    // array the way the real client does, while `.single()` stays a plain
    // promise returning one row.
    const query = {
        select: jest.fn(() => query),
        eq: jest.fn(() => query),
        is: jest.fn(() => query),
        update: jest.fn(() => query),
        insert: jest.fn(() => query),
        upsert: jest.fn(() => query),
        single: jest.fn().mockResolvedValue({ data: profileRow, error: null }),
        then: (resolve, reject) =>
            Promise.resolve({ data: [profileRow], error: null }).then(resolve, reject)
    };

    return {
        __query: query,
        supabaseClient: {
            auth: {
                signUp: jest.fn().mockResolvedValue({
                    data: { user: mockUser, session: mockSession },
                    error: null
                }),
                signInWithPassword: jest.fn().mockResolvedValue({
                    data: { user: mockUser, session: mockSession },
                    error: null
                }),
                refreshSession: jest.fn().mockResolvedValue({
                    data: { session: mockSession },
                    error: null
                }),
                signOut: jest.fn().mockResolvedValue({ error: null }),
                getUser: jest.fn().mockResolvedValue({
                    data: { user: mockUser },
                    error: null
                })
            }
        },
        supabaseAdmin: {
            from: jest.fn(() => query),
            auth: {
                admin: {
                    signOut: jest.fn().mockResolvedValue({ data: null, error: null })
                }
            },
            storage: {
                from: jest.fn(() => ({
                    upload: jest.fn().mockResolvedValue({ data: { path: 'p' }, error: null }),
                    remove: jest.fn().mockResolvedValue({ data: null, error: null }),
                    createSignedUrl: jest.fn().mockResolvedValue({
                        data: { signedUrl: 'https://signed.example/avatar.png' },
                        error: null
                    })
                }))
            }
        },
        supabaseUrl: 'https://test.supabase.co',
        supabaseAnonKey: 'test-key',
        supabaseServiceKey: 'test-service-key'
    };
});

const app = require('../src/server');
const supabaseService = require('../src/services/supabaseService');

const mockQuery = supabaseService.__query;
const mockSignUp = supabaseService.supabaseClient.auth.signUp;
const mockAdminSignOut = supabaseService.supabaseAdmin.auth.admin.signOut;

/** Smallest valid PNG — real magic bytes, so it survives the format sniffer. */
const TEST_AVATAR =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42m' +
    'P8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const signupBody = (overrides = {}) => ({
    email: 'new@example.com',
    password: 'password123',
    full_name: 'New User',
    role: 'patient',
    avatar: TEST_AVATAR,
    emergency_contact_name: 'Next Of Kin',
    emergency_contact_phone: '020 7946 0958',
    ...overrides
});

describe('POST /api/auth/signup', () => {
    it('should create a new user with valid data', async () => {
        const res = await request(app)
            .post('/api/auth/signup')
            .send(signupBody());

        expect(res.status).toBe(201);
        expect(res.body).toHaveProperty('user');
        expect(res.body.user.email).toBe('test@example.com');
    });

    it('should reject signup with missing email', async () => {
        const res = await request(app)
            .post('/api/auth/signup')
            .send({
                password: 'password123',
                full_name: 'No Email User',
                role: 'patient'
            });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('should reject signup with invalid role', async () => {
        const res = await request(app)
            .post('/api/auth/signup')
            .send({
                email: 'test@example.com',
                password: 'password123',
                full_name: 'Bad Role User',
                role: 'admin'
            });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('should reject signup with short password', async () => {
        const res = await request(app)
            .post('/api/auth/signup')
            .send({
                email: 'test@example.com',
                password: '123',
                full_name: 'Short Pass User',
                role: 'patient'
            });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('VALIDATION_ERROR');
    });
});

describe('POST /api/auth/signup — privilege boundaries', () => {
    const originalCode = process.env.CARETAKER_INVITE_CODE;

    beforeEach(() => {
        jest.clearAllMocks();
    });

    afterEach(() => {
        if (originalCode === undefined) {
            delete process.env.CARETAKER_INVITE_CODE;
        } else {
            process.env.CARETAKER_INVITE_CODE = originalCode;
        }
    });

    it('does not write a profile when the email already has an account', async () => {
        // Supabase signals "email already registered" with an empty identities
        // array. Writing a profile here would let anyone reset a stranger's
        // name and role just by knowing their email address.
        mockSignUp.mockResolvedValueOnce({
            data: {
                user: { id: 'victim-user-id', email: 'victim@example.com', identities: [] },
                session: null
            },
            error: null
        });

        const res = await request(app)
            .post('/api/auth/signup')
            .send(signupBody({ email: 'victim@example.com' }));

        // The response now names the situation instead of claiming a
        // verification email is on its way — none is ever sent for an address
        // that is already registered, so the old answer left the user waiting
        // for a message that would never arrive.
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('EMAIL_ALREADY_REGISTERED');

        // The part that actually matters is unchanged: nothing is written. A
        // profile write here would let anyone reset a stranger's name and role
        // just by knowing their email address.
        expect(mockQuery.update).not.toHaveBeenCalled();
        expect(mockQuery.insert).not.toHaveBeenCalled();
        expect(mockQuery.upsert).not.toHaveBeenCalled();
    });

    it('points an existing account at signing in rather than at their inbox', async () => {
        mockSignUp.mockResolvedValueOnce({
            data: {
                user: { id: 'existing-user-id', email: 'existing@example.com', identities: [] },
                session: null
            },
            error: null
        });

        const res = await request(app)
            .post('/api/auth/signup')
            .send(signupBody({ email: 'existing@example.com' }));

        expect(res.body.error).toMatch(/already exists/i);
        expect(res.body.error).toMatch(/sign(ing)? in/i);
        expect(JSON.stringify(res.body)).not.toMatch(/check your email/i);
    });

    it('rejects a caretaker signup with no Patient ID', async () => {
        const { supabaseClient } = require('../src/services/supabaseService');
        const mockSignUp = supabaseClient.auth.signUp;

        const res = await request(app)
            .post('/api/auth/signup')
            .send(signupBody({ role: 'caretaker' }));

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('PATIENT_ID_REQUIRED');
        expect(mockSignUp).not.toHaveBeenCalled();
    });

    it('rejects a caretaker signup with an unknown Patient ID', async () => {
        mockQuery.single.mockResolvedValueOnce({ data: null, error: null });

        const res = await request(app)
            .post('/api/auth/signup')
            .send(signupBody({ role: 'caretaker', caretaker_code: 'wrong-code-here' }));

        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_CODE');
    });

    it('rejects a caretaker signup pointed at another caretaker rather than a patient', async () => {
        mockQuery.single.mockResolvedValueOnce({
            data: { id: 'someone-else', role: 'caretaker' },
            error: null
        });

        const res = await request(app)
            .post('/api/auth/signup')
            .send(signupBody({ role: 'caretaker', caretaker_code: 'ARKA-C-99ZZ11' }));

        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_CODE');
    });

    // Migration 015 introduced care_relationships specifically so a patient can
    // have more than one carer — a daughter and a visiting nurse, say. An
    // "already claimed" rejection would defeat the point, so a second caretaker
    // signing up against the same patient is expected to succeed.
    it('lets a second caretaker sign up for a patient who already has one', async () => {
        mockQuery.single.mockResolvedValueOnce({
            data: { id: 'patient-id', role: 'patient' },
            error: null
        });

        const res = await request(app)
            .post('/api/auth/signup')
            .send(signupBody({ role: 'caretaker', caretaker_code: 'ARKA-P-CLAIMED' }));

        expect(res.status).toBe(201);
    });

    it('accepts a caretaker signup with a valid Patient ID and records the link', async () => {
        mockQuery.single.mockResolvedValueOnce({
            data: { id: 'patient-id', role: 'patient' },
            error: null
        });

        const res = await request(app)
            .post('/api/auth/signup')
            .send(signupBody({ role: 'caretaker', caretaker_code: 'ARKA-P-VALID', care_relationship: 'Son' }));

        expect(res.status).toBe(201);
        expect(res.body.user.role).toBe('caretaker');
        // The link lives in care_relationships now, not in profiles.caretaker_id.
        expect(mockQuery.insert).toHaveBeenCalledWith(expect.objectContaining({
            patient_id: 'patient-id',
            relationship: 'Son'
        }));
    });

    it('keeps the relationship the caretaker typed at signup', async () => {
        mockQuery.single.mockResolvedValueOnce({
            data: { id: 'patient-id', role: 'patient' },
            error: null
        });

        await request(app)
            .post('/api/auth/signup')
            .send(signupBody({
                role: 'caretaker',
                caretaker_code: 'ARKA-P-VALID',
                care_relationship: 'Neighbour and friend'
            }));

        expect(mockQuery.insert).toHaveBeenCalledWith(expect.objectContaining({
            relationship: 'Neighbour and friend'
        }));
    });

    it('records a link with no relationship when none was given', async () => {
        mockQuery.single.mockResolvedValueOnce({
            data: { id: 'patient-id', role: 'patient' },
            error: null
        });

        await request(app)
            .post('/api/auth/signup')
            .send(signupBody({ role: 'caretaker', caretaker_code: 'ARKA-P-VALID' }));

        expect(mockQuery.insert).toHaveBeenCalledWith(expect.objectContaining({
            patient_id: 'patient-id',
            relationship: null
        }));
    });
});

describe('POST /api/auth/login', () => {
    it('should login with valid credentials', async () => {
        const res = await request(app)
            .post('/api/auth/login')
            .send({
                email: 'test@example.com',
                password: 'password123'
            });

        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('access_token');
        expect(res.body).toHaveProperty('refresh_token');
    });

    it('should reject login with missing password', async () => {
        const res = await request(app)
            .post('/api/auth/login')
            .send({
                email: 'test@example.com'
            });

        expect(res.status).toBe(422);
    });

    it('distinguishes a failed profile lookup from a missing profile', async () => {
        // Schema drift (an unapplied migration) used to surface as "Account
        // profile is not ready", pointing at the user's account when the real
        // fault was the database missing a column the query selects.
        supabaseService.__query.single.mockResolvedValueOnce({
            data: null,
            error: { message: 'column profiles.public_id does not exist' }
        });

        const res = await request(app)
            .post('/api/auth/login')
            .send({ email: 'test@example.com', password: 'password123' });

        expect(res.status).toBe(500);
        expect(res.body.code).toBe('PROFILE_LOOKUP_FAILED');
    });

    it('should reject login with invalid email format', async () => {
        const res = await request(app)
            .post('/api/auth/login')
            .send({
                email: 'not-an-email',
                password: 'password123'
            });

        expect(res.status).toBe(422);
    });
});

describe('POST /api/auth/refresh', () => {
    it('should refresh token with valid refresh_token', async () => {
        const res = await request(app)
            .post('/api/auth/refresh')
            .send({
                refresh_token: 'valid-refresh-token'
            });

        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('access_token');
    });

    it('should reject refresh with missing token', async () => {
        const res = await request(app)
            .post('/api/auth/refresh')
            .send({});

        expect(res.status).toBe(422);
    });
});

describe('POST /api/auth/logout', () => {
    beforeEach(() => {
        mockAdminSignOut.mockClear();
        mockAdminSignOut.mockResolvedValue({ data: null, error: null });
    });

    it('revokes the session using the caller JWT, not the user id', async () => {
        // The regression this guards: admin.signOut() takes a JWT. Passing
        // req.user.id made GoTrue reject every logout with "invalid JWT", so the
        // endpoint 500'd for everyone and no session was ever actually revoked.
        const res = await request(app)
            .post('/api/auth/logout')
            .set('Authorization', 'Bearer a.real.jwt');

        expect(res.status).toBe(200);
        expect(mockAdminSignOut).toHaveBeenCalledWith('a.real.jwt', 'global');
    });

    it('rejects a request with no bearer token', async () => {
        const res = await request(app).post('/api/auth/logout');

        expect(res.status).toBe(401);
        expect(mockAdminSignOut).not.toHaveBeenCalled();
    });

    it('treats an already-expired session as a successful sign-out', async () => {
        mockAdminSignOut.mockResolvedValueOnce({
            data: null,
            error: { status: 401, message: 'invalid JWT' }
        });

        const res = await request(app)
            .post('/api/auth/logout')
            .set('Authorization', 'Bearer a.real.jwt');

        expect(res.status).toBe(200);
    });

    it('reports a genuine revocation failure', async () => {
        mockAdminSignOut.mockResolvedValueOnce({
            data: null,
            error: { status: 500, message: 'upstream unavailable' }
        });

        const res = await request(app)
            .post('/api/auth/logout')
            .set('Authorization', 'Bearer a.real.jwt');

        expect(res.status).toBe(500);
        expect(res.body.code).toBe('LOGOUT_FAILED');
    });
});

describe('GET /api/health', () => {
    it('should return healthy status', async () => {
        const res = await request(app).get('/api/health');

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('healthy');
        expect(res.body).toHaveProperty('requestId');
    });
});
