const QUOTA_TIMEZONE = 'America/Los_Angeles';

export function isQuotaError(error) {
  return error?.code === 8
    || error?.code === 'resource-exhausted'
    || /RESOURCE_EXHAUSTED/.test(String(error?.message || ''));
}

function zonedParts(timestamp) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: QUOTA_TIMEZONE, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23'
  }).formatToParts(new Date(timestamp));
  return Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
}

function zoneOffsetMs(timestamp) {
  const p = zonedParts(timestamp);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(timestamp / 1000) * 1000;
}

export function nextQuotaResetMs(now = Date.now()) {
  const p = zonedParts(now);
  const localMidnight = Date.UTC(p.year, p.month - 1, p.day + 1, 0, 0, 0);
  const guess = localMidnight - zoneOffsetMs(now);
  return localMidnight - zoneOffsetMs(guess) + 2 * 60 * 1000;
}

export function formatHongKongTime(timestamp) {
  return `${new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Hong_Kong'
  }).format(new Date(timestamp))} (HKT)`;
}

export function sendQuotaUnavailable(res, subject, retryAt = nextQuotaResetMs()) {
  const retryAfterSeconds = Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
  res.setHeader('Retry-After', String(retryAfterSeconds));
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  return res.status(503).json({
    error: `${subject} The database has reached its daily limit. Please come back after ${formatHongKongTime(retryAt)}.`,
    code: 'QUOTA_EXCEEDED',
    retryAt,
    retryAfterSeconds
  });
}