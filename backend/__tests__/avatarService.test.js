/**
 * Profile photo decoding.
 *
 * The MIME type in a data URL is text the client chose, so it proves nothing.
 * These tests pin the rule that the *bytes* decide: anything whose header does
 * not match its declared type is refused, because a file stored under an image
 * content type is a file that will later be served back as one.
 */
const { decodeAvatar, AvatarError } = require('../src/services/avatarService');

const asDataUrl = (mime, buffer) => `data:${mime};base64,${buffer.toString('base64')}`;

// Real format headers, padded so length checks have something to chew on.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)
]);
const WEBP = Buffer.concat([
    Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(32)
]);

describe('decodeAvatar — accepts real images', () => {
    it.each([
        ['image/jpeg', JPEG, 'jpg'],
        ['image/png', PNG, 'png'],
        ['image/webp', WEBP, 'webp']
    ])('accepts a genuine %s', (mime, buffer, extension) => {
        const result = decodeAvatar(asDataUrl(mime, buffer));
        expect(result.contentType).toBe(mime);
        expect(result.extension).toBe(extension);
        expect(result.buffer.length).toBe(buffer.length);
    });
});

describe('decodeAvatar — refuses anything that is not the image it claims', () => {
    it('rejects a payload whose bytes are not an image at all', () => {
        const html = Buffer.from('<script>alert(1)</script>');
        expect(() => decodeAvatar(asDataUrl('image/png', html)))
            .toThrow(expect.objectContaining({ code: 'AVATAR_NOT_AN_IMAGE' }));
    });

    it('rejects an SVG dressed as a PNG', () => {
        // SVG is the dangerous one: it executes script when rendered inline,
        // and it is not in the accepted set precisely for that reason.
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
        expect(() => decodeAvatar(asDataUrl('image/png', svg))).toThrow(AvatarError);
    });

    it('rejects a real image whose declared type is a lie', () => {
        // Genuine PNG bytes, announced as JPEG. Storing this would put the
        // wrong content type on the object.
        expect(() => decodeAvatar(asDataUrl('image/jpeg', PNG)))
            .toThrow(expect.objectContaining({ code: 'AVATAR_NOT_AN_IMAGE' }));
    });

    it('rejects a type outside the accepted set', () => {
        expect(() => decodeAvatar(asDataUrl('image/svg+xml', PNG))).toThrow(AvatarError);
        expect(() => decodeAvatar(asDataUrl('image/gif', PNG))).toThrow(AvatarError);
    });
});

describe('decodeAvatar — malformed input', () => {
    it.each([
        ['a bare URL', 'https://example.com/photo.jpg'],
        ['an empty string', ''],
        ['undefined', undefined],
        ['null', null],
        ['a data URL with no payload', 'data:image/png;base64,'],
        ['a non-image data URL', 'data:text/html;base64,PGgxPmhpPC9oMT4=']
    ])('rejects %s', (_label, input) => {
        expect(() => decodeAvatar(input)).toThrow(AvatarError);
    });

    it('rejects an image that decodes to nothing', () => {
        expect(() => decodeAvatar(asDataUrl('image/png', Buffer.alloc(0)))).toThrow(AvatarError);
    });

    it('rejects a truncated header that only starts like a PNG', () => {
        const truncated = Buffer.from([0x89, 0x50, 0x4e]);
        expect(() => decodeAvatar(asDataUrl('image/png', truncated))).toThrow(AvatarError);
    });
});
