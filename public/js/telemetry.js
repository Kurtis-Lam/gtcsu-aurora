import { API_BASE } from './api-config.js';
import { APP_VERSION } from './info.js';
import { hasAnalyticsConsent } from './consent.js';

const MAX_ERRORS_PER_PAGE = 5;
let started = false;

function sendPayload(payload) {
  const body = JSON.stringify({
    ...payload,
    path: window.location.pathname || '/',
    version: APP_VERSION
  });
  const url = `${API_BASE}/api/pageview`;
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon(url, new Blob([body], { type: 'text/plain;charset=UTF-8' }));
      return;
    }
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body,
      keepalive: true
    }).catch(() => {});
  } catch {}
}

export function initTelemetry() {
  if (started) return;
  started = true;

  // ---- Client error tracking (bounded + deduplicated) ----
  const seenErrors = new Set();
  const reportError = (kind, message, source = '', line = undefined, col = undefined) => {
    if (seenErrors.size >= MAX_ERRORS_PER_PAGE) return;
    const cleanMsg = String(message || '').trim().slice(0, 300);
    if (!cleanMsg || cleanMsg === 'Script error.') return;
    const key = `${kind}:${cleanMsg}:${source}:${line || 0}`;
    if (seenErrors.has(key)) return;
    seenErrors.add(key);
    sendPayload({
      action: 'client_error',
      kind,
      message: cleanMsg,
      source: String(source || '').slice(0, 160),
      ...(Number.isFinite(line) ? { line } : {}),
      ...(Number.isFinite(col) ? { col } : {})
    });
  };

  window.addEventListener('error', (event) => {
    reportError('error', event.message || event.error?.message, event.filename, event.lineno, event.colno);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
    reportError('unhandledrejection', msg);
  });

  // ---- Core Web Vitals performance monitoring ----
  const metrics = {};
  let clsValue = 0;
  let inpValue = 0;

  if ('PerformanceObserver' in window) {
    const observe = (type, cb) => {
      try {
        const observer = new PerformanceObserver((list) => cb(list.getEntries()));
        observer.observe({ type, buffered: true });
      } catch {}
    };

    observe('largest-contentful-paint', (entries) => {
      const last = entries[entries.length - 1];
      if (last) metrics.lcp = Math.round(last.startTime);
    });

    observe('paint', (entries) => {
      for (const entry of entries) {
        if (entry.name === 'first-contentful-paint') metrics.fcp = Math.round(entry.startTime);
      }
    });

    observe('layout-shift', (entries) => {
      for (const entry of entries) {
        if (!entry.hadRecentInput) clsValue += entry.value;
      }
      metrics.cls = Math.round(clsValue * 1000) / 1000;
    });

    observe('event', (entries) => {
      for (const entry of entries) {
        if (entry.interactionId && entry.duration > inpValue) {
          inpValue = entry.duration;
          metrics.inp = Math.round(inpValue);
        }
      }
    });
  }

  let vitalsSent = false;
  const flushVitals = () => {
    if (vitalsSent || !hasAnalyticsConsent()) return;
    vitalsSent = true;
    try {
      const nav = performance.getEntriesByType?.('navigation')?.[0];
      if (nav) {
        if (nav.responseStart > 0) metrics.ttfb = Math.round(nav.responseStart);
        if (nav.domContentLoadedEventEnd > 0) metrics.domLoaded = Math.round(nav.domContentLoadedEventEnd);
      }
    } catch {}
    if (Object.keys(metrics).length === 0) return;
    sendPayload({ action: 'telemetry', metrics });
  };

  window.addEventListener('pagehide', flushVitals, { once: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushVitals();
  });
}
