import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, bearerToken } from './_lib/http.js';
import { authenticateGalleryUser } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { loadGalleryIndex } from './_lib/photos.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';

function isQuotaError(error) {
  return error?.code === 8
    || error?.code === 'resource-exhausted'
    || /RESOURCE_EXHAUSTED/.test(String(error?.message || ''));
}

export default async function handler(req, res) {
  if (!guard(req, res, 'GET')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  try {
    const session = await authenticateGalleryUser(bearerToken(req));
    if (!session) return res.status(403).json({ error: 'A verified school account is required.' });

    const { db } = getServices();
    const quota = await takeRateLimit(db, RATE_LIMITS.photoList, String(session.decoded.uid));
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many gallery requests. Try again shortly.' });
    }

    const index = await loadGalleryIndex(db);
    const images = index.images.map(({ publicId, ...image }) => image);

    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).json({ images });
  } catch (err) {
    console.error('list-photos error:', err?.code || '', err?.stack || err);
    if (isQuotaError(err)) {
      res.setHeader('Retry-After', '3600');
      return res.status(503).json({ error: 'The gallery database is over its daily quota. Try again later.' });
    }
    if (err.code === 'FIRESTORE_TIMEOUT') return res.status(503).json({ error: 'The gallery database is temporarily unavailable.' });
    return res.status(500).json({ error: 'Could not retrieve gallery photos.' });
  }
}