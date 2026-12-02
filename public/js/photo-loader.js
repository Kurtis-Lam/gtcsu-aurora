import { API_BASE, apiFetch } from './api-config.js';

const MAX_CONCURRENT = 3;
const MAX_ATTEMPTS = 6;
const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

let active = 0;
let cooldownUntil = 0;
const waiting = [];
const inFlight = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function acquire(priority) {
  return new Promise((resolve) => {
    const grant = () => { active += 1; resolve(); };
    if (active < MAX_CONCURRENT) grant();
    else if (priority) waiting.unshift(grant);
    else waiting.push(grant);
  });
}

function release() {
  active = Math.max(0, active - 1);
  const next = waiting.shift();
  if (next) next();
}

function backoffMs(attempt, retryAfterHeader) {
  const retryAfter = Number(retryAfterHeader);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter, 15) * 1000;
  return Math.min(1000 * 2 ** attempt, 20000) + Math.random() * 600;
}

export function photoImageUrl(imageId, variant) {
  return `${API_BASE}/api/photo-image?imageId=${encodeURIComponent(imageId)}&variant=${encodeURIComponent(variant)}`;
}

export async function fetchPhotoBlob(imageId, variant, getToken, options = {}) {
  const { priority = false, isCancelled = () => false, userKey = '' } = options;
  const key = `${String(userKey)}:${String(imageId)}:${String(variant)}`;
  const existing = inFlight.get(key);
  if (existing) return existing;

  const request = (async () => {
    await acquire(priority);
    try {
      let lastError = new Error('Could not load photo.');
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        if (isCancelled()) throw new Error('Cancelled');
        const wait = cooldownUntil - Date.now();
        if (wait > 0) await sleep(wait);
        if (isCancelled()) throw new Error('Cancelled');

        let response = null;
        try {
          const token = await getToken();
          response = await apiFetch(photoImageUrl(imageId, variant), {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
            credentials: 'omit',
            referrerPolicy: 'no-referrer'
          });
        } catch (error) {
          lastError = error;
          // A throttled or crashed platform response carries no CORS headers, so
          // the browser reports it as a network failure. Back every request off.
          cooldownUntil = Math.max(cooldownUntil, Date.now() + backoffMs(attempt + 1, null));
        }

        if (response) {
          if (response.ok) return await response.blob();
          if (!RETRYABLE.has(response.status)) {
            const data = await response.json().catch(() => ({}));
            const error = new Error(data.error || `Could not load photo (${response.status})`);
            error.status = response.status;
            throw error;
          }
          lastError = new Error(`Could not load photo (${response.status})`);
          lastError.status = response.status;
          if (response.status === 429) {
            const pause = backoffMs(attempt, response.headers.get('Retry-After'));
            cooldownUntil = Math.max(cooldownUntil, Date.now() + pause);
          }
        }

        if (attempt < MAX_ATTEMPTS - 1) {
          const pause = backoffMs(attempt, null);
          cooldownUntil = Math.max(cooldownUntil, Date.now() + pause);
        }
      }
      throw lastError;
    } finally {
      release();
    }
  })();

  inFlight.set(key, request);
  try {
    return await request;
  } finally {
    if (inFlight.get(key) === request) inFlight.delete(key);
  }
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}