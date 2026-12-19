import { apiFetch } from './api-config.js';

const $ = (id) => document.getElementById(id);
const AURORA_LOGO = 'assets/aurora-logo.png';
const MAX_SENT = 12;
const SUGGESTIONS = [
    'Who is on the Student Union?',
    'How do I download photos from the gallery?',
    'What welfare can I get this winter?',
    'How do I send feedback to the SU?'
];

let auth = null;
let wired = false;
let sending = null;
let ticker = null;
let turns = [];

const make = (tag, className, textContent) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (textContent !== undefined) node.textContent = textContent;
    return node;
};
const clock = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const duration = (ms) => {
    const seconds = Math.max(0, ms) / 1000;
    return seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${String(Math.floor(seconds % 60)).padStart(2, '0')}s`;
};

function avatarNode(name, photo) {
    const node = make('span', 'ai-avatar', [...String(name || '?')][0].toUpperCase());
    node.setAttribute('aria-hidden', 'true');
    if (photo === AURORA_LOGO || String(photo).startsWith('https://')) {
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

function bodyNode(content) {
    const node = make('div', 'ai-text');
    String(content).split(/\*\*([^*\n]+)\*\*/).forEach((part, index) => {
        if (index % 2) node.append(make('strong', '', part));
        else if (part) node.append(part);
    });
    return node;
}

function messageNode(item) {
    const assistant = item.role === 'assistant';
    const node = make('article', `ai-msg ${assistant ? 'assistant' : 'user mine'}`);
    const bubble = make('div', 'ai-bubble');
    if (assistant) {
        const head = make('header');
        head.append(make('strong', '', 'Aurora AI (Beta)'), make('span', '', clock(item.at)));
        bubble.append(head);
    }
    bubble.append(bodyNode(item.text));
    if (assistant && item.ms) bubble.append(make('footer', 'ai-stats', `Took ${duration(item.ms)}`));
    if (!assistant) bubble.append(make('time', 'ai-time', clock(item.at)));
    node.append(avatarNode(assistant ? 'Aurora AI' : (auth?.currentUser?.displayName || 'You'), assistant ? AURORA_LOGO : auth?.currentUser?.photoURL || ''), bubble);
    return node;
}

function thinkingNode() {
    const node = make('article', 'ai-msg assistant ai-thinking');
    const bubble = make('div', 'ai-bubble');
    const head = make('header');
    head.append(make('strong', '', 'Aurora AI (Beta)'));
    const line = make('div', 'ai-think');
    const spinner = make('span', 'ai-spinner');
    spinner.setAttribute('aria-hidden', 'true');
    const dots = make('span', 'ai-dots');
    dots.setAttribute('aria-hidden', 'true');
    dots.append(make('i'), make('i'), make('i'));
    line.append(spinner, make('span', 'ai-think-label', 'Thinking…'), make('span', 'ai-think-time', duration(Date.now() - sending.at)), dots);
    bubble.append(head, line);
    node.append(avatarNode('Aurora AI', AURORA_LOGO), bubble);
    return node;
}

function welcomeNode() {
    const node = make('div', 'ai-welcome');
    node.append(avatarNode('Aurora AI', AURORA_LOGO), make('h3', '', 'Aurora AI (Beta)'));
    node.firstChild.classList.add('large');
    node.append(make('p', 'ai-beta-note', 'Ask about the Student Union, student welfare, activities or this website. It can also help with closely related student-life questions.'));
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

function showError(message = '') {
    $('ai-beta-error').textContent = message;
    $('ai-beta-error').classList.toggle('hidden', !message);
}

function updateSend() {
    const button = $('ai-beta-send');
    button.disabled = sending ? false : !$('ai-beta-input').value.trim();
    button.classList.toggle('stop', Boolean(sending));
    button.title = sending ? 'Stop' : 'Send';
    button.setAttribute('aria-label', sending ? 'Stop Aurora AI (Beta)' : 'Send message');
    $('ai-beta-clear').disabled = !turns.length && !sending;
}

function growInput() {
    const input = $('ai-beta-input');
    input.style.height = 'auto';
    if (input.scrollHeight > 0) input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
    else input.style.removeProperty('height');
}

function render() {
    const log = $('ai-beta-log');
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.replaceChildren(...turns.map(messageNode));
    if (sending) log.append(thinkingNode());
    if (!log.childElementCount) log.append(welcomeNode());
    if (stick) log.scrollTop = log.scrollHeight;
    updateSend();
}

function startTicker() {
    clearInterval(ticker);
    ticker = setInterval(() => {
        const label = document.querySelector('#ai-beta-log .ai-think-time');
        if (label && sending) label.textContent = duration(Date.now() - sending.at);
    }, 100);
}

function stopTicker() {
    clearInterval(ticker);
    ticker = null;
}

async function ask(payload, signal) {
    const token = await auth.currentUser.getIdToken();
    const response = await apiFetch('/api/ai-beta', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'The request failed.');
    return data;
}

async function send(preset) {
    const input = $('ai-beta-input');
    const text = String(preset ?? input.value).trim();
    if (!text || sending) return;
    const request = { text, at: Date.now(), controller: new AbortController(), stopped: false };
    sending = request;
    turns.push({ role: 'user', text, at: request.at });
    if (preset === undefined) input.value = '';
    growInput();
    showError();
    render();
    startTicker();
    try {
        const data = await ask({ messages: turns.slice(-MAX_SENT).map(({ role, text: content }) => ({ role, text: content })) }, request.controller.signal);
        if (!request.stopped) turns.push({ role: 'assistant', text: data.reply, at: Date.now(), ms: Date.now() - request.at });
    } catch (error) {
        if (!request.stopped) {
            turns.pop();
            if (!input.value) input.value = text;
            growInput();
            showError(error.message);
        }
    }
    if (sending === request) {
        sending = null;
        stopTicker();
    }
    render();
}

function stopSending() {
    const request = sending;
    if (!request) return;
    request.stopped = true;
    request.controller.abort();
    turns.pop();
    if (!$('ai-beta-input').value) $('ai-beta-input').value = request.text;
    growInput();
    sending = null;
    stopTicker();
    render();
}

function wire() {
    if (wired) return;
    wired = true;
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
    $('ai-beta-clear').addEventListener('click', () => {
        if (sending) stopSending();
        turns = [];
        showError();
        render();
        $('ai-beta-input').focus();
    });
}

export function showAdminAiBeta(context) {
    auth = context.auth;
    wire();
    render();
    growInput();
    $('ai-beta-log').scrollTop = $('ai-beta-log').scrollHeight;
}

export function resetAdminAiBeta() {
    stopTicker();
    sending?.controller.abort();
    sending = null;
    turns = [];
    if (!wired) return;
    showError();
    $('ai-beta-log').replaceChildren();
    $('ai-beta-input').value = '';
    growInput();
    updateSend();
}