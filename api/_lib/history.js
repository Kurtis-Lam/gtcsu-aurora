import { getServices, withTimeout } from './firebase.js';
import { safeEqual } from './http.js';

const COLLECTION = 'statusHistory';
const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 7;
const CHECK_TIMEOUT_MS = 8000;
const CACHE_MS = 5 * 60 * 1000;
const API_PING_URL = 'https://gtcsu-aurora.vercel.app/api/list-admins?view=ping';
const SITE_URL = 'https://gtcsu-aurora.web.app/assets/aurora-logo.png';
const cache = new Map();

const dayId = (time) => new Date(time).toISOString().slice(0, 10);

export function isCronRequest(token) {
  const secret = process.env.CRON_SECRET || '';
  return Buffer.byteLength(secret, 'utf8') >= 32 && !!token && safeEqual(token, secret);
}

async function measure(name, task) {
  const startedAt = Date.now();
  try {
    await withTimeout(Promise.resolve().then(task), CHECK_TIMEOUT_MS, name);
    return Date.now() - startedAt;
  } catch (error) {
    console.warn(`history check ${name} failed:`, error?.code || error?.message || error);
    return -1;
  }
}

async function request(url, method) {
  const response = await fetch(url, { method, cache: 'no-store', signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  await response.arrayBuffer();
}

export async function recordSample() {
  const now = Date.now();
  const { db } = getServices();
  const [api, site, auth, cloudinary] = await Promise.all([
    measure('api', () => request(API_PING_URL, 'GET')),
    measure('site', () => request(SITE_URL, 'HEAD')),
    measure('auth', () => getServices().auth.listUsers(1)),
    measure('cloudinary', async () => {
      const module = await import('./cloudinary-gallery.js');
      await module.cloudinaryClient.api.ping();
    })
  ]);
  const { FieldValue } = await import('firebase-admin/firestore');
  const collection = db.collection(COLLECTION);
  await withTimeout(collection.doc(dayId(now)).set({
    samples: FieldValue.arrayUnion([Math.round(now / 1000), api, site, auth, cloudinary].join(','))
  }, { merge: true }), CHECK_TIMEOUT_MS, 'history write');

  const date = new Date(now);
  if (date.getUTCHours() === 0 && date.getUTCMinutes() < 15) {
    await Promise.all([1, 2].map((extra) => collection.doc(dayId(now - (RETENTION_DAYS + extra) * DAY_MS)).delete()))
      .catch((error) => console.warn('history cleanup failed:', error?.message || error));
  }
  return { api, site, auth, cloudinary };
}

export async function readHistory(days) {
  const span = days === 7 ? 7 : 1;
  const cached = cache.get(span);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const now = Date.now();
  const { db } = getServices();
  const refs = Array.from({ length: span + 1 }, (_, i) => db.collection(COLLECTION).doc(dayId(now - i * DAY_MS)));
  const snapshots = await withTimeout(db.getAll(...refs), CHECK_TIMEOUT_MS, 'history read');
  const since = (now - span * DAY_MS) / 1000;
  const samples = snapshots
    .flatMap((snapshot) => snapshot.data()?.samples || [])
    .map((entry) => String(entry).split(',').map(Number))
    .filter((sample) => sample.length === 5 && sample[0] >= since)
    .sort((a, b) => a[0] - b[0]);
  const value = { days: span, samples };
  cache.set(span, { value, expiresAt: now + CACHE_MS });
  return value;
}