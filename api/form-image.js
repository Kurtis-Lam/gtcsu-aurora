import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, bearerToken } from './_lib/http.js';
import { authenticateGalleryUser } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';
import { fetchCloudinaryImage, parseFormImageId, signedFormImageUrl } from './_lib/form-images.js';

export const config = { maxDuration: 30 };

// GET /api/form-image?publicId=...&variant=thumb|view
// Admins can open any form image. A student can open only images they uploaded.
export default async function handler(req, res) {
  if (!guard(req, res, 'GET')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  try {
    const session = await authenticateGalleryUser(bearerToken(req));
    if (!session) return res.status(403).json({ error: 'A verified school account is required.' });

    const { db } = getServices();
    const quota = await takeRateLimit(db, RATE_LIMITS.formImage, String(session.decoded.uid));
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many image requests. Try again shortly.' });
    }

    const url = new URL(req.url, 'https://aurora.invalid');
    const publicId = url.searchParams.get('publicId');
    const variant = url.searchParams.get('variant') || 'thumb';
    if (!['thumb', 'view'].includes(variant)) return res.status(400).json({ error: 'Invalid image variant.' });

    const parsed = parseFormImageId(publicId);
    if (!parsed) return res.status(400).json({ error: 'Invalid image.' });
    if (!session.admin && parsed.uid !== session.decoded.uid) {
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