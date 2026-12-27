import { apiFetch } from './api-config.js';
import { renderMarkdown } from './ai-markdown.js';

const $ = (id) => document.getElementById(id);
const POLL_MS = 6000;
const OVERLAP_MS = 10000;
const CLOCK_SKEW_MS = 120000;
const CACHE_PREFIX = 'aurora_ai_beta_cache_v2:';
const CACHE_CHATS = 6;
const CACHE_MESSAGES = 60;
const STOP_REFRESH_MS = [2000, 4500];
const AURORA_LOGO = 'assets/aurora-logo.png';
const SUGGESTIONS = [
    'Who is on the Student Union?',
    'How do I download photos from the gallery?',
    'What welfare can I get this winter?',
    'How do I send feedback to the SU?'
];

let auth = null;
let wired = false;
let timer = null;
let ticker = null;
let saveTimer = null;
let polls = 0;
let activeId = '';
let searchFilter = '';
let sending = null;
let preloading = null;
const chats = new Map();
const store = new Map();
const partial = new Set();

const make = (tag, className, textContent) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (textContent !== undefined) node.textContent = textContent;
    return node;
};
const when = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const visible = () => !$('ai-beta-section').classList.contains('hidden') && !document.hidden;
const newestOf = (map, field) => Math.max(0, ...[...map.values()].map((item) => item[field] || 0));
const current = () => store.get(activeId) || new Map();
const myEmail = () => String(auth?.currentUser?.email || '').toLowerCase();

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
    cached.chats.filter((chat) => !isStudentChat(chat)).forEach((chat) => chats.set(chat.id, chat));
    Object.entries(cached.messages || {}).forEach(([id, list]) => {
        if (!chats.has(id)) return;
        store.set(id, new Map(list.map((item) => [item.id, item])));
        partial.add(id);
    });
}

async function call(query = '', payload, signal) {
    const token = await auth.currentUser.getIdToken();
    const adminQuery = payload
        ? query
        : (query ? `${query}&scope=admin` : '?scope=admin');
    const bodyPayload = payload ? { ...payload, scope: 'admin' } : undefined;
    const response = await apiFetch(`/api/ai-beta${adminQuery}`, {
        method: bodyPayload ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, ...(bodyPayload && { 'Content-Type': 'application/json' }) },
        body: bodyPayload ? JSON.stringify(bodyPayload) : undefined,
        signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'The request failed.');
    return data;
}

function showError(message = '') {
    $('ai-beta-error').textContent = message;
    $('ai-beta-error').classList.toggle('hidden', !message);
}

function isOtherUsersChat(chat) {
    if (!chat) return false;
    const email = String(chat.createdByEmail || '').toLowerCase();
    return Boolean(email && email !== myEmail());
}

function isStudentChat(chat) {
    return !chat || chat.source === 'web' || isOtherUsersChat(chat);
}

function renderTitle() {
    const chat = chats.get(activeId);
    $('ai-beta-title').textContent = chat?.title || 'New chat';
    const ownerEl = $('ai-beta-owner');
    if (ownerEl) {
        if (chat?.createdByEmail) {
            const deletedTag = chat.deletedByUser ? ' · Deleted by user' : '';
            ownerEl.textContent = `${chat.createdByName || chat.createdByEmail} (${chat.createdByEmail})${deletedTag}`;
            ownerEl.classList.remove('hidden');
        } else {
            ownerEl.textContent = '';
            ownerEl.classList.add('hidden');
        }
    }
    const readOnly = isOtherUsersChat(chat);
    $('ai-beta-form')?.classList.toggle('hidden', readOnly);
    $('ai-beta-readonly-note')?.classList.toggle('hidden', !readOnly);
}

function renderChats() {
    const list = $('ai-beta-chat-list');
    const q = searchFilter.trim().toLowerCase();
    const sorted = [...chats.values()]
        .filter((chat) => {
            if (isStudentChat(chat)) return false;
            if (!q) return true;
            const hay = `${chat.title || ''} ${chat.createdByName || ''} ${chat.createdByEmail || ''}`.toLowerCase();
            return hay.includes(q);
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
    list.replaceChildren(...sorted.map((chat) => {
        const button = make('button', `ai-chat${chat.id === activeId ? ' active' : ''}`);
        button.type = 'button';
        const prefix = chat.pinned ? '★ ' : '';
        const deletedTag = chat.deletedByUser ? ' [Deleted]' : '';
        const who = chat.createdByEmail ? `${chat.createdByName || chat.createdByEmail} (${chat.createdByEmail})` : (chat.createdByName || 'Unknown');
        button.append(
            make('span', 'ai-chat-title', `${prefix}${chat.title}${deletedTag}`),
            make('span', 'ai-chat-meta', `${who} · ${when(chat.updatedAt)}`)
        );
        button.addEventListener('click', () => openChat(chat.id));
        return button;
    }));
    if (!sorted.length) list.append(make('p', 'ai-empty', q ? 'No matching chats.' : 'No chats yet.'));
    renderTitle();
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

function welcomeNode() {
    const node = make('div', 'ai-welcome');
    node.append(avatarNode('Aurora AI', AURORA_LOGO), make('h3', '', 'Aurora AI (Beta)'));
    node.firstChild.classList.add('large');
    node.append(make('p', 'ai-beta-note', 'Ask about Aurora (the Student Union), activities, welfare or how to use this website.'));
    const chips = make('div', 'ai-beta-chips');
    SUGGESTIONS.forEach((text) => {
        const chip = make('button', 'ai-beta-chip', text);
        chip.type = 'button';
        chip.addEventListener('click', () => send(text));
        chips.append(chip);
    });
    node.append(chips);
    return node;
}

function bodyNode(content, assistant) {
    if (assistant) return renderMarkdown(content);
    return make('div', 'ai-text', String(content));
}

function messageNode(item) {
    const mine = item.role === 'user' && String(item.byEmail || '').toLowerCase() === myEmail();
    const assistant = item.role !== 'user';
    const node = make('article', `ai-msg ${item.role}${mine ? ' mine' : ''}`);
    const photo = assistant ? AURORA_LOGO : (mine ? auth?.currentUser?.photoURL : item.byPhoto);
    const bubble = make('div', 'ai-bubble');
    const head = make('header');
    if (assistant) head.append(make('strong', '', item.byName || 'Aurora AI (Beta)'), make('span', '', item.askedBy ? `replying to ${item.askedBy}, ${when(item.createdAt)}` : when(item.createdAt)));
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
    bubble.append(bodyNode(item.text, assistant));
    if (assistant && item.ms) {
        const bits = [`Took ${duration(item.ms)}`];
        if (item.tps) bits.push(`${item.estimated ? '~' : ''}${item.tps} tok/s`);
        bubble.append(make('footer', 'ai-stats', bits.join(' · ')));
    }
    if (!assistant) bubble.append(make('time', 'ai-time', when(item.createdAt)));
    node.append(avatarNode(assistant ? 'Aurora AI' : (item.byName || 'You'), photo || ''), bubble);
    return node;
}

function thinkingNode() {
    const node = make('article', 'ai-msg assistant ai-thinking');
    const bubble = make('div', 'ai-bubble');
    const head = make('header');
    head.append(make('strong', '', 'Aurora AI (Beta)'));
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
        const label = document.querySelector('#ai-beta-log .ai-think-time');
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

function updateSend() {
    const button = $('ai-beta-send');
    button.disabled = sending ? false : !$('ai-beta-input').value.trim();
    button.classList.toggle('stop', Boolean(sending));
    button.title = sending ? 'Stop' : 'Send';
    button.setAttribute('aria-label', sending ? 'Stop Aurora AI (Beta)' : 'Send message');
}

function growInput() {
    const input = $('ai-beta-input');
    input.style.height = 'auto';
    if (input.scrollHeight > 0) input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
    else input.style.removeProperty('height');
}

function renderMessages() {
    const log = $('ai-beta-log');
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const sorted = [...current().values()].sort((a, b) => a.createdAt - b.createdAt);
    log.replaceChildren(...sorted.map(messageNode));
    if (sending && sending.chatId === activeId) {
        const stored = sorted.some((item) => item.role === 'user' && item.text === sending.text && item.createdAt >= sending.at - CLOCK_SKEW_MS);
        if (!stored) log.append(messageNode({ role: 'user', byName: 'You', byEmail: auth.currentUser?.email, text: sending.text, createdAt: sending.at }));
        log.append(thinkingNode());
    }
    if (!log.childElementCount && !activeId) log.append(welcomeNode());
    if (stick) log.scrollTop = log.scrollHeight;
    renderTitle();
    updateSend();
}

function merge(id, list, full) {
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

async function loadChats(full) {
    const since = full ? 0 : Math.max(0, newestOf(chats, 'updatedAt') - OVERLAP_MS);
    const data = await call(since ? `?since=${since}` : '');
    if (full) chats.clear();
    data.chats.forEach((chat) => {
        if (isStudentChat(chat)) chats.delete(chat.id);
        else chats.set(chat.id, chat);
    });
    if (activeId && !chats.has(activeId)) {
        activeId = '';
        renderMessages();
    }
    renderChats();
    saveCache();
}

async function loadMessages(full = false, id = activeId) {
    if (!id) return;
    const map = store.get(id);
    const since = full || !map ? 0 : Math.max(0, newestOf(map, 'createdAt') - OVERLAP_MS);
    const data = await call(`?chat=${id}${since ? `&since=${since}` : ''}`);
    const changed = merge(id, data.messages, since === 0);
    saveCache();
    if (id === activeId && changed) renderMessages();
}

export function preloadAdminAiBeta(context) {
    auth = context.auth;
    if (preloading) return preloading;
    hydrate();
    renderChats();
    preloading = (async () => {
        const data = await call('?preload=1');
        chats.clear();
        data.chats.forEach((chat) => {
            if (!isStudentChat(chat)) chats.set(chat.id, chat);
        });
        Object.entries(data.messages || {}).forEach(([id, list]) => {
            if (!chats.has(id)) return;
            merge(id, list, false);
            if (list.length >= (data.limit || 0)) partial.add(id);
            else partial.delete(id);
        });
        if (activeId && !chats.has(activeId)) activeId = '';
        renderChats();
        if (activeId) renderMessages();
        saveCache();
    })().catch((error) => {
        preloading = null;
        console.warn('AI Beta preload failed:', error.message);
    });
    return preloading;
}

async function openChat(id) {
    activeId = id;
    showError();
    renderChats();
    renderMessages();
    $('ai-beta-log').scrollTop = $('ai-beta-log').scrollHeight;
    if (!id) return;
    try {
        await loadMessages(partial.has(id) || !store.has(id));
        if (id === activeId) $('ai-beta-log').scrollTop = $('ai-beta-log').scrollHeight;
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

async function send(preset) {
    const input = $('ai-beta-input');
    const text = String(preset ?? input.value).trim();
    if (!text || sending) return;
    const now = Date.now();
    const request = {
        chatId: activeId, text, at: now, startAt: now, startMs: 0, thinkAt: now,
        phase: 'starting', requestId: newRequestId(), controller: new AbortController(), stopped: false
    };
    sending = request;
    if (preset === undefined) input.value = '';
    growInput();
    showError();
    renderMessages();
    $('ai-beta-log').scrollTop = $('ai-beta-log').scrollHeight;
    startTicker();
    let started = null;
    try {
        started = await call('', { action: 'start', chatId: request.chatId || undefined, text }, request.controller.signal);
        const stayed = activeId === request.chatId;
        const fresh = !request.chatId;
        request.chatId = started.chatId;
        if (stayed) activeId = started.chatId;
        if (fresh) {
            const user = auth.currentUser;
            chats.set(started.chatId, {
                id: started.chatId, title: started.title, titled: true, turns: 1, updatedAt: Date.now(),
                source: 'admin',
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
        console.warn('AI Beta refresh failed:', error.message);
    }
    renderMessages();
}

async function poll() {
    if (!visible() || !auth.currentUser) return;
    polls += 1;
    try {
        await loadMessages();
        if (polls % 5 === 0) await loadChats(polls % 20 === 0);
    } catch (error) {
        console.warn('AI Beta refresh failed:', error.message);
    }
}

function wire() {
    if (wired) return;
    wired = true;
    $('ai-beta-new').addEventListener('click', () => { openChat(''); $('ai-beta-input').focus(); });
    $('ai-beta-search')?.addEventListener('input', (event) => {
        searchFilter = event.target.value;
        renderChats();
    });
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
    $('ai-beta-send').append(stopIcon);
    $('ai-beta-form').addEventListener('submit', (event) => {
        event.preventDefault();
        if (sending) stopSending();
        else send();
    });
    $('ai-beta-input').addEventListener('input', () => { growInput(); updateSend(); });
    $('ai-beta-input').addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            if (!sending) send();
        }
    });
}

export function showAdminAiBeta(context) {
    auth = context.auth;
    wire();
    hydrate();
    renderChats();
    renderMessages();
    growInput();
    $('ai-beta-log').scrollTop = $('ai-beta-log').scrollHeight;
    const ready = preloading || preloadAdminAiBeta({ auth });
    ready.then(() => loadChats(chats.size === 0)).catch((error) => showError(error.message));
    if (!timer) timer = setInterval(poll, POLL_MS);
}

export function resetAdminAiBeta() {
    clearInterval(timer);
    clearTimeout(saveTimer);
    stopTicker();
    timer = null;
    activeId = '';
    searchFilter = '';
    sending?.controller.abort();
    sending = null;
    preloading = null;
    chats.clear();
    store.clear();
    partial.clear();
    if (!wired) return;
    showError();
    if ($('ai-beta-search')) $('ai-beta-search').value = '';
    $('ai-beta-chat-list').replaceChildren();
    $('ai-beta-title').textContent = 'New chat';
    $('ai-beta-log').replaceChildren();
    $('ai-beta-input').value = '';
    growInput();
    updateSend();
}
