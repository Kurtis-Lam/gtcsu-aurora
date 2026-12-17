import { withTimeout } from './firebase.js';
import { cloudinaryClient, fetchCloudinaryImage } from './cloudinary-gallery.js';

export const MAX_IMAGES_PER_FIELD = 5;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const ALLOWED_FORMATS = ['jpg', 'jpeg', 'png', 'webp'];

// aurora/forms/<formId>/<uid>/img_<32 hex>. The folder carries the owner, so a
// student can only ever reference images they uploaded to this very form.
const IMAGE_ID = /^aurora\/forms\/([a-z0-9]{12})\/([A-Za-z0-9_-]{1,128})\/img_[a-f0-9]{32}$/;
export const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const uploadFolder = (formId, uid) => `aurora/forms/${formId}/${uid}`;

export function parseFormImageId(value) {
    if (typeof value !== 'string' || value.length > 300) return null;
    const match = IMAGE_ID.exec(value);
    return match ? { formId: match[1], uid: match[2] } : null;
}

// Confirms that each image really exists in Cloudinary and is within limits.
// `checked: false` means Cloudinary could not be asked (for example its Admin
// API quota is used up); callers then fall back to the ownership check alone
// instead of refusing every submission.
export async function verifyFormUploads(publicIds) {
    const ids = [...new Set(publicIds)].slice(0, 100);
    if (!ids.length) return { checked: true, ok: new Set() };
    try {
        const result = await withTimeout(
            cloudinaryClient.api.resources_by_ids(ids, { type: 'authenticated', resource_type: 'image' }),
            12000,
            'image check'
        );
        const ok = new Set();
        for (const resource of result?.resources || []) {
            if (ALLOWED_FORMATS.includes(String(resource.format).toLowerCase()) && Number(resource.bytes) <= MAX_UPLOAD_BYTES) {
                ok.add(resource.public_id);
            }
        }
        return { checked: true, ok };
    } catch (error) {
        console.error('form upload verification unavailable:', error?.http_code || '', error?.message || error);
        return { checked: false, ok: new Set() };
    }
}

function transformation(variant) {
    if (variant === 'thumb') {
        return [{ width: 480, crop: 'limit' }, { quality: 'auto:eco', format: 'jpg' }];
    }
    return [{ width: 1800, crop: 'limit' }, { quality: 'auto:good', format: 'jpg' }];
}

export function signedFormImageUrl(publicId, variant) {
    return cloudinaryClient.url(publicId, {
        type: 'authenticated',
        sign_url: true,
        secure: true,
        resource_type: 'image',
        transformation: transformation(variant)
    });
}

export { fetchCloudinaryImage };