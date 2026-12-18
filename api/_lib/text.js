/** Shared server-side text helpers. */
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
