/**
 * Forgotten-password flow.
 *
 * Three endpoints that hand off to each other, so the things worth pinning are
 * the seams: an unknown address must be named as such, a wrong code must not
 * yield a token, and a token must be resolved against the auth server rather
 * than trusted — otherwise step three is a password change for anyone who can
 * post a string.
 */
const request = require('supertest');

// These tests deliberately drive dozens of rejected attempts. Left at the
// production ceiling of 20, the later ones would be measuring the rate limiter
// rather than the route. The limiter itself is covered in the load suite.
process.env.AUTH_RATE_LIMIT_MAX = '100000';

// Prefixed with `mock` because jest hoists the factory above these
// declarations and only permits closures over names matching that convention.
const mockRpc = jest.fn();
const mockResetPasswordForEmail = jest.fn();
const mockVerifyOtp = jest.fn();
const mockGetUser = jest.fn();
const mockUpdateUserById = jest.fn();
const mockAdminSignOut = jest.fn();

jest.mock('../src/services/supabaseService', () => ({
    supabaseClient: {
        auth: {
            resetPasswordForEmail: (...a) => mockResetPasswordForEmail(...a),
            verifyOtp: (...a) => mockVerifyOtp(...a),
            getUser: jest.fn(async () => ({ data: { user: null }, error: { message: 'no' } })),
            signUp: jest.fn(),
            signInWithPassword: jest.fn(),
            refreshSession: jest.fn(),
            signOut: jest.fn()
        }
    },
    supabaseAdmin: {
        rpc: (...a) => mockRpc(...a),
        from: jest.fn(() => ({
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn(async () => ({ data: null, error: null })),
            // The audit log inserts here and awaits the result.
            insert: jest.fn(async () => ({ data: null, error: null }))
        })),
        auth: {
            getUser: (...a) => mockGetUser(...a),
            admin: {
                updateUserById: (...a) => mockUpdateUserById(...a),
                signOut: (...a) => mockAdminSignOut(...a)
            }
        },
        storage: { from: jest.fn(() => ({})) }
    },
    supabaseUrl: 'https://test.supabase.co',
    supabaseAnonKey: 'k',
    supabaseServiceKey: 'sk'
}));

const app = require('../src/server');

const EMAIL = 'patient@example.com';
const CODE = '123456';
const TOKEN = 'recovery-access-token';

beforeEach(() => {
    jest.clearAllMocks();
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockResetPasswordForEmail.mockResolvedValue({ error: null });
    mockVerifyOtp.mockResolvedValue({
        data: { session: { access_token: TOKEN } },
        error: null
    });
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    mockUpdateUserById.mockResolvedValue({ data: {}, error: null });
    mockAdminSignOut.mockResolvedValue({ error: null });
});

describe('POST /api/auth/forgot-password', () => {
    it('sends a code when the account exists', async () => {
        const res = await request(app).post('/api/auth/forgot-password').send({ email: EMAIL });

        expect(res.status).toBe(200);
        expect(mockResetPasswordForEmail).toHaveBeenCalledWith(EMAIL, expect.any(Object));
    });

    // The behaviour asked for: an unknown address is named, not silently
    // swallowed with "check your inbox" for a mail that never arrives.
    it('says plainly when no account exists', async () => {
        mockRpc.mockResolvedValue({ data: false, error: null });

        const res = await request(app).post('/api/auth/forgot-password').send({ email: EMAIL });

        expect(res.status).toBe(404);
        expect(res.body.code).toBe('USER_NOT_FOUND');
    });

    it('sends nothing when no account exists', async () => {
        mockRpc.mockResolvedValue({ data: false, error: null });

        await request(app).post('/api/auth/forgot-password').send({ email: EMAIL });

        expect(mockResetPasswordForEmail).not.toHaveBeenCalled();
    });

    it('looks the address up in a single query rather than listing users', async () => {
        await request(app).post('/api/auth/forgot-password').send({ email: EMAIL });

        expect(mockRpc).toHaveBeenCalledWith('account_exists_for_email', { p_email: EMAIL });
    });

    it('normalises the address before looking it up', async () => {
        await request(app)
            .post('/api/auth/forgot-password')
            .send({ email: '  PATIENT@Example.COM  ' });

        expect(mockRpc).toHaveBeenCalledWith('account_exists_for_email', { p_email: EMAIL });
    });

    it.each([
        ['a malformed address', { email: 'not-an-email' }],
        ['no address at all', {}],
        ['an empty address', { email: '' }]
    ])('rejects %s', async (_label, body) => {
        const res = await request(app).post('/api/auth/forgot-password').send(body);

        expect(res.status).toBe(422);
    });

    it('reports a mail failure rather than claiming a code was sent', async () => {
        mockResetPasswordForEmail.mockResolvedValue({ error: { message: 'SMTP down' } });

        const res = await request(app).post('/api/auth/forgot-password').send({ email: EMAIL });

        expect(res.status).toBe(502);
        expect(res.body.code).toBe('RESET_EMAIL_FAILED');
    });

    it('reports a lookup failure as a server problem, not a missing account', async () => {
        mockRpc.mockResolvedValue({ data: null, error: { message: 'connection lost' } });

        const res = await request(app).post('/api/auth/forgot-password').send({ email: EMAIL });

        expect(res.status).toBe(500);
        expect(res.body.code).not.toBe('USER_NOT_FOUND');
    });
});

describe('POST /api/auth/verify-reset-code', () => {
    it('returns a reset token for the right code', async () => {
        const res = await request(app)
            .post('/api/auth/verify-reset-code')
            .send({ email: EMAIL, code: CODE });

        expect(res.status).toBe(200);
        expect(res.body.reset_token).toBe(TOKEN);
    });

    it('verifies against the recovery flow, not an ordinary sign-in', async () => {
        await request(app).post('/api/auth/verify-reset-code').send({ email: EMAIL, code: CODE });

        expect(mockVerifyOtp).toHaveBeenCalledWith({
            email: EMAIL,
            token: CODE,
            type: 'recovery'
        });
    });

    it('refuses a wrong code', async () => {
        mockVerifyOtp.mockResolvedValue({ data: null, error: { message: 'Token has expired or is invalid' } });

        const res = await request(app)
            .post('/api/auth/verify-reset-code')
            .send({ email: EMAIL, code: '999999' });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_CODE');
    });

    it('hands back no token when the code is wrong', async () => {
        mockVerifyOtp.mockResolvedValue({ data: null, error: { message: 'invalid' } });

        const res = await request(app)
            .post('/api/auth/verify-reset-code')
            .send({ email: EMAIL, code: '999999' });

        expect(res.body.reset_token).toBeUndefined();
    });

    // An expired code and a wrong one are answered identically. Distinguishing
    // them would tell someone guessing which of their attempts were real codes.
    it('does not reveal whether a code was wrong or merely expired', async () => {
        mockVerifyOtp.mockResolvedValue({ data: null, error: { message: 'Token has expired' } });
        const expired = await request(app)
            .post('/api/auth/verify-reset-code').send({ email: EMAIL, code: '111111' });

        mockVerifyOtp.mockResolvedValue({ data: null, error: { message: 'Token not found' } });
        const wrong = await request(app)
            .post('/api/auth/verify-reset-code').send({ email: EMAIL, code: '222222' });

        expect(expired.body).toEqual(wrong.body);
    });

    it('refuses a session-less success from the auth server', async () => {
        mockVerifyOtp.mockResolvedValue({ data: { session: null }, error: null });

        const res = await request(app)
            .post('/api/auth/verify-reset-code')
            .send({ email: EMAIL, code: CODE });

        expect(res.status).toBe(400);
    });

    it.each([
        ['a five-digit code', '12345'],
        ['a seven-digit code', '1234567'],
        ['letters', 'abcdef'],
        ['an empty code', ''],
        ['a code with spaces', '12 34 56']
    ])('rejects %s before spending an attempt', async (_label, code) => {
        const res = await request(app)
            .post('/api/auth/verify-reset-code')
            .send({ email: EMAIL, code });

        expect(res.status).toBe(422);
        expect(mockVerifyOtp).not.toHaveBeenCalled();
    });
});

describe('POST /api/auth/reset-password', () => {
    const body = { reset_token: TOKEN, password: 'new-password-123' };

    it('sets the new password', async () => {
        const res = await request(app).post('/api/auth/reset-password').send(body);

        expect(res.status).toBe(200);
        expect(mockUpdateUserById).toHaveBeenCalledWith('user-1', { password: 'new-password-123' });
    });

    // The token is the only thing authorising this, so it is resolved against
    // the auth server rather than believed.
    it('resolves the token rather than trusting it', async () => {
        await request(app).post('/api/auth/reset-password').send(body);

        expect(mockGetUser).toHaveBeenCalledWith(TOKEN);
    });

    it('refuses an expired or forged token', async () => {
        mockGetUser.mockResolvedValue({ data: { user: null }, error: { message: 'invalid JWT' } });

        const res = await request(app).post('/api/auth/reset-password').send(body);

        expect(res.status).toBe(401);
        expect(res.body.code).toBe('RESET_EXPIRED');
        expect(mockUpdateUserById).not.toHaveBeenCalled();
    });

    // Someone resetting a password may be doing it precisely because another
    // person had access. Leaving those sessions alive would defeat the point.
    it('signs the account out everywhere else', async () => {
        await request(app).post('/api/auth/reset-password').send(body);

        expect(mockAdminSignOut).toHaveBeenCalledWith(TOKEN, 'global');
    });

    it('still reports success if revoking other sessions fails', async () => {
        mockAdminSignOut.mockRejectedValue(new Error('network'));

        const res = await request(app).post('/api/auth/reset-password').send(body);

        // The password did change; failing the request would send the user back
        // to set it again when there is nothing left to do.
        expect(res.status).toBe(200);
    });

    it('reports a failed password change rather than claiming success', async () => {
        mockUpdateUserById.mockResolvedValue({ data: null, error: { message: 'weak password' } });

        const res = await request(app).post('/api/auth/reset-password').send(body);

        expect(res.status).toBe(500);
        expect(res.body.code).toBe('PASSWORD_UPDATE_FAILED');
    });

    it.each([
        ['a short password', { reset_token: TOKEN, password: '12345' }],
        ['no password', { reset_token: TOKEN }],
        ['no token', { password: 'new-password-123' }],
        ['an empty token', { reset_token: '', password: 'new-password-123' }]
    ])('rejects %s', async (_label, payload) => {
        const res = await request(app).post('/api/auth/reset-password').send(payload);

        expect(res.status).toBe(422);
        expect(mockUpdateUserById).not.toHaveBeenCalled();
    });

    it('enforces the same minimum length as signup', async () => {
        const res = await request(app)
            .post('/api/auth/reset-password')
            .send({ reset_token: TOKEN, password: '123456' });

        expect(res.status).toBe(200);
    });
});

describe('the whole flow, end to end', () => {
    it('carries the token from verification through to the password change', async () => {
        await request(app).post('/api/auth/forgot-password').send({ email: EMAIL });

        const verified = await request(app)
            .post('/api/auth/verify-reset-code')
            .send({ email: EMAIL, code: CODE });

        const reset = await request(app)
            .post('/api/auth/reset-password')
            .send({ reset_token: verified.body.reset_token, password: 'brand-new-pass' });

        expect(reset.status).toBe(200);
        expect(mockGetUser).toHaveBeenCalledWith(TOKEN);
        expect(mockUpdateUserById).toHaveBeenCalledWith('user-1', { password: 'brand-new-pass' });
    });

    it('cannot be short-circuited past the code step', async () => {
        mockGetUser.mockResolvedValue({ data: { user: null }, error: { message: 'invalid JWT' } });

        const res = await request(app)
            .post('/api/auth/reset-password')
            .send({ reset_token: 'made-up-token', password: 'brand-new-pass' });

        expect(res.status).toBe(401);
        expect(mockUpdateUserById).not.toHaveBeenCalled();
    });
});
