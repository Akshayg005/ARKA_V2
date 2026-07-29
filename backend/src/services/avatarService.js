/**
 * Profile photo storage.
 *
 * Photos arrive inline as data URLs rather than through the signed-URL flow in
 * upload.js, because signup has to store one before a session exists. The
 * bucket stays private; reads go out as short-lived signed URLs.
 */

const BUCKET = 'avatars';
const SIGNED_URL_TTL_SECONDS = 60 * 60;

const EXTENSIONS = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp'
};

/**
 * Leading bytes of each accepted format.
 *
 * The declared MIME type in a data URL is attacker-controlled text, so it is
 * checked against what the bytes actually are. Without this, anything at all
 * could be stored under an image content type and served back as one.
 */
function sniffMimeType(buffer) {
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return 'image/jpeg';
    }
    if (
        buffer.length >= 8 &&
        buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
        buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
    ) {
        return 'image/png';
    }
    if (
        buffer.length >= 12 &&
        buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP'
    ) {
        return 'image/webp';
    }
    return null;
}

class AvatarError extends Error {
    constructor(message, code = 'AVATAR_INVALID') {
        super(message);
        this.name = 'AvatarError';
        this.code = code;
    }
}

/**
 * Decode a `data:image/...;base64,...` string into a validated buffer.
 */
function decodeAvatar(dataUrl) {
    const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl || '');
    if (!match) {
        throw new AvatarError('That photo could not be read. Please choose another.');
    }

    const [, declaredType, base64] = match;

    let buffer;
    try {
        buffer = Buffer.from(base64, 'base64');
    } catch {
        throw new AvatarError('That photo could not be read. Please choose another.');
    }

    if (buffer.length === 0) {
        throw new AvatarError('That photo appears to be empty.');
    }

    const actualType = sniffMimeType(buffer);
    if (!actualType || actualType !== declaredType) {
        throw new AvatarError('That file is not a valid image.', 'AVATAR_NOT_AN_IMAGE');
    }

    return { buffer, contentType: actualType, extension: EXTENSIONS[actualType] };
}

/**
 * Store a profile photo and return its storage path.
 *
 * The path is stable per account and per format, and the upload upserts, so a
 * user replacing their photo overwrites rather than accumulating files. Any
 * copy left behind under a different extension is removed so exactly one photo
 * per account survives.
 */
async function storeAvatar(supabaseAdmin, userId, dataUrl) {
    const { buffer, contentType, extension } = decodeAvatar(dataUrl);
    const path = `${userId}/avatar.${extension}`;

    const { error } = await supabaseAdmin.storage
        .from(BUCKET)
        .upload(path, buffer, { contentType, upsert: true });

    if (error) {
        throw new AvatarError(`Photo upload failed: ${error.message}`, 'AVATAR_UPLOAD_FAILED');
    }

    const stale = Object.values(EXTENSIONS)
        .filter(ext => ext !== extension)
        .map(ext => `${userId}/avatar.${ext}`);

    if (stale.length) {
        // Best effort: a leftover file is untidy, not a failure worth
        // rejecting a photo the user has already successfully uploaded.
        await supabaseAdmin.storage.from(BUCKET).remove(stale).catch(() => {});
    }

    return path;
}

/** Short-lived read URL, or null when there is no photo or it has gone missing. */
async function getAvatarUrl(supabaseAdmin, path) {
    if (!path) return null;

    const { data, error } = await supabaseAdmin.storage
        .from(BUCKET)
        .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);

    return error ? null : (data?.signedUrl || null);
}

/** Remove every stored photo for an account. Used by account deletion. */
async function deleteAvatars(supabaseAdmin, userId) {
    const paths = Object.values(EXTENSIONS).map(ext => `${userId}/avatar.${ext}`);
    await supabaseAdmin.storage.from(BUCKET).remove(paths).catch(() => {});
}

module.exports = {
    AvatarError,
    decodeAvatar,
    storeAvatar,
    getAvatarUrl,
    deleteAvatars,
    AVATAR_BUCKET: BUCKET
};
