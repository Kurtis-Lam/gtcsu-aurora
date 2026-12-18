import { apiFetch } from './api-config.js';

const $ = (id) => document.getElementById(id);
const POLL_MS = 6000;
const OVERLAP_MS = 10000;
const CLOCK_SKEW_MS = 120000;

let auth = null;
let wired = false;
let timer = null;
let polls = 0;
let activeId = '';
let sending = null;
let greeting = '';
const chats = new Map();
const messages = new Map();

const make = (tag, className, textContent) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (textContent !== undefined) node.textContent = textContent;
    return node;
};
const when = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const visible = () => !$('ai-section').classList.contains('hidden') && !document.hidden;
const newestOf = (map, field) => Math.max(0, ...[...map.values()].map((item) => item[field]));

async function call(query = '', payload) {
    const token = await auth.currentUser.getIdToken();
    const response = await apiFetch(`/api/ai${query}`, {
        method: payload ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, ...(payload && { 'Content-Type': 'application/json' }) },
        body: payload ? JSON.stringify(payload) : undefined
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
    list.replaceChildren(...sorted.map((chat) => {
        const button = make('button', `ai-chat${chat.id === activeId ? ' active' : ''}`);
        button.type = 'button';
        button.append(make('span', 'ai-chat-title', chat.title), make('span', 'ai-chat-meta', `${chat.createdByName}, ${when(chat.updatedAt)}`));
        button.addEventListener('click', () => openChat(chat.id));
        return button;
    }));
    if (!sorted.length) list.append(make('p', 'ai-empty', 'No chats yet.'));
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

function bodyNode(content) {
    const node = make('div', 'ai-text');
    String(content).split(/\*\*([^*\n]+)\*\*/).forEach((part, index) => node.append(index % 2 ? make('strong', '', part) : part));
    return node;
}

const AURORA_LOGO = 'assets/aurora-logo.png';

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

function changeBox(side, data) {
    const box = make('div', `ai-change-box ${side}${data ? '' : ' empty'}`);
    box.append(make('span', 'ai-change-tag', side === 'before' ? 'Before' : 'After'));
    if (!data) {
        box.append(make('span', 'ai-change-none', 'Nothing yet'));
        return box;
    }
    if (data.title) box.append(make('strong', '', data.title));
    if (data.subtitle) box.append(make('span', 'ai-change-sub', data.subtitle));
    if (data.text) box.append(make('span', 'ai-change-text', data.text));
    return box;
}

function changeNode(change) {
    const card = make('section', 'ai-change');
    card.append(make('p', 'ai-change-label', change.label || 'Changed'));
    const flow = make('div', 'ai-change-flow');
    const arrow = make('span', 'ai-change-arrow', '→');
    arrow.setAttribute('aria-hidden', 'true');
    flow.append(changeBox('before', change.before), arrow, changeBox('after', change.after));
    card.append(flow);
    if (change.note) card.append(make('p', 'ai-change-note', change.note));
    return card;
}

function messageNode(item) {
    const mine = item.role === 'user' && item.byEmail === auth.currentUser?.email;
    const assistant = item.role !== 'user';
    const node = make('article', `ai-msg ${item.role}${mine ? ' mine' : ''}`);
    const photo = assistant ? AURORA_LOGO : (mine ? auth.currentUser?.photoURL : item.byPhoto);
    const bubble = make('div', 'ai-bubble');
    const head = make('header');
    if (assistant) head.append(make('strong', '', item.byName), make('span', '', item.askedBy ? `replying to ${item.askedBy}, ${when(item.createdAt)}` : when(item.createdAt)));
    else if (!mine) head.append(make('strong', '', item.byName));
    if (head.childElementCount) bubble.append(head);
    bubble.append(bodyNode(item.text));
    (item.changes || []).forEach((change) => bubble.append(changeNode(change)));
    if (!assistant) bubble.append(make('time', 'ai-time', when(item.createdAt)));
    node.append(avatarNode(assistant ? 'Aurora AI' : item.byName, photo || ''), bubble);
    return node;
}

function renderMessages() {
    const log = $('ai-log');
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const sorted = [...messages.values()].sort((a, b) => a.createdAt - b.createdAt);
    log.replaceChildren(...sorted.map(messageNode));
    if (sending && sending.chatId === activeId) {
        const stored = sorted.some((item) => item.role === 'user' && item.text === sending.text && item.createdAt >= sending.at - CLOCK_SKEW_MS);
        if (!stored) log.append(messageNode({ role: 'user', byName: 'You', byEmail: auth.currentUser?.email, text: sending.text, createdAt: sending.at }));
        log.append(make('p', 'ai-empty', 'Aurora AI is working…'));
    }
    if (!log.childElementCount && !activeId) log.append(welcomeNode());
    if (stick) log.scrollTop = log.scrollHeight;
    renderTitle();
    $('ai-send').disabled = Boolean(sending);
}

async function loadChats(full) {
    const since = full ? 0 : Math.max(0, newestOf(chats, 'updatedAt') - OVERLAP_MS);
    const data = await call(since ? `?since=${since}` : '');
    if (full) chats.clear();
    data.chats.forEach((chat) => chats.set(chat.id, chat));
    renderChats();
}

async function loadMessages() {
    const id = activeId;
    if (!id) return;
    const since = Math.max(0, newestOf(messages, 'createdAt') - OVERLAP_MS);
    const data = await call(`?chat=${id}${since ? `&since=${since}` : ''}`);
    if (id !== activeId) return;
    const before = messages.size;
    data.messages.forEach((item) => messages.set(item.id, item));
    if (messages.size !== before) renderMessages();
}

async function openChat(id) {
    activeId = id;
    if (!id) greeting = '';
    messages.clear();
    showError();
    renderChats();
    renderMessages();
    $('ai-log').scrollTop = 0;
    try {
        await loadMessages();
        $('ai-log').scrollTop = $('ai-log').scrollHeight;
    } catch (error) {
        showError(error.message);
    }
}

async function send() {
    const input = $('ai-input');
    const text = input.value.trim();
    if (!text || sending) return;
    const request = { chatId: activeId, text, at: Date.now() };
    sending = request;
    input.value = '';
    showError();
    renderMessages();
    $('ai-log').scrollTop = $('ai-log').scrollHeight;
    try {
        const data = await call('', { action: 'send', chatId: request.chatId || undefined, text });
        const stayed = activeId === request.chatId;
        sending = null;
        if (stayed) activeId = data.chatId;
        await loadChats(false);
        if (stayed) await loadMessages();
    } catch (error) {
        sending = null;
        if (!input.value) input.value = text;
        showError(error.message);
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
        console.warn('AI refresh failed:', error.message);
    }
}

function wire() {
    if (wired) return;
    wired = true;
    $('ai-new').addEventListener('click', () => { openChat(''); $('ai-input').focus(); });
    $('ai-form').addEventListener('submit', (event) => { event.preventDefault(); send(); });
    $('ai-input').addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            send();
        }
    });
}

export function showAdminAi(context) {
    auth = context.auth;
    wire();
    renderMessages();
    loadChats(true).catch((error) => showError(error.message));
    if (!timer) timer = setInterval(poll, POLL_MS);
}

export function resetAdminAi() {
    clearInterval(timer);
    timer = null;
    activeId = '';
    sending = null;
    greeting = '';
    chats.clear();
    messages.clear();
    $('ai-chat-list').replaceChildren();
    $('ai-log').replaceChildren();
    $('ai-input').value = '';
}