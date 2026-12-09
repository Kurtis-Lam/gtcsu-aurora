import { randomUUID } from 'node:crypto';
import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, body, bearerToken } from './_lib/http.js';
import { verifySchoolUser } from './_lib/auth.js';
import { getServices, withTimeout } from './_lib/firebase.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';
import { cloudinaryClient } from './_lib/photos.js';
import { ALLOWED_FORMATS, UID_PATTERN, uploadFolder } from './_lib/form-images.js';

export const config = { maxDuration: 30 };

const FORM_ID = /^[a-z0-9]{12}$/;
const FIELD_ID = /^[A-Za-z0-9_-]{1,32}$/;

// POST /api/sign-form-upload  { formId, fieldId }  (verified school accounts)
// Returns a signed Cloudinary upload payload for one image. The file goes to
// the student's own folder inside this form, stored as type=authenticated so it
// can only be viewed through /api/form-image.
export default async function handler(req, res) {
  if (!guard(req, res, 'POST')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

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

    const { formId, fieldId } = body(req);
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
    if (!field || field.type !== 'image') {
      return res.status(400).json({ error: 'This question does not accept images.', code: 'INVALID_INPUT' });
    }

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