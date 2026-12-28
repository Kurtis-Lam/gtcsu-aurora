// POST /api/sign-upload  (admins only)
// Returns signed Firebase Storage PUT URLs for a gallery photo (stored
// uncompressed at its original resolution) and an optional 480 px preview
// thumbnail. The bucket is locked down by default; browsers read photos only
// through server-authorised endpoints or short-lived signed URLs.
import { randomUUID } from 'node:crypto';
import { body, bearerToken } from '../http.js';
import { route } from '../route.js';
import { signFormUpload } from '../form-uploads.js';
import { verifiedAdmin, hasPerm } from '../auth.js';
import { getServices, withTimeout } from '../firebase.js';
import { RATE_LIMITS, takeRateLimit } from '../ratelimit.js';
import { createGalleryUploadPayload } from '../storage-gallery.js';
import { normaliseGalleryMime } from '../storage-helpers.js';

export default route({ methods: 'POST', appCheck: true }, async function handler(req, res) {
  const payload = body(req);
  if (payload.formId !== undefined) return signFormUpload(req, res, payload);

  try {
    const admin = await withTimeout(verifiedAdmin(bearerToken(req)), 15000, 'admin verification');
    if (!admin) return res.status(403).json({ error: 'Admins only.' });
    if (!hasPerm(admin, 'photos.upload')) return res.status(403).json({ error: 'You do not have permission to upload photos.' });
    const { db } = getServices();
    const quota = await takeRateLimit(db, RATE_LIMITS.signUpload, String(admin.uid));
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many upload signatures requested.' });
    }

    const contentType = payload.contentType || payload.fileName
      ? normaliseGalleryMime(payload.contentType, payload.fileName)
      : 'image/jpeg';
    if (!contentType) {
      return res.status(400).json({ error: 'Only JPG, PNG and WebP images are supported.' });
    }

    const publicId = `aurora/gallery/img_${randomUUID().replace(/-/g, '')}`;
    const signed = await createGalleryUploadPayload(publicId, contentType);

    return res.status(200).json({
      provider: 'firebase',
      ...signed
    });
  } catch (err) {
    console.error('sign-upload error:', err.message);
    if (err?.code === 'FIRESTORE_TIMEOUT') {
      res.setHeader('Retry-After', '3');
      return res.status(503).json({ error: 'Upload signing is busy. Please retry.' });
    }
    return res.status(500).json({ error: 'Could not sign upload.' });
  }
});
