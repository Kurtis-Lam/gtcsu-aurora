// Server side of form uploads: limits and checks for student images and files,
// plus the signing and delivery handlers used by api/sign-upload.js and
// api/photo-image.js.
import { randomUUID } from 'node:crypto';
import { bearerToken } from './http.js';
import { verifySchoolUser, verifiedAdmin, hasPerm } from './auth.js';
import { getServices, withTimeout } from './firebase.js';
import { RATE_LIMITS, takeRateLimit } from './ratelimit.js';
import { cloudinaryClient, fetchCloudinaryImage } from './cloudinary-gallery.js';

// ------------------------------------------------------------- images ----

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

// -------------------------------------------------------------- files ----

export const MAX_FILES_PER_FIELD = 5;
export const FILE_TYPES = ['video', 'raw'];
export const MAX_FILE_BYTES = { video: 100 * 1024 * 1024, raw: 10 * 1024 * 1024 };
export const FILE_NAME_MAX = 200;
const DOWNLOAD_TTL_SECONDS = 300;
const MEDIA_EXT = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'aif', 'aiff', 'wma', 'mp4', 'm4v', 'mov', 'webm', 'avi', 'mkv', '3gp', 'wmv', 'flv', 'mpeg', 'mpg']);

const FILE_ID = /^aurora\/forms\/([a-z0-9]{12})\/([A-Za-z0-9_-]{1,128})\/file_[a-f0-9]{32}\/[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}._-]{0,159}$/u;

export function parseFormFileId(value) {
    if (typeof value !== 'string' || value.length > 500) return null;
    const match = FILE_ID.exec(value);
    return match ? { formId: match[1], uid: match[2] } : null;
}

export const fileExtension = (name) => (/\.([A-Za-z0-9]{1,10})$/.exec(String(name || ''))?.[1] || '').toLowerCase();
export function typeAllowed(field, name) {
    const types = Array.isArray(field?.allowedTypes) ? field.allowedTypes.map((type) => String(type).toLowerCase()) : [];
    return !types.length || types.includes(fileExtension(name));
}
export const fileKind = (name) => (MEDIA_EXT.has(fileExtension(name)) ? 'video' : 'raw');

const clean = (value) => String(value || '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '_').replace(/^[._]+|[._]+$/g, '');

export function storedFileName(fileName, kind, owner) {
    const extension = fileExtension(fileName);
    const stem = clean(extension ? String(fileName).slice(0, -(extension.length + 1)) : fileName).replace(/\./g, '_').slice(0, 80) || 'file';
    const prefix = clean(String(owner || '').split('@')[0]).slice(0, 40);
    const name = prefix ? `${prefix}_${stem}` : stem;
    return kind === 'raw' && extension ? `${name}.${extension}` : name;
}

export async function verifyFormFiles(publicIds) {
    const ids = [...new Set(publicIds)].slice(0, 300);
    const found = new Map();
    if (!ids.length) return { checked: true, found };
    try {
        for (const kind of FILE_TYPES) {
            for (let start = 0; start < ids.length; start += 100) {
                const result = await withTimeout(
                    cloudinaryClient.api.resources_by_ids(ids.slice(start, start + 100), { type: 'authenticated', resource_type: kind }),
                    12000,
                    'file check'
                );
                for (const resource of result?.resources || []) {
                    const size = Number(resource.bytes) || 0;
                    if (size <= MAX_FILE_BYTES[kind]) found.set(resource.public_id, { rt: kind, format: String(resource.format || ''), size });
                }
            }
        }
        return { checked: true, found };
    } catch (error) {
        console.error('form file verification unavailable:', error?.http_code || '', error?.message || error);
        return { checked: false, found };
    }
}

export function signedFileDownloadUrl(publicId, kind, format) {
    return cloudinaryClient.utils.private_download_url(publicId, kind === 'video' ? format : '', {
        resource_type: kind,
        type: 'authenticated',
        attachment: true,
        expires_at: Math.floor(Date.now() / 1000) + DOWNLOAD_TTL_SECONDS
    });
}

export function signedOriginalUrl(publicId, kind, format) {
    return cloudinaryClient.url(publicId, {
        type: 'authenticated',
        sign_url: true,
        secure: true,
        resource_type: kind,
        ...(kind === 'video' && format ? { format } : {})
    });
}

// ----------------------------------------------------------- handlers ----

const FORM_ID = /^[a-z0-9]{12}$/;
const FIELD_ID = /^[A-Za-z0-9_-]{1,32}$/;

// Called by api/sign-upload.js when the request carries a formId.
// Returns a signed Cloudinary upload payload for one student image or file.
export async function signFormUpload(req, res, payload) {
    try {
        const user = await verifySchoolUser(bearerToken(req));
        if (!user || !UID_PATTERN.test(String(user.uid))) {
            return res.status(403).json({ error: 'Please log in with your school email.', code: 'NOT_SCHOOL_EMAIL' });
        }

        const { db } = getServices();
        const quota = await takeRateLimit(db, RATE_LIMITS.signFormUpload, String(user.uid));
        if (!quota.allowed) {
            res.setHeader('Retry-After', String(quota.retryAfterSeconds));
            return res.status(429).json({ error: 'Too many uploads. Please wait a moment and try again.', code: 'RATE_LIMITED' });
        }

        const { formId, fieldId } = payload;
        if (typeof formId !== 'string' || !FORM_ID.test(formId) || typeof fieldId !== 'string' || !FIELD_ID.test(fieldId)) {
            return res.status(400).json({ error: 'Invalid upload request.', code: 'INVALID_INPUT' });
        }

        const formRef = db.collection('forms').doc(formId);
        const [formSnap, responseSnap] = await withTimeout(
            db.getAll(formRef, formRef.collection('responses').doc(user.uid)),
            10000,
            'form lookup'
        );
        if (!formSnap.exists || formSnap.data().status !== 'published') {
            return res.status(404).json({ error: 'This form is not accepting uploads.', code: 'FORM_NOT_FOUND' });
        }
        const form = formSnap.data();
        const deadline = form.deadline?.toMillis?.();
        if (typeof deadline === 'number' && Date.now() >= deadline) {
            return res.status(409).json({ error: 'This form is no longer accepting responses.', code: 'FORM_CLOSED' });
        }
        if (responseSnap.exists) {
            return res.status(409).json({ error: 'You have already submitted this form.', code: 'ALREADY_SUBMITTED' });
        }
        const field = (Array.isArray(form.fields) ? form.fields : []).find((item) => item?.id === fieldId);
        if (!field || (field.type !== 'image' && field.type !== 'file')) {
            return res.status(400).json({ error: 'This question does not accept uploads.', code: 'INVALID_INPUT' });
        }
        if (field.type === 'file') return signFileField(res, field, payload, user);

        const folder = uploadFolder(formId, user.uid);
        const params = {
            timestamp: Math.round(Date.now() / 1000),
            folder,
            public_id: `img_${randomUUID().replace(/-/g, '')}`,
            overwrite: false,
            type: 'authenticated',
            allowed_formats: ALLOWED_FORMATS.join(',')
        };
        const signature = cloudinaryClient.utils.api_sign_request(params, process.env.CLOUDINARY_API_SECRET);

        return res.status(200).json({
            ...params,
            signature,
            publicId: `${folder}/${params.public_id}`,
            cloudName: process.env.CLOUDINARY_CLOUD_NAME,
            apiKey: process.env.CLOUDINARY_API_KEY
        });
    } catch (error) {
        console.error('sign-form-upload error:', error?.message || error);
        if (error?.code === 'FIRESTORE_TIMEOUT') {
            res.setHeader('Retry-After', '3');
            return res.status(503).json({ error: 'Uploads are busy. Please retry.', code: 'BUSY' });
        }
        return res.status(500).json({ error: 'Could not prepare the upload.', code: 'SERVER_ERROR' });
    }
}

function signFileField(res, field, payload, user) {
    const { formId, fileName, fileSize, asRaw } = payload;
    if (typeof fileName !== 'string' || !fileName.trim() || fileName.length > 1000) {
        return res.status(400).json({ error: 'Invalid file name.', code: 'INVALID_INPUT' });
    }
    if (!typeAllowed(field, fileName)) {
        return res.status(400).json({ error: 'This file type is not allowed.', code: 'FILE_TYPE' });
    }
    const resourceType = asRaw === true ? 'raw' : fileKind(fileName);
    if (!Number.isInteger(fileSize) || fileSize < 1 || fileSize > MAX_FILE_BYTES[resourceType]) {
        return res.status(400).json({ error: 'This file is too large.', code: 'INVALID_INPUT' });
    }
    const folder = uploadFolder(formId, user.uid);
    const params = {
        timestamp: Math.round(Date.now() / 1000),
        folder,
        public_id: `file_${randomUUID().replace(/-/g, '')}/${storedFileName(fileName, resourceType, user.email)}`,
        overwrite: false,
        type: 'authenticated'
    };
    const signature = cloudinaryClient.utils.api_sign_request(params, process.env.CLOUDINARY_API_SECRET);
    return res.status(200).json({
        ...params,
        signature,
        resourceType,
        publicId: `${folder}/${params.public_id}`,
        cloudName: process.env.CLOUDINARY_CLOUD_NAME,
        apiKey: process.env.CLOUDINARY_API_KEY
    });
}

// Called by api/photo-image.js when the request carries a publicId or fileId.
// Admins who may view responses can open any form image; students only their own.
export async function serveFormImage(req, res) {
    try {
        const token = bearerToken(req);
        const admin = await verifiedAdmin(token);
        const reviewer = admin && hasPerm(admin, 'forms.responses') ? admin : null;
        const viewer = reviewer || await verifySchoolUser(token);
        if (!viewer) return res.status(403).json({ error: 'A verified school account is required.' });

        const { db } = getServices();
        const quota = await takeRateLimit(db, RATE_LIMITS.formImage, String(viewer.uid));
        if (!quota.allowed) {
            res.setHeader('Retry-After', String(quota.retryAfterSeconds));
            return res.status(429).json({ error: 'Too many image requests. Try again shortly.' });
        }

        const url = new URL(req.url, 'https://aurora.invalid');
        const fileId = url.searchParams.get('fileId');
        if (fileId !== null) {
            const file = parseFormFileId(fileId);
            const kind = url.searchParams.get('rt');
            const format = url.searchParams.get('format') || '';
            if (!file || !FILE_TYPES.includes(kind) || !/^[A-Za-z0-9]{0,10}$/.test(format)) return res.status(400).json({ error: 'Invalid file.' });
            if (!reviewer && file.uid !== viewer.uid) return res.status(403).json({ error: 'You can only download your own files.' });
            return res.status(200).json({
                url: signedFileDownloadUrl(fileId, kind, format),
                source: signedOriginalUrl(fileId, kind, format)
            });
        }
        const publicId = url.searchParams.get('publicId');
        const variant = url.searchParams.get('variant') || 'thumb';
        if (!['thumb', 'view'].includes(variant)) return res.status(400).json({ error: 'Invalid image variant.' });

        const parsed = parseFormImageId(publicId);
        if (!parsed) return res.status(400).json({ error: 'Invalid image.' });
        if (!reviewer && parsed.uid !== viewer.uid) {
            return res.status(403).json({ error: 'You can only view your own images.' });
        }

        if (url.searchParams.get('original') === '1') {
            return res.status(200).json({ source: signedOriginalUrl(publicId, 'image') });
        }

        const delivered = await fetchCloudinaryImage(signedFormImageUrl(publicId, variant));
        res.setHeader('Content-Type', delivered.contentType);
        res.setHeader('Content-Length', String(delivered.buffer.length));
        res.setHeader('Content-Disposition', 'inline; filename="aurora-form-image"');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cache-Control', variant === 'thumb' ? 'private, max-age=3600' : 'private, no-store, max-age=0');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        return res.status(200).send(delivered.buffer);
    } catch (error) {
        console.error('form-image error:', error?.message || error);
        if (/returned 404/.test(String(error?.message))) return res.status(404).json({ error: 'Image not found.' });
        return res.status(502).json({ error: 'Could not retrieve image.' });
    }
}