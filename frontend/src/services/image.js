/**
 * Client-side image preparation for profile photos.
 *
 * Photos travel to the server inline in the signup request, so they have to be
 * small before they leave: a modern phone camera produces 4-8MB, which no
 * request body here would accept. Downscaling to 512px also strips EXIF as a
 * side effect of redrawing through a canvas, which matters — camera files carry
 * GPS coordinates, and a patient's home location is not something to upload by
 * accident.
 */

export const MAX_DIMENSION = 512;
export const JPEG_QUALITY = 0.82;

/** What the file picker will accept, and what the server will sniff for. */
export const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** Reject obviously wrong files before spending time decoding them. */
export const MAX_SOURCE_BYTES = 15 * 1024 * 1024;

export class ImageError extends Error {
    constructor(message) {
        super(message)
        this.name = 'ImageError'
    }
}

function loadImage(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file)
        const img = new Image()

        img.onload = () => {
            URL.revokeObjectURL(url)
            resolve(img)
        }
        img.onerror = () => {
            URL.revokeObjectURL(url)
            reject(new ImageError('That image could not be opened. Please try another.'))
        }
        img.src = url
    })
}

/**
 * Downscale and re-encode a picked file into a JPEG data URL.
 *
 * Returns the data URL the API expects plus a preview URL, which are the same
 * string — kept as two names so a caller displaying a preview does not read as
 * though it is displaying the upload payload.
 */
export async function prepareAvatar(file) {
    if (!file) throw new ImageError('Please choose a photo.')

    if (!ACCEPTED_TYPES.includes(file.type)) {
        throw new ImageError('Please choose a JPEG, PNG or WebP image.')
    }

    if (file.size > MAX_SOURCE_BYTES) {
        throw new ImageError('That photo is very large. Please choose one under 15MB.')
    }

    const img = await loadImage(file)

    const scale = Math.min(1, MAX_DIMENSION / Math.max(img.width, img.height))
    const width = Math.max(1, Math.round(img.width * scale))
    const height = Math.max(1, Math.round(img.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height

    const ctx = canvas.getContext('2d')
    if (!ctx) throw new ImageError('This browser could not process the photo.')

    // Fill first: a PNG with transparency would otherwise composite onto black
    // once flattened into a JPEG.
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)

    const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY)

    if (!dataUrl.startsWith('data:image/jpeg;base64,')) {
        throw new ImageError('That photo could not be processed. Please try another.')
    }

    return { dataUrl, previewUrl: dataUrl, width, height }
}

/** Rough decoded size of a base64 data URL, for display and guard rails. */
export function dataUrlBytes(dataUrl) {
    const base64 = (dataUrl || '').split(',')[1] || ''
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
    return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
}
