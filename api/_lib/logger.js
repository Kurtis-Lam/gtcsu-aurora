import crypto from 'node:crypto';

function sanitizeValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 500 ? value.slice(0, 500) + '…' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name || 'Error',
      message: String(value.message || '').slice(0, 300),
      ...(value.code !== undefined ? { code: String(value.code) } : {}),
      ...(Number.isInteger(value.status) ? { status: value.status } : {})
    };
  }
  if (depth >= 2) return '[Object]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (/token|secret|password|authorization|cookie|key/i.test(key)) continue;
      out[key] = sanitizeValue(entry, depth + 1);
    }
    return out;
  }
  return String(value);
}

const MAX_RECENT = 150;
const recentLogs = [];

function emit(level, event, fields = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event: String(event || 'log'),
    ...sanitizeValue(fields)
  };
  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_RECENT) recentLogs.length = MAX_RECENT;
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  return entry;
}

export function getRecentLogs() {
  return recentLogs.slice();
}

export function newRequestId() {
  return crypto.randomUUID().slice(0, 12);
}

export const logInfo = (event, fields) => emit('info', event, fields);
export const logWarn = (event, fields) => emit('warn', event, fields);
export const logError = (event, fields) => emit('error', event, fields);
