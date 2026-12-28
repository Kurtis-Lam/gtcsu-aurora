import { apiFetch } from './api-config.js';
import { renderMarkdown } from './ai-markdown.js';
import { studentLabelText, studentSearch } from './student-roster.js';

const $ = (id) => document.getElementById(id);
const AURORA_LOGO = 'assets/aurora-logo.png';
const SCHOOL_EMAIL_RE = /^[^@\s]+@gtcollege\.edu\.hk$/i;
const isSchoolEmail = (email) => SCHOOL_EMAIL_RE.test(String(email || '').trim());

let auth = null;
let wired = false;
let loading = false;
let selectedStudentKey = '';
let selectedChatId = '';
let studentFilter = '';
let studentSort = 'latest-message';

const allChats = new Map();
const messageCache = new Map();

const make = (tag, className, textContent) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined) node.textContent = textContent;
  return node;
};

const when = (ms) => new Date(ms).toLocaleString('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
});

function duration(ms) {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${String(Math.floor(seconds % 60)).padStart(2, '0')}s`;
}

function studentKeyFor(chat) {
  const email = String(chat.createdByEmail || '').trim().toLowerCase();
  if (email) return email;
  if (chat.ownerUid) return String(chat.ownerUid);
  return 'unknown';
}

function chatCreatedAt(chat) {
  return Number(chat.createdAt) || Number(chat.updatedAt) || 0;
}

function buildStudents() {
  const grouped = new Map();
  for (const chat of allChats.values()) {
    const key = studentKeyFor(chat);
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        key,
        email: String(chat.createdByEmail || '').trim(),
        name: String(chat.createdByName || '').trim() || String(chat.createdByEmail || 'Unknown'),
        chats: [],
        lastUpdatedAt: 0,
        lastCreatedAt: 0,
        deletedCount: 0
      };
      grouped.set(key, entry);
    }
    entry.chats.push(chat);
    entry.lastUpdatedAt = Math.max(entry.lastUpdatedAt, Number(chat.updatedAt) || 0);
    entry.lastCreatedAt = Math.max(entry.lastCreatedAt, chatCreatedAt(chat));
    if (chat.deletedByUser) entry.deletedCount += 1;
    if (!entry.name && chat.createdByName) entry.name = String(chat.createdByName).trim();
  }

  for (const entry of grouped.values()) {
    entry.chats.sort((a, b) => (
      studentSort === 'latest-created'
        ? chatCreatedAt(b) - chatCreatedAt(a)
        : (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
    ));
  }

  const compareName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  return [...grouped.values()].sort((a, b) => {
    if (studentSort === 'student-name') return compareName(a, b);
    if (studentSort === 'latest-created') return (b.lastCreatedAt - a.lastCreatedAt) || compareName(a, b);
    return (b.lastUpdatedAt - a.lastUpdatedAt) || compareName(a, b);
  });
}

async function call(query = '') {
  const token = await auth.currentUser.getIdToken();
  const sep = query ? '&' : '?';
  const response = await apiFetch(`/api/ai-beta${query}${sep}scope=admin`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not load student chats.');
  return data;
}

function showError(message = '') {
  const el = $('ai-student-error');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('hidden', !message);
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

function messageNode(item) {
  const assistant = item.role !== 'user';
  const node = make('article', `ai-msg ${item.role}`);
  const bubble = make('div', 'ai-bubble');
  const head = make('header');
  if (assistant) {
    head.append(
      make('strong', '', item.byName || 'Aurora AI (Beta)'),
      make('span', '', when(item.createdAt || Date.now()))
    );
  } else {
    head.append(
      make('strong', '', item.byName || item.byEmail || 'Student'),
      make('span', '', when(item.createdAt || Date.now()))
    );
  }
  bubble.append(head);

  if (assistant && (item.startMs || item.ms || item.steps?.length || item.reasoning)) {
    const steps = make('div', 'ai-steps');
    if (item.steps?.length || item.reasoning) {
      const details = make('details', 'ai-thinking-details');
      const label = item.ms ? `Thought for ${duration(item.ms)}` : 'Thinking steps';
      details.append(make('summary', 'ai-step-done ai-thinking-summary', label));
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

  if (assistant) bubble.append(renderMarkdown(item.text));
  else bubble.append(make('div', 'ai-text', String(item.text || '')));

  if (assistant && item.ms) {
    const bits = [`Took ${duration(item.ms)}`];
    if (item.tps) bits.push(`${item.estimated ? '~' : ''}${item.tps} tok/s`);
    bubble.append(make('footer', 'ai-stats', bits.join(' · ')));
  }

  node.append(avatarNode(assistant ? 'Aurora AI' : (item.byName || 'Student'), assistant ? AURORA_LOGO : (item.byPhoto || '')), bubble);
  return node;
}

function renderStudents() {
  const list = $('ai-student-list');
  const countEl = $('ai-student-count');
  if (!list) return;

  const students = buildStudents();
  const matches = studentSearch(studentFilter);
  const filtered = students.filter((s) => matches([s.email], [s.name, s.email, s.chats.map((c) => c.title).join(' ')]));

  if (countEl) {
    countEl.textContent = `${filtered.length} student${filtered.length === 1 ? '' : 's'} · ${allChats.size} chat${allChats.size === 1 ? '' : 's'}`;
  }

  if (!filtered.length) {
    list.replaceChildren(make('p', 'ai-empty', students.length ? 'No matching students.' : 'No student conversations yet.'));
    return;
  }

  list.replaceChildren(...filtered.map((s) => {
    const btn = make('button', `ai-chat ai-student-item${s.key === selectedStudentKey ? ' active' : ''}`);
    btn.type = 'button';
    const roster = s.email ? studentLabelText(s.email) : '';
    const title = roster ? `${s.name} · ${roster}` : s.name;
    const chatLabel = `${s.chats.length} chat${s.chats.length === 1 ? '' : 's'}`;
    const deletedNote = s.deletedCount ? ` · ${s.deletedCount} deleted` : '';
    btn.append(
      make('span', 'ai-chat-title', title),
      make('span', 'ai-chat-meta', `${s.email || 'No email'} · ${chatLabel}${deletedNote}`)
    );
    btn.addEventListener('click', () => selectStudent(s.key));
    return btn;
  }));
}

function renderStudentChats() {
  const list = $('ai-student-chats-list');
  const heading = $('ai-student-chats-heading');
  if (!list) return;

  const students = buildStudents();
  const student = students.find((s) => s.key === selectedStudentKey);
  if (!student) {
    if (heading) heading.textContent = 'Select a student';
    list.replaceChildren(make('p', 'ai-empty', 'Choose a student on the left to view their Aurora AI (Beta) chats.'));
    return;
  }

  const roster = student.email ? studentLabelText(student.email) : '';
  if (heading) heading.textContent = roster ? `${student.name} (${roster})` : student.name;

  list.replaceChildren(...student.chats.map((chat) => {
    const btn = make('button', `ai-chat${chat.id === selectedChatId ? ' active' : ''}`);
    btn.type = 'button';
    const prefix = chat.pinned ? '★ ' : '';
    const deletedTag = chat.deletedByUser ? ' [Deleted]' : '';
    const turns = Number(chat.turns) || 0;
    const timestamp = studentSort === 'latest-created' && chat.createdAt
      ? `Created ${when(chat.createdAt)}`
      : when(chat.updatedAt || Date.now());
    btn.append(
      make('span', 'ai-chat-title', `${prefix}${chat.title || 'Untitled chat'}${deletedTag}`),
      make('span', 'ai-chat-meta', `${turns} turn${turns === 1 ? '' : 's'} · ${timestamp}`)
    );
    btn.addEventListener('click', () => openChat(chat.id));
    return btn;
  }));
}

function renderTranscript() {
  const titleEl = $('ai-student-chat-title');
  const ownerEl = $('ai-student-chat-owner');
  const log = $('ai-student-chat-log');
  if (!log) return;

  const chat = allChats.get(selectedChatId);
  if (!chat) {
    if (titleEl) titleEl.textContent = 'No conversation selected';
    if (ownerEl) {
      ownerEl.textContent = '';
      ownerEl.classList.add('hidden');
    }
    log.replaceChildren(make('p', 'ai-empty', 'Select a student and a conversation to inspect it read-only.'));
    return;
  }

  if (titleEl) titleEl.textContent = chat.title || 'Untitled chat';
  if (ownerEl) {
    const deletedTag = chat.deletedByUser ? ' · Deleted by user' : '';
    ownerEl.textContent = `${chat.createdByName || chat.createdByEmail} (${chat.createdByEmail || 'Unknown'})${deletedTag}`;
    ownerEl.classList.remove('hidden');
  }

  const msgs = messageCache.get(selectedChatId);
  if (!msgs) {
    log.replaceChildren(make('p', 'ai-empty', 'Loading messages…'));
    return;
  }
  if (!msgs.length) {
    log.replaceChildren(make('p', 'ai-empty', 'No messages in this conversation.'));
    return;
  }
  log.replaceChildren(...msgs.map(messageNode));
  log.scrollTop = 0;
}

async function selectStudent(key) {
  selectedStudentKey = key;
  const student = buildStudents().find((s) => s.key === key);
  selectedChatId = student?.chats[0]?.id || '';
  renderStudents();
  renderStudentChats();
  renderTranscript();
  if (selectedChatId) await openChat(selectedChatId);
}

async function openChat(id) {
  selectedChatId = id;
  showError();
  renderStudentChats();
  renderTranscript();
  if (!id) return;
  try {
    const data = await call(`?chat=${encodeURIComponent(id)}`);
    messageCache.set(id, Array.isArray(data.messages) ? data.messages : []);
    if (selectedChatId === id) renderTranscript();
  } catch (err) {
    showError(err.message);
  }
}

async function loadAllChats() {
  if (loading || !auth?.currentUser) return;
  loading = true;
  showError();
  const refreshBtn = $('ai-student-refresh');
  if (refreshBtn) refreshBtn.disabled = true;
  try {
    const data = await call('');
    allChats.clear();
    (data.chats || [])
      .filter((chat) => chat.source !== 'admin' && isSchoolEmail(chat.createdByEmail))
      .forEach((chat) => allChats.set(chat.id, chat));

    const students = buildStudents();
    if (selectedStudentKey && !students.some((s) => s.key === selectedStudentKey)) {
      selectedStudentKey = '';
      selectedChatId = '';
    }
    if (!selectedStudentKey && students.length) {
      selectedStudentKey = students[0].key;
      selectedChatId = students[0].chats[0]?.id || '';
    }
    if (selectedChatId && !allChats.has(selectedChatId)) {
      selectedChatId = '';
    }

    renderStudents();
    renderStudentChats();
    renderTranscript();
    if (selectedChatId) await openChat(selectedChatId);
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
  $('ai-student-search')?.addEventListener('input', (event) => {
    studentFilter = event.target.value;
    renderStudents();
  });
  $('ai-student-sort')?.addEventListener('change', (event) => {
    studentSort = event.target.value || 'latest-message';
    renderStudents();
    renderStudentChats();
  });
  $('ai-student-refresh')?.addEventListener('click', () => {
    messageCache.clear();
    void loadAllChats();
  });
}

export function showAdminAiStudentChats(context) {
  auth = context.auth;
  wire();
  void loadAllChats();
}

export function refreshAdminAiStudentChatsRoster() {
  if (!allChats.size) return;
  renderStudents();
  renderStudentChats();
}

export function resetAdminAiStudentChats() {
  selectedStudentKey = '';
  selectedChatId = '';
  studentFilter = '';
  studentSort = 'latest-message';
  allChats.clear();
  messageCache.clear();
  if (!wired) return;
  showError();
  if ($('ai-student-search')) $('ai-student-search').value = '';
  if ($('ai-student-sort')) $('ai-student-sort').value = 'latest-message';
  $('ai-student-list')?.replaceChildren();
  $('ai-student-chats-list')?.replaceChildren();
  $('ai-student-chat-log')?.replaceChildren();
  if ($('ai-student-chat-title')) $('ai-student-chat-title').textContent = 'No conversation selected';
  if ($('ai-student-chat-owner')) {
    $('ai-student-chat-owner').textContent = '';
    $('ai-student-chat-owner').classList.add('hidden');
  }
}
