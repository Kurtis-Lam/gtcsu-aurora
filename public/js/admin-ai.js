import { apiFetch } from './api-config.js';

const $ = (id) => document.getElementById(id);
const POLL_MS = 6000;
const OVERLAP_MS = 10000;
const CLOCK_SKEW_MS = 120000;
const CACHE_PREFIX = 'aurora_ai_cache_v1:';
const SEEN_PREFIX = 'aurora_ai_seen_v1:';
const CACHE_CHATS = 6;
const CACHE_MESSAGES = 60;
const REACTIONS = ['👍', '❤️', '😂', '🎉', '🙏', '👀', '✅', '😮', '🤔', '🔥'];
const AURORA_LOGO = 'assets/aurora-logo.png';
const AI_MENTION = /@aurora(?:[\s_-]?ai)?(?![\w])/i;
const MENTION_QUERY = /(^|\s)@([^\s@]{0,24})$/;
const POPPED_KEY = 'aurora_ai_popped_v1';
const STOP_REFRESH_MS = [2000, 4500];
const startedAt = Date.now();

let auth = null;
let wired = false;
let timer = null;
let ticker = null;
let saveTimer = null;
let polls = 0;
let activeId = '';
let sending = null;
let greeting = '';
let people = [];
let peopleLoaded = false;
let pickerFor = '';
let mentionItems = [];
let mentionIndex = 0;
let mentionStart = -1;
let preloading = null;
const chats = new Map();
const store = new Map();
const partial = new Set();
const pending = new Map();
const popped = new Set();
let pendingPopup = null;
let popup = null;

const make = (tag, className, textContent) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (textContent !== undefined) node.textContent = textContent;
    return node;
};
const when = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const visible = () => !$('ai-section').classList.contains('hidden') && !document.hidden;
const newestOf = (map, field) => Math.max(0, ...[...map.values()].map((item) => item[field] || 0));
const newestMessage = (map) => Math.max(0, ...[...map.values()].map((item) => Math.max(item.createdAt || 0, item.reactedAt || 0)));
const current = () => store.get(activeId) || new Map();
const myEmail = () => String(auth?.currentUser?.email || '').toLowerCase();
const pingKey = (email) => String(email).toLowerCase().replace(/\./g, ',');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function duration(ms) {
    const seconds = Math.max(0, ms) / 1000;
    if (seconds < 60) return `${seconds.toFixed(1)}s`;
    return `${Math.floor(seconds / 60)}m ${String(Math.floor(seconds % 60)).padStart(2, '0')}s`;
}

function storage() {
    try {
        return window.sessionStorage;
    } catch {
        return null;
    }
}

function readJson(key) {
    try {
        return JSON.parse(storage()?.getItem(key) || 'null');
    } catch {
        return null;
    }
}

function writeJson(key, value) {
    try {
        storage()?.setItem(key, JSON.stringify(value));
    } catch {
        // storage is full or blocked, so the next load simply fetches again
    }
}

function loadPopped() {
    if (popped.size) return;
    (readJson(POPPED_KEY) || []).forEach((id) => popped.add(id));
}

function markPopped(id) {
    popped.add(id);
    writeJson(POPPED_KEY, [...popped].slice(-60));
}

const seenMap = () => readJson(`${SEEN_PREFIX}${auth?.currentUser?.uid || ''}`) || {};

function markSeen(id, at = 0) {
    if (!id || !auth?.currentUser) return;
    const seen = seenMap();
    seen[id] = Math.max(Date.now(), at);
    writeJson(`${SEEN_PREFIX}${auth.currentUser.uid}`, seen);
}

const pingedAt = (chat) => Number(chat.pings?.[pingKey(myEmail())]) || 0;
const unread = (chat) => chat.id !== activeId && pingedAt(chat) > (seenMap()[chat.id] || 0);

function saveCache() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        if (!auth?.currentUser) return;
        const sorted = [...chats.values()].sort((a, b) => b.updatedAt - a.updatedAt);
        const messages = {};
        sorted.slice(0, CACHE_CHATS).forEach((chat) => {
            const map = store.get(chat.id);
            if (map) messages[chat.id] = [...map.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-CACHE_MESSAGES);
        });
        writeJson(`${CACHE_PREFIX}${auth.currentUser.uid}`, { chats: sorted, messages });
    }, 400);
}

function hydrate() {
    if (chats.size || !auth?.currentUser) return;
    const cached = readJson(`${CACHE_PREFIX}${auth.currentUser.uid}`);
    if (!cached || !Array.isArray(cached.chats)) return;
    cached.chats.forEach((chat) => chats.set(chat.id, chat));
    Object.entries(cached.messages || {}).forEach(([id, list]) => {
        store.set(id, new Map(list.map((item) => [item.id, item])));
        partial.add(id);
    });
}

async function call(query = '', payload, signal) {
    const token = await auth.currentUser.getIdToken();
    const response = await apiFetch(`/api/ai${query}`, {
        method: payload ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, ...(payload && { 'Content-Type': 'application/json' }) },
        body: payload ? JSON.stringify(payload) : undefined,
        signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'The request failed.');
    return data;
}

function showError(message = '') {
    $('ai-error').textContent = message;
    $('ai-error').classList.toggle('hidden', !message);
}

function renderChats() {
    const list = $('ai-chat-list');
    const sorted = [...chats.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    if (activeId && chats.has(activeId)) markSeen(activeId, pingedAt(chats.get(activeId)));
    list.replaceChildren(...sorted.map((chat) => {
        const button = make('button', `ai-chat${chat.id === activeId ? ' active' : ''}`);
        button.type = 'button';
        const title = make('span', 'ai-chat-title', chat.title);
        if (unread(chat)) {
            const ping = make('span', 'ai-ping', '@');
            ping.title = 'You were mentioned';
            title.append(ping);
        }
        button.append(title, make('span', 'ai-chat-meta', `${chat.createdByName}, ${when(chat.updatedAt)}`));
        button.addEventListener('click', () => openChat(chat.id));
        return button;
    }));
    if (!sorted.length) list.append(make('p', 'ai-empty', 'No chats yet.'));
    $('tab-ai-btn')?.classList.toggle('has-ping', sorted.some(unread));
    renderTitle();
}

function renderTitle() {
    $('ai-title').textContent = chats.get(activeId)?.title || 'New chat';
}

const hongKongHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Hong_Kong', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

function pickGreeting() {
    const user = auth.currentUser;
    const name = user?.displayName?.trim().split(/\s+/)[0] || user?.email?.split('@')[0] || 'there';
    const hour = hongKongHour();
    const daypart = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const options = [
        `Good Day, ${name}`,
        `${daypart}, ${name}`,
        `What's cooking, ${name}?`,
        `Hey ${name}, what's up?`,
        `Welcome back, ${name}`,
        `Ready when you are, ${name}`,
        `What's on your mind, ${name}?`,
        `How can I help, ${name}?`
    ];
    greeting = options[Math.floor(Math.random() * options.length)];
}

function welcomeNode() {
    if (!greeting) pickGreeting();
    const node = make('div', 'ai-welcome');
    node.append(avatarNode('Aurora AI', AURORA_LOGO), make('h3', '', greeting));
    node.firstChild.classList.add('large');
    return node;
}

function textParts(node, text, mentions) {
    const names = mentions.map((person) => escapeRegExp(`@${person.name}`)).sort((a, b) => b.length - a.length);
    const pattern = new RegExp(`(${[...names, '@aurora(?:[\\s_-]?ai)?(?![\\w])'].join('|')})`, 'i');
    String(text).split(pattern).forEach((part, index) => {
        if (index % 2 === 0) {
            if (part) node.append(part);
            return;
        }
        const person = mentions.find((item) => `@${item.name}`.toLowerCase() === part.toLowerCase());
        const mention = make('span', `ai-mention${person && person.email.toLowerCase() === myEmail() ? ' me' : ''}`, part);
        node.append(mention);
    });
}

function bodyNode(content, mentions = []) {
    const node = make('div', 'ai-text');
    String(content).split(/\*\*([^*\n]+)\*\*/).forEach((part, index) => {
        if (index % 2) node.append(make('strong', '', part));
        else if (mentions.length || AI_MENTION.test(part)) textParts(node, part, mentions);
        else node.append(part);
    });
    return node;
}

function avatarNode(name, photo) {
    const node = make('span', 'ai-avatar', [...String(name || '?')][0].toUpperCase());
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

function richText(text) {
    const node = make('span', 'ai-change-text');
    String(text).split(/\*\*([^*\n]+)\*\*/).forEach((part, index) => node.append(index % 2 ? make('strong', '', part) : part));
    return node;
}

function changeBox(side, data, tag = side === 'before' ? 'Before' : 'After') {
    const box = make('div', `ai-change-box ${side}${data ? '' : ' empty'}`);
    if (tag) box.append(make('span', 'ai-change-tag', tag));
    if (!data) {
        box.append(make('span', 'ai-change-none', 'Nothing yet'));
        return box;
    }
    if (data.title) box.append(make('strong', '', data.title));
    if (data.subtitle) box.append(make('span', 'ai-change-sub', data.subtitle));
    if (data.text) box.append(richText(data.text));
    return box;
}

function changeNode(change) {
    const card = make('section', 'ai-change');
    card.append(make('p', 'ai-change-label', change.label || 'Changed'));
    if (change.created) {
        const pair = make('div', 'ai-change-pair');
        pair.append(changeBox('after', change.created.en, 'English'), changeBox('after', change.created.zh, '繁體中文'));
        card.append(pair);
    } else if (!change.before) {
        card.append(changeBox('after', change.after, ''));
    } else {
        const flow = make('div', 'ai-change-flow');
        const arrow = make('span', 'ai-change-arrow', '→');
        arrow.setAttribute('aria-hidden', 'true');
        flow.append(changeBox('before', change.before), arrow, changeBox('after', change.after));
        card.append(flow);
    }
    if (change.note) card.append(make('p', 'ai-change-note', change.note));
    return card;
}

function changeChip(change) {
    const chip = make('button', 'ai-change-chip');
    chip.type = 'button';
    chip.append(make('span', 'ai-change-chip-label', change.label || 'Changed'), make('span', 'ai-change-chip-view', 'View'));
    chip.addEventListener('click', () => openChangePopup([change]));
    return chip;
}

function closeChangePopup() {
    if (!popup) return;
    popup.remove();
    popup = null;
    document.removeEventListener('keydown', onPopupKey);
}

function onPopupKey(event) {
    if (event.key === 'Escape') closeChangePopup();
}

function openChangePopup(changes) {
    closeChangePopup();
    const overlay = make('div', 'modal-overlay ai-popup');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Aurora AI result');
    const box = make('div', 'modal-content ai-popup-box');
    const head = make('div', 'modal-header');
    const close = make('button', 'modal-close-btn', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', closeChangePopup);
    head.append(make('h3', 'modal-title', changes.length === 1 ? (changes[0].label || 'Changed') : `${changes.length} changes`), close);
    const content = make('div', 'modal-body');
    changes.forEach((change) => content.append(changeNode(change)));
    box.append(head, content);
    overlay.append(box);
    overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) closeChangePopup(); });
    document.addEventListener('keydown', onPopupKey);
    document.body.append(overlay);
    popup = overlay;
    close.focus();
}

function flushPopup() {
    if (!pendingPopup || !visible()) return;
    const changes = pendingPopup;
    pendingPopup = null;
    openChangePopup(changes);
}

async function react(item, emoji) {
    const me = myEmail();
    const before = item.reactions || [];
    const has = before.some((entry) => entry.e === emoji && String(entry.email).toLowerCase() === me);
    item.reactions = has
        ? before.filter((entry) => !(entry.e === emoji && String(entry.email).toLowerCase() === me))
        : [...before, { e: emoji, email: auth.currentUser.email, name: auth.currentUser.displayName || auth.currentUser.email }];
    pickerFor = '';
    renderMessages();
    try {
        await call('', { action: 'react', chatId: activeId, messageId: item.id, emoji });
    } catch (error) {
        item.reactions = before;
        showError(error.message);
        renderMessages();
    }
}

function reactionsNode(item, mine) {
    const groups = new Map();
    (item.reactions || []).forEach((entry) => groups.set(entry.e, [...(groups.get(entry.e) || []), entry]));
    const row = make('div', 'ai-reactions');
    const me = myEmail();
    groups.forEach((entries, emoji) => {
        const chip = make('button', `ai-react${entries.some((entry) => String(entry.email).toLowerCase() === me) ? ' on' : ''}`);
        chip.type = 'button';
        chip.disabled = mine;
        chip.title = entries.map((entry) => entry.name).join(', ');
        chip.append(make('span', 'ai-react-emoji', emoji), make('span', 'ai-react-count', String(entries.length)));
        chip.addEventListener('click', () => react(item, emoji));
        row.append(chip);
    });
    return row;
}

function pickerNode(item) {
    const picker = make('div', 'ai-picker');
    picker.setAttribute('role', 'menu');
    REACTIONS.forEach((emoji) => {
        const button = make('button', 'ai-picker-emoji', emoji);
        button.type = 'button';
        button.setAttribute('aria-label', `React with ${emoji}`);
        button.addEventListener('click', () => react(item, emoji));
        picker.append(button);
    });
    return picker;
}

function addReactionButton(bubble, item) {
    const add = make('button', 'ai-react-add', '☺');
    add.type = 'button';
    add.title = 'Add reaction';
    add.setAttribute('aria-label', 'Add reaction');
    add.addEventListener('click', (event) => {
        event.stopPropagation();
        pickerFor = pickerFor === item.id ? '' : item.id;
        renderMessages();
    });
    bubble.append(add);
    if (pickerFor === item.id) bubble.append(pickerNode(item));
}

function messageNode(item) {
    const mine = item.role === 'user' && String(item.byEmail || '').toLowerCase() === myEmail();
    const assistant = item.role !== 'user';
    const node = make('article', `ai-msg ${item.role}${mine ? ' mine' : ''}`);
    const photo = assistant ? AURORA_LOGO : (mine ? auth.currentUser?.photoURL : item.byPhoto);
    const bubble = make('div', 'ai-bubble');
    const head = make('header');
    if (assistant) head.append(make('strong', '', item.byName), make('span', '', item.askedBy ? `replying to ${item.askedBy}, ${when(item.createdAt)}` : when(item.createdAt)));
    else if (!mine) head.append(make('strong', '', item.byName));
    if (head.childElementCount) bubble.append(head);
    if (assistant && (item.startMs || item.ms || item.steps?.length || item.reasoning)) {
        const steps = make('div', 'ai-steps');
        if (item.startMs) steps.append(make('div', 'ai-step-done', `Started chat in ${duration(item.startMs)}`));
        if (item.steps?.length || item.reasoning) {
            const details = make('details', 'ai-thinking-details');
            const summaryLabel = item.ms ? `Thought for ${duration(item.ms)}` : 'Thinking steps';
            details.append(make('summary', 'ai-step-done ai-thinking-summary', summaryLabel));
            if (Array.isArray(item.steps) && item.steps.length) {
                const list = make('ul', 'ai-step-list');
                item.steps.forEach((step) => {
                    const li = make('li', 'ai-step-item');
                    li.append(make('span', 'ai-step-label', String(step.label || 'Step')));
                    if (step.detail) li.append(make('span', 'ai-step-detail', ` — ${step.detail}`));
                    if (step.ms) li.append(make('span', 'ai-step-time', duration(step.ms)));
                    list.append(li);
                });
                details.append(list);
            }
            if (item.reasoning) details.append(make('pre', 'ai-reasoning', String(item.reasoning)));
            steps.append(details);
        } else if (item.ms) {
            steps.append(make('div', 'ai-step-done', `Thought for ${duration(item.ms)}`));
        }
        bubble.append(steps);
    }
    bubble.append(bodyNode(item.text, item.role === 'user' ? (item.mentions || []) : []));
    (item.changes || []).forEach((change) => bubble.append(changeChip(change)));
    if ((item.reactions || []).length) bubble.append(reactionsNode(item, mine));
    if (assistant && item.ms) {
        const bits = [`Took ${duration(item.ms)}`];
        if (item.tps) bits.push(`${item.estimated ? '~' : ''}${item.tps} tok/s`);
        bubble.append(make('footer', 'ai-stats', bits.join(' · ')));
    }
    if (!assistant) bubble.append(make('time', 'ai-time', when(item.createdAt)));
    if (item.id && !mine) addReactionButton(bubble, item);
    node.append(avatarNode(assistant ? 'Aurora AI' : item.byName, photo || ''), bubble);
    return node;
}

function thinkingNode() {
    const node = make('article', 'ai-msg assistant ai-thinking');
    const bubble = make('div', 'ai-bubble');
    const head = make('header');
    head.append(make('strong', '', 'Aurora AI'));
    const steps = make('div', 'ai-steps');
    const spinner = make('span', 'ai-spinner');
    spinner.setAttribute('aria-hidden', 'true');
    const dots = make('span', 'ai-dots');
    dots.setAttribute('aria-hidden', 'true');
    dots.append(make('i'), make('i'), make('i'));
    if (sending.phase === 'starting') {
        const startLine = make('div', 'ai-think');
        startLine.append(spinner, make('span', 'ai-think-label', 'Starting chat…'), make('span', 'ai-think-time', duration(Date.now() - sending.startAt)), dots);
        steps.append(startLine);
    } else {
        steps.append(make('div', 'ai-step-done', `Started chat in ${duration(sending.startMs)}`));
        const thinkLine = make('div', 'ai-think');
        thinkLine.append(spinner, make('span', 'ai-think-label', 'Thinking…'), make('span', 'ai-think-time', duration(Date.now() - sending.thinkAt)), dots);
        steps.append(thinkLine);
    }
    bubble.append(head, steps);
    node.append(avatarNode('Aurora AI', AURORA_LOGO), bubble);
    return node;
}

function startTicker() {
    clearInterval(ticker);
    ticker = setInterval(() => {
        const label = document.querySelector('#ai-log .ai-think-time');
        if (label && sending) {
            const since = sending.phase === 'starting' ? sending.startAt : sending.thinkAt;
            label.textContent = duration(Date.now() - since);
        }
    }, 100);
}

function stopTicker() {
    clearInterval(ticker);
    ticker = null;
}

function renderMessages() {
    const log = $('ai-log');
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const sorted = [...current().values()].sort((a, b) => a.createdAt - b.createdAt);
    log.replaceChildren(...sorted.map(messageNode));
    if (sending && sending.chatId === activeId) {
        const stored = sorted.some((item) => item.role === 'user' && item.text === sending.text && item.createdAt >= sending.at - CLOCK_SKEW_MS);
        if (!stored) log.append(messageNode({ role: 'user', byName: 'You', byEmail: auth.currentUser?.email, text: sending.text, mentions: sending.mentions, createdAt: sending.at }));
        if (!sending.quiet) log.append(thinkingNode());
    }
    if (!log.childElementCount && !activeId) log.append(welcomeNode());
    if (stick) log.scrollTop = log.scrollHeight;
    renderTitle();
    updateSend();
    flushPopup();
}

function updateSend() {
    const button = $('ai-send');
    button.disabled = sending ? false : !$('ai-input').value.trim();
    button.classList.toggle('stop', Boolean(sending));
    button.title = sending ? 'Stop' : 'Send';
    button.setAttribute('aria-label', sending ? 'Stop Aurora AI' : 'Send message');
}

function growInput() {
    const input = $('ai-input');
    input.style.height = 'auto';
    if (input.scrollHeight > 0) input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
    else input.style.removeProperty('height');
}

function merge(id, list, full) {
    const map = store.get(id) || new Map();
    if (!store.has(id)) store.set(id, map);
    let changed = false;
    loadPopped();
    list.forEach((item) => {
        const previous = map.get(item.id);
        if (!previous || previous.reactedAt !== item.reactedAt) changed = true;
        map.set(item.id, item);
        const mine = String(item.askedByEmail || '').toLowerCase() === myEmail();
        if (!previous && item.role === 'assistant' && mine && item.changes?.length && !popped.has(item.id)
            && item.createdAt >= startedAt - CLOCK_SKEW_MS) {
            markPopped(item.id);
            pendingPopup = item.changes;
        }
    });
    if (full) partial.delete(id);
    return changed;
}

async function loadChats(full) {
    const since = full ? 0 : Math.max(0, newestOf(chats, 'updatedAt') - OVERLAP_MS);
    const data = await call(since ? `?since=${since}` : '');
    if (full) chats.clear();
    data.chats.forEach((chat) => chats.set(chat.id, chat));
    renderChats();
    saveCache();
}

async function loadMessages(full = false, id = activeId) {
    if (!id) return;
    const map = store.get(id);
    const since = full || !map ? 0 : Math.max(0, newestMessage(map) - OVERLAP_MS);
    const data = await call(`?chat=${id}${since ? `&since=${since}` : ''}`);
    const changed = merge(id, data.messages, since === 0);
    saveCache();
    if (id === activeId && changed) renderMessages();
}

async function loadPeople() {
    if (peopleLoaded) return;
    const data = await call('?people=1');
    people = data.people || [];
    peopleLoaded = true;
}

export function preloadAdminAi(context) {
    auth = context.auth;
    if (preloading) return preloading;
    hydrate();
    renderChats();
    preloading = (async () => {
        const [data] = await Promise.all([call('?preload=1'), loadPeople().catch(() => { })]);
        chats.clear();
        data.chats.forEach((chat) => chats.set(chat.id, chat));
        Object.entries(data.messages || {}).forEach(([id, list]) => {
            merge(id, list, false);
            if (list.length >= (data.limit || 0)) partial.add(id);
            else partial.delete(id);
        });
        renderChats();
        if (activeId) renderMessages();
        saveCache();
    })().catch((error) => {
        preloading = null;
        console.warn('AI preload failed:', error.message);
    });
    return preloading;
}

async function openChat(id) {
    activeId = id;
    pickerFor = '';
    if (!id) greeting = '';
    showError();
    renderChats();
    renderMessages();
    $('ai-log').scrollTop = $('ai-log').scrollHeight;
    if (!id) return;
    try {
        await loadMessages(partial.has(id) || !store.has(id));
        if (id === activeId) $('ai-log').scrollTop = $('ai-log').scrollHeight;
    } catch (error) {
        showError(error.message);
    }
}

const newRequestId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

function refreshSoon(chatId) {
    STOP_REFRESH_MS.forEach((ms) => setTimeout(() => {
        if (!chatId || !auth?.currentUser) return;
        loadMessages(false, chatId).catch(() => { });
    }, ms));
}

function stopSending() {
    const request = sending;
    if (!request || request.stopped) return;
    request.stopped = true;
    request.controller.abort();
    if (request.chatId) {
        call('', { action: 'stop', chatId: request.chatId, requestId: request.requestId }).catch(() => { });
        refreshSoon(request.chatId);
    }
    sending = null;
    stopTicker();
    renderMessages();
}

async function send() {
    const input = $('ai-input');
    const text = input.value.trim();
    if (!text || sending) return;
    const mentions = [...pending].filter(([, name]) => text.includes(`@${name}`)).map(([email, name]) => ({ email, name }));
    const quiet = mentions.length > 0 && !AI_MENTION.test(text);
    const now = Date.now();
    const request = {
        chatId: activeId, text, at: now, startAt: now, startMs: 0, thinkAt: now, mentions, quiet,
        phase: 'starting', requestId: newRequestId(), controller: new AbortController(), stopped: false
    };
    sending = request;
    pending.clear();
    input.value = '';
    growInput();
    hideMentions();
    showError();
    renderMessages();
    $('ai-log').scrollTop = $('ai-log').scrollHeight;
    startTicker();
    let started = null;
    try {
        started = await call('', { action: 'start', chatId: request.chatId || undefined, text, mentions: mentions.map((item) => item.email) }, request.controller.signal);
        const stayed = activeId === request.chatId;
        const fresh = !request.chatId;
        request.chatId = started.chatId;
        if (stayed) activeId = started.chatId;
        if (fresh) {
            const user = auth.currentUser;
            chats.set(started.chatId, {
                id: started.chatId, title: started.title, titled: true, turns: 1, updatedAt: Date.now(),
                createdByName: user?.displayName || user?.email || '', createdByEmail: user?.email || ''
            });
            loadChats(true).catch(() => { });
        }
        request.startMs = Math.max(1, Date.now() - request.startAt);
        request.thinkAt = Date.now();
        request.phase = 'thinking';
        renderChats();
        renderMessages();
        await call('', { action: 'reply', chatId: started.chatId, messageId: started.messageId, requestId: request.requestId, startMs: request.startMs }, request.controller.signal);
    } catch (error) {
        if (!request.stopped) {
            if (!started) {
                if (!input.value) input.value = text;
                mentions.forEach((item) => pending.set(item.email, item.name));
                growInput();
            }
            showError(error.message);
        }
    }
    if (sending === request) {
        sending = null;
        stopTicker();
    }
    try {
        await loadChats(false);
        if (request.chatId) await loadMessages(!store.has(request.chatId), request.chatId);
    } catch (error) {
        console.warn('AI refresh failed:', error.message);
    }
    renderMessages();
}

function hideMentions() {
    mentionItems = [];
    mentionStart = -1;
    $('ai-mentions').classList.add('hidden');
}

function renderMentions() {
    const menu = $('ai-mentions');
    if (!mentionItems.length) return hideMentions();
    menu.replaceChildren(...mentionItems.map((item, index) => {
        const button = make('button', `ai-mention-item${index === mentionIndex ? ' active' : ''}`);
        button.type = 'button';
        button.setAttribute('role', 'option');
        button.append(avatarNode(item.name, item.photo), make('span', '', item.name));
        button.addEventListener('mousedown', (event) => event.preventDefault());
        button.addEventListener('click', () => chooseMention(item));
        return button;
    }));
    menu.classList.remove('hidden');
}

function updateMentions() {
    const input = $('ai-input');
    const upto = input.value.slice(0, input.selectionStart);
    const match = MENTION_QUERY.exec(upto);
    if (!match) return hideMentions();
    const query = match[2].toLowerCase();
    const candidates = [{ name: 'Aurora AI', email: '', photo: AURORA_LOGO }, ...people.filter((person) => person.email.toLowerCase() !== myEmail())];
    const found = candidates.filter((item) => item.name.toLowerCase().includes(query));
    found.sort((a, b) => Number(b.name.toLowerCase().startsWith(query)) - Number(a.name.toLowerCase().startsWith(query)));
    mentionItems = found.slice(0, 6);
    mentionStart = upto.length - match[2].length - 1;
    mentionIndex = 0;
    renderMentions();
}

function chooseMention(item) {
    const input = $('ai-input');
    const caret = input.selectionStart;
    const insert = `@${item.name} `;
    input.value = input.value.slice(0, mentionStart) + insert + input.value.slice(caret);
    input.setSelectionRange(mentionStart + insert.length, mentionStart + insert.length);
    if (item.email) pending.set(item.email, item.name);
    hideMentions();
    growInput();
    updateSend();
    input.focus();
}

function onKeydown(event) {
    if (mentionItems.length && !event.isComposing) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            mentionIndex = (mentionIndex + (event.key === 'ArrowDown' ? 1 : mentionItems.length - 1)) % mentionItems.length;
            return renderMentions();
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            return chooseMention(mentionItems[mentionIndex]);
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            return hideMentions();
        }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!sending) send();
    }
}

async function poll() {
    if (!visible() || !auth.currentUser) return;
    polls += 1;
    try {
        await loadMessages();
        if (polls % 5 === 0) await loadChats(polls % 20 === 0);
    } catch (error) {
        console.warn('AI refresh failed:', error.message);
    }
}

function wire() {
    if (wired) return;
    wired = true;
    $('ai-new').addEventListener('click', () => { openChat(''); $('ai-input').focus(); });
    const svgNs = 'http://www.w3.org/2000/svg';
    const stopIcon = document.createElementNS(svgNs, 'svg');
    stopIcon.setAttribute('viewBox', '0 0 24 24');
    stopIcon.setAttribute('class', 'ai-stop-icon');
    stopIcon.setAttribute('aria-hidden', 'true');
    const square = document.createElementNS(svgNs, 'rect');
    ['x', 'y'].forEach((name) => square.setAttribute(name, '6'));
    ['width', 'height'].forEach((name) => square.setAttribute(name, '12'));
    square.setAttribute('rx', '2');
    square.setAttribute('fill', 'currentColor');
    stopIcon.append(square);
    $('ai-send').append(stopIcon);
    $('ai-form').addEventListener('submit', (event) => {
        event.preventDefault();
        if (sending) stopSending();
        else send();
    });
    $('ai-input').addEventListener('keydown', onKeydown);
    $('ai-input').addEventListener('input', () => { growInput(); updateSend(); updateMentions(); });
    $('ai-input').addEventListener('click', updateMentions);
    $('ai-input').addEventListener('blur', () => setTimeout(hideMentions, 120));
    document.addEventListener('click', (event) => {
        if (pickerFor && !event.target.closest?.('.ai-picker')) {
            pickerFor = '';
            renderMessages();
        }
    });
}

export function showAdminAi(context) {
    auth = context.auth;
    wire();
    hydrate();
    renderChats();
    renderMessages();
    growInput();
    flushPopup();
    $('ai-log').scrollTop = $('ai-log').scrollHeight;
    const ready = preloading || preloadAdminAi({ auth });
    ready.then(() => loadChats(chats.size === 0)).catch((error) => showError(error.message));
    loadPeople().catch(() => { });
    if (!timer) timer = setInterval(poll, POLL_MS);
}

export function resetAdminAi() {
    clearInterval(timer);
    clearTimeout(saveTimer);
    stopTicker();
    timer = null;
    activeId = '';
    sending = null;
    greeting = '';
    people = [];
    peopleLoaded = false;
    preloading = null;
    pickerFor = '';
    chats.clear();
    store.clear();
    partial.clear();
    pending.clear();
    popped.clear();
    pendingPopup = null;
    closeChangePopup();
    try {
        const area = storage();
        [...Array(area?.length || 0).keys()].map((index) => area.key(index))
            .filter((key) => key?.startsWith(CACHE_PREFIX) || key?.startsWith(SEEN_PREFIX) || key === POPPED_KEY)
            .forEach((key) => area.removeItem(key));
    } catch {
        // nothing cached to clear
    }
    $('tab-ai-btn')?.classList.remove('has-ping');
    $('ai-chat-list').replaceChildren();
    $('ai-log').replaceChildren();
    $('ai-input').value = '';
    growInput();
}