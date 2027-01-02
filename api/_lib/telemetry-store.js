import { FieldValue } from 'firebase-admin/firestore';
import { getServices, withTimeout } from './firebase.js';
import { getRecentLogs } from './logger.js';

const COLLECTION = 'systemLogs';
const EVENTS_DOC = 'events';
const VITALS_DOC = 'vitals';
const MAX_EVENTS = 80;
const MAX_ROUTES = 30;
const READ_CACHE_MS = 30 * 1000;
const EVENT_TIMEOUT_MS = 5000;

let readCache = { at: 0, value: null };
let vitalsQueue = new Map();
let vitalsFlushAt = 0;

function clip(value, max = 240) {
  return String(value ?? '').trim().slice(0, max);
}

function safeRouteKey(path) {
  const clean = clip(path || '/', 60).toLowerCase().replace(/[^a-z0-9/_-]/g, '') || '/';
  return clean.replace(/\//g, '_') || '_';
}

function toDisplayRoute(key) {
  return String(key || '_').replace(/_/g, '/') || '/';
}

/**
 * Persist an error/warning event to a single rolling Firestore document so it
 * survives cold starts and is visible in the Admin Panel without high write cost.
 */
export function recordSystemEvent(entry) {
  if (!entry || typeof entry !== 'object') return Promise.resolve();
  const item = {
    ts: entry.ts || new Date().toISOString(),
    level: entry.level === 'error' ? 'error' : entry.level === 'warn' ? 'warn' : 'info',
    event: clip(entry.event || 'event', 48),
    path: clip(entry.path || '', 80),
    message: clip(entry.message || '', 260),
    ...(entry.kind ? { kind: clip(entry.kind, 32) } : {}),
    ...(entry.source ? { source: clip(entry.source, 120) } : {}),
    ...(Number.isInteger(entry.status) ? { status: entry.status } : {}),
    ...(Number.isFinite(entry.durationMs) ? { durationMs: Math.round(entry.durationMs) } : {}),
    ...(entry.requestId ? { requestId: clip(entry.requestId, 24) } : {}),
    ...(entry.version ? { version: clip(entry.version, 24) } : {})
  };

  readCache.at = 0;
  return (async () => {
    try {
      const { db } = getServices();
      const ref = db.collection(COLLECTION).doc(EVENTS_DOC);
      await withTimeout(db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const existing = Array.isArray(snap.data()?.items) ? snap.data().items : [];
        const next = [item, ...existing].slice(0, MAX_EVENTS);
        tx.set(ref, { items: next, updatedAt: Date.now() });
      }, { maxAttempts: 1 }), EVENT_TIMEOUT_MS, 'system event write');
    } catch {
      // Never let telemetry persistence break an API request.
    }
  })();
}

export function buildVitalsMergePayload(batch, now = Date.now()) {
  const routes = {};
  for (const [routeKey, stats] of batch) {
    const fields = {};
    for (const [field, amount] of Object.entries(stats)) {
      if (amount > 0) fields[field] = FieldValue.increment(amount);
    }
    if (Object.keys(fields).length > 0) routes[routeKey] = fields;
  }
  return { updatedAt: now, ...(Object.keys(routes).length > 0 ? { routes } : {}) };
}

/**
 * Buffer Core Web Vitals samples in memory and flush aggregated counters to
 * Firestore at most once every 15s per instance to keep writes minimal.
 */
export function recordVitalsSample(path, metrics = {}) {
  const key = safeRouteKey(path);
  let bucket = vitalsQueue.get(key);
  if (!bucket) {
    if (vitalsQueue.size >= MAX_ROUTES) return Promise.resolve();
    bucket = { count: 0, lcp: 0, lcpN: 0, fcp: 0, fcpN: 0, cls: 0, clsN: 0, inp: 0, inpN: 0, ttfb: 0, ttfbN: 0, dom: 0, domN: 0 };
    vitalsQueue.set(key, bucket);
  }
  bucket.count += 1;
  const add = (field, countField, val) => {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      bucket[field] += val;
      bucket[countField] += 1;
    }
  };
  add('lcp', 'lcpN', metrics.lcp);
  add('fcp', 'fcpN', metrics.fcp);
  add('cls', 'clsN', metrics.cls);
  add('inp', 'inpN', metrics.inp);
  add('ttfb', 'ttfbN', metrics.ttfb);
  add('dom', 'domN', metrics.domLoaded);

  const now = Date.now();
  if (now - vitalsFlushAt < 15 * 1000) return Promise.resolve();
  vitalsFlushAt = now;
  const batch = [...vitalsQueue.entries()];
  vitalsQueue = new Map();
  readCache.at = 0;

  return (async () => {
    try {
      const { db } = getServices();
      const update = buildVitalsMergePayload(batch, now);
      await withTimeout(
        db.collection(COLLECTION).doc(VITALS_DOC).set(update, { merge: true }),
        EVENT_TIMEOUT_MS,
        'vitals flush'
      );
    } catch {
      // Best-effort only.
    }
  })();
}

export async function readTelemetryLogs() {
  const liveLogs = getRecentLogs();
  const now = Date.now();
  if (readCache.value && now - readCache.at < READ_CACHE_MS) {
    return { ...readCache.value, liveLogs };
  }

  let events = [];
  let vitalsUpdatedAt = null;
  const routes = {};
  try {
    const { db } = getServices();
    const [eventsSnap, vitalsSnap] = await withTimeout(
      db.getAll(
        db.collection(COLLECTION).doc(EVENTS_DOC),
        db.collection(COLLECTION).doc(VITALS_DOC)
      ),
      EVENT_TIMEOUT_MS,
      'telemetry read'
    );
    events = Array.isArray(eventsSnap.data()?.items) ? eventsSnap.data().items : [];
    const vitalsData = vitalsSnap.data() || {};
    vitalsUpdatedAt = vitalsData.updatedAt || null;
    if (vitalsData.routes && typeof vitalsData.routes === 'object') {
      Object.assign(routes, vitalsData.routes);
    }
  } catch {
    // Fall back to live in-memory logs if Firestore is temporarily unavailable.
  }

  // Merge any unflushed local vitals samples so the view stays fresh.
  for (const [key, local] of vitalsQueue.entries()) {
    const current = routes[key] ? { ...routes[key] } : {};
    for (const [field, amount] of Object.entries(local)) {
      current[field] = (Number(current[field]) || 0) + amount;
    }
    routes[key] = current;
  }

  const avg = (sum, count, decimals = 0) => {
    const n = Number(count) || 0;
    if (!n) return null;
    const factor = 10 ** decimals;
    return Math.round(((Number(sum) || 0) / n) * factor) / factor;
  };

  const vitals = Object.entries(routes)
    .map(([key, stats]) => ({
      path: toDisplayRoute(key),
      samples: Number(stats.count) || 0,
      lcp: avg(stats.lcp, stats.lcpN),
      fcp: avg(stats.fcp, stats.fcpN),
      cls: avg(stats.cls, stats.clsN, 3),
      inp: avg(stats.inp, stats.inpN),
      ttfb: avg(stats.ttfb, stats.ttfbN),
      domLoaded: avg(stats.dom, stats.domN)
    }))
    .filter((row) => row.samples > 0)
    .sort((a, b) => b.samples - a.samples);

  const value = { events, vitals, vitalsUpdatedAt, serverTime: now };
  readCache = { at: now, value };
  return { ...value, liveLogs };
}
