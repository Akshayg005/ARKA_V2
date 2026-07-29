/**
 * ML service client unit tests.
 *
 * The client is thin, but two things it does are load-bearing: it attaches the
 * shared secret that stops anyone on the network running free inference, and it
 * scrubs the uploaded filename before a service that writes it to disk sees it.
 */
jest.mock('axios');

const ORIGINAL_ENV = { ...process.env };

// The client reads its configuration at require time, so each variation needs a
// fresh module registry. That also mints a fresh axios auto-mock, which is why
// the mock has to be fetched here rather than held at module scope — a
// reference captured before the reset would record none of the calls.
let axios;

function loadService(env = {}) {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV, ...env };
    /* eslint-disable global-require */
    axios = require('axios');
    axios.post.mockResolvedValue({ data: { embedding: [] } });
    return require('../src/services/mlService');
    /* eslint-enable global-require */
}

function fakeFile(overrides = {}) {
    return {
        buffer: Buffer.from('binary-image-bytes'),
        originalname: 'face.jpg',
        mimetype: 'image/jpeg',
        ...overrides
    };
}

/** Pull the multipart headers axios was handed on the most recent call. */
function lastCall() {
    const [url, form, config] = axios.post.mock.calls[axios.post.mock.calls.length - 1];
    return { url, form, config };
}

afterAll(() => {
    process.env = ORIGINAL_ENV;
});

describe('endpoint targeting', () => {
    it('posts face images to /embed on the configured host', () => {
        const ml = loadService({ ML_SERVICE_URL: 'http://ml.internal:8000' });
        ml.embed(fakeFile());

        expect(lastCall().url).toBe('http://ml.internal:8000/embed');
    });

    it('posts detection requests to /detect-objects', () => {
        const ml = loadService({ ML_SERVICE_URL: 'http://ml.internal:8000' });
        ml.detectObjects(fakeFile());

        expect(lastCall().url).toBe('http://ml.internal:8000/detect-objects');
    });

    it('falls back to localhost when no URL is configured', () => {
        const ml = loadService({ ML_SERVICE_URL: undefined });

        expect(ml.ML_SERVICE_URL).toBe('http://localhost:8000');
    });
});

describe('service authentication', () => {
    it('sends the shared secret when one is configured', () => {
        const ml = loadService({ ML_SERVICE_TOKEN: 'super-secret-token' });
        ml.embed(fakeFile());

        expect(lastCall().config.headers['X-ML-Service-Token']).toBe('super-secret-token');
    });

    it('omits the header entirely when no token is set, rather than sending an empty one', () => {
        const ml = loadService({ ML_SERVICE_TOKEN: '' });
        ml.embed(fakeFile());

        expect(lastCall().config.headers).not.toHaveProperty('X-ML-Service-Token');
    });

    it('authenticates object detection too, not just embedding', () => {
        const ml = loadService({ ML_SERVICE_TOKEN: 'super-secret-token' });
        ml.detectObjects(fakeFile());

        expect(lastCall().config.headers['X-ML-Service-Token']).toBe('super-secret-token');
    });
});

describe('filename normalisation', () => {
    /** The name the multipart body will actually carry. */
    function sentFilename() {
        return lastCall().form.getBuffer().toString('latin1').match(/filename="([^"]*)"/)[1];
    }

    it.each([
        ['a traversal attempt', '../../app/main.py', /^[\w.\-]+$/],
        ['a windows path', 'C:\\Windows\\evil.dll', /^[\w.\-]+$/],
        ['a quote that could break the multipart header', 'a"b.jpg', /^[\w.\-]+$/],
        ['a newline injection', 'a\r\nContent-Type: text/html\r\n\r\n.jpg', /^[\w.\-]+$/],
        ['a null byte', 'photo\u0000.jpg', /^[\w.\-]+$/]
    ])('strips %s down to safe characters', (_label, originalname, pattern) => {
        const ml = loadService();
        ml.embed(fakeFile({ originalname }));

        const sent = sentFilename();
        expect(sent).toMatch(pattern);
        expect(sent).not.toContain('/');
        expect(sent).not.toContain('\\');
        expect(sent).not.toContain('"');
    });

    it('caps a very long filename', () => {
        const ml = loadService();
        ml.embed(fakeFile({ originalname: `${'a'.repeat(500)}.jpg` }));

        expect(sentFilename().length).toBeLessThanOrEqual(100);
    });

    it('keeps an ordinary filename readable', () => {
        const ml = loadService();
        ml.embed(fakeFile({ originalname: 'grandma-1998.jpg' }));

        expect(sentFilename()).toBe('grandma-1998.jpg');
    });

    it('substitutes a default when the file arrives with no name', () => {
        const ml = loadService();
        ml.embed(fakeFile({ originalname: undefined }));

        expect(sentFilename()).toBe('face.jpg');
    });

    it('uses a detection-specific default name', () => {
        const ml = loadService();
        ml.detectObjects(fakeFile({ originalname: undefined }));

        expect(sentFilename()).toBe('image.jpg');
    });
});

describe('request limits', () => {
    it('applies a long timeout to embedding, which loads a heavy model', () => {
        const ml = loadService();
        ml.embed(fakeFile());

        expect(lastCall().config.timeout).toBe(60000);
    });

    it('applies a shorter timeout to object detection', () => {
        const ml = loadService();
        ml.detectObjects(fakeFile());

        expect(lastCall().config.timeout).toBe(30000);
    });

    it('honours a caller-supplied timeout', () => {
        const ml = loadService();
        ml.embed(fakeFile(), 5000);

        expect(lastCall().config.timeout).toBe(5000);
    });

    it('caps the body size so a huge upload cannot be relayed onward', () => {
        const ml = loadService();
        ml.embed(fakeFile());

        const { config } = lastCall();
        expect(config.maxBodyLength).toBe(20 * 1024 * 1024);
        expect(config.maxContentLength).toBe(20 * 1024 * 1024);
    });
});

describe('failure propagation', () => {
    it('surfaces a connection refusal to the caller rather than swallowing it', async () => {
        const ml = loadService();
        axios.post.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNREFUSED'
        }));

        await expect(ml.embed(fakeFile())).rejects.toThrow(/ECONNREFUSED/);
    });

    it('surfaces a timeout', async () => {
        const ml = loadService();
        axios.post.mockRejectedValue(Object.assign(new Error('timeout of 60000ms exceeded'), {
            code: 'ECONNABORTED'
        }));

        await expect(ml.embed(fakeFile())).rejects.toThrow(/timeout/);
    });

    it('surfaces a 401 from the inference service', async () => {
        const ml = loadService();
        axios.post.mockRejectedValue({ response: { status: 401, data: { detail: 'bad token' } } });

        await expect(ml.detectObjects(fakeFile())).rejects.toMatchObject({
            response: { status: 401 }
        });
    });
});
