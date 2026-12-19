// POST /api/sign-upload  (admins only)
// Returns a signed Cloudinary upload payload. Uploads are stored with
// type=authenticated, so they can only be displayed through signed URLs that
// Browsers receive images only through the authenticated server-side photo proxy.
import { randomUUID } from 'node:crypto';
import { v2 as cloudinary } from 'cloudinary';
import { body, bearerToken } from '../http.js';
import { route } from '../route.js';
import { signFormUpload } from '../form-uploads.js';
import { verifiedAdmin, hasPerm } from '../auth.js';
import { getServices, withTimeout } from '../firebase.js';
import { RATE_LIMITS, takeRateLimit } from '../ratelimit.js';

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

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

    const params = {
      timestamp: Math.round(Date.now() / 1000),
      folder: 'aurora/gallery',
      public_id: `img_${randomUUID().replace(/-/g, '')}`,
      overwrite: false,
      type: 'authenticated',
      allowed_formats: 'jpg,jpeg,png,webp'
    };
    const signature = cloudinary.utils.api_sign_request(params, process.env.CLOUDINARY_API_SECRET);

    return res.status(200).json({
      ...params,
      signature,
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
      apiKey: process.env.CLOUDINARY_API_KEY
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
