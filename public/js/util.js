/** Shared browser utilities. Keep escaping here so browser features cannot drift. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

export const esc = escapeHtml;

export function sleep(milliseconds) {
  const delay = Number(milliseconds);
  return new Promise(resolve => setTimeout(resolve, Number.isFinite(delay) ? Math.max(0, delay) : 0));
}

export function clampInteger(value, minimum, maximum, fallback = minimum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.trunc(number)));
}

function timestampMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  return Number(value);
}

/**
 * Format a Date, millisecond timestamp, or Firestore Timestamp.
 * `dateOnly` uses toLocaleDateString; otherwise toLocaleString is used.
 */
export function formatDate(value, locale = 'en-HK', options = {}, dateOnly = false) {
  const milliseconds = timestampMillis(value);
  if (!Number.isFinite(milliseconds) || milliseconds === 0) return '—';
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return dateOnly
      ? date.toLocaleDateString(locale, options)
      : date.toLocaleString(locale, options);
  } catch {
    return '—';
  }
}

export function getHKTDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(date);
}

export function formatHKTTime(date) {
  if (!date || Number.isNaN(date.getTime())) return 'N/A';
  return date.toLocaleString('en-GB', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
  }) + ' (HKT)';
}

export function getRelativeTimeAgo(date) {
  if (!date || Number.isNaN(date.getTime())) return 'N/A';
  const diffSeconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSeconds < 0) return 'just now';
  if (diffSeconds < 60) return `${diffSeconds}s ago`;
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${Math.floor(diffHours / 24)}d ago`;
}

/** Marker for markup that has already been deliberately constructed as HTML. */
class SafeHtml {
  constructor(value) { this.value = String(value ?? ''); }
  toString() { return this.value; }
  [Symbol.toPrimitive]() { return this.value; }
}

/** Explicitly mark a known, trusted HTML fragment as safe for html`...`. */
export function rawHtml(value) {
  return new SafeHtml(value);
}

/**
 * Tagged template that HTML-escapes every interpolation by default.
 * Only values returned by html`...` or rawHtml(...) are inserted as markup.
 */
export function html(strings, ...values) {
  let output = strings[0] || '';
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    output += value instanceof SafeHtml ? value.value : escapeHtml(value);
    output += strings[index + 1] || '';
  }
  return new SafeHtml(output);
}

/** Shared toast renderer for admin panels that use #toast-wrap. */
export function toast(message, isError = false) {
  const wrap = document.getElementById('toast-wrap');
  if (!wrap) return;
  const node = document.createElement('div');
  node.className = `toast${isError ? ' error' : ''}`;
  node.textContent = String(message ?? '');
  wrap.appendChild(node);
  setTimeout(() => node.remove(), 3500);
}
