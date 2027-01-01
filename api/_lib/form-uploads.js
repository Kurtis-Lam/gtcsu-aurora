// Server side of form uploads: limits and checks for student images and files,
// plus the signing and delivery handlers used by api/sign-upload.js and
// api/photo-image.js. All objects are stored privately in Firebase Storage.
import { randomUUID } from 'node:crypto';
import { bearerToken } from './http.js';
import { verifySchoolUser, verifiedAdmin, hasPerm } from './auth.js';
import { getServices, withTimeout } from './firebase.js';
import { RATE_LIMITS, takeRateLimit } from './ratelimit.js';
import {
  createSignedReadUrl,
  createSignedUploadUrl,
  getFormImageVariant
} from './storage-gallery.js';
import {
  MAX_IMAGES_PER_FIELD,
  MAX_UPLOAD_BYTES,
  ALLOWED_FORMATS,
  ALLOWED_FORM_IMAGE_MIMES,
  UID_PATTERN,
  uploadFolder,
  parseFormImageId,
  MAX_FILES_PER_FIELD,
  FILE_TYPES,
  MAX_FILE_BYTES,
  FILE_NAME_MAX,
  parseFormFileId,
  fileExtension,
  typeAllowed,
  fileKind,
  storedFileName,
  resolveFormFileMeta,
  normaliseGalleryMime,
  normaliseUploadMime
} from './storage-helpers.js';

export {
  MAX_IMAGES_PER_FIELD,
  MAX_UPLOAD_BYTES,
  ALLOWED_FORMATS,
  UID_PATTERN,
  uploadFolder,
  parseFormImageId,
  MAX_FILES_PER_FIELD,
  FILE_TYPES,
  MAX_FILE_BYTES,
  FILE_NAME_MAX,
  parseFormFileId,
  fileExtension,
  typeAllowed,
  fileKind,
  storedFileName
};

const DOWNLOAD_TTL_SECONDS = 300;

function isNotFound(error) {
  return error?.code === 404 || error?.code === 'STORAGE_NOT_FOUND' || /No such object/i.test(String(error?.message || ''));
}

async function mapConcurrent(items, concurrency, fn) {
  const results = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await fn(items[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

// Confirms that each image really exists in Firebase Storage and is within limits.
// `checked: false` means Storage could not be reached; callers then fall back to
// the ownership check alone instead of refusing every submission.
export async function verifyFormUploads(publicIds) {
  const ids = [...new Set(publicIds)].slice(0, 100);
  if (!ids.length) return { checked: true, ok: new Set() };
  try {
    const { bucket } = getServices();
    const ok = new Set();
    await withTimeout(
      mapConcurrent(ids, 10, async (id) => {
        try {
          const [meta] = await bucket.file(id).getMetadata();
          const mime = String(meta?.contentType || '').split(';', 1)[0].trim().toLowerCase();
          const size = Number(meta?.size) || 0;
          if (ALLOWED_FORM_IMAGE_MIMES.has(mime) && size > 0 && size <= MAX_UPLOAD_BYTES) {
            ok.add(id);
          }
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
      }),
      12000,
      'image check'
    );
    return { checked: true, ok };
  } catch (error) {
    console.error('form upload verification unavailable:', error?.code || '', error?.message || error);
    return { checked: false, ok: new Set() };
  }
}

export async function verifyFormFiles(publicIds) {
  const ids = [...new Set(publicIds)].slice(0, 300);
  const found = new Map();
  if (!ids.length) return { checked: true, found };
  try {
    const { bucket } = getServices();
    await withTimeout(
      mapConcurrent(ids, 10, async (id) => {
        try {
          const [meta] = await bucket.file(id).getMetadata();
          const size = Number(meta?.size) || 0;
          const custom = meta?.metadata || {};
          const originalName = String(custom.originalName || id.split('/').pop() || '');
          const { rt: kind, format } = resolveFormFileMeta({
            rt: custom.rt,
            originalName,
            contentType: meta?.contentType,
            format: custom.format
          });
          if (size > 0 && size <= MAX_FILE_BYTES[kind]) {
            found.set(id, { rt: kind, format, size });
          }
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
      }),
      12000,
      'file check'
    );
    return { checked: true, found };
  } catch (error) {
    console.error('form file verification unavailable:', error?.code || '', error?.message || error);
    return { checked: false, found };
  }
}

export async function signedFileDownloadUrl(publicId, kind, format, fileName = '') {
  const rawName = fileName || publicId.split('/').pop() || 'file';
  const hasExt = /\.[A-Za-z0-9]{1,10}$/.test(rawName);
  const downloadFilename = !hasExt && format ? `${rawName}.${format}` : rawName;
  return createSignedReadUrl(publicId, {
    expiresMs: DOWNLOAD_TTL_SECONDS * 1000,
    downloadFilename
  });
}

export async function signedOriginalUrl(publicId) {
  return createSignedReadUrl(publicId, {
    expiresMs: DOWNLOAD_TTL_SECONDS * 1000
  });
}

// ----------------------------------------------------------- handlers ----

const FORM_ID = /^[a-z0-9]{12}$/;
const FIELD_ID = /^[A-Za-z0-9_-]{1,32}$/;

// Called by api/sign-upload.js when the request carries a formId.
// Returns a signed Firebase Storage PUT URL for one student image or file.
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
    if (field.type === 'file') return await signFileField(res, field, payload, user);

    const contentType = payload.contentType || payload.fileName
      ? normaliseGalleryMime(payload.contentType, payload.fileName)
      : 'image/jpeg';
    if (!contentType) {
      return res.status(400).json({ error: 'Only JPG, PNG and WebP images are allowed.', code: 'INVALID_INPUT' });
    }

    const folder = uploadFolder(formId, user.uid);
    const publicId = `${folder}/img_${randomUUID().replace(/-/g, '')}`;
    const uploadUrl = await createSignedUploadUrl(publicId, { contentType, maxBytes: MAX_UPLOAD_BYTES });

    return res.status(200).json({
      provider: 'firebase',
      publicId,
      uploadUrl,
      contentType,
      maxBytes: MAX_UPLOAD_BYTES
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

async function signFileField(res, field, payload, user) {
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
  const publicId = `${folder}/file_${randomUUID().replace(/-/g, '')}/${storedFileName(fileName, resourceType, user.email)}`;
  const contentType = normaliseUploadMime(payload.contentType, fileName);
  const format = resourceType === 'video' ? fileExtension(fileName) : '';
  const uploadUrl = await createSignedUploadUrl(publicId, {
    contentType,
    maxBytes: MAX_FILE_BYTES[resourceType]
  });

  return res.status(200).json({
    provider: 'firebase',
    publicId,
    uploadUrl,
    contentType,
    maxBytes: MAX_FILE_BYTES[resourceType],
    resourceType,
    format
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
      const fileName = url.searchParams.get('name') || '';
      if (!file || !FILE_TYPES.includes(kind) || !/^[A-Za-z0-9]{0,10}$/.test(format)) return res.status(400).json({ error: 'Invalid file.' });
      if (!reviewer && file.uid !== viewer.uid) return res.status(403).json({ error: 'You can only download your own files.' });
      const [downloadUrl, sourceUrl] = await Promise.all([
        signedFileDownloadUrl(fileId, kind, format, fileName),
        signedOriginalUrl(fileId)
      ]);
      return res.status(200).json({ url: downloadUrl, source: sourceUrl });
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
      return res.status(200).json({ source: await signedOriginalUrl(publicId) });
    }

    const delivered = await getFormImageVariant(publicId, variant);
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
    if (isNotFound(error)) return res.status(404).json({ error: 'Image not found.' });
    return res.status(502).json({ error: 'Could not retrieve image.' });
  }
}
