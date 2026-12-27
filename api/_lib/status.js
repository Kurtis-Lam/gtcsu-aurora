import os from 'node:os';
import { getServices, withTimeout } from './firebase.js';
import { isQuotaError, nextQuotaResetMs } from './quota.js';
import { parseAiKeys, aiProviderLabel } from './ai-model.js';

const CHECK_TIMEOUT_MS = 8000;
const bootedAt = Date.now() - Math.round(process.uptime() * 1000);
let requestsServed = 0;

const ENV_VARS = [
  { name: 'FIREBASE_SERVICE_ACCOUNT', required: true },
  { name: 'CLOUDINARY_CLOUD_NAME', required: true },
  { name: 'CLOUDINARY_API_KEY', required: true },
  { name: 'CLOUDINARY_API_SECRET', required: true },
  { name: 'ANALYTICS_HMAC_SECRET', required: true, minBytes: 32 },
  { name: 'NEWS_UNSUBSCRIBE_SECRET', required: true, minBytes: 32 },
  { name: 'GMAIL_USER', required: true },
  { name: 'GMAIL_APP_PASSWORD', required: true },
  { name: 'IP_HASH_SECRET', required: false, minBytes: 32 },
  { name: 'WATERMARK_SECRET', required: false },
  { name: 'AI_KEY', required: false },
  { name: 'AI_MODEL', required: false },
  { name: 'ALLOWED_ORIGINS', required: false },
  { name: 'APP_CHECK_MODE', required: false },
  { name: 'CRON_SECRET', required: false, minBytes: 32 }
];

async function runCheck(id, name, task) {
  const startedAt = Date.now();
  try {
    const result = await withTimeout(Promise.resolve().then(task), CHECK_TIMEOUT_MS, name);
    return { id, name, state: 'ok', detail: '', ...result, latencyMs: Date.now() - startedAt };
  } catch (error) {
    const quota = isQuotaError(error);
    const message = error?.error?.message || error?.message || String(error);
    console.warn(`status check ${id} failed:`, error?.code || '', message);
    return {
      id,
      name,
      state: 'down',
      detail: quota ? 'Daily quota reached' : String(error?.code || message).slice(0, 160),
      latencyMs: Date.now() - startedAt
    };
  }
}

async function checkFirestore() {
  await getServices().db.collection('photoDownloadStats').doc('summary').get();
  return { detail: 'Read one document' };
}

async function checkAuth() {
  await getServices().auth.listUsers(1);
  return { detail: 'Listed one account' };
}

async function cloudinaryClient() {
  const module = await import('./cloudinary-gallery.js');
  return module.cloudinaryClient;
}

async function checkCloudinary() {
  const client = await cloudinaryClient();
  const result = await client.api.ping();
  return { detail: `Admin API replied ${result?.status || 'ok'}` };
}

async function checkCloudinaryUsage(report) {
  const client = await cloudinaryClient();
  const usage = await client.api.usage();
  report.cloudinary = {
    plan: usage.plan ?? null,
    lastUpdated: usage.last_updated ?? null,
    creditsUsed: usage.credits?.usage ?? null,
    creditsLimit: usage.credits?.limit ?? null,
    creditsPercent: usage.credits?.used_percent ?? null,
    storageBytes: usage.storage?.usage ?? null,
    bandwidthBytes: usage.bandwidth?.usage ?? null,
    transformations: usage.transformations?.usage ?? null,
    requests: usage.requests ?? null,
    resources: usage.resources ?? null,
    derivedResources: usage.derived_resources ?? null,
    apiLimit: usage.rate_limit_allowed ?? null,
    apiRemaining: usage.rate_limit_remaining ?? null
  };
  const percent = report.cloudinary.creditsPercent;
  return percent === null
    ? { detail: 'Usage loaded' }
    : { state: percent >= 90 ? 'warn' : 'ok', detail: `${percent}% of monthly credits used` };
}

async function checkEmail() {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return { state: 'off', detail: 'Gmail credentials are not set' };
  const module = await import('nodemailer');
  const nodemailer = module.default || module;
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
    connectionTimeout: 7000,
    greetingTimeout: 7000,
    socketTimeout: 7000
  });
  try {
    await transporter.verify();
  } finally {
    transporter.close();
  }
  return { detail: 'SMTP sign-in accepted' };
}

async function checkSingleAiKey(entry) {
  const signal = AbortSignal.timeout(7000);
  if (entry.provider === 'gemini') {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(entry.key)}`, { signal });
    if (!response.ok) return { ok: false, state: 'down', detail: `Gemini HTTP ${response.status}` };
    return { ok: true, state: 'ok', detail: 'Gemini accepted' };
  }
  if (entry.provider === 'openai') {
    const response = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${entry.key}` },
      signal
    });
    if (!response.ok) return { ok: false, state: 'down', detail: `OpenAI HTTP ${response.status}` };
    return { ok: true, state: 'ok', detail: 'OpenAI accepted' };
  }
  const response = await fetch('https://openrouter.ai/api/v1/key', {
    headers: { Authorization: `Bearer ${entry.key}` },
    signal
  });
  if (!response.ok) return { ok: false, state: 'down', detail: `OpenRouter HTTP ${response.status}` };
  const { data } = await response.json();
  const remaining = data?.limit_remaining;
  const depleted = remaining !== null && remaining !== undefined && remaining <= 0;
  return {
    ok: !depleted,
    state: depleted ? 'warn' : 'ok',
    detail: remaining === null || remaining === undefined ? 'OpenRouter accepted' : `OpenRouter (${remaining} credits left)`
  };
}

async function checkModeration() {
  const keys = parseAiKeys();
  if (!keys.length) return { state: 'off', detail: 'AI_KEY is not set' };
  const results = await Promise.all(keys.map(async (entry) => {
    try {
      return await checkSingleAiKey(entry);
    } catch (err) {
      return { ok: false, state: 'down', detail: `${aiProviderLabel(entry.provider)} ${err?.name || 'error'}` };
    }
  }));
  const okCount = results.filter((item) => item.ok).length;
  const state = okCount === 0 ? 'down' : okCount < results.length ? 'warn' : 'ok';
  return {
    state,
    detail: `${okCount}/${results.length} key(s) ready — ${results.map((item) => item.detail).join('; ')}`
  };
}

async function eventLoopDelay() {
  const startedAt = process.hrtime.bigint();
  await new Promise((resolve) => setImmediate(resolve));
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
}

function envReport() {
  return ENV_VARS.map(({ name, required, minBytes }) => {
    const value = process.env[name] || '';
    let state = value ? 'ok' : required ? 'down' : 'off';
    if (value && minBytes && Buffer.byteLength(value, 'utf8') < minBytes) state = 'warn';
    return { name, required, state };
  });
}

async function runtimeReport() {
  const memory = process.memoryUsage();
  return {
    node: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'unknown',
    region: process.env.VERCEL_REGION || null,
    deploymentId: process.env.VERCEL_DEPLOYMENT_ID || null,
    deploymentUrl: process.env.VERCEL_URL || null,
    branch: process.env.VERCEL_GIT_COMMIT_REF || null,
    commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || null,
    commitMessage: process.env.VERCEL_GIT_COMMIT_MESSAGE?.split('\n')[0] || null,
    instanceStartedAt: bootedAt,
    uptimeSeconds: Math.round(process.uptime()),
    requestsServed,
    coldStart: requestsServed === 1,
    cpuCount: os.cpus().length,
    loadAverage: os.loadavg(),
    memoryRss: memory.rss,
    heapUsed: memory.heapUsed,
    heapTotal: memory.heapTotal,
    externalMemory: memory.external,
    systemMemoryTotal: os.totalmem(),
    systemMemoryFree: os.freemem(),
    eventLoopDelayMs: await eventLoopDelay(),
    appCheckMode: String(process.env.APP_CHECK_MODE || 'monitor').trim().toLowerCase(),
    quotaResetAt: nextQuotaResetMs()
  };
}

export async function collectStatus({ deep = false, authMs = null } = {}) {
  requestsServed += 1;
  const startedAt = Date.now();
  const report = { cloudinary: null };
  const tasks = [
    runCheck('firestore', 'Firestore database', checkFirestore),
    runCheck('auth', 'Firebase Authentication', checkAuth),
    runCheck('cloudinary', 'Cloudinary API', checkCloudinary),
    runCheck('cloudinary-usage', 'Cloudinary usage', () => checkCloudinaryUsage(report))
  ];
  if (deep) {
    tasks.push(runCheck('email', 'Gmail sending', checkEmail));
    tasks.push(runCheck('moderation', 'Feedback moderation (AI)', checkModeration));
  }
  const services = await Promise.all(tasks);
  const runtime = await runtimeReport();
  return {
    ok: true,
    serverTime: Date.now(),
    authMs,
    processingMs: Date.now() - startedAt,
    services,
    runtime,
    cloudinary: report.cloudinary,
    environment: envReport()
  };
}