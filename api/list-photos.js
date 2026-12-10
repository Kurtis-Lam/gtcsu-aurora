import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, bearerToken } from './_lib/http.js';
import { authenticateGalleryUser } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { loadGalleryIndex, getSignedThumbUrl } from './_lib/cloudinary-gallery.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';

function isQuotaError(error) {
  return error?.code === 8
    || error?.code === 'resource-exhausted'
    || /RESOURCE_EXHAUSTED/.test(String(error?.message || ''));
}

const QUOTA_TIMEZONE = 'America/Los_Angeles';
const BUSY_RETRY_MS = 10 * 60 * 1000;

function zonedParts(timestamp) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: QUOTA_TIMEZONE, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23'
  }).formatToParts(new Date(timestamp));
  const value = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
  return value;
}

function zoneOffsetMs(timestamp) {
  const p = zonedParts(timestamp);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(timestamp / 1000) * 1000;
}

function nextQuotaResetMs(now = Date.now()) {
  const p = zonedParts(now);
  const localMidnight = Date.UTC(p.year, p.month - 1, p.day + 1, 0, 0, 0);
  const guess = localMidnight - zoneOffsetMs(now);
  return localMidnight - zoneOffsetMs(guess) + 2 * 60 * 1000;
}

function sendUnavailable(res, code, message, retryAt) {
  const retryAfterSeconds = Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
  res.setHeader('Retry-After', String(retryAfterSeconds));
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  return res.status(503).json({ error: message, code, retryAt, retryAfterSeconds });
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
    const images = index.images.map(({ publicId, ...image }) => ({ ...image, thumbUrl: getSignedThumbUrl(publicId) }));

    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).json({ images });
  } catch (err) {
    console.error('list-photos error:', err?.code || '', err?.stack || err);
    if (isQuotaError(err)) {
      return sendUnavailable(res, 'QUOTA_EXCEEDED', 'The gallery database has reached its daily limit. Please come back later.', nextQuotaResetMs());
    }
    if (err.code === 'FIRESTORE_TIMEOUT') {
      return sendUnavailable(res, 'BACKEND_UNAVAILABLE', 'The gallery backend is having a problem. Please come back later.', Date.now() + BUSY_RETRY_MS);
    }
    return res.status(500).json({ error: 'Could not retrieve gallery photos.' });
  }
}