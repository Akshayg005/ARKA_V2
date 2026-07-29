/**
 * The signup photo gate.
 *
 * This endpoint accepted any image at all — a screenshot, a blank wall — because
 * it asked /embed "can you make a vector from this?" rather than /detect-face
 * "is there a face here?". /embed falls back to embedding undetected pixels, so
 * the answer was always yes.
 *
 * The distinction these tests protect is three-way: a face, no face, and "we
 * could not tell". The third must never be reported as the second, or a user
 * gets sent away to retake a perfectly good photo because a server is down.
 */
const request = require('supertest');

jest.mock('../src/services/mlService');
const mlService = require('../src/services/mlService');

const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

/** A minimal but real JPEG, so multer's file filter accepts it. */
const JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
    'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA' +
    'AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
    'base64'
);

const post = () => request(app)
    .post('/api/auth/check-face')
    .attach('image', JPEG, { filename: 'photo.jpg', contentType: 'image/jpeg' });

beforeEach(() => {
    jest.clearAllMocks();
});

describe('a photo with a face', () => {
    it('is accepted', async () => {
        mlService.detectFace.mockResolvedValue({
            data: { face_detected: true, face_count: 1, detector: 'mediapipe' }
        });

        const res = await post();

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    it('mentions when more than one face is present', async () => {
        mlService.detectFace.mockResolvedValue({
            data: { face_detected: true, face_count: 3, detector: 'opencv' }
        });

        const res = await post();

        expect(res.body.success).toBe(true);
        expect(res.body.warning).toMatch(/more than one face/i);
    });

    it('says nothing extra for a single face', async () => {
        mlService.detectFace.mockResolvedValue({
            data: { face_detected: true, face_count: 1 }
        });

        expect((await post()).body.warning).toBeUndefined();
    });
});

describe('a photo with no face', () => {
    it('is rejected', async () => {
        mlService.detectFace.mockResolvedValue({
            data: { face_detected: false, face_count: 0, detector: null }
        });

        const res = await post();

        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe('NO_FACE_DETECTED');
    });

    it('tells the user what to do about it', async () => {
        mlService.detectFace.mockResolvedValue({
            data: { face_detected: false, face_count: 0 }
        });

        expect((await post()).body.message).toMatch(/clear photo of your face/i);
    });

    it('is not marked as an availability problem', async () => {
        mlService.detectFace.mockResolvedValue({
            data: { face_detected: false, face_count: 0 }
        });

        // `available` absent means "we checked, and the answer is no".
        expect((await post()).body.available).toBeUndefined();
    });
});

describe('when the check cannot be made', () => {
    // The important distinction. Reporting an outage as "no face in your photo"
    // sends someone off to retake a picture that was fine, and they will get the
    // same answer every time.
    it.each([
        ['the service is unreachable', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
        ['the request times out', Object.assign(new Error('timeout of 20000ms exceeded'), { code: 'ECONNABORTED' })],
        ['the service rejects our token', { response: { status: 401, data: {} } }],
        ['the model is not loaded', { response: { status: 503, data: { detail: { code: 'MODEL_UNAVAILABLE' } } } }]
    ])('reports unavailable when %s', async (_label, failure) => {
        mlService.detectFace.mockRejectedValue(failure);

        const res = await post();

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(false);
        expect(res.body.available).toBe(false);
        expect(res.body.code).toBe('FACE_CHECK_UNAVAILABLE');
    });

    it('does not blame the photo', async () => {
        mlService.detectFace.mockRejectedValue(new Error('ECONNREFUSED'));

        const body = (await post()).body;

        expect(body.message).not.toMatch(/no face/i);
        expect(body.code).not.toBe('NO_FACE_DETECTED');
    });

    it('still treats a genuine NO_FACE_DETECTED error as a rejection', async () => {
        mlService.detectFace.mockRejectedValue({
            response: { status: 400, data: { detail: { code: 'NO_FACE_DETECTED' } } }
        });

        const res = await post();

        expect(res.body.code).toBe('NO_FACE_DETECTED');
        expect(res.body.available).toBeUndefined();
    });
});

describe('the endpoint itself', () => {
    it('requires an image', async () => {
        const res = await request(app).post('/api/auth/check-face');

        expect(res.status).toBe(400);
    });

    it('is reachable without signing in, because it runs during signup', async () => {
        mlService.detectFace.mockResolvedValue({ data: { face_detected: true, face_count: 1 } });

        expect((await post()).status).toBe(200);
    });

    it('asks the detector, not the embedder', async () => {
        mlService.detectFace.mockResolvedValue({ data: { face_detected: true, face_count: 1 } });

        await post();

        expect(mlService.detectFace).toHaveBeenCalled();
        // /embed can never answer "no", which is the whole reason this was broken.
        expect(mlService.embed).not.toHaveBeenCalled();
    });
});
