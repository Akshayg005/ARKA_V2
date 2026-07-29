/**
 * Upload route integration tests.
 *
 * Storage paths are the sharp edge here. A path is `<patient_id>/<file>`, and
 * the only thing standing between a caretaker and another patient's face photos
 * is canAccessStoragePath. Traversal, extra segments and forged prefixes are all
 * tested against the real middleware.
 */
const request = require('supertest');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

const mockHarness = createHarness(fixtures.baseSeed());
jest.mock('../src/services/supabaseService', () => mockHarness);

const app = require('../src/server');

const { PATIENT_ID, UNASSIGNED_PATIENT_ID } = fixtures;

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

describe('POST /api/upload/signed-url', () => {
    it('issues a signed upload URL for an assigned patient', async () => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename: 'grandma.jpg',
            contentType: 'image/jpeg',
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(200);
        expect(res.body.signedUrl).toBeTruthy();
        expect(res.body.token).toBeTruthy();
    });

    it('namespaces the generated path under the patient id', async () => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename: 'grandma.jpg',
            patient_id: PATIENT_ID
        });

        expect(res.body.path.startsWith(`${PATIENT_ID}/`)).toBe(true);
    });

    it('discards the client filename, keeping only a sanitised extension', async () => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename: '../../../etc/passwd.jpg',
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(200);
        expect(res.body.path).not.toContain('..');
        expect(res.body.path).not.toContain('passwd');
        expect(res.body.path.endsWith('.jpg')).toBe(true);
    });

    it('generates a distinct path for each request, so uploads cannot overwrite each other', async () => {
        const send = () => asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename: 'photo.jpg',
            patient_id: PATIENT_ID
        });

        const [a, b] = await Promise.all([send(), send()]);

        expect(a.body.path).not.toBe(b.body.path);
    });

    it('refuses an unassigned patient', async () => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename: 'photo.jpg',
            patient_id: UNASSIGNED_PATIENT_ID
        });

        expect(res.status).toBe(403);
    });

    it('refuses a patient uploading for themselves', async () => {
        const res = await asPatient(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename: 'selfie.jpg',
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(403);
    });

    it('rejects an unknown bucket', async () => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'documents',
            filename: 'secret.pdf',
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(422);
    });

    it.each([
        ['an executable into the faces bucket', 'faces', 'application/x-msdownload'],
        ['a PDF into the faces bucket', 'faces', 'application/pdf'],
        ['an image into the voices bucket', 'voices', 'image/jpeg'],
        ['an SVG, which can carry script', 'faces', 'image/svg+xml']
    ])('rejects %s', async (_label, bucket, contentType) => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket,
            filename: 'file.bin',
            contentType,
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('INVALID_FILE_TYPE');
    });

    it.each([
        ['image/jpeg', 'faces'],
        ['image/png', 'faces'],
        ['image/webp', 'faces'],
        ['audio/webm', 'voices'],
        ['audio/mpeg', 'voices']
    ])('accepts %s for the %s bucket', async (contentType, bucket) => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket,
            filename: 'file.dat',
            contentType,
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(200);
    });

    it('rejects a filename whose extension sanitises away to nothing', async () => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename: 'file.!!!',
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('INVALID_FILENAME');
    });

    it.each([
        ['no extension at all', 'noextension'],
        ['only a leading dot, which makes a hidden file not an extension', '.bashrc'],
        ['a traversal whose dots are not an extension', '../../etc/passwd'],
        ['a trailing dot', 'photo.']
    ])('rejects a filename with %s', async (_label, filename) => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename,
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe('INVALID_FILENAME');
    });

    it.each([
        ['photo.jpg', 'jpg'],
        ['archive.tar.gz', 'gz'],
        ['photo.jpg.exe', 'exe'],
        ['C:\\Windows\\System32\\evil.dll', 'dll'],
        ['/var/tmp/holiday.png', 'png']
    ])('takes the real extension from %s', async (filename, expected) => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename,
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(200);
        expect(res.body.path.endsWith(`.${expected}`)).toBe(true);
    });

    it.each([
        ['a traversal attempt', '../../etc/passwd'],
        ['a null byte', 'photo.jp\u0000g'],
        ['a very long extension', `photo.${'x'.repeat(200)}`],
        ['a double extension', 'photo.jpg.exe'],
        ['a windows path', 'C:\\Windows\\System32\\evil.dll']
    ])('keeps the stored path within the patient folder for %s', async (_label, filename) => {
        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename,
            patient_id: PATIENT_ID
        });

        if (res.status !== 200) {
            expect(res.status).toBe(422);
            return;
        }

        const [prefix, name, ...rest] = res.body.path.split('/');
        expect(prefix).toBe(PATIENT_ID);
        expect(rest).toHaveLength(0);
        // uuid + '.' + at most 10 alphanumeric characters.
        expect(name).toMatch(/^[0-9a-f-]{36}\.[a-zA-Z0-9]{1,10}$/);
    });

    it('reports a storage failure rather than returning a URL that does not work', async () => {
        mockHarness.failOn('storage.faces', { message: 'bucket offline' });

        const res = await asCaretaker(request(app).post('/api/upload/signed-url')).send({
            bucket: 'faces',
            filename: 'photo.jpg',
            patient_id: PATIENT_ID
        });

        expect(res.status).toBe(500);
        expect(res.body.code).toBe('UPLOAD_URL_FAILED');
    });
});

describe('POST /api/upload/confirm', () => {
    it('returns a signed read URL for a path the caretaker owns', async () => {
        const res = await asCaretaker(request(app).post('/api/upload/confirm')).send({
            bucket: 'faces',
            path: `${PATIENT_ID}/photo.jpg`
        });

        expect(res.status).toBe(200);
        expect(res.body.signedUrl).toContain(PATIENT_ID);
    });

    it('lets a patient confirm their own path', async () => {
        const res = await asPatient(request(app).post('/api/upload/confirm')).send({
            bucket: 'faces',
            path: `${PATIENT_ID}/photo.jpg`
        });

        expect(res.status).toBe(200);
    });

    it("refuses a patient confirming another patient's path", async () => {
        const res = await asPatient(request(app).post('/api/upload/confirm')).send({
            bucket: 'faces',
            path: `${UNASSIGNED_PATIENT_ID}/photo.jpg`
        });

        expect(res.status).toBe(403);
    });

    it('refuses a caretaker not assigned to the patient in the path', async () => {
        const res = await asOtherCaretaker(request(app).post('/api/upload/confirm')).send({
            bucket: 'faces',
            path: `${PATIENT_ID}/photo.jpg`
        });

        expect(res.status).toBe(403);
    });

    it.each([
        ['a traversal segment', `${fixtures.PATIENT_ID}/../${fixtures.UNASSIGNED_PATIENT_ID}/photo.jpg`],
        ['a nested extra segment', `${fixtures.PATIENT_ID}/sub/photo.jpg`],
        ['no patient prefix at all', 'photo.jpg'],
        ['a non-uuid prefix', 'public/photo.jpg'],
        ['a uuid-lookalike prefix', 'not-a-uuid-at-all/photo.jpg'],
        ['an absolute path', '/etc/passwd']
    ])('refuses %s', async (_label, path) => {
        const res = await asCaretaker(request(app).post('/api/upload/confirm')).send({
            bucket: 'faces',
            path
        });

        expect(res.status).toBe(403);
    });

    it('404s when the file is not actually there', async () => {
        mockHarness.failOn('storage.faces', { message: 'Object not found' });

        const res = await asCaretaker(request(app).post('/api/upload/confirm')).send({
            bucket: 'faces',
            path: `${PATIENT_ID}/missing.jpg`
        });

        expect(res.status).toBe(404);
        expect(res.body.code).toBe('FILE_NOT_FOUND');
    });
});

describe('GET /api/upload/download-url', () => {
    it('returns a signed URL for an owned path', async () => {
        const res = await asCaretaker(
            request(app).get('/api/upload/download-url')
                .query({ bucket: 'voices', path: `${PATIENT_ID}/memory.webm` })
        );

        expect(res.status).toBe(200);
        expect(res.body.signedUrl).toBeTruthy();
    });

    it('expires the URL after an hour rather than issuing it forever', async () => {
        await asCaretaker(
            request(app).get('/api/upload/download-url')
                .query({ bucket: 'voices', path: `${PATIENT_ID}/memory.webm` })
        );

        const call = mockHarness.storageCalls.find(c => c.op === 'createSignedUrl');
        expect(call.expiresIn).toBe(3600);
    });

    it("refuses another patient's path", async () => {
        const res = await asPatient(
            request(app).get('/api/upload/download-url')
                .query({ bucket: 'voices', path: `${UNASSIGNED_PATIENT_ID}/memory.webm` })
        );

        expect(res.status).toBe(403);
    });

    it('rejects a missing path', async () => {
        const res = await asCaretaker(
            request(app).get('/api/upload/download-url').query({ bucket: 'voices' })
        );

        expect(res.status).toBe(422);
    });

    it('rejects an unknown bucket', async () => {
        const res = await asCaretaker(
            request(app).get('/api/upload/download-url')
                .query({ bucket: 'backups', path: `${PATIENT_ID}/db.sql` })
        );

        expect(res.status).toBe(422);
    });

    it('requires authentication', async () => {
        const res = await request(app)
            .get('/api/upload/download-url')
            .query({ bucket: 'voices', path: `${PATIENT_ID}/memory.webm` });

        expect(res.status).toBe(401);
    });
});
