/**
 * Shrink a receipt photo before upload. A phone camera's 4000px, 3–6 MB shot becomes a
 * ~1600px JPEG of a few hundred KB: plenty to read printed text, and quick on mobile data.
 */

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // the server's limit
const MAX_SIDE = 1600;
const QUALITY = 0.8;
const UPLOADABLE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const UPLOADABLE_NAMES = /\.(jpe?g|png|webp|heic|heif)$/i;

const UNUSABLE = "Couldn't open that photo. Try a JPEG or PNG, or take a new photo.";

/**
 * Decoded image + its upright size. Both paths apply the photo's EXIF orientation, so a
 * portrait shot isn't sent sideways: createImageBitmap when asked to ('from-image'), and
 * <img> by default in every current browser.
 */
const decode = async (file) => {
    if (typeof window.createImageBitmap === 'function') {
        try {
            const bitmap = await window.createImageBitmap(file, { imageOrientation: 'from-image' });
            return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
        } catch (_) {
            // Older Safari rejects the options argument; fall through to <img>.
        }
    }
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () =>
            resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) });
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error(UNUSABLE));
        };
        img.src = url;
    });
};

const toJpeg = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY));

/**
 * @param {File} file the picked or captured photo
 * @param {{ maxSide?: number }} [options] longest side after shrinking (avatars need far less than receipts)
 * @returns {Promise<Blob>} what to upload
 * @throws {Error} with a message fit to show when the photo can't be used
 */
export async function prepareReceiptImage(file, { maxSide = MAX_SIDE } = {}) {
    // When this browser can't decode the photo (HEIC outside Safari) or the canvas fails
    // (memory on old phones), the original still works if it's small enough: the server
    // reads HEIC itself.
    const original = () => {
        const known = UPLOADABLE_TYPES.includes(file.type) || UPLOADABLE_NAMES.test(file.name || '');
        if (known && file.size > 0 && file.size <= MAX_UPLOAD_BYTES) return file;
        throw new Error(file.size > MAX_UPLOAD_BYTES && known ? 'That photo is too large. Try a smaller one.' : UNUSABLE);
    };

    let decoded;
    try {
        decoded = await decode(file);
    } catch (_) {
        return original();
    }

    try {
        if (!decoded.width || !decoded.height) return original();
        const scale = Math.min(1, maxSide / Math.max(decoded.width, decoded.height));
        const width = Math.max(1, Math.round(decoded.width * scale));
        const height = Math.max(1, Math.round(decoded.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return original();
        // JPEG has no transparency: a transparent PNG screenshot would otherwise turn black.
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(decoded.source, 0, 0, width, height);
        // Always the canvas copy, even for small photos: it has the EXIF rotation baked in,
        // which the server's model may not apply to an original.
        const blob = await toJpeg(canvas);
        return blob || original();
    } catch (_) {
        return original();
    } finally {
        decoded.release();
    }
}
