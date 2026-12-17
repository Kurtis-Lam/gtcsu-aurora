import { randomUUID } from 'node:crypto';
import { bearerToken } from './http.js';
import { verifySchoolUser, verifiedAdmin, hasPerm } from './auth.js';
import { getServices, withTimeout } from './firebase.js';
import { RATE_LIMITS, takeRateLimit } from './ratelimit.js';
import { cloudinaryClient } from './cloudinary-gallery.js';
import {
  ALLOWED_FORMATS, UID_PATTERN, uploadFolder, fetchCloudinaryImage, parseFormImageId, signedFormImageUrl
} from './form-image-uploads.js';
import {
  FILE_TYPES, MAX_FILE_BYTES, fileKind, parseFormFileId, signedFileDownloadUrl, storedFileName, typeAllowed
} from './form-file-uploads.js';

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
      return res.status(200).json({ url: signedFileDownloadUrl(fileId, kind, format) });
    }
    const publicId = url.searchParams.get('publicId');
    const variant = url.searchParams.get('variant') || 'thumb';
    if (!['thumb', 'view'].includes(variant)) return res.status(400).json({ error: 'Invalid image variant.' });

    const parsed = parseFormImageId(publicId);
    if (!parsed) return res.status(400).json({ error: 'Invalid image.' });
    if (!reviewer && parsed.uid !== viewer.uid) {
      return res.status(403).json({ error: 'You can only view your own images.' });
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