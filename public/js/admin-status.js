import { doc, getDocFromServer } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { API_BASE, apiFetch } from './api-config.js';
import { getAppCheckToken } from './firebase-config.js';
import { APP_VERSION, LAST_UPDATED } from './info.js';
import { escapeHtml } from './util.js';

const HISTORY_SIZE = 360;
const STRIP_SIZE = 60;
const STORAGE_KEY = 'aurora-admin-status-v1';
const CLOUD_KEY = 'aurora-admin-status-cloud-v1';
const CLOUD_CACHE_MS = 5 * 60 * 1000;
const SAVED_FIELDS = ['history', 'report', 'reportRoundTrip', 'reportError', 'clockSkew', 'fullAt', 'region', 'events', 'overall', 'client'];
const FULL_CHECK_EVERY_MS = 5 * 60 * 1000;
const PING_TIMEOUT_MS = 10000;
const SLOW_MS = 1200;
const ROUTE_SLOW_MS = 3000;
const ROUTES = [
  'delete-photo', 'feedback', 'list-admins', 'list-photos', 'pageview', 'photo-download',
  'photo-image', 'publish-news', 'sign-upload', 'submit-form', 'unsubscribe-news'
];
const SERVER_SERVICES = [
  ['firestore', 'Firestore database'],
  ['auth', 'Firebase Authentication'],
  ['storage', 'Firebase Storage'],
  ['storage-usage', 'Firebase Storage usage'],
  ['email', 'Gmail sending'],
  ['moderation', 'Feedback moderation (AI)']
];
const BROWSER_SERVICES = [
  ['hosting', 'Website hosting'],
  ['cdn', 'Firebase Storage delivery'],
  ['client-firestore', 'Firestore from this browser'],
  ['token', 'Sign-in token refresh'],
  ['appcheck', 'App Check token']
];
const STATE_LABELS = { ok: 'Online', warn: 'Degraded', down: 'Down', off: 'Not set', checking: 'Not checked' };

const $ = (id) => document.getElementById(id);


let context = null;
let active = false;
let bound = false;
let chart = null;
let pingTimer = null;
let fullTimer = null;
let pinging = false;
let checking = false;
let generation = 0;
let cloudChart = null;
let cloudDays = 1;
let logFilter = 'all';
let telemetryData = { events: [], vitals: [], liveLogs: [], vitalsUpdatedAt: null };
let logsLoading = false;
let state = loadState();

function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn('Could not save status history:', error?.message || error);
  }
}

function loadState() {
  const next = freshState();
  const saved = readStorage(STORAGE_KEY);
  if (!saved || !Array.isArray(saved.history)) return next;
  for (const field of SAVED_FIELDS) if (saved[field] !== undefined) next[field] = saved[field];
  next.services = new Map(saved.services || []);
  next.endpoints = new Map(saved.endpoints || []);
  return next;
}

function saveState() {
  const saved = Object.fromEntries(SAVED_FIELDS.map((field) => [field, state[field]]));
  saved.services = [...state.services];
  saved.endpoints = [...state.endpoints];
  writeStorage(STORAGE_KEY, saved);
}

function freshState() {
  return {
    history: [],
    services: new Map(),
    endpoints: new Map(),
    report: null,
    reportRoundTrip: null,
    reportError: '',
    clockSkew: null,
    fullAt: 0,
    region: null,
    events: [],
    overall: 'checking',
    client: {}
  };
}

async function timed(task, timeoutMs = PING_TIMEOUT_MS) {
  const startedAt = performance.now();
  let timer;
  try {
    const value = await Promise.race([
      task(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out')), timeoutMs); })
    ]);
    return { ok: true, ms: Math.round(performance.now() - startedAt), value };
  } catch (error) {
    return { ok: false, ms: Math.round(performance.now() - startedAt), error: error?.code || error?.message || 'Failed' };
  } finally {
    clearTimeout(timer);
  }
}

function latencyState(ms, limit = SLOW_MS) {
  return ms > limit ? 'warn' : 'ok';
}

async function pingApi() {
  return timed(async () => {
    const response = await fetch(`${API_BASE}/api/list-admins?view=ping&t=${Date.now()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(PING_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data.ok || typeof data.time !== 'number') throw new Error('Unexpected reply, deploy the latest API');
    return data;
  });
}

async function pingHosting() {
  return timed(async () => {
    const response = await fetch(`assets/aurora-logo.png?ping=${Date.now()}`, { method: 'HEAD', cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  });
}

async function pingCycle() {
  if (pinging) return;
  pinging = true;
  const run = generation;
  const sentAt = Date.now();
  const [api, hosting] = await Promise.all([pingApi(), pingHosting()]);
  pinging = false;
  if (run !== generation) return;
  state.history.push({ at: Date.now(), api: api.ok ? api.ms : null, hosting: hosting.ok ? hosting.ms : null, error: api.ok ? '' : api.error });
  if (state.history.length > HISTORY_SIZE) state.history.shift();
  if (api.ok) {
    state.region = api.value.region;
    state.clockSkew = Math.round(api.value.time - (sentAt + api.ms / 2));
  }
  state.services.set('hosting', hosting.ok
    ? { state: latencyState(hosting.ms), latencyMs: hosting.ms, detail: location.host }
    : { state: 'down', latencyMs: null, detail: hosting.error });
  render();
}

function schedulePing() {
  clearTimeout(pingTimer);
  if (!active || document.hidden || !$('st-auto').checked) return;
  pingTimer = setTimeout(async () => {
    await pingCycle();
    schedulePing();
  }, Number($('st-interval').value));
}

async function serverCheck(deep, run) {
  const result = await timed(async () => {
    const token = await context.auth.currentUser.getIdToken();
    const response = await apiFetch(`${API_BASE}/api/list-admins?view=status${deep ? '&deep=1' : ''}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (!Array.isArray(data.services)) throw new Error('Deploy the latest API to see server checks');
    return data;
  }, 30000);
  if (run !== generation) return;
  if (!result.ok) {
    state.reportError = result.error;
    return;
  }
  state.reportError = '';
  state.report = result.value;
  state.reportRoundTrip = result.ms;
  for (const service of result.value.services) state.services.set(service.id, { ...service, at: Date.now() });
}

async function browserChecks(run) {
  const record = (id, result, detail) => {
    if (run !== generation) return;
    state.services.set(id, result.ok
      ? { state: latencyState(result.ms), latencyMs: result.ms, detail }
      : { state: 'down', latencyMs: null, detail: result.error });
  };
  await Promise.all([
    timed(() => fetch(`https://storage.googleapis.com/generate_204?ping=${Date.now()}`, { mode: 'no-cors', cache: 'no-store' }))
      .then((result) => record('cdn', result, 'storage.googleapis.com reachable')),
    timed(() => getDocFromServer(doc(context.db, 'photoDownloadStats', 'summary')))
      .then((result) => record('client-firestore', result, 'Read one document')),
    timed(() => context.auth.currentUser.getIdToken(true))
      .then((result) => record('token', result, 'New ID token issued')),
    timed(async () => {
      if (!(await getAppCheckToken())) throw new Error('No token returned');
    }).then((result) => record('appcheck', result, 'Token available'))
  ]);
  const tokenResult = await timed(() => context.auth.currentUser.getIdTokenResult());
  const storage = await timed(async () => navigator.storage?.estimate?.());
  if (run !== generation) return;
  state.client.tokenExpires = tokenResult.ok ? Date.parse(tokenResult.value.expirationTime) : null;
  state.client.storage = storage.ok ? storage.value : null;
}

async function probeEndpoints(run) {
  await Promise.all(ROUTES.map(async (route) => {
    const result = await timed(async () => {
      const response = await preflight(`${API_BASE}/api/${route}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.status;
    });
    if (run !== generation) return;
    state.endpoints.set(route, result.ok
      ? { state: latencyState(result.ms, ROUTE_SLOW_MS), latencyMs: result.ms, detail: `HTTP ${result.value}` }
      : { state: 'down', latencyMs: null, detail: result.error });
  }));
}

function preflight(url) {
  return fetch(url, { method: 'OPTIONS', cache: 'no-store', signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
}

async function fullCheck({ deep = false, routes = false } = {}) {
  if (checking || !context?.auth.currentUser) return;
  checking = true;
  const run = generation;
  const button = $('st-run');
  button.disabled = true;
  button.textContent = 'Checking…';
  try {
    await Promise.all([
      pingCycle(),
      serverCheck(deep, run),
      browserChecks(run),
      routes ? probeEndpoints(run) : Promise.resolve()
    ]);
    if (run === generation) state.fullAt = Date.now();
  } finally {
    checking = false;
    button.disabled = false;
    button.textContent = 'Run full check';
    if (run === generation) render();
  }
}

function formatBytes(value) {
  if (value === null || value === undefined) return 'Unknown';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

function formatDuration(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, `${s}s`].filter(Boolean).join(' ');
}

function formatTime(value) {
  if (!value) return 'Unknown';
  return new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', hour12: false }) + ' HKT';
}

function stats() {
  const values = state.history.map((h) => h.api).filter((v) => v !== null);
  const sorted = [...values].sort((a, b) => a - b);
  const jitter = values.length > 1
    ? values.slice(1).reduce((sum, v, i) => sum + Math.abs(v - values[i]), 0) / (values.length - 1)
    : null;
  return {
    current: state.history.at(-1)?.api ?? null,
    average: values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null,
    min: sorted[0] ?? null,
    max: sorted.at(-1) ?? null,
    median: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null,
    p95: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
    jitter: jitter === null ? null : Math.round(jitter),
    success: state.history.length ? Math.round((values.length / state.history.length) * 1000) / 10 : null,
    failed: state.history.length - values.length,
    total: state.history.length
  };
}

function overallState() {
  const last = state.history.at(-1);
  if (!last) return { key: 'checking', text: 'Checking the backend…' };
  if (last.api === null) return { key: 'down', text: 'The API is not responding' };
  const entries = [...state.services.entries(), ...state.endpoints.entries()];
  const down = entries.filter(([, s]) => s.state === 'down').length;
  if (down) return { key: 'down', text: `${down} check${down === 1 ? ' is' : 's are'} failing` };
  if (state.reportError) return { key: 'warn', text: 'Server checks are unavailable' };
  const slow = entries.filter(([, s]) => s.state === 'warn').length + (last.api > SLOW_MS ? 1 : 0);
  if (slow) return { key: 'warn', text: `Running, with ${slow} warning${slow === 1 ? '' : 's'}` };
  return { key: 'ok', text: 'All systems operational' };
}

const pill = (key) => `<span class="st-pill" data-state="${key}">${STATE_LABELS[key] || key}</span>`;
const ms = (value) => (value === null || value === undefined ? '—' : `${value} ms`);
const list = (rows) => rows.map(([term, value]) => `<div><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(value ?? 'Unknown')}</dd></div>`).join('');
const emptyList = (text) => `<div><dt>${escapeHtml(text)}</dt><dd></dd></div>`;

function renderHero(summary) {
  const overall = overallState();
  if (overall.key !== state.overall) {
    if (overall.key !== 'checking') {
      state.events.unshift({ at: Date.now(), key: overall.key, text: overall.text });
      state.events.length = Math.min(state.events.length, 50);
    }
    state.overall = overall.key;
  }
  $('st-hero').dataset.state = overall.key;
  if ($('st-overall').textContent !== overall.text) $('st-overall').textContent = overall.text;
  const last = state.history.at(-1);
  $('st-updated').textContent = last
    ? `Last ping ${formatTime(last.at)}${state.fullAt ? `, last full check ${formatTime(state.fullAt)}` : ''}${state.reportError ? `. ${state.reportError}` : ''}`
    : 'Waiting for the first reply';
  const peak = Math.max(summary.max || 0, 400);
  $('st-strip').innerHTML = state.history.slice(-STRIP_SIZE).map((h) => {
    const key = h.api === null ? 'down' : latencyState(h.api);
    const height = h.api === null ? 100 : Math.max(12, Math.round((h.api / peak) * 100));
    return `<span data-state="${key}" style="height:${height}%" title="${escapeHtml(`${formatTime(h.at)}: ${h.api === null ? h.error : `${h.api} ms`}`)}"></span>`;
  }).join('');
}

function renderKpis(summary) {
  const report = state.report;
  const cards = [
    ['API ping', ms(summary.current), state.region ? `Region ${state.region}` : 'Round trip to Vercel', ''],
    ['Average', ms(summary.average), `Median ${ms(summary.median)}`, 'k-cyan'],
    ['95th percentile', ms(summary.p95), `Min ${ms(summary.min)}, max ${ms(summary.max)}`, 'k-violet'],
    ['Jitter', ms(summary.jitter), 'Average change between pings', 'k-blue'],
    ['Success rate', summary.success === null ? '—' : `${summary.success}%`, `${summary.failed} failed of ${summary.total}`, 'k-amber'],
    ['Server processing', ms(report?.processingMs), `Full round trip ${ms(state.reportRoundTrip)}`, ''],
    ['Admin verification', ms(report?.authMs), 'ID token and revocation check', 'k-cyan'],
    ['Instance uptime', report ? formatDuration(report.runtime.uptimeSeconds) : '—', report ? (report.runtime.coldStart ? 'Cold start' : 'Warm instance') : 'Serverless instance', 'k-violet']
  ];
  $('st-kpis').innerHTML = cards.map(([title, value, sub, tone]) => `
    <div class="kpi-card ${tone}">
      <span class="kpi-title">${escapeHtml(title)}</span>
      <span class="kpi-value">${escapeHtml(value)}</span>
      <span class="kpi-subtitle">${escapeHtml(sub)}</span>
    </div>`).join('');
}

function renderTables() {
  const serviceRow = (from) => ([id, name]) => {
    const s = state.services.get(id) || { state: 'checking', latencyMs: null, detail: 'Press Run full check' };
    return `<tr><td>${escapeHtml(name)}<small>${from}</small></td><td>${pill(s.state)}</td><td>${ms(s.latencyMs)}</td><td>${escapeHtml(s.detail)}</td></tr>`;
  };
  $('st-services').innerHTML = SERVER_SERVICES.map(serviceRow('Server')).join('') + BROWSER_SERVICES.map(serviceRow('Browser')).join('');
  $('st-endpoints').innerHTML = ROUTES.map((route) => {
    const s = state.endpoints.get(route) || { state: 'checking', latencyMs: null, detail: 'Press Run full check' };
    return `<tr><td><code>/api/${route}</code></td><td>${pill(s.state)}</td><td>${ms(s.latencyMs)}</td><td>${escapeHtml(s.detail)}</td></tr>`;
  }).join('');
}

function renderDetails() {
  const r = state.report?.runtime;
  $('st-runtime').innerHTML = r ? list([
    ['Environment', r.environment],
    ['Region', r.region],
    ['Node.js', r.node],
    ['Platform', r.platform],
    ['Branch', r.branch],
    ['Commit', r.commit],
    ['Commit message', r.commitMessage],
    ['Deployment', r.deploymentId],
    ['Deployment URL', r.deploymentUrl],
    ['Instance started', formatTime(r.instanceStartedAt)],
    ['Status checks on this instance', r.requestsServed],
    ['CPU cores', r.cpuCount],
    ['Load average', r.loadAverage.map((v) => v.toFixed(2)).join(' / ')],
    ['Process memory', formatBytes(r.memoryRss)],
    ['Heap used', `${formatBytes(r.heapUsed)} of ${formatBytes(r.heapTotal)}`],
    ['External memory', formatBytes(r.externalMemory)],
    ['System memory free', `${formatBytes(r.systemMemoryFree)} of ${formatBytes(r.systemMemoryTotal)}`],
    ['Event loop delay', `${r.eventLoopDelayMs.toFixed(2)} ms`],
    ['App Check mode', r.appCheckMode],
    ['Firestore quota resets', formatTime(r.quotaResetAt)]
  ]) : emptyList(state.reportError || 'Not loaded yet');

  const s = state.report?.storage;
  $('st-storage').innerHTML = s ? list([
    ['Bucket', s.bucket],
    ['Location / class', s.location ? `${s.location} (${s.storageClass || 'STANDARD'})` : null],
    ['Browser upload CORS', s.corsConfigured ? 'Configured' : 'Not configured'],
    ['Total stored', `${formatBytes(s.totalBytes)} (${s.freeTierPercent ?? 0}% of 5 GB free tier)`],
    ['Original files', `${s.originalFiles ?? 0} (${formatBytes(s.originalBytes)})`],
    ['Cached previews', `${s.derivedFiles ?? 0} (${formatBytes(s.derivedBytes)})`],
    ['Breakdown', `${s.galleryFiles ?? 0} gallery · ${s.formFiles ?? 0} form · ${s.profileFiles ?? 0} profiles`],
    ['Figures updated', formatTime(s.checkedAt)]
  ]) : emptyList('Not loaded yet');

  const connection = navigator.connection;
  $('st-client').innerHTML = list([
    ['Network', navigator.onLine ? 'Online' : 'Offline'],
    ['Connection type', connection?.effectiveType || 'Not reported by this browser'],
    ['Estimated downlink', connection?.downlink ? `${connection.downlink} Mbps` : 'Not reported'],
    ['Estimated round trip', connection?.rtt !== undefined ? `${connection.rtt} ms` : 'Not reported'],
    ['Clock difference from server', state.clockSkew === null ? null : `${state.clockSkew} ms`],
    ['Sign-in token expires', formatTime(state.client.tokenExpires)],
    ['Browser storage used', state.client.storage ? `${formatBytes(state.client.storage.usage)} of ${formatBytes(state.client.storage.quota)}` : null],
    ['Time zone', Intl.DateTimeFormat().resolvedOptions().timeZone],
    ['Screen', `${window.innerWidth} × ${window.innerHeight} at ${window.devicePixelRatio}x`],
    ['CPU threads', navigator.hardwareConcurrency],
    ['Site version', `v${APP_VERSION}`],
    ['Site last updated', formatTime(LAST_UPDATED)],
    ['User agent', navigator.userAgent]
  ]);

  $('st-env').innerHTML = state.report ? state.report.environment.map((item) => `
    <div><dt><code>${escapeHtml(item.name)}</code></dt><dd>${item.state === 'ok' ? '<span class="st-pill" data-state="ok">Set</span>'
      : item.state === 'warn' ? '<span class="st-pill" data-state="warn">Too short</span>'
        : item.state === 'down' ? '<span class="st-pill" data-state="down">Missing</span>'
          : '<span class="st-pill" data-state="off">Optional, not set</span>'}</dd></div>`).join('') : emptyList('Not loaded yet');

  $('st-events').innerHTML = state.events.length
    ? state.events.slice(0, 10).map((e) => `<li>${pill(e.key)}<span>${escapeHtml(e.text)}</span><time>${escapeHtml(formatTime(e.at))}</time></li>`).join('')
    : '<li>No changes yet.</li>';
}

const line = (label, color, data) => ({ label, data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 1, tension: 0.25 });

function lineChart(id, labels, datasets) {
  return new window.Chart($(id), {
    type: 'line',
    data: { labels, datasets },
    options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false }, scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { beginAtZero: true } } }
  });
}

function bucketSamples(samples, days) {
  if (!samples.length) return [];
  const step = days === 7 ? 1800 : 300;
  const buckets = new Map();
  for (const sample of samples) {
    const key = Math.floor(sample[0] / step);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(sample);
  }
  const first = Math.floor(samples[0][0] / step);
  const last = Math.floor(samples.at(-1)[0] / step);
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const rows = buckets.get(first + i) || [];
    const averages = [1, 2, 3, 4].map((column) => {
      const values = rows.map((row) => row[column]).filter((v) => v >= 0);
      return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
    });
    return [(first + i) * step, ...averages];
  });
}

function renderCloud(data, message = '') {
  const samples = data?.samples || [];
  for (const button of document.querySelectorAll('#st-range [data-days]')) {
    button.classList.toggle('active', Number(button.dataset.days) === cloudDays);
  }
  if (message) {
    $('st-cloud-note').textContent = message;
  } else if (!samples.length) {
    $('st-cloud-note').textContent = 'No samples yet. Set CRON_SECRET in Vercel, then create a job at cron-job.org that calls /api/list-admins?view=record every 5 minutes.';
  } else {
    const good = samples.filter((s) => s.slice(1).every((v) => v >= 0)).length;
    const expected = Math.max(samples.length, Math.round((samples.at(-1)[0] - samples[0][0]) / 300) + 1);
    $('st-cloud-note').textContent = `${samples.length} samples, ${Math.round((good / samples.length) * 1000) / 10}% fully healthy, about ${expected - samples.length} missed. Last one ${formatTime(samples.at(-1)[0] * 1000)}.`;
  }
  if (!window.Chart) return;
  const rows = bucketSamples(samples, cloudDays);
  const labels = rows.map((row) => new Date(row[0] * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', hour12: false, ...(cloudDays === 7 ? { day: '2-digit', month: '2-digit' } : {}), hour: '2-digit', minute: '2-digit' }));
  const datasets = [['API', '#2fe6b8'], ['Website', '#9a97f5'], ['Sign-in', '#ffc857'], ['Storage', '#6ec3ff']]
    .map(([label, color], i) => line(label, color, rows.map((row) => row[i + 1])));
  cloudChart?.destroy();
  cloudChart = lineChart('st-cloud-chart', labels, datasets);
}

async function loadCloud() {
  if (!active || !context?.auth.currentUser) return;
  const days = cloudDays;
  const run = generation;
  const key = `${CLOUD_KEY}-${days}`;
  const cached = readStorage(key);
  if (cached) renderCloud(cached.data);
  if (cached && Date.now() - cached.at < CLOUD_CACHE_MS) return;
  const result = await timed(async () => {
    const token = await context.auth.currentUser.getIdToken();
    const response = await apiFetch(`${API_BASE}/api/list-admins?view=history&days=${days}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (!Array.isArray(data.samples)) throw new Error('Deploy the latest API to see saved history');
    return data;
  }, 20000);
  if (run !== generation || days !== cloudDays) return;
  if (!result.ok) {
    renderCloud(cached?.data, result.error);
    return;
  }
  writeStorage(key, { at: Date.now(), data: result.value });
  renderCloud(result.value);
}

function renderChart() {
  if (!window.Chart) return;
  const labels = state.history.map((h) => new Date(h.at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Hong_Kong', hour12: false }));
  const api = state.history.map((h) => h.api);
  const hosting = state.history.map((h) => h.hosting);
  if (!chart) {
    chart = lineChart('st-chart', labels, [line('API', '#2fe6b8', api), line('Website hosting', '#9a97f5', hosting)]);
    return;
  }
  chart.data.labels = labels;
  chart.data.datasets[0].data = api;
  chart.data.datasets[1].data = hosting;
  chart.update('none');
}

function render() {
  if (!active) return;
  const summary = stats();
  renderHero(summary);
  renderKpis(summary);
  renderTables();
  renderDetails();
  renderChart();
  saveState();
}

async function copyReport() {
  const button = $('st-copy');
  const report = {
    generatedAt: new Date().toISOString(),
    overall: $('st-overall').textContent,
    siteVersion: APP_VERSION,
    ping: stats(),
    services: Object.fromEntries(state.services),
    endpoints: Object.fromEntries(state.endpoints),
    server: state.report,
    browser: { userAgent: navigator.userAgent, online: navigator.onLine, clockSkewMs: state.clockSkew }
  };
  try {
    await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => { button.textContent = 'Copy report'; }, 1800);
}

async function loadTelemetryLogs() {
  if (logsLoading || !context?.auth?.currentUser) return;
  logsLoading = true;
  const note = $('st-logs-note');
  if (note) note.textContent = 'Loading errors and performance metrics…';
  try {
    const token = await context.auth.currentUser.getIdToken();
    const response = await apiFetch(`${API_BASE}/api/list-admins?view=logs`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    telemetryData = {
      events: Array.isArray(data.events) ? data.events : [],
      vitals: Array.isArray(data.vitals) ? data.vitals : [],
      liveLogs: Array.isArray(data.liveLogs) ? data.liveLogs : [],
      vitalsUpdatedAt: data.vitalsUpdatedAt || null
    };
    if (note) note.textContent = `${telemetryData.events.length} saved error event${telemetryData.events.length === 1 ? '' : 's'} · ${telemetryData.liveLogs.length} live instance log${telemetryData.liveLogs.length === 1 ? '' : 's'}.`;
    const vitalsNote = $('st-vitals-note');
    if (vitalsNote) {
      vitalsNote.textContent = telemetryData.vitalsUpdatedAt
        ? `Average browser load timings per page (updated ${new Date(telemetryData.vitalsUpdatedAt).toLocaleString()}).`
        : 'Average browser load timings per page (ms, CLS is unitless).';
    }
  } catch (err) {
    if (note) note.textContent = `Could not load logs: ${err?.message || 'failed'}`;
  } finally {
    logsLoading = false;
    renderTelemetry();
  }
}

function vitalPill(value, good, warn, unit = 'ms') {
  if (value === null || value === undefined) return '<span class="muted">—</span>';
  const state = value <= good ? 'ok' : value <= warn ? 'warn' : 'down';
  return `<span class="st-pill" data-state="${state}">${escapeHtml(String(value))}${unit}</span>`;
}

function renderTelemetry() {
  const vitalsBody = $('st-vitals-body');
  if (vitalsBody) {
    const rows = telemetryData.vitals;
    vitalsBody.innerHTML = rows.length
      ? rows.map((row) => `
          <tr>
            <td><code>${escapeHtml(row.path)}</code></td>
            <td>${escapeHtml(String(row.samples))}</td>
            <td>${vitalPill(row.lcp, 2500, 4000, ' ms')}</td>
            <td>${vitalPill(row.fcp, 1800, 3000, ' ms')}</td>
            <td>${vitalPill(row.cls, 0.1, 0.25, '')}</td>
            <td>${vitalPill(row.inp, 200, 500, ' ms')}</td>
            <td>${vitalPill(row.ttfb, 800, 1800, ' ms')}</td>
          </tr>`).join('')
      : '<tr><td colspan="7" style="color:var(--muted);">No Web Vitals recorded yet. Visit any public page and wait a moment for metrics to flush.</td></tr>';
  }

  const logsBody = $('st-logs-body');
  if (!logsBody) return;
  let rows;
  if (logFilter === 'live') rows = telemetryData.liveLogs;
  else if (logFilter === 'client') rows = telemetryData.events.filter((e) => e.event === 'client.error');
  else if (logFilter === 'server') rows = telemetryData.events.filter((e) => e.event !== 'client.error');
  else rows = telemetryData.events;

  logsBody.innerHTML = rows.length
    ? rows.slice(0, 80).map((item) => {
        const level = item.level === 'error' ? 'down' : item.level === 'warn' ? 'warn' : 'ok';
        const time = item.ts ? new Date(item.ts).toLocaleString() : '—';
        const detail = item.message
          || (item.status ? `${item.method || ''} HTTP ${item.status}${item.durationMs !== undefined ? ` (${item.durationMs} ms)` : ''}`.trim() : '')
          || (item.lcp !== undefined ? `LCP ${item.lcp} ms` : '')
          || '—';
        return `
          <tr>
            <td style="white-space:nowrap;color:var(--muted);">${escapeHtml(time)}</td>
            <td><span class="st-pill" data-state="${level}">${escapeHtml((item.level || 'info').toUpperCase())}</span></td>
            <td><code>${escapeHtml(item.event || 'log')}</code></td>
            <td>${escapeHtml(item.path || '—')}</td>
            <td>${escapeHtml(detail)}</td>
          </tr>`;
      }).join('')
    : '<tr><td colspan="5" style="color:var(--muted);">No matching log entries yet.</td></tr>';
}

function resume() {
  if (!active || document.hidden) return;
  const stale = Date.now() - state.fullAt > FULL_CHECK_EVERY_MS;
  if (!state.fullAt || (stale && $('st-auto').checked)) void fullCheck({ routes: !state.endpoints.size }).then(schedulePing);
  else if ($('st-auto').checked) void pingCycle().then(schedulePing);
  clearInterval(fullTimer);
  fullTimer = setInterval(() => {
    if ($('st-auto').checked && !document.hidden) {
      void fullCheck();
      void loadCloud();
      void loadTelemetryLogs();
    }
  }, FULL_CHECK_EVERY_MS);
  void loadCloud();
  void loadTelemetryLogs();
}

function pause() {
  clearTimeout(pingTimer);
  clearInterval(fullTimer);
}

function bind() {
  if (bound) return;
  bound = true;
  $('st-run').addEventListener('click', () => { void fullCheck({ deep: true, routes: true }); void loadTelemetryLogs(); });
  $('st-logs-refresh')?.addEventListener('click', () => void loadTelemetryLogs());
  $('st-log-filter')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-log-filter]');
    if (!button) return;
    logFilter = button.dataset.logFilter;
    document.querySelectorAll('#st-log-filter .dest-btn').forEach((btn) => btn.classList.toggle('active', btn === button));
    renderTelemetry();
  });
  $('st-range').addEventListener('click', (event) => {
    const button = event.target.closest('[data-days]');
    if (!button) return;
    cloudDays = Number(button.dataset.days);
    void loadCloud();
  });
  $('st-copy').addEventListener('click', () => void copyReport());
  $('st-auto').addEventListener('change', () => ($('st-auto').checked ? resume() : pause()));
  $('st-interval').addEventListener('change', schedulePing);
  document.addEventListener('visibilitychange', () => (document.hidden ? pause() : resume()));
  window.addEventListener('online', () => { if (active) void pingCycle(); });
  window.addEventListener('offline', () => { if (active) void pingCycle(); });
}

export function showAdminStatus(options) {
  context = options;
  bind();
  if (active) return;
  active = true;
  render();
  resume();
}

export function hideAdminStatus() {
  active = false;
  pause();
}

export function resetAdminStatus() {
  hideAdminStatus();
  generation += 1;
  state = loadState();
  chart?.destroy();
  cloudChart?.destroy();
  chart = null;
  cloudChart = null;
}

export function clearAdminStatusHistory() {
  try {
    for (const key of [STORAGE_KEY, `${CLOUD_KEY}-1`, `${CLOUD_KEY}-7`]) localStorage.removeItem(key);
  } catch (error) {
    console.warn('Could not clear status history:', error?.message || error);
  }
  state = freshState();
}