import { apiFetch } from './api-config.js';

const $ = (id) => document.getElementById(id);

let auth = null;
let wired = false;
let loading = false;
let lastData = null;

const make = (tag, className, textContent) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined) node.textContent = textContent;
  return node;
};

function usd(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

function when(ms) {
  if (!ms) return 'Never';
  return new Date(ms).toLocaleString('en-GB', {
    timeZone: 'Asia/Hong_Kong',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function showError(message = '') {
  const el = $('ai-provider-error');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('hidden', !message);
}

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}

function detailRow(label, value) {
  const row = make('div', 'ai-provider-row');
  row.append(
    make('span', 'ai-provider-row-label', label),
    make('span', 'ai-provider-row-value', value)
  );
  return row;
}

function renderKeyCard(item) {
  const card = make('article', 'chart-card ai-provider-card');

  const head = make('div', 'ai-provider-card-head');
  const titleWrap = make('div', 'ai-provider-card-title');
  titleWrap.append(
    make('h3', 'chart-title', `${item.providerLabel} · Key #${item.index}`),
    make('span', 'chart-sub', item.maskedKey || 'No key preview')
  );
  const badgeText = item.status === 'ok'
    ? (item.keyInfo?.isFreeTier ? 'Free tier' : 'Active')
    : (item.status === 'unsupported' ? 'No usage API' : 'Error');
  const badgeClass = item.status === 'ok'
    ? 'ai-provider-badge is-ok'
    : (item.status === 'unsupported' ? 'ai-provider-badge' : 'ai-provider-badge is-err');
  head.append(titleWrap, make('span', badgeClass, badgeText));
  card.append(head);

  if (item.status === 'error') {
    card.append(make('p', 'ai-error', item.error || 'Could not load provider data.'));
  }

  const rows = make('div', 'ai-provider-rows');
  rows.append(detailRow('Model', item.model || '—'));

  if (item.keyInfo) {
    const k = item.keyInfo;
    if (k.label) rows.append(detailRow('Key label', k.label));
    rows.append(detailRow('Key usage (total)', usd(k.usage)));
    if (k.usageDaily !== null) rows.append(detailRow('Usage today', usd(k.usageDaily)));
    if (k.usageWeekly !== null) rows.append(detailRow('Usage this week', usd(k.usageWeekly)));
    if (k.usageMonthly !== null) rows.append(detailRow('Usage this month', usd(k.usageMonthly)));
    if (k.byokUsage !== null && k.byokUsage > 0) rows.append(detailRow('BYOK usage', usd(k.byokUsage)));

    const limitText = k.limit !== null ? usd(k.limit) : 'Unlimited';
    rows.append(detailRow('Key limit', limitText));
    if (k.limitRemaining !== null) rows.append(detailRow('Key remaining', usd(k.limitRemaining)));
    if (k.limitReset) rows.append(detailRow('Limit reset', k.limitReset));
    if (k.isManagementKey) rows.append(detailRow('Key type', 'Management key'));
    if (k.rateLimit?.requests !== null && k.rateLimit?.requests !== undefined) {
      const interval = k.rateLimit.interval ? ` / ${k.rateLimit.interval}` : '';
      rows.append(detailRow('Rate limit', `${k.rateLimit.requests} req${interval}`));
    }
  }

  if (item.credits) {
    const c = item.credits;
    rows.append(detailRow('Account credits total', usd(c.totalCredits)));
    rows.append(detailRow('Account total usage', usd(c.totalUsage)));
    rows.append(detailRow('Account remaining', usd(c.remaining)));
    if (c.totalCredits !== null && c.totalCredits > 0 && c.totalUsage !== null) {
      const pct = Math.min(100, Math.max(0, (c.totalUsage / c.totalCredits) * 100));
      const meterWrap = make('div', 'ai-provider-meter-wrap');
      const meter = make('div', 'ai-provider-meter');
      const fill = make('div', 'ai-provider-meter-fill');
      fill.style.width = `${pct.toFixed(1)}%`;
      if (pct >= 90) fill.classList.add('is-high');
      else if (pct >= 70) fill.classList.add('is-mid');
      meter.append(fill);
      meterWrap.append(meter, make('span', 'ai-provider-meter-label', `${pct.toFixed(1)}% of account credits used`));
      card.append(meterWrap);
    }
  } else if (item.creditsError && item.status !== 'error') {
    card.append(make('p', 'ai-provider-note', item.creditsError));
  }

  card.append(rows);
  return card;
}

function render(data) {
  lastData = data;
  const keys = Array.isArray(data?.keys) ? data.keys : [];
  const primary = keys.find((k) => k.provider === 'openrouter' && k.status === 'ok') || keys[0] || null;

  const remaining = primary?.credits?.remaining ?? primary?.keyInfo?.limitRemaining ?? null;
  const remainingSub = primary?.credits?.remaining !== null && primary?.credits?.remaining !== undefined
    ? `of ${usd(primary.credits.totalCredits)} total credits`
    : (primary?.keyInfo?.limit !== null && primary?.keyInfo?.limit !== undefined
      ? `of ${usd(primary.keyInfo.limit)} key limit`
      : 'No credit limit reported');

  const totalUsage = primary?.credits?.totalUsage ?? primary?.keyInfo?.usage ?? null;
  const totalUsageSub = primary?.credits?.totalUsage !== null && primary?.credits?.totalUsage !== undefined
    ? 'Account lifetime spend'
    : 'Primary key spend';

  const monthlyUsage = primary?.keyInfo?.usageMonthly ?? null;
  const dailyPart = primary?.keyInfo?.usageDaily !== null && primary?.keyInfo?.usageDaily !== undefined
    ? `Today ${usd(primary.keyInfo.usageDaily)}`
    : '';
  const weeklyPart = primary?.keyInfo?.usageWeekly !== null && primary?.keyInfo?.usageWeekly !== undefined
    ? `Week ${usd(primary.keyInfo.usageWeekly)}`
    : '';
  const monthlySub = [dailyPart, weeklyPart].filter(Boolean).join(' · ') || 'Daily / weekly breakdown';

  setText('ai-provider-kpi-remaining', usd(remaining));
  setText('ai-provider-kpi-remaining-sub', remainingSub);
  setText('ai-provider-kpi-usage', usd(totalUsage));
  setText('ai-provider-kpi-usage-sub', totalUsageSub);
  setText('ai-provider-kpi-monthly', usd(monthlyUsage));
  setText('ai-provider-kpi-monthly-sub', monthlySub);
  setText('ai-provider-kpi-model', data?.activeModel || '—');
  setText(
    'ai-provider-kpi-model-sub',
    data?.configuredModel
      ? `Custom AI_MODEL · ${keys.length} key${keys.length === 1 ? '' : 's'}`
      : `Default model · ${keys.length} key${keys.length === 1 ? '' : 's'}`
  );
  setText('ai-provider-updated', `Updated ${when(data?.fetchedAt)} HKT`);

  const list = $('ai-provider-keys');
  if (!list) return;
  if (!keys.length) {
    list.replaceChildren(make('p', 'ai-empty', 'No AI_KEY is configured on the backend.'));
    return;
  }
  list.replaceChildren(...keys.map(renderKeyCard));
}

async function load() {
  if (loading || !auth?.currentUser) return;
  loading = true;
  showError();
  const refreshBtn = $('ai-provider-refresh');
  if (refreshBtn) refreshBtn.disabled = true;
  try {
    const token = await auth.currentUser.getIdToken();
    const response = await apiFetch('/api/ai-provider', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load AI provider usage.');
    render(data);
  } catch (err) {
    showError(err.message);
  } finally {
    loading = false;
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

function wire() {
  if (wired) return;
  wired = true;
  $('ai-provider-refresh')?.addEventListener('click', () => {
    void load();
  });
}

export function showAdminAiProvider(context) {
  auth = context.auth;
  wire();
  if (lastData) render(lastData);
  void load();
}

export function resetAdminAiProvider() {
  lastData = null;
  if (!wired) return;
  showError();
  setText('ai-provider-kpi-remaining', '—');
  setText('ai-provider-kpi-remaining-sub', 'OpenRouter balance');
  setText('ai-provider-kpi-usage', '—');
  setText('ai-provider-kpi-usage-sub', 'Total spend');
  setText('ai-provider-kpi-monthly', '—');
  setText('ai-provider-kpi-monthly-sub', 'Daily / weekly breakdown');
  setText('ai-provider-kpi-model', '—');
  setText('ai-provider-kpi-model-sub', 'Configured AI model');
  setText('ai-provider-updated', 'Not loaded yet');
  $('ai-provider-keys')?.replaceChildren();
}
