import { AuroraAuth } from './load-components.js';
import { apiFetch } from './api-config.js';
import { renderMarkdown } from './ai-markdown.js';

const $ = (id) => document.getElementById(id);

const TERMS_VERSION = '2026-12-v1';
const DEFAULT_MAX_CHATS = 25;
const POLL_MS = 8000;
const OVERLAP_MS = 10000;
const CLOCK_SKEW_MS = 120000;
const CACHE_PREFIX = 'aurora_web_ai_beta_v1:';
const CACHE_CHATS = 8;
const CACHE_MESSAGES = 60;
const STOP_REFRESH_MS = [2000, 4500];
const AURORA_LOGO = 'assets/aurora-logo.png';

const I18N = {
  en: {
    newChat: 'New chat',
    pinned: 'Pinned',
    older: 'Older',
    noChats: 'No conversations yet.',
    placeholder: 'How can I help you today?',
    quickPrompts: 'Quick prompts',
    starting: 'Starting chat…',
    namingChat: 'Naming chat…',
    thinking: 'Thinking…',
    send: 'Send',
    stop: 'Stop',
    pin: 'Pin chat',
    unpin: 'Unpin chat',
    rename: 'Rename chat',
    seasonalGreeting: (name) => `Season’s greetings, ${name}`,
    morningGreeting: (name) => `Good morning, ${name}`,
    afternoonGreeting: (name) => `Good afternoon, ${name}`,
    eveningGreeting: (name) => `Good evening, ${name}`,
    extraGreetings: [
      (name) => `What can I help you with, ${name}?`,
      (name) => `How can I help today, ${name}?`,
      (name) => `Ready to help, ${name}`,
      (name) => `Ask me anything about Aurora, ${name}`,
      (name) => `Good to see you, ${name}`,
      (name) => `What’s on your mind, ${name}?`
    ],
    acceptedOn: (date) => `You accepted version ${TERMS_VERSION} on ${date}.`,
    acceptedCurrent: `You have accepted version ${TERMS_VERSION}.`,
    chatQuota: (count, limit) => `${count} / ${limit} chats`,
    limitWarning: (limit) => `You have reached the ${limit}-chat limit. Starting a new chat will automatically delete your oldest chat (unpinned first).`,
    prunedOne: (limit, title) => `Chat limit (${limit}) exceeded — your oldest chat “${title}” was automatically deleted.`,
    prunedMany: (limit, count) => `Chat limit (${limit}) exceeded — ${count} oldest chats were automatically deleted.`,
    suggestions: [
      'Who is on the Student Union?',
      'What welfare can I get this winter?',
      'How do I download photos from the gallery?',
      'How do I send feedback to the SU?'
    ]
  },
  zh: {
    newChat: '新對話',
    pinned: '已置頂',
    older: '較早',
    noChats: '暫時未有對話紀錄。',
    placeholder: '今天有什麼可以幫到你？',
    quickPrompts: '快速提問',
    starting: '正在建立對話…',
    namingChat: '正在命名對話…',
    thinking: '正在思考…',
    send: '發送',
    stop: '停止',
    pin: '置頂對話',
    unpin: '取消置頂',
    rename: '重新命名',
    seasonalGreeting: (name) => `節日快樂，${name}`,
    morningGreeting: (name) => `早安，${name}`,
    afternoonGreeting: (name) => `午安，${name}`,
    eveningGreeting: (name) => `晚上好，${name}`,
    extraGreetings: [
      (name) => `有什麼可以幫到你，${name}？`,
      (name) => `今天想問什麼，${name}？`,
      (name) => `隨時準備幫你，${name}`,
      (name) => `歡迎查詢任何關於 Aurora 的事，${name}`,
      (name) => `很高興見到你，${name}`,
      (name) => `今天有什麼想了解的，${name}？`
    ],
    acceptedOn: (date) => `你已於 ${date} 同意版本 ${TERMS_VERSION}。`,
    acceptedCurrent: `你已同意版本 ${TERMS_VERSION}。`,
    chatQuota: (count, limit) => `已使用 ${count} / ${limit} 個對話`,
    limitWarning: (limit) => `你已達到 ${limit} 個對話上限。建立新對話時，系統會自動刪除最舊的對話（未置頂的對話會優先被刪除）。`,
    prunedOne: (limit, title) => `已超出 ${limit} 個對話上限，系統已自動刪除最舊的對話「${title}」。`,
    prunedMany: (limit, count) => `已超出 ${limit} 個對話上限，系統已自動刪除最舊的 ${count} 個對話。`,
    suggestions: [
      '學生會有哪些成員？',
      '冬天有什麼校園福利？',
      '怎樣從相冊下載相片？',
      '怎樣向學生會提交意見？'
    ]
  }
};

const ICON_PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';
const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const ICON_CHEVRON = '<svg class="ai-group-chevron" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

let currentUser = null;
let termsAccepted = false;
let termsAcceptedAtMs = null;
let activeId = '';
let renderedChatId = '';
let renameTargetId = '';
let sending = null;
let timer = null;
let ticker = null;
let saveTimer = null;
let polls = 0;
let sidebarCollapsed = false;
let chosenGreetingKey = null;
let maxChats = DEFAULT_MAX_CHATS;
let prunedNotice = null;

const chats = new Map();
const store = new Map();
const partial = new Set();
const collapsedGroups = new Set();
const pinSeq = new Map();
const pendingPins = new Map();
let lastPinPopId = '';
let lastSentAnimId = '';
let lastThinkAnimId = '';

const lang = () => (localStorage.getItem('aurora_lang') === 'zh' ? 'zh' : 'en');
const t = () => I18N[lang()];
const make = (tag, className, textContent) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined) node.textContent = textContent;
  return node;
};
const when = (ms) => new Date(ms).toLocaleString(lang() === 'zh' ? 'zh-HK' : 'en-GB', {
  timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
});
const newestOf = (map, field) => Math.max(0, ...[...map.values()].map((item) => item[field] || 0));
const currentMessages = () => store.get(activeId) || new Map();
const isTempId = (id) => String(id || '').startsWith('temp-');

function duration(ms) {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${String(Math.floor(seconds % 60)).padStart(2, '0')}s`;
}

function sortChats(list) {
  return [...list].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    if (a.pinned && b.pinned) {
      const pDiff = (Number(b.pinnedAt) || Number(b.updatedAt) || 0) - (Number(a.pinnedAt) || Number(a.updatedAt) || 0);
      if (pDiff !== 0) return pDiff;
    }
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });
}

function storage() {
  try { return window.sessionStorage; } catch { return null; }
}

function saveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!currentUser || !termsAccepted) return;
    const sorted = sortChats(chats.values());
    const messages = {};
    sorted.slice(0, CACHE_CHATS).forEach((chat) => {
      const map = store.get(chat.id);
      if (map) messages[chat.id] = [...map.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-CACHE_MESSAGES);
    });
    try {
      storage()?.setItem(`${CACHE_PREFIX}${currentUser.uid}`, JSON.stringify({ chats: sorted, messages }));
    } catch {}
  }, 350);
}

function hydrateCache() {
  if (!currentUser || chats.size) return;
  try {
    const cached = JSON.parse(storage()?.getItem(`${CACHE_PREFIX}${currentUser.uid}`) || 'null');
    if (!cached || !Array.isArray(cached.chats)) return;
    cached.chats.forEach((chat) => chats.set(chat.id, chat));
    Object.entries(cached.messages || {}).forEach(([id, list]) => {
      store.set(id, new Map(list.map((item) => [item.id, item])));
      partial.add(id);
    });
  } catch {}
}

async function apiCall(query = '', payload, signal) {
  if (!currentUser) throw new Error('Please sign in with your school account.');
  const token = await currentUser.getIdToken();
  const response = await apiFetch(`/api/ai-beta${query}`, {
    method: payload ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(payload && { 'Content-Type': 'application/json' })
    },
    body: payload ? JSON.stringify(payload) : undefined,
    signal
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || 'The request failed.');
    err.code = data.code || '';
    err.status = response.status;
    throw err;
  }
  return data;
}

function setView(view) {
  $('ai-auth-gate').classList.toggle('hidden', view !== 'auth');
  $('ai-terms-gate').classList.toggle('hidden', view !== 'terms');
  $('ai-workspace').classList.toggle('hidden', view !== 'workspace');
}

function showError(message = '') {
  const el = $('ai-error');
  el.textContent = message;
  el.classList.toggle('hidden', !message);
}

function realChatCount() {
  let count = 0;
  for (const chat of chats.values()) {
    if (!chat.pending) count += 1;
  }
  return count;
}

function renderChatQuota() {
  const el = $('ai-chat-quota');
  if (!el) return;
  if (!currentUser || !termsAccepted || !maxChats) {
    el.classList.add('hidden');
    return;
  }
  const count = realChatCount();
  el.textContent = t().chatQuota(count, maxChats);
  el.classList.toggle('is-at-limit', count >= maxChats);
  el.classList.remove('hidden');
}

function renderNotice() {
  const el = $('ai-notice');
  if (!el) return;
  if (!currentUser || !termsAccepted || !maxChats) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  if (prunedNotice) {
    const title = prunedNotice.titles?.[0] || t().newChat;
    el.textContent = prunedNotice.count === 1
      ? t().prunedOne(maxChats, title)
      : t().prunedMany(maxChats, prunedNotice.count);
    el.classList.remove('hidden');
    return;
  }
  if (realChatCount() >= maxChats) {
    el.textContent = t().limitWarning(maxChats);
    el.classList.remove('hidden');
    return;
  }
  el.textContent = '';
  el.classList.add('hidden');
}

function applyStaticLanguage() {
  const current = lang();
  document.documentElement.lang = current === 'zh' ? 'zh-Hant' : 'en';
  document.querySelectorAll('.i18n').forEach((el) => {
    const text = el.getAttribute(`data-${current}`);
    if (!text) return;
    if (text.indexOf('<') === -1 && text.indexOf('&') === -1) {
      if (el.textContent !== text) el.textContent = text;
    } else {
      el.innerHTML = text;
    }
  });
}

function showTermsError(message = '') {
  const el = $('ai-terms-error');
  el.textContent = message;
  el.classList.toggle('hidden', !message);
}

function firstName(user) {
  const raw = String(user?.displayName || '').replace(/\(.*?\)/g, '').trim();
  if (raw) return raw.split(/\s+/)[0];
  const email = String(user?.email || '').split('@')[0].trim();
  if (email) return email;
  return lang() === 'zh' ? '同學' : 'there';
}

function greetingPool() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Hong_Kong', month: 'numeric', day: 'numeric', hour: 'numeric', hour12: false
  }).formatToParts(new Date());
  const month = Number(parts.find((p) => p.type === 'month')?.value || 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value || 1);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 12);

  const keys = [];
  if (month === 12 && day >= 20) keys.push('seasonal');
  if (hour < 12) keys.push('morning');
  else if (hour < 18) keys.push('afternoon');
  else keys.push('evening');

  I18N.en.extraGreetings.forEach((_, idx) => keys.push(`extra:${idx}`));
  return keys;
}

function greetingText() {
  const name = firstName(currentUser);
  const pool = greetingPool();
  if (!chosenGreetingKey || !pool.includes(chosenGreetingKey)) {
    chosenGreetingKey = pool[Math.floor(Math.random() * pool.length)];
  }
  const dict = t();
  if (chosenGreetingKey === 'seasonal') return dict.seasonalGreeting(name);
  if (chosenGreetingKey === 'morning') return dict.morningGreeting(name);
  if (chosenGreetingKey === 'afternoon') return dict.afternoonGreeting(name);
  if (chosenGreetingKey === 'evening') return dict.eveningGreeting(name);
  if (chosenGreetingKey.startsWith('extra:')) {
    const idx = Number(chosenGreetingKey.slice(6));
    const fn = dict.extraGreetings[idx];
    if (fn) return fn(name);
  }
  return dict.morningGreeting(name);
}

function hkDayParts(ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Hong_Kong', year: 'numeric', month: 'numeric', day: 'numeric'
  }).formatToParts(new Date(ms));
  const year = Number(parts.find((p) => p.type === 'year')?.value || 0);
  const month = Number(parts.find((p) => p.type === 'month')?.value || 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value || 1);
  return { year, month, day, key: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` };
}

function dateGroupInfo(ms) {
  const now = hkDayParts(Date.now());
  const item = hkDayParts(ms || Date.now());
  const nowUtc = Date.UTC(now.year, now.month - 1, now.day);
  const itemUtc = Date.UTC(item.year, item.month - 1, item.day);
  const diffDays = Math.round((nowUtc - itemUtc) / 86400000);
  if (diffDays <= 6) {
    const label = new Date(ms || Date.now()).toLocaleDateString(lang() === 'zh' ? 'zh-HK' : 'en-US', {
      timeZone: 'Asia/Hong_Kong', month: 'short', day: 'numeric'
    });
    return { key: item.key, label };
  }
  return { key: 'older', label: t().older };
}

function renderUserProfile() {
  const nameEl = $('ai-user-name');
  const avatarEl = $('ai-user-avatar');
  const emailEl = $('ai-user-menu-email');
  if (!nameEl || !avatarEl) return;
  if (!currentUser) {
    nameEl.textContent = 'Student';
    avatarEl.textContent = '?';
    if (emailEl) emailEl.textContent = '';
    return;
  }
  const name = firstName(currentUser);
  nameEl.textContent = name;
  if (emailEl) emailEl.textContent = currentUser.email || '';
  avatarEl.replaceChildren();
  const initial = [...String(name || '?')][0].toUpperCase();
  avatarEl.textContent = initial;
  const photo = String(currentUser.photoURL || '');
  if (photo.startsWith('https://')) {
    const img = make('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = photo;
    img.addEventListener('error', () => img.remove());
    avatarEl.append(img);
  }
}

function closeMenus() {
  $('ai-user-menu')?.classList.add('hidden');
  $('ai-user-btn')?.setAttribute('aria-expanded', 'false');
}

function setSidebarCollapsed(collapsed) {
  sidebarCollapsed = Boolean(collapsed);
  $('ai-workspace')?.classList.toggle('sidebar-collapsed', sidebarCollapsed);
}

function setDrawer(open) {
  $('ai-sidebar').classList.toggle('open', open);
  $('ai-drawer-overlay').classList.toggle('active', open);
}

function renderHeader() {
  const chat = chats.get(activeId);
  const titleEl = $('ai-active-title');
  titleEl.textContent = chat ? (chat.title || t().newChat) : '';
  titleEl.classList.toggle('is-naming', Boolean(chat?.renaming));
  const actions = $('ai-header-actions');
  actions.classList.toggle('hidden', !chat || Boolean(chat.pending));
  if (!chat || chat.pending) return;

  const pinBtn = $('ai-header-pin');
  pinBtn.innerHTML = ICON_PIN;
  pinBtn.classList.toggle('pinned', Boolean(chat.pinned));
  pinBtn.title = chat.pinned ? t().unpin : t().pin;
  pinBtn.setAttribute('aria-label', pinBtn.title);

  const renameBtn = $('ai-header-rename');
  renameBtn.innerHTML = ICON_EDIT;
  renameBtn.title = t().rename;
  renameBtn.setAttribute('aria-label', t().rename);
}

function chatRowNode(chat) {
  const isPopping = chat.id === lastPinPopId;
  const row = make('div', `ai-chat-row${chat.id === activeId ? ' active' : ''}${chat.renaming ? ' is-naming' : ''}${isPopping ? ' is-pin-pop' : ''}`);
  row.dataset.chatId = chat.id;
  const openBtn = make('button', 'ai-chat-open');
  openBtn.type = 'button';
  openBtn.title = chat.title || t().newChat;

  const dot = make('span', `ai-chat-bullet${chat.pinned ? ' pinned' : ''}`);
  dot.setAttribute('aria-hidden', 'true');
  openBtn.append(dot, make('span', 'ai-chat-title', chat.title || t().newChat));
  openBtn.addEventListener('click', () => {
    setDrawer(false);
    openChat(chat.id);
  });

  if (chat.pending) {
    row.append(openBtn);
    return row;
  }

  const actions = make('div', 'ai-chat-actions');

  const pinBtn = make('button', `ai-icon-btn${chat.pinned ? ' pinned' : ''}`);
  pinBtn.type = 'button';
  pinBtn.innerHTML = ICON_PIN;
  pinBtn.title = chat.pinned ? t().unpin : t().pin;
  pinBtn.setAttribute('aria-label', pinBtn.title);
  pinBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePin(chat.id);
  });

  const renameBtn = make('button', 'ai-icon-btn');
  renameBtn.type = 'button';
  renameBtn.innerHTML = ICON_EDIT;
  renameBtn.title = t().rename;
  renameBtn.setAttribute('aria-label', t().rename);
  renameBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openRenameModal(chat.id);
  });

  actions.append(pinBtn, renameBtn);
  row.append(openBtn, actions);
  return row;
}

function groupHeaderNode(key, label) {
  const isCollapsed = collapsedGroups.has(key);
  const head = make('div', 'ai-chat-group-head');
  const toggle = make('button', `ai-chat-group-label${isCollapsed ? ' collapsed' : ''}`);
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(!isCollapsed));
  toggle.append(make('span', '', label));
  toggle.insertAdjacentHTML('beforeend', ICON_CHEVRON);
  toggle.addEventListener('click', () => {
    if (collapsedGroups.has(key)) collapsedGroups.delete(key);
    else collapsedGroups.add(key);
    renderChats();
  });
  head.append(toggle);
  return head;
}

function renderChats(animateFlip = false) {
  const list = $('ai-chat-list');
  const prevTops = new Map();
  if (animateFlip && list) {
    list.querySelectorAll('.ai-chat-row[data-chat-id]').forEach((el) => {
      prevTops.set(el.dataset.chatId, el.getBoundingClientRect().top);
    });
  }

  const sorted = sortChats(chats.values());
  const pinned = sorted.filter((c) => c.pinned);
  const rest = sorted.filter((c) => !c.pinned);

  const groups = [];
  if (pinned.length) groups.push({ key: 'pinned', label: t().pinned, items: pinned });

  const byKey = new Map();
  rest.forEach((chat) => {
    const info = dateGroupInfo(chat.updatedAt || Date.now());
    if (!byKey.has(info.key)) byKey.set(info.key, { key: info.key, label: info.label, items: [] });
    byKey.get(info.key).items.push(chat);
  });
  byKey.forEach((group) => groups.push(group));

  const nodes = [];
  groups.forEach((group) => {
    nodes.push(groupHeaderNode(group.key, group.label));
    if (!collapsedGroups.has(group.key)) {
      group.items.forEach((chat) => nodes.push(chatRowNode(chat)));
    }
  });
  if (!nodes.length) nodes.push(make('p', 'ai-empty', t().noChats));
  list.replaceChildren(...nodes);

  if (animateFlip && prevTops.size) {
    const moved = [];
    list.querySelectorAll('.ai-chat-row[data-chat-id]').forEach((el) => {
      const id = el.dataset.chatId;
      const oldTop = prevTops.get(id);
      if (oldTop === undefined) {
        if (id === lastPinPopId) el.classList.add('is-pin-enter');
        return;
      }
      const delta = oldTop - el.getBoundingClientRect().top;
      if (Math.abs(delta) > 1) {
        el.style.transform = `translateY(${delta}px)`;
        el.style.transition = 'none';
        moved.push(el);
      }
    });
    if (moved.length) {
      // Force layout once so the browser animates from the inverted position.
      void list.offsetHeight;
      requestAnimationFrame(() => {
        moved.forEach((el) => {
          el.style.transition = 'transform 260ms cubic-bezier(0.16, 1, 0.3, 1)';
          el.style.transform = 'translateY(0)';
          el.addEventListener('transitionend', () => {
            el.style.removeProperty('transition');
            el.style.removeProperty('transform');
          }, { once: true });
        });
      });
    }
  }

  lastPinPopId = '';
  renderChatQuota();
  renderHeader();
}

function avatarNode(name, photo, large = false) {
  const node = make('span', `ai-avatar${large ? ' large' : ''}`, [...String(name || '?')][0].toUpperCase());
  node.setAttribute('aria-hidden', 'true');
  if (String(photo).startsWith('https://') || photo === AURORA_LOGO) {
    const img = make('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = photo;
    img.addEventListener('error', () => img.remove());
    node.append(img);
  }
  return node;
}

function welcomeNode() {
  const node = make('div', 'ai-welcome');
  node.dataset.msgKey = 'welcome';
  const heading = make('h3', 'ai-welcome-greeting');
  const logo = make('img', 'ai-welcome-logo');
  logo.src = AURORA_LOGO;
  logo.alt = '';
  logo.setAttribute('aria-hidden', 'true');
  heading.append(logo, make('span', '', greetingText()));
  node.append(heading);
  return node;
}

function messageNode(item) {
  const assistant = item.role !== 'user';
  const node = make('article', `ai-msg ${item.role}${assistant ? '' : ' mine'}`);
  if (item.id) node.dataset.msgId = item.id;
  node.dataset.msgText = String(item.text || '');
  const photo = assistant ? AURORA_LOGO : (currentUser?.photoURL || item.byPhoto || '');
  const bubble = make('div', 'ai-bubble');

  if (assistant) {
    const head = make('header');
    head.append(make('strong', '', 'Aurora AI (Beta)'), make('span', '', when(item.createdAt || Date.now())));
    bubble.append(head);
    bubble.append(renderMarkdown(item.text));
    const totalMs = (Number(item.ms) || 0) + (Number(item.startMs) || 0);
    if (totalMs > 0) bubble.append(make('footer', 'ai-stats', `${duration(totalMs)}`));
  } else {
    bubble.append(make('div', 'ai-text', String(item.text || '')));
    bubble.append(make('time', 'ai-time', when(item.createdAt || Date.now())));
  }

  node.append(avatarNode(assistant ? 'Aurora AI' : (currentUser?.displayName || 'You'), photo), bubble);
  return node;
}

function syncMessageNode(node, item) {
  const assistant = item.role !== 'user';
  const timeText = when(item.createdAt || Date.now());
  if (assistant) {
    const timeEl = node.querySelector('header span');
    if (timeEl && timeEl.textContent !== timeText) timeEl.textContent = timeText;
    const totalMs = (Number(item.ms) || 0) + (Number(item.startMs) || 0);
    let statsEl = node.querySelector('.ai-stats');
    if (totalMs > 0) {
      const nextStats = duration(totalMs);
      if (statsEl) {
        if (statsEl.textContent !== nextStats) statsEl.textContent = nextStats;
      } else {
        const bubble = node.querySelector('.ai-bubble');
        if (bubble) bubble.append(make('footer', 'ai-stats', nextStats));
      }
    } else if (statsEl) {
      statsEl.remove();
    }
  } else {
    const timeEl = node.querySelector('.ai-time');
    if (timeEl && timeEl.textContent !== timeText) timeEl.textContent = timeText;
  }
}

function thinkingNode() {
  const node = make('article', 'ai-msg assistant');
  const bubble = make('div', 'ai-bubble');
  const head = make('header');
  head.append(make('strong', '', 'Aurora AI (Beta)'));
  const line = make('div', 'ai-think');
  const spinner = make('span', 'ai-spinner');
  spinner.setAttribute('aria-hidden', 'true');
  const label = sending.phase === 'naming' ? t().namingChat : t().thinking;
  const elapsed = duration(Date.now() - sending.startAt);
  line.append(spinner, make('span', 'ai-think-label', label), make('span', 'ai-think-time', elapsed));
  bubble.append(head, line);
  node.append(avatarNode('Aurora AI', AURORA_LOGO), bubble);
  return node;
}

function startTicker() {
  clearInterval(ticker);
  ticker = setInterval(() => {
    const label = document.querySelector('#ai-log .ai-think-time');
    if (label && sending) {
      label.textContent = duration(Date.now() - sending.startAt);
    }
  }, 150);
}

function stopTicker() {
  clearInterval(ticker);
  ticker = null;
}

function updateComposer() {
  const input = $('ai-input');
  const button = $('ai-send');
  $('ai-char-count').textContent = `${input.value.length} / 1000`;
  button.disabled = sending ? false : !input.value.trim();
  button.classList.toggle('stop', Boolean(sending));
  button.title = sending ? t().stop : t().send;
  button.setAttribute('aria-label', button.title);
}

function growInput() {
  const input = $('ai-input');
  input.style.height = 'auto';
  if (input.scrollHeight > 0) input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  else input.style.removeProperty('height');
}

function renderMessages() {
  const log = $('ai-log');
  const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
  const sorted = [...currentMessages().values()].sort((a, b) => a.createdAt - b.createdAt);
  const showSending = Boolean(sending && sending.chatId === activeId);
  const isWelcome = !sorted.length && !activeId && !showSending;

  const isTempSwap = Boolean(
    sending &&
    sending.realChatId === activeId &&
    renderedChatId &&
    isTempId(renderedChatId)
  );
  if (renderedChatId !== activeId && !isTempSwap) {
    log.replaceChildren();
  }
  renderedChatId = activeId;

  $('ai-workspace')?.classList.toggle('is-welcome', isWelcome);

  if (isWelcome) {
    const existingWelcome = log.querySelector('[data-msg-key="welcome"]');
    if (existingWelcome && log.childElementCount === 1) {
      const greetingSpan = existingWelcome.querySelector('.ai-welcome-greeting span');
      if (greetingSpan) greetingSpan.textContent = greetingText();
    } else {
      log.replaceChildren(welcomeNode());
    }
    renderHeader();
    updateComposer();
    return;
  }

  const existingById = new Map();
  let pendingUserEl = null;
  let thinkingEl = null;
  [...log.children].forEach((el) => {
    if (el.dataset.msgId) existingById.set(el.dataset.msgId, el);
    else if (el.dataset.msgKey === 'pending-user') pendingUserEl = el;
    else if (el.dataset.msgKey === 'thinking') thinkingEl = el;
  });

  const desired = [];
  let adoptedPending = false;
  sorted.forEach((item) => {
    const existing = existingById.get(item.id);
    if (existing) {
      syncMessageNode(existing, item);
      desired.push(existing);
      return;
    }
    if (
      pendingUserEl &&
      !adoptedPending &&
      item.role === 'user' &&
      item.text === pendingUserEl.dataset.pendingText &&
      (item.createdAt || 0) >= Number(pendingUserEl.dataset.pendingAt || 0) - CLOCK_SKEW_MS
    ) {
      adoptedPending = true;
      pendingUserEl.dataset.msgId = item.id;
      delete pendingUserEl.dataset.msgKey;
      delete pendingUserEl.dataset.pendingText;
      delete pendingUserEl.dataset.pendingAt;
      syncMessageNode(pendingUserEl, item);
      desired.push(pendingUserEl);
      return;
    }
    desired.push(messageNode(item));
  });

  if (showSending) {
    const stored = sorted.some((item) => item.role === 'user' && item.text === sending.text && item.createdAt >= sending.at - CLOCK_SKEW_MS);
    if (!stored) {
      if (pendingUserEl && !adoptedPending && pendingUserEl.dataset.pendingText === sending.text) {
        desired.push(pendingUserEl);
      } else {
        const userMsg = messageNode({ role: 'user', text: sending.text, createdAt: sending.at });
        delete userMsg.dataset.msgId;
        userMsg.dataset.msgKey = 'pending-user';
        userMsg.dataset.pendingText = sending.text;
        userMsg.dataset.pendingAt = String(sending.at);
        if (lastSentAnimId === sending.requestId) {
          userMsg.classList.add('is-entering');
          lastSentAnimId = '';
        }
        desired.push(userMsg);
      }
    }

    if (thinkingEl) {
      const labelEl = thinkingEl.querySelector('.ai-think-label');
      const nextLabel = sending.phase === 'naming' ? t().namingChat : t().thinking;
      if (labelEl && labelEl.textContent !== nextLabel) labelEl.textContent = nextLabel;
      const timeEl = thinkingEl.querySelector('.ai-think-time');
      if (timeEl) timeEl.textContent = duration(Date.now() - sending.startAt);
      desired.push(thinkingEl);
    } else {
      const thinkMsg = thinkingNode();
      thinkMsg.dataset.msgKey = 'thinking';
      if (lastThinkAnimId === sending.requestId) {
        thinkMsg.classList.add('is-entering');
        lastThinkAnimId = '';
      }
      desired.push(thinkMsg);
    }
  }

  const keep = new Set(desired);
  [...log.children].forEach((el) => {
    if (!keep.has(el)) el.remove();
  });
  desired.forEach((node, idx) => {
    if (log.children[idx] !== node) {
      log.insertBefore(node, log.children[idx] || null);
    }
  });

  if (stick) log.scrollTop = log.scrollHeight;
  renderHeader();
  updateComposer();
}

function mergeMessages(id, list, full) {
  const map = store.get(id) || new Map();
  if (!store.has(id)) store.set(id, map);
  let changed = false;
  list.forEach((item) => {
    if (!map.has(item.id)) changed = true;
    map.set(item.id, item);
  });
  if (full) partial.delete(id);
  return changed;
}

async function loadChats() {
  const data = await apiCall('');
  if (data.terms && !data.terms.accepted) {
    termsAccepted = false;
    setView('terms');
    return;
  }
  if (typeof data.maxChats === 'number' && data.maxChats > 0) maxChats = data.maxChats;
  const pendingTemp = sending && isTempId(sending.chatId) ? chats.get(sending.chatId) : null;
  const namingRealId = sending && sending.phase === 'naming' && sending.realChatId ? sending.realChatId : '';
  const namingTitle = namingRealId ? chats.get(namingRealId)?.title : '';
  chats.clear();
  (data.chats || []).forEach((chat) => {
    const pending = pendingPins.get(chat.id);
    if (pending) {
      chat.pinned = pending.pinned;
      chat.pinnedAt = pending.pinnedAt;
    }
    chats.set(chat.id, chat);
  });
  if (pendingTemp) chats.set(pendingTemp.id, pendingTemp);
  if (namingRealId && chats.has(namingRealId)) {
    const current = chats.get(namingRealId);
    current.renaming = true;
    if (namingTitle) current.title = namingTitle;
  }
  if (activeId && !chats.has(activeId)) {
    activeId = '';
    renderMessages();
  }
  renderChats();
  renderNotice();
  saveCache();
}

async function loadMessages(full = false, id = activeId) {
  if (!id || isTempId(id)) return;
  const map = store.get(id);
  const since = full || !map ? 0 : Math.max(0, newestOf(map, 'createdAt') - OVERLAP_MS);
  const data = await apiCall(`?chat=${id}${since ? `&since=${since}` : ''}`);
  const changed = mergeMessages(id, data.messages || [], since === 0);
  saveCache();
  if (id === activeId && changed) renderMessages();
}

async function openChat(id) {
  activeId = id;
  if (id) prunedNotice = null;
  showError();
  renderChats();
  renderNotice();
  renderMessages();
  $('ai-log').scrollTop = $('ai-log').scrollHeight;
  if (!id || isTempId(id)) return;
  try {
    await loadMessages(partial.has(id) || !store.has(id), id);
    if (id === activeId) $('ai-log').scrollTop = $('ai-log').scrollHeight;
  } catch (err) {
    if (err.code === 'TERMS_REQUIRED') {
      termsAccepted = false;
      setView('terms');
      return;
    }
    showError(err.message);
  }
}

async function togglePin(id) {
  const chat = chats.get(id);
  if (!chat || chat.pending) return;

  const seq = (pinSeq.get(id) || 0) + 1;
  pinSeq.set(id, seq);

  const prevPinned = Boolean(chat.pinned);
  const prevPinnedAt = chat.pinnedAt || null;
  const nextPinned = !prevPinned;
  const nextPinnedAt = nextPinned ? Date.now() : null;

  pendingPins.set(id, { seq, pinned: nextPinned, pinnedAt: nextPinnedAt });
  chat.pinned = nextPinned;
  chat.pinnedAt = nextPinnedAt;
  lastPinPopId = id;

  const headerPin = $('ai-header-pin');
  if (id === activeId && headerPin) {
    headerPin.classList.remove('is-pin-pop');
    void headerPin.offsetWidth;
    headerPin.classList.add('is-pin-pop');
  }

  renderChats(true);
  saveCache();

  try {
    const res = await apiCall('', { action: 'pin', chatId: id, pinned: nextPinned });
    if (pinSeq.get(id) !== seq) return;
    pendingPins.delete(id);
    const current = chats.get(id);
    if (current) {
      const changed = Boolean(current.pinned) !== Boolean(res.pinned);
      current.pinned = res.pinned;
      current.pinnedAt = res.pinnedAt;
      if (changed) renderChats(true);
      saveCache();
    }
  } catch (err) {
    if (pinSeq.get(id) !== seq) return;
    pendingPins.delete(id);
    const current = chats.get(id);
    if (current) {
      current.pinned = prevPinned;
      current.pinnedAt = prevPinnedAt;
      lastPinPopId = id;
      renderChats(true);
      saveCache();
    }
    showError(err.message);
  }
}

function openRenameModal(id) {
  const chat = chats.get(id);
  if (!chat) return;
  renameTargetId = id;
  const input = $('ai-rename-input');
  input.value = chat.title || '';
  $('ai-rename-modal').classList.remove('hidden');
  input.focus();
  input.select();
}

function closeRenameModal() {
  renameTargetId = '';
  $('ai-rename-modal').classList.add('hidden');
}

async function submitRename(event) {
  event.preventDefault();
  const id = renameTargetId;
  const title = $('ai-rename-input').value.trim();
  if (!id || !title) return;
  const chat = chats.get(id);
  const prevTitle = chat?.title || '';
  closeRenameModal();

  if (chat) {
    chat.title = title;
    renderChats();
    saveCache();
  }
  try {
    const res = await apiCall('', { action: 'rename', chatId: id, title });
    if (chat) {
      chat.title = res.title;
      renderChats();
      saveCache();
    }
  } catch (err) {
    if (chat) {
      chat.title = prevTitle;
      renderChats();
    }
    showError(err.message);
  }
}

const newRequestId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

function refreshSoon(chatId) {
  STOP_REFRESH_MS.forEach((ms) => setTimeout(() => {
    if (!chatId || !currentUser || !termsAccepted) return;
    loadMessages(false, chatId).catch(() => {});
  }, ms));
}

function stopSending() {
  const request = sending;
  if (!request || request.stopped) return;
  request.stopped = true;
  request.controller.abort();
  if (isTempId(request.chatId) && !request.realChatId) {
    chats.delete(request.chatId);
    if (activeId === request.chatId) activeId = '';
    renderChats();
  } else if (request.realChatId) {
    const created = chats.get(request.realChatId);
    if (created) created.renaming = false;
    apiCall('', { action: 'stop', chatId: request.realChatId, requestId: request.requestId }).catch(() => {});
    refreshSoon(request.realChatId);
    renderChats();
  }
  sending = null;
  stopTicker();
  renderMessages();
}

async function send(preset) {
  const input = $('ai-input');
  const text = String(preset ?? input.value).trim();
  if (!text || sending || !currentUser || !termsAccepted) return;

  const now = Date.now();
  const requestId = newRequestId();
  const fresh = !activeId;
  const tempId = fresh ? `temp-${requestId}` : activeId;
  const prevActiveId = activeId;

  const request = {
    chatId: tempId,
    realChatId: fresh ? '' : activeId,
    text,
    at: now,
    startAt: now,
    startMs: 0,
    phase: fresh ? 'naming' : 'thinking',
    requestId,
    controller: new AbortController(),
    stopped: false
  };
  sending = request;
  lastSentAnimId = requestId;
  lastThinkAnimId = requestId;
  const sendBtn = $('ai-send');
  if (sendBtn) {
    sendBtn.classList.remove('is-sending-launch');
    void sendBtn.offsetWidth;
    sendBtn.classList.add('is-sending-launch');
  }
  if (preset === undefined) input.value = '';
  growInput();
  showError();

  // Create the chat immediately on the frontend so there is zero wait before leaving the welcome screen.
  if (fresh) {
    chats.set(tempId, {
      id: tempId,
      title: t().newChat,
      pinned: false,
      pinnedAt: null,
      turns: 1,
      updatedAt: now,
      pending: true,
      renaming: true
    });
    activeId = tempId;
  }

  renderChats();
  renderMessages();
  $('ai-log').scrollTop = $('ai-log').scrollHeight;
  startTicker();

  let started = null;
  try {
    started = await apiCall('', { action: 'start', chatId: fresh ? undefined : prevActiveId, text }, request.controller.signal);
    const stayed = activeId === tempId;
    request.chatId = started.chatId;
    request.realChatId = started.chatId;

    if (fresh) {
      if (typeof started.maxChats === 'number' && started.maxChats > 0) maxChats = started.maxChats;
      if (Array.isArray(started.prunedChatIds) && started.prunedChatIds.length) {
        started.prunedChatIds.forEach((prunedId) => {
          chats.delete(prunedId);
          store.delete(prunedId);
          partial.delete(prunedId);
        });
        prunedNotice = {
          count: started.prunedChatIds.length,
          titles: Array.isArray(started.prunedTitles) ? started.prunedTitles : []
        };
      } else {
        prunedNotice = null;
      }
      const existingTemp = chats.get(tempId);
      chats.delete(tempId);
      chats.set(started.chatId, {
        id: started.chatId,
        title: existingTemp?.title || t().newChat,
        pinned: false,
        pinnedAt: null,
        turns: 1,
        updatedAt: Date.now(),
        pending: false,
        renaming: true
      });
      if (stayed) activeId = started.chatId;
      saveCache();
    }
    renderChats();
    renderNotice();
    renderMessages();

    // Ask the AI to rename the new chat first, before answering.
    if (fresh) {
      try {
        const renamed = await apiCall('', { action: 'title', chatId: started.chatId, text }, request.controller.signal);
        const created = chats.get(started.chatId);
        if (created) {
          if (renamed?.title) created.title = renamed.title;
          created.renaming = false;
        }
      } catch (err) {
        if (request.stopped) throw err;
        const created = chats.get(started.chatId);
        if (created) created.renaming = false;
      }
      request.phase = 'thinking';
      renderChats();
      renderMessages();
    }

    // Include chat creation and AI renaming in total thinking time.
    request.startMs = Math.max(1, Date.now() - request.startAt);
    const replyRes = await apiCall('', {
      action: 'reply',
      chatId: started.chatId,
      messageId: started.messageId,
      requestId: request.requestId,
      startMs: request.startMs
    }, request.controller.signal);
    if (replyRes?.message && request.realChatId) {
      mergeMessages(request.realChatId, [replyRes.message], false);
      const current = chats.get(request.realChatId);
      if (current) current.updatedAt = replyRes.message.createdAt || Date.now();
    }
  } catch (err) {
    if (!request.stopped) {
      if (fresh && !started) {
        chats.delete(tempId);
        if (activeId === tempId) activeId = prevActiveId;
        renderChats();
      }
      if (err.code === 'TERMS_REQUIRED') {
        termsAccepted = false;
        setView('terms');
      } else {
        if (!started && !input.value) {
          input.value = text;
          growInput();
        }
        showError(err.message);
      }
    }
  }

  if (fresh && request.realChatId) {
    const created = chats.get(request.realChatId);
    if (created) created.renaming = false;
  }

  if (sending === request) {
    sending = null;
    stopTicker();
  }
  renderMessages();
  if (termsAccepted && currentUser) {
    try {
      await Promise.all([
        loadChats(),
        request.realChatId ? loadMessages(!store.has(request.realChatId), request.realChatId) : Promise.resolve()
      ]);
    } catch (err) {
      console.warn('AI Beta refresh failed:', err.message);
    }
  }
}

async function poll() {
  if (!currentUser || !termsAccepted || document.hidden) return;
  polls += 1;
  try {
    if (activeId) await loadMessages(false, activeId);
    if (polls % 4 === 0) await loadChats();
  } catch {}
}

async function bootstrapWorkspace() {
  hydrateCache();
  setView('workspace');
  renderUserProfile();
  renderChats();
  renderMessages();
  showError();
  try {
    const data = await apiCall('?preload=1');
    termsAccepted = Boolean(data.terms?.accepted);
    termsAcceptedAtMs = data.terms?.acceptedAtMs || null;
    if (!termsAccepted) {
      $('ai-terms-checkbox').checked = false;
      $('ai-terms-accept').disabled = true;
      showTermsError();
      setView('terms');
      return;
    }

    if (typeof data.maxChats === 'number' && data.maxChats > 0) maxChats = data.maxChats;
    chats.clear();
    store.clear();
    partial.clear();
    (data.chats || []).forEach((chat) => chats.set(chat.id, chat));
    Object.entries(data.messages || {}).forEach(([id, list]) => {
      mergeMessages(id, list, false);
      if (list.length >= (data.limit || 0)) partial.add(id);
      else partial.delete(id);
    });
    if (activeId && !chats.has(activeId)) activeId = '';
    setView('workspace');
    renderUserProfile();
    renderChats();
    renderNotice();
    renderMessages();
    saveCache();
    if (!timer) timer = setInterval(poll, POLL_MS);
  } catch (err) {
    showError(err.message);
  }
}

async function acceptTerms() {
  const btn = $('ai-terms-accept');
  if (!$('ai-terms-checkbox').checked || btn.disabled) return;
  btn.disabled = true;
  showTermsError();
  try {
    const res = await apiCall('', { action: 'accept-terms', accepted: true, version: TERMS_VERSION });
    termsAccepted = Boolean(res.terms?.accepted);
    termsAcceptedAtMs = res.terms?.acceptedAtMs || Date.now();
    await bootstrapWorkspace();
  } catch (err) {
    showTermsError(err.message);
    btn.disabled = !$('ai-terms-checkbox').checked;
  }
}

function openTermsModal() {
  const meta = $('ai-terms-accepted-meta');
  meta.textContent = termsAcceptedAtMs ? t().acceptedOn(when(termsAcceptedAtMs)) : t().acceptedCurrent;
  $('ai-terms-modal').classList.remove('hidden');
}

function resetState() {
  clearInterval(timer);
  clearTimeout(saveTimer);
  stopTicker();
  timer = null;
  sending?.controller.abort();
  sending = null;
  termsAccepted = false;
  termsAcceptedAtMs = null;
  activeId = '';
  renderedChatId = '';
  chosenGreetingKey = null;
  maxChats = DEFAULT_MAX_CHATS;
  prunedNotice = null;
  chats.clear();
  store.clear();
  partial.clear();
  pendingPins.clear();
  pinSeq.clear();
  lastPinPopId = '';
  lastSentAnimId = '';
  lastThinkAnimId = '';
  renderChatQuota();
  renderNotice();
  showError();
  showTermsError();
  closeRenameModal();
  closeMenus();
  $('ai-terms-modal').classList.add('hidden');
  setDrawer(false);
}

function syncDynamicLanguage() {
  applyStaticLanguage();
  $('ai-input').placeholder = t().placeholder;
  renderUserProfile();
  renderChats();
  renderNotice();
  renderMessages();
  if (!$('ai-terms-modal').classList.contains('hidden')) openTermsModal();
}

function wireEvents() {
  $('ai-signin-btn').addEventListener('click', () => AuroraAuth.signIn());
  $('ai-terms-checkbox').addEventListener('change', (e) => {
    $('ai-terms-accept').disabled = !e.target.checked;
  });
  $('ai-terms-accept').addEventListener('click', acceptTerms);
  $('ai-terms-decline').addEventListener('click', () => AuroraAuth.signOut());

  $('ai-new-chat').addEventListener('click', () => {
    closeMenus();
    setDrawer(false);
    chosenGreetingKey = null;
    openChat('');
    $('ai-input').focus();
  });
  $('ai-sidebar-toggle').addEventListener('click', () => {
    if (window.matchMedia('(max-width: 900px)').matches) setDrawer(false);
    else setSidebarCollapsed(!sidebarCollapsed);
  });
  $('ai-menu-btn').addEventListener('click', () => {
    if (window.matchMedia('(max-width: 900px)').matches) setDrawer(true);
    else setSidebarCollapsed(!sidebarCollapsed);
  });
  $('ai-sidebar-close').addEventListener('click', () => setDrawer(false));
  $('ai-drawer-overlay').addEventListener('click', () => setDrawer(false));

  $('ai-user-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('ai-user-menu');
    const willOpen = menu.classList.contains('hidden');
    closeMenus();
    menu.classList.toggle('hidden', !willOpen);
    $('ai-user-btn').setAttribute('aria-expanded', String(willOpen));
  });
  $('ai-user-menu-terms').addEventListener('click', () => {
    closeMenus();
    openTermsModal();
  });
  $('ai-user-menu-signout').addEventListener('click', () => {
    closeMenus();
    AuroraAuth.signOut();
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.ai-sidebar-foot')) {
      closeMenus();
    }
  });

  $('ai-header-pin').addEventListener('click', () => { if (activeId) togglePin(activeId); });
  $('ai-header-rename').addEventListener('click', () => { if (activeId) openRenameModal(activeId); });

  $('ai-rename-form').addEventListener('submit', submitRename);
  $('ai-rename-cancel').addEventListener('click', closeRenameModal);
  $('ai-rename-modal').addEventListener('click', (e) => {
    if (e.target === $('ai-rename-modal')) closeRenameModal();
  });

  $('ai-view-terms').addEventListener('click', openTermsModal);
  $('ai-terms-modal-close').addEventListener('click', () => $('ai-terms-modal').classList.add('hidden'));
  $('ai-terms-modal').addEventListener('click', (e) => {
    if (e.target === $('ai-terms-modal')) $('ai-terms-modal').classList.add('hidden');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeRenameModal();
      closeMenus();
      $('ai-terms-modal').classList.add('hidden');
      setDrawer(false);
    }
  });

  $('ai-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (sending) stopSending();
    else send();
  });

  $('ai-input').addEventListener('input', () => {
    growInput();
    updateComposer();
  });

  $('ai-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!sending) send();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentUser && termsAccepted) {
      loadChats().catch(() => {});
      if (activeId) loadMessages(false, activeId).catch(() => {});
    }
  });

  window.addEventListener('aurora:langchange', syncDynamicLanguage);
}

wireEvents();
applyStaticLanguage();
$('ai-input').placeholder = t().placeholder;

setView('workspace');
renderUserProfile();
renderChats();
renderMessages();

AuroraAuth.onChange((user) => {
  const prevUid = currentUser?.uid || null;
  currentUser = user;
  if (!user) {
    resetState();
    setView('auth');
    return;
  }
  if (prevUid !== user.uid) {
    resetState();
    bootstrapWorkspace();
  }
});
