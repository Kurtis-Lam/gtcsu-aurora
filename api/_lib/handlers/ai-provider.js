import { route } from '../route.js';
import { verifiedAdmin, hasPanel } from '../auth.js';
import { parseAiKeys, aiProviderLabel, aiModelFor, DEFAULT_AI_MODEL } from '../ai-model.js';

const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';
const OPENROUTER_CREDITS_URL = 'https://openrouter.ai/api/v1/credits';
const TIMEOUT_MS = 10000;

function maskKey(key) {
  const value = String(key || '').trim();
  if (!value) return '';
  if (value.length <= 10) return '••••';
  const prefix = value.startsWith('sk-or-') ? 'sk-or-…' : value.startsWith('sk-') ? 'sk-…' : value.startsWith('AIza') ? 'AIza…' : '…';
  return `${prefix}${value.slice(-4)}`;
}

const finiteOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

async function fetchOpenRouterJson(url, key) {
  const response = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errMsg = data?.error?.message || `HTTP ${response.status}`;
    return { ok: false, status: response.status, error: String(errMsg).slice(0, 160) };
  }
  return { ok: true, status: response.status, data: data?.data ?? data };
}

async function inspectOpenRouterKey(entry) {
  const [keyRes, creditsRes] = await Promise.all([
    fetchOpenRouterJson(OPENROUTER_KEY_URL, entry.key).catch((err) => ({
      ok: false,
      status: 0,
      error: String(err?.message || 'Request failed').slice(0, 160)
    })),
    fetchOpenRouterJson(OPENROUTER_CREDITS_URL, entry.key).catch((err) => ({
      ok: false,
      status: 0,
      error: String(err?.message || 'Request failed').slice(0, 160)
    }))
  ]);

  let keyInfo = null;
  if (keyRes.ok && keyRes.data && typeof keyRes.data === 'object') {
    const d = keyRes.data;
    keyInfo = {
      label: typeof d.label === 'string' ? d.label.slice(0, 120) : '',
      usage: finiteOrNull(d.usage),
      usageDaily: finiteOrNull(d.usage_daily),
      usageWeekly: finiteOrNull(d.usage_weekly),
      usageMonthly: finiteOrNull(d.usage_monthly),
      byokUsage: finiteOrNull(d.byok_usage),
      limit: finiteOrNull(d.limit),
      limitRemaining: finiteOrNull(d.limit_remaining),
      limitReset: typeof d.limit_reset === 'string' ? d.limit_reset.slice(0, 40) : null,
      includeByokInLimit: Boolean(d.include_byok_in_limit),
      isFreeTier: Boolean(d.is_free_tier),
      isManagementKey: Boolean(d.is_management_key),
      rateLimit: d.rate_limit && typeof d.rate_limit === 'object' ? {
        requests: finiteOrNull(d.rate_limit.requests),
        interval: typeof d.rate_limit.interval === 'string' ? d.rate_limit.interval.slice(0, 40) : ''
      } : null
    };
  }

  let credits = null;
  if (creditsRes.ok && creditsRes.data && typeof creditsRes.data === 'object') {
    const totalCredits = finiteOrNull(creditsRes.data.total_credits);
    const totalUsage = finiteOrNull(creditsRes.data.total_usage);
    credits = {
      totalCredits,
      totalUsage,
      remaining: totalCredits !== null && totalUsage !== null ? Math.max(0, totalCredits - totalUsage) : null
    };
  }

  const ok = Boolean(keyInfo || credits);
  return {
    index: entry.index + 1,
    provider: entry.provider,
    providerLabel: aiProviderLabel(entry.provider),
    model: aiModelFor(entry.provider),
    maskedKey: maskKey(entry.key),
    status: ok ? 'ok' : 'error',
    error: ok ? '' : (keyRes.error || creditsRes.error || 'Could not reach OpenRouter.'),
    keyInfo,
    credits,
    creditsError: credits ? '' : (creditsRes.error || '')
  };
}

export default route({
  methods: ['GET'],
  appCheck: true,
  auth: {
    resolve: async ({ token }) => {
      const decoded = await verifiedAdmin(token);
      return decoded && hasPanel(decoded, 'ai') ? { decoded } : null;
    },
    error: 'You do not have access to AI provider info.'
  }
}, async function handler(req, res, { requireAuth }) {
  const identity = await requireAuth();
  if (!identity) return;

  const entries = parseAiKeys();
  const configuredModel = process.env.AI_MODEL?.trim() || '';

  const keys = await Promise.all(entries.map(async (entry) => {
    if (entry.provider === 'openrouter') {
      return inspectOpenRouterKey(entry);
    }
    return {
      index: entry.index + 1,
      provider: entry.provider,
      providerLabel: aiProviderLabel(entry.provider),
      model: aiModelFor(entry.provider),
      maskedKey: maskKey(entry.key),
      status: 'unsupported',
      error: '',
      keyInfo: null,
      credits: null,
      creditsError: 'Live usage lookup is only supported for OpenRouter keys.'
    };
  }));

  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    fetchedAt: Date.now(),
    defaultModel: DEFAULT_AI_MODEL,
    configuredModel,
    activeModel: configuredModel || DEFAULT_AI_MODEL,
    totalKeys: entries.length,
    keys
  });
});
