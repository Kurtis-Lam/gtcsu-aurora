import {
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch
} from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import {
  FIELD_TYPES,
  LIMITS,
  checkDefinition,
  IMAGE_TYPES,
  UPLOAD_TYPE_GROUPS,
  parseTypes,
  typeList,
  uploadKind,
  uploadLimit,
  dateToHktInput,
  defaultField,
  escapeHtml,
  formUrl,
  formState,
  formatAnswer,
  formatHkt,
  hktInputToDate,
  newFormId,
  renderQuestions,
  richText,
  bindGroups,
  defaultGroup,
  fileLimit,
  formatBytes,
  groupRange,
  isFormFile,
  fileRowHtml,
  newPartId
} from './forms-core.js';
import { buildZip } from './zip-store.js';
import { bindFileDownloads, fetchUploadBlob, hydrateImages } from './form-uploads-client.js';
import { studentSearch, onStudentRosterChange } from './student-roster.js';
import { imageGridHtml, isFormImageId } from './forms-core.js';
import { toast } from './util.js';

const esc = escapeHtml;
const $ = (id) => document.getElementById(id);
const root = () => $('forms-root');

let ctx = null;
let wired = false;
let unsubscribe = null;
let forms = [];
let formsLoaded = false;
let formsError = '';
let editor = null;
let resp = null;
let logsState = null;
let chipSignature = '';
let chipTimer = null;
const ui = { view: 'list', filter: 'all', search: '', openLogs: new Set() };
const cardLogs = new Map();
const imageToken = () => ctx.auth.currentUser.getIdToken();

const ACTION_LABELS = {
  'form.create': 'Created form',
  'form.update': 'Edited form',
  'form.publish': 'Published form',
  'form.unpublish': 'Reverted to draft',
  'form.close': 'Closed form',
  'form.reopen': 'Reopened form',
  'form.delete': 'Deleted draft',
  'form.responses.view': 'Viewed responses',
  'form.responses.export': 'Exported responses',
  'form.response.submit': 'Submitted response'
};
const SUBMIT_ACTION = 'form.response.submit';
const CARD_LOG_ROWS = 100;
const ACTIVITY_ROWS = 300;

const svg = (paths) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

const TYPE_ICONS = {
  short: svg('<path d="M4 12h16"/>'),
  paragraph: svg('<path d="M4 7h16M4 12h16M4 17h10"/>'),
  radio: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'),
  checkbox: svg('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>'),
  dropdown: svg('<rect x="3" y="6" width="18" height="12" rx="3"/><path d="M9 11l3 3 3-3"/>'),
  scale: svg('<path d="M4 17V13M9 17V10M15 17V8M20 17V5"/>'),
  date: svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>'),
  image: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M5 18l5-5 4 4 2-2 3 3"/>'),
  file: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 18v-6M9.5 14.5L12 12l2.5 2.5"/>'),
  group: svg('<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M18 20a6 6 0 0 0-3-5"/>'),
  section: svg('<path d="M5 6h14M12 6v12"/>')
};

const TYPE_GROUPS = [
  ['Text', ['short', 'paragraph', 'date']],
  ['Choices', ['radio', 'checkbox', 'dropdown', 'scale']],
  ['People and files', ['group', 'file']],
  ['Layout', ['section']]
];

const PART_SUGGESTIONS = ['Name', 'Class', 'Class number', 'Student ID'];

const ico = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 15l-6-6-6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>'
};

class Conflict extends Error { }

const canWrite = () => ctx.can('forms.write');
const canPublish = () => ctx.can('forms.publish');
const canRespond = () => ctx.can('forms.responses');
const canOpenEditor = () => canWrite() || canPublish();
const ACTION_GUARDS = {
  'part-add': canWrite, 'part-del': canWrite, 'part-suggest': canWrite, 'resp-files': canRespond,
  new: canWrite, save: canWrite, delete: canWrite, 'add-q': canWrite, 'q-up': canWrite, 'add-toggle': canWrite, 'q-down': canWrite,
  'q-dup': canWrite, 'q-del': canWrite, 'opt-add': canWrite, 'opt-del': canWrite, 'clear-deadline': canWrite,
  publish: canPublish, 'close-form': canPublish, reopen: canPublish, unpublish: canPublish,
  edit: canOpenEditor, 'load-latest': canOpenEditor,
  responses: canRespond, 'resp-export': canRespond, 'resp-refresh': canRespond, 'resp-view': canRespond
};

// ------------------------------------------------------------ utilities ----

function askConfirm({ title, message, confirmText = 'OK', cancelText = 'Cancel', danger = false, hideCancel = false }) {
  const dialog = $('forms-confirm');
  const ok = $('forms-confirm-ok');
  const cancel = $('forms-confirm-cancel');
  $('forms-confirm-title').textContent = title;
  $('forms-confirm-message').textContent = message;
  ok.textContent = confirmText;
  cancel.textContent = cancelText;
  cancel.classList.toggle('hidden', hideCancel);
  ok.classList.toggle('nav-btn-danger', danger);
  return new Promise((resolve) => {
    const finish = (result) => {
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      dialog.removeEventListener('cancel', onEsc);
      dialog.close();
      resolve(result);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onEsc = (event) => { event.preventDefault(); finish(false); };
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    dialog.addEventListener('cancel', onEsc);
    dialog.showModal();
    (hideCancel ? ok : cancel).focus();
  });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    area.remove();
    return ok;
  }
}

const actor = () => {
  const user = ctx.auth.currentUser;
  return { uid: user.uid, email: user.email || '', name: user.displayName || user.email || 'Admin' };
};

function logEntry(action, formId, details) {
  const who = actor();
  return {
    action,
    actorUid: who.uid,
    actorEmail: who.email,
    actorName: who.name.slice(0, 200),
    createdAt: serverTimestamp(),
    target: formId,
    details
  };
}

const shorten = (value, max = 60) => {
  const text = String(value ?? '');
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
};

function relativeTo(ms) {
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  const minutes = Math.round(abs / 60000);
  let text;
  if (minutes < 1) text = 'less than a minute';
  else if (minutes < 60) text = `${minutes} min`;
  else if (minutes < 60 * 48) text = `${Math.round(minutes / 60)} h`;
  else text = `${Math.round(minutes / 1440)} days`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

const DAY_MS = 24 * 3600 * 1000;

function leftText(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  if (minutes < 60) return `${minutes} min left`;
  return `${Math.ceil(minutes / 60)} h left`;
}

// green = can respond, yellow = open but under 24 h left, red = cannot respond
function displayState(form) {
  if (form.status === 'draft') return { key: 'draft', label: 'Draft' };
  if (form.status === 'closed') return { key: 'closed', label: 'Closed' };
  const state = formState(form);
  if (state.open) {
    const left = state.deadlineMs ? state.deadlineMs - Date.now() : null;
    if (left !== null && left < DAY_MS) return { key: 'soon', label: `Closing soon · ${leftText(left)}` };
    return { key: 'live', label: 'Open' };
  }
  return state.reason === 'deadline' ? { key: 'ended', label: 'Deadline passed' } : { key: 'full', label: 'Full' };
}

const chip = (form) => {
  const state = displayState(form);
  return `<span class="fm-chip fm-chip-${state.key}">${esc(state.label)}</span>`;
};

const limitOf = (form) => (Number.isInteger(form.maxResponses) ? form.maxResponses : null);

// ------------------------------------------------------ activity entries ----
const countOf = (form) => Number(form?.responseCount) || 0;
const rowTime = (row) => row.createdAt?.toMillis?.() || 0;
const newestFirst = (rows, max) => rows.sort((a, b) => rowTime(b) - rowTime(a)).slice(0, max);

async function loadSubmissions(form, max) {
  if (!canRespond() || !countOf(form)) return [];
  const snapshot = await getDocs(query(collection(ctx.db, 'forms', form.id, 'responses'), orderBy('submittedAt', 'desc'), limit(max)));
  return snapshot.docs.map((item) => {
    const data = item.data();
    return {
      id: `${form.id}/${item.id}`,
      action: SUBMIT_ACTION,
      actorName: data.name,
      actorEmail: data.email,
      createdAt: data.submittedAt,
      target: form.id,
      details: { title: form.title }
    };
  });
}

const mergeSubmissions = (current, incoming, max) =>
  newestFirst([...new Map([...current, ...incoming].map((row) => [row.id, row])).values()], max);

async function currentForms() {
  if (formsLoaded && !formsError) return forms;
  const snapshot = await getDocs(collection(ctx.db, 'forms'));
  return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
}

async function loadFormActivity(id) {
  const form = (await currentForms()).find((item) => item.id === id);
  const [snapshot, submissions] = await Promise.all([
    getDocs(query(collection(ctx.db, 'formAdminLogs'), where('target', '==', id))),
    form ? loadSubmissions(form, CARD_LOG_ROWS) : []
  ]);
  return newestFirst([...snapshot.docs.map((item) => item.data()), ...submissions], CARD_LOG_ROWS);
}

// ----------------------------------------------------------- list view ----
function renderListShell() {
  ui.view = 'list';
  root().innerHTML = `
    <div class="fm-top">
      <div class="fm-stats" id="fm-stats"></div>
      <div class="fm-top-actions">
        <button class="nav-btn" type="button" data-act="open-activity">Activity log</button>
        ${canWrite() ? `<button class="btn btn-publish" type="button" data-act="new">${ico.plus}<span>New form</span></button>` : ''}
      </div>
    </div>
    <div class="fm-toolbar">
      <div class="fb-filters" id="fm-filters" role="group" aria-label="Filter forms">
        ${[['all', 'All'], ['draft', 'Drafts'], ['published', 'Published'], ['closed', 'Closed']].map(([key, label]) =>
    `<button class="dest-btn${ui.filter === key ? ' active' : ''}" type="button" data-act="filter" data-filter="${key}">${label}</button>`).join('')}
      </div>
      <div class="search-wrap">${ico.search}<input id="fm-search" class="input-text" type="search" placeholder="Search forms or IDs…" autocomplete="off" value="${esc(ui.search)}"></div>
    </div>
    <div id="fm-grid" class="fm-grid"></div>`;
  renderListBody();
}

function renderListBody() {
  const grid = $('fm-grid');
  if (!grid) return;

  const total = forms.length;
  const drafts = forms.filter((form) => form.status === 'draft').length;
  const live = forms.filter((form) => ['live', 'soon'].includes(displayState(form).key)).length;
  const responses = forms.reduce((sum, form) => sum + (Number(form.responseCount) || 0), 0);
  $('fm-stats').innerHTML = [
    ['Forms', total], ['Live now', live], ['Drafts', drafts], ['Responses', responses]
  ].map(([label, value]) => `<div class="fm-stat"><b>${value}</b><span>${label}</span></div>`).join('');

  if (!formsLoaded) {
    grid.innerHTML = '<div class="fm-empty">Loading forms…</div>';
    return;
  }
  if (formsError) {
    grid.innerHTML = `<div class="fm-empty">Could not load forms. ${esc(formsError)}</div>`;
    return;
  }

  const needle = ui.search.trim().toLowerCase();
  const rows = forms
    .filter((form) => ui.filter === 'all' || form.status === ui.filter)
    .filter((form) => !needle || `${form.title} ${form.id} ${form.description || ''}`.toLowerCase().includes(needle))
    .sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));

  if (!rows.length) {
    grid.innerHTML = `<div class="fm-empty">${total ? 'No forms match.' : (canWrite() ? 'No forms yet. Create your first form to get started.' : 'No forms yet.')}</div>`;
    return;
  }

  grid.innerHTML = rows.map((form) => {
    const count = Number(form.responseCount) || 0;
    const max = limitOf(form);
    const percent = max ? Math.min(100, Math.round((count / max) * 100)) : 0;
    const deadline = form.deadline?.toMillis?.();
    const stateKey = displayState(form).key;
    const openable = canOpenEditor() || canRespond();
    return `<article class="fm-card fm-st-${stateKey}${openable ? '' : ' fm-card-static'}" data-id="${esc(form.id)}"${openable ? ' tabindex="0"' : ''}>
      <div class="fm-card-top">${chip(form)}<code class="fm-id" title="Form ID">${esc(form.id)}</code></div>
      <h3 class="fm-title">${esc(form.title || 'Untitled form')}</h3>
      <p class="fm-desc">${esc(form.description || 'No description')}</p>
      <div class="fm-meter">
        <div class="fm-meter-text"><b>${count}</b> ${max ? `/ ${max} ` : ''}response${count === 1 && !max ? '' : 's'}</div>
        ${max ? `<div class="fm-bar-track"><div class="fm-bar-fill${percent >= 100 ? ' full' : ''}" style="width:${percent}%"></div></div>` : ''}
      </div>
      <div class="fm-meta">
        <span class="fm-deadline fm-dl-${stateKey}">${deadline ? `Deadline ${esc(formatHkt(deadline))}` : 'No deadline'}</span>
        <span>Edited ${esc(formatHkt(form.updatedAt))}${form.updatedByName ? ` by ${esc(form.updatedByName)}` : ''}</span>
      </div>
      <div class="fm-actions">
        ${canOpenEditor() ? `<button class="nav-btn sm" type="button" data-act="edit" data-id="${esc(form.id)}">${canWrite() ? 'Edit' : 'Manage'}</button>` : ''}
        ${canRespond() ? `<button class="nav-btn sm" type="button" data-act="responses" data-id="${esc(form.id)}">Responses</button>` : ''}
        <button class="nav-btn sm" type="button" data-act="copy-link" data-id="${esc(form.id)}">${ico.copy}<span>Copy link</span></button>
        <button class="nav-btn sm fm-log-toggle" type="button" data-act="card-log" data-id="${esc(form.id)}" aria-expanded="${ui.openLogs.has(form.id)}">Activity log</button>
      </div>
      <div class="fm-logs${ui.openLogs.has(form.id) ? ' open' : ''}" data-log-for="${esc(form.id)}"><div class="fm-logs-inner">${cardLogHtml(form.id)}</div></div>
    </article>`;
  }).join('');
  ui.openLogs.forEach((id) => { if (rows.some((form) => form.id === id)) loadCardLog(id); });
}

function cardLogHtml(id) {
  const entry = cardLogs.get(id);
  if (!entry || (entry.loading && !entry.rows)) return '<p class="fm-hint">Loading…</p>';
  if (entry.error) return `<p class="fm-hint">Could not load activity. ${esc(entry.error)}</p>`;
  return formLogListHtml(entry.rows);
}

function detailText(row) {
  const details = row.details || {};
  const parts = Array.isArray(details.changes) ? [...details.changes] : [];
  if (Number.isInteger(details.rows)) parts.push(`${details.rows} response${details.rows === 1 ? '' : 's'}`);
  if (details.requestedBy) parts.push(`asked by ${details.requestedBy}`);
  return parts.join('; ');
}

function formLogListHtml(rows) {
  return rows.length
    ? `<ol class="fm-log-list">${rows.map((row) => `<li><b>${esc(ACTION_LABELS[row.action] || row.action)}</b><span>${esc(row.actorName || row.actorEmail)} · ${esc(formatHkt(row.createdAt))}</span>${detailText(row) ? `<em>${esc(detailText(row))}</em>` : ''}</li>`).join('')}</ol>`
    : '<p class="fm-hint">No activity recorded yet.</p>';
}

function paintCardLog(id) {
  const inner = document.querySelector(`.fm-logs[data-log-for="${CSS.escape(id)}"] .fm-logs-inner`);
  if (inner) inner.innerHTML = cardLogHtml(id);
}

async function loadCardLog(id, force = false) {
  const form = forms.find((item) => item.id === id);
  const revision = form?.revision ?? null;
  const count = countOf(form);
  const cached = cardLogs.get(id);
  if (cached?.loading) return;
  const current = !force && cached && !cached.error && cached.revision === revision;
  if (current && cached.count === count) return;
  cardLogs.set(id, { loading: true, revision, count, rows: cached?.rows });
  paintCardLog(id);
  try {
    const rows = current && count > cached.count
      ? mergeSubmissions(cached.rows, await loadSubmissions(form, Math.min(count - cached.count, CARD_LOG_ROWS)), CARD_LOG_ROWS)
      : await loadFormActivity(id);
    cardLogs.set(id, { revision, count, rows });
    paintCardLog(id);
    if (ui.openLogs.has(id) && countOf(forms.find((item) => item.id === id)) > count) loadCardLog(id);
    return;
  } catch (error) {
    console.error('Could not load the form log:', error);
    cardLogs.set(id, { revision, count, error: error.message || 'Unknown error' });
  }
  paintCardLog(id);
}

function toggleCardLog(id) {
  const wrap = document.querySelector(`.fm-logs[data-log-for="${CSS.escape(id)}"]`);
  if (!wrap) return;
  const open = !wrap.classList.contains('open');
  wrap.classList.toggle('open', open);
  document.querySelector(`.fm-log-toggle[data-id="${CSS.escape(id)}"]`)?.setAttribute('aria-expanded', String(open));
  if (open) { ui.openLogs.add(id); loadCardLog(id, true); } else ui.openLogs.delete(id);
}

// --------------------------------------------------------- editor model ----
function editorFromDoc(form) {
  return {
    id: form.id,
    isNew: false,
    revision: form.revision,
    status: form.status,
    responseCount: Number(form.responseCount) || 0,
    updatedByName: form.updatedByName || '',
    updatedAt: form.updatedAt || null,
    data: {
      title: form.title || '',
      description: form.description || '',
      confirmation: form.confirmation || '',
      maxResponses: Number.isInteger(form.maxResponses) ? String(form.maxResponses) : '',
      deadline: form.deadline?.toDate ? dateToHktInput(form.deadline.toDate()) : '',
      fields: structuredClone(form.fields || [])
    },
    saved: null,
    dirty: false,
    mode: 'edit',
    saving: false,
    remote: null,
    logs: null
  };
}

function newEditor() {
  return {
    id: newFormId(),
    isNew: true,
    revision: 0,
    status: 'draft',
    responseCount: 0,
    updatedByName: '',
    updatedAt: null,
    data: { title: '', description: '', confirmation: '', maxResponses: '', deadline: '', fields: [defaultField('short')] },
    saved: null,
    dirty: false,
    mode: 'edit',
    saving: false,
    remote: null,
    logs: null
  };
}

function cleanField(field) {
  const meta = FIELD_TYPES[field.type] || FIELD_TYPES.short;
  const out = {
    id: field.id,
    type: field.type,
    label: String(field.label || '').trim().slice(0, LIMITS.label),
    help: String(field.help || '').trim().slice(0, LIMITS.help),
    required: meta.display ? false : field.required === true
  };
  if (meta.choices) {
    out.options = (field.options || []).map((option) => String(option).trim().slice(0, LIMITS.option)).filter(Boolean).slice(0, LIMITS.options);
  }
  if (field.type === 'image') {
    out.maxImages = Math.min(LIMITS.maxImages, Math.max(1, Number(field.maxImages) || 1));
  }
  if (field.type === 'file') out.maxFiles = fileLimit(field);
  if (field.type === 'image' || field.type === 'file') {
    const types = parseTypes(field.allowedTypes);
    if (types.length) out.allowedTypes = types;
  }
  if (field.type === 'group') {
    const { min, max } = groupRange(field);
    out.entryName = String(field.entryName || '').trim().slice(0, LIMITS.entryName);
    out.minEntries = min;
    out.maxEntries = max;
    out.parts = (field.parts || [])
      .map((part) => ({ id: part.id, label: String(part.label || '').trim().slice(0, LIMITS.partLabel) }))
      .filter((part) => part.label)
      .slice(0, LIMITS.parts);
  }
  if (field.type === 'scale') {
    out.min = field.min === 0 ? 0 : 1;
    out.max = Math.min(10, Math.max(out.min + 1, Number(field.max) || 5));
    out.minLabel = String(field.minLabel || '').trim().slice(0, 60);
    out.maxLabel = String(field.maxLabel || '').trim().slice(0, 60);
  }
  return out;
}

// Turns the editor inputs into the document content. `errors` holds anything
// that would make the write invalid (the rules reject those as well).
function buildContent(data = editor.data) {
  const errors = [];
  const title = data.title.trim().slice(0, LIMITS.title);
  if (!title) errors.push('Give the form a title.');

  let maxResponses = null;
  if (String(data.maxResponses).trim() !== '') {
    const value = Number(data.maxResponses);
    if (!Number.isInteger(value) || value < 1 || value > LIMITS.maxResponses) {
      errors.push(`The response limit must be a whole number from 1 to ${LIMITS.maxResponses}.`);
    } else {
      maxResponses = value;
    }
  }

  let deadline = null;
  if (data.deadline) {
    const date = hktInputToDate(data.deadline);
    if (!date) errors.push('The deadline is not a valid date and time.');
    else deadline = Timestamp.fromDate(date);
  }

  return {
    errors,
    content: {
      title,
      description: data.description.trim().slice(0, LIMITS.description),
      confirmation: data.confirmation.trim().slice(0, LIMITS.confirmation),
      fields: data.fields.map(cleanField),
      maxResponses,
      deadline
    }
  };
}

const comparable = (content) => ({
  title: content.title,
  description: content.description,
  confirmation: content.confirmation,
  maxResponses: content.maxResponses,
  deadlineMs: content.deadline ? content.deadline.toMillis() : null,
  fields: content.fields
});

function describeChanges(before, after) {
  if (!before) return [];
  const out = [];
  if (before.title !== after.title) out.push(`title: "${shorten(before.title, 50)}" → "${shorten(after.title, 50)}"`);
  if (before.description !== after.description) out.push('description edited');
  if (before.confirmation !== after.confirmation) out.push('thank-you message edited');
  if (before.maxResponses !== after.maxResponses) {
    out.push(`response limit: ${before.maxResponses ?? 'none'} → ${after.maxResponses ?? 'none'}`);
  }
  if (before.deadlineMs !== after.deadlineMs) {
    out.push(`deadline: ${before.deadlineMs ? formatHkt(before.deadlineMs) : 'none'} → ${after.deadlineMs ? formatHkt(after.deadlineMs) : 'none'}`);
  }
  const oldMap = new Map(before.fields.map((field) => [field.id, field]));
  const newMap = new Map(after.fields.map((field) => [field.id, field]));
  const label = (field) => `"${shorten(field.label || FIELD_TYPES[field.type]?.name, 40)}"`;
  const added = after.fields.filter((field) => !oldMap.has(field.id));
  const removed = before.fields.filter((field) => !newMap.has(field.id));
  const edited = after.fields.filter((field) => oldMap.has(field.id) && JSON.stringify(oldMap.get(field.id)) !== JSON.stringify(field));
  const order = (list) => list.filter((field) => oldMap.has(field.id) && newMap.has(field.id)).map((field) => field.id).join(',');
  if (added.length) out.push(`added ${added.slice(0, 3).map(label).join(', ')}${added.length > 3 ? ` +${added.length - 3} more` : ''}`);
  if (removed.length) out.push(`removed ${removed.slice(0, 3).map(label).join(', ')}${removed.length > 3 ? ` +${removed.length - 3} more` : ''}`);
  if (edited.length) out.push(`edited ${edited.slice(0, 3).map(label).join(', ')}${edited.length > 3 ? ` +${edited.length - 3} more` : ''}`);
  if (order(before.fields) !== order(after.fields)) out.push('questions reordered');
  return out.slice(0, 12);
}

// ------------------------------------------------------------ persistence ----
async function persist({ status } = {}) {
  if (!editor || editor.saving) return false;
  if (status && status !== editor.status ? !canPublish() : !canWrite()) return false;
  const { content, errors } = buildContent();
  if (errors.length) {
    toast(errors[0], true);
    return false;
  }
  const targetStatus = status || editor.status;
  if (targetStatus !== 'draft') {
    const problems = checkDefinition(content);
    if (problems.length) {
      await askConfirm({
        title: 'Fix these first',
        message: problems.slice(0, 8).map((problem) => `• ${problem.message}`).join('\n'),
        hideCancel: true
      });
      const first = problems.find((problem) => problem.fieldId);
      if (first && editor.mode === 'edit') {
        document.querySelector(`.fm-q[data-qid="${CSS.escape(first.fieldId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return false;
    }
  }

  editor.saving = true;
  renderBar();
  const who = actor();
  const next = comparable(content);
  const ref = doc(ctx.db, 'forms', editor.id);
  const changes = describeChanges(editor.saved, next);

  try {
    if (editor.isNew) {
      const batch = writeBatch(ctx.db);
      batch.set(ref, {
        ...content,
        status: 'draft',
        responseCount: 0,
        revision: 1,
        createdAt: serverTimestamp(),
        createdByName: who.name,
        updatedAt: serverTimestamp(),
        updatedByName: who.name
      });
      batch.set(doc(collection(ctx.db, 'formAdminLogs')), logEntry('form.create', editor.id, { title: content.title, status: 'draft' }));
      await batch.commit();
      editor.isNew = false;
      editor.revision = 1;
      editor.status = 'draft';
    } else {
      const previousStatus = editor.status;
      await runTransaction(ctx.db, async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists()) throw new Conflict('deleted');
        const current = snapshot.data();
        if (current.revision !== editor.revision) throw new Conflict('revision');
        const update = {
          ...(canWrite() ? content : {}),
          status: targetStatus,
          revision: current.revision + 1,
          updatedAt: serverTimestamp(),
          updatedByName: who.name
        };
        if (targetStatus === 'published' && previousStatus !== 'published') update.publishedAt = serverTimestamp();
        transaction.update(ref, update);
        let action = 'form.update';
        if (targetStatus !== previousStatus) {
          action = { published: previousStatus === 'closed' ? 'form.reopen' : 'form.publish', closed: 'form.close', draft: 'form.unpublish' }[targetStatus];
        }
        const details = { title: content.title, revision: current.revision + 1, status: targetStatus };
        if (changes.length) details.changes = changes;
        transaction.set(doc(collection(ctx.db, 'formAdminLogs')), logEntry(action, editor.id, details));
      });
      editor.revision += 1;
      editor.status = targetStatus;
    }
    editor.saved = next;
    editor.dirty = false;
    editor.remote = null;
    editor.updatedByName = who.name;
    editor.updatedAt = new Date();
    editor.logs = null;
    return true;
  } catch (error) {
    if (error instanceof Conflict) {
      await handleConflict(error.message);
    } else {
      console.error('Could not save the form:', error);
      toast(`Could not save: ${error.message || 'unknown error'}`, true);
    }
    return false;
  } finally {
    editor.saving = false;
    if (ui.view === 'editor') {
      renderBar();
      renderSide();
    }
  }
}

async function handleConflict(kind) {
  if (kind === 'deleted') {
    await askConfirm({ title: 'Form no longer exists', message: 'Another admin deleted this draft, so your changes cannot be saved.', hideCancel: true });
    return;
  }
  const latest = forms.find((form) => form.id === editor.id);
  const who = latest?.updatedByName ? ` by ${latest.updatedByName}` : '';
  const loadLatest = await askConfirm({
    title: 'This form changed while you were editing',
    message: `It was saved${who} after you opened it.\n\nLoad latest: discard your edits and open the newest version.\nKeep editing: your next save replaces their version.`,
    confirmText: 'Load latest',
    cancelText: 'Keep editing'
  });
  if (loadLatest && latest) {
    openEditor(editorFromDoc(latest));
  } else if (latest) {
    editor.revision = latest.revision;
    toast('Your next save will replace the other version.');
  }
}

// ------------------------------------------------------------- editor UI ----
function openEditor(next) {
  editor = next;
  const { content } = buildContent();
  if (!editor.isNew) editor.saved = comparable(content);
  ui.view = 'editor';
  root().innerHTML = `
    <div id="fm-bar" class="fm-bar"></div>
    <div id="fm-remote" class="fm-remote hidden" role="status"></div>
    <div class="fm-editor-grid">
      <div class="fm-main" id="fm-main"></div>
      <aside class="fm-side" id="fm-side" aria-label="Form settings"></aside>
    </div>`;
  renderBar();
  renderMain();
  renderSide();
  window.scrollTo({ top: 0 });
  if (editor.isNew) $('fm-title')?.focus();
}

function renderBar() {
  const bar = $('fm-bar');
  if (!bar || !editor) return;
  const state = editor.isNew ? '<span class="fm-chip fm-chip-draft">New</span>' : chip({ ...currentDoc(), status: editor.status });
  const busy = editor.saving;
  bar.innerHTML = `
    <button class="nav-btn" type="button" data-act="back">${ico.back}<span>All forms</span></button>
    <div class="fm-bar-title">${state}<span class="fm-dirty${editor.dirty ? ' on' : ''}" id="fm-dirty">${editor.dirty ? 'Unsaved changes' : (editor.isNew ? 'Not saved yet' : 'All changes saved')}</span></div>
    <div class="subtabs fm-mode" role="tablist" aria-label="Editor mode">
      <button class="subtab${editor.mode === 'edit' ? ' active' : ''}" type="button" data-act="mode" data-mode="edit" role="tab" aria-selected="${editor.mode === 'edit'}">Edit</button>
      <button class="subtab${editor.mode === 'preview' ? ' active' : ''}" type="button" data-act="mode" data-mode="preview" role="tab" aria-selected="${editor.mode === 'preview'}">Preview</button>
    </div>
    <div class="fm-bar-actions">
      ${statusActions(busy)}
      ${canWrite() ? `<button class="nav-btn" type="button" data-act="save"${busy ? ' disabled' : ''}>${busy ? 'Saving…' : (editor.status === 'draft' ? 'Save draft' : 'Save changes')}</button>` : '<span class="fm-hint">Read only</span>'}
      ${editor.status === 'draft' && canPublish() ? `<button class="btn btn-publish" type="button" data-act="publish"${busy ? ' disabled' : ''}>Publish</button>` : ''}
    </div>`;
}

function statusActions(busy) {
  if (editor.isNew) return '';
  const count = editor.responseCount;
  const off = busy ? ' disabled' : '';
  const button = (act, label, extra = '') => `<button class="nav-btn${extra}" type="button" data-act="${act}" data-id="${esc(editor.id)}"${off}>${label}</button>`;
  const list = [];
  if (canRespond()) list.push(button('responses', `Responses <span class="fm-badge">${count}</span>`));
  if (editor.status === 'draft') {
    if (count === 0 && canWrite()) list.push(button('delete', 'Delete draft', ' nav-btn-danger'));
  } else if (canPublish()) {
    if (editor.status === 'published') {
      list.push(button('close-form', 'Close form'));
      if (count === 0) list.push(button('unpublish', 'Revert to draft'));
    } else {
      list.push(button('reopen', 'Reopen form'));
    }
  }
  return list.join('');
}

function currentDoc() {
  return forms.find((form) => form.id === editor?.id) || { status: editor?.status, maxResponses: null, responseCount: editor?.responseCount || 0 };
}

function renderMain() {
  const main = $('fm-main');
  if (!main || !editor) return;
  if (editor.mode === 'preview') {
    const { content } = buildContent();
    main.innerHTML = `<div class="fm-preview form-fields">
      <div class="fm-prev-head"><h2>${esc(content.title || 'Untitled form')}</h2>${content.description ? `<div class="fm-prev-desc">${richText(content.description)}</div>` : ''}</div>
      ${renderQuestions(content.fields, { disabled: true })}
      <div class="fm-prev-submit"><button class="btn btn-publish" type="button" disabled>Submit</button><span>Preview only. Nothing can be filled in or sent from here.</span></div>
    </div>`;
    return;
  }
  const data = editor.data;
  main.innerHTML = `
    <section class="fm-head-card">
      <label class="fm-field"><span>Title</span>
        <input id="fm-title" class="input-text fm-title-input" data-h="title" value="${esc(data.title)}" maxlength="${LIMITS.title}" placeholder="Form title">
      </label>
      <label class="fm-field"><span>Description <small>optional</small></span>
        <textarea class="input-text fm-desc-input" data-h="description" rows="9" maxlength="${LIMITS.description}" placeholder="What is this form for? Who should fill it in?">${esc(data.description)}</textarea>
      </label>
      <p class="fm-hint">Start a line with "- " for a bullet point or "&gt; " for a quote.</p>
    </section>
    <div id="fm-qlist" class="fm-qlist"></div>
    <section class="fm-add" aria-label="Add a question">
      <button class="fm-add-toggle" type="button" data-act="add-toggle" aria-expanded="false" aria-controls="fm-add-menu">${ico.plus}<span>Add question</span><small id="fm-add-count"></small></button>
      <div id="fm-add-menu" class="fm-add-menu" hidden>
        ${TYPE_GROUPS.map(([heading, types]) => `<div class="fm-add-group"><h4>${heading}</h4><div class="fm-add-grid">
          ${types.map((type) => `<button class="fm-add-btn" type="button" data-act="add-q" data-type="${type}"><span class="fm-add-ico">${TYPE_ICONS[type]}</span><span><b>${esc(FIELD_TYPES[type].name)}</b><small>${esc(FIELD_TYPES[type].hint)}</small></span></button>`).join('')}
        </div></div>`).join('')}
      </div>
    </section>`;
  renderQuestionList();
}

function lockEditor() {
  if (canWrite()) return;
  root().querySelectorAll('#fm-main :is(input, textarea, select, button), #fm-side :is(input, textarea, select), #fm-side [data-act="clear-deadline"]')
    .forEach((control) => { control.disabled = true; });
}

function renderQuestionList() {
  const list = $('fm-qlist');
  if (!list || !editor) return;
  const fields = editor.data.fields;
  let number = 0;
  list.innerHTML = fields.length
    ? fields.map((field, index) => {
      const meta = FIELD_TYPES[field.type];
      if (!meta.display) number += 1;
      return questionCard(field, index, fields.length, meta.display ? 'Section heading' : `Question ${number}`);
    }).join('')
    : '<div class="fm-empty">No questions yet. Press Add question to start.</div>';
  const counter = $('fm-add-count');
  if (counter) counter.textContent = `${fields.length} of ${LIMITS.fields}`;
  const toggle = document.querySelector('.fm-add-toggle');
  if (toggle) toggle.disabled = fields.length >= LIMITS.fields;
  lockEditor();
}

function setAddMenu(open) {
  const menu = $('fm-add-menu');
  if (!menu) return;
  menu.hidden = !open;
  document.querySelector('.fm-add-toggle')?.setAttribute('aria-expanded', String(open));
  if (open) menu.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

const GROUPED_TYPES = new Set(UPLOAD_TYPE_GROUPS.flatMap(([, options]) => options.flat()));

function selectedTypes(field) {
  const types = parseTypes(field.allowedTypes);
  return !types.length && field.type === 'image' ? IMAGE_TYPES : types;
}

const otherTypesText = (types) => typeList(types.filter((type) => !GROUPED_TYPES.has(type)));

function uploadSummary(field) {
  const types = selectedTypes(field);
  const media = formatBytes(LIMITS.mediaBytes);
  const raw = formatBytes(LIMITS.rawBytes);
  if (uploadKind(types) === 'image') {
    return `Accepts ${typeList(types)}, up to ${raw} each. Students see previews, and photos are saved as JPG with location data removed.`;
  }
  const mixed = types.some((type) => IMAGE_TYPES.includes(type))
    ? ' Images mixed with other types are kept as uploaded, with no previews and no location data removal.'
    : '';
  return `Accepts ${types.length ? typeList(types) : 'any file type'}. Audio and video up to ${media} each, everything else up to ${raw}. You download them from Responses.${mixed}`;
}

function uploadEditorHtml(field) {
  const types = selectedTypes(field);
  const max = uploadLimit(field);
  return `<div class="fm-config fm-upload">
      <label>Files per student <select class="select-input" data-f="maxUploads">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}"${max === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      <p>Restrict to these file types. Leave all unticked to accept any file.</p>
      ${UPLOAD_TYPE_GROUPS.map(([name, options]) => `<div class="fm-types" role="group" aria-label="${name}">
        <span class="fm-types-name">${name}</span>
        ${options.map((extensions) => `<label class="fm-type"><input type="checkbox" data-f="typeToggle" value="${extensions.join(',')}"${extensions.some((type) => types.includes(type)) ? ' checked' : ''}><span>${extensions.map((type) => `.${type}`).join(' / ')}</span></label>`).join('')}
      </div>`).join('')}
      <label>Other types <input class="input-text" data-f="otherTypes" value="${esc(otherTypesText(types))}" placeholder="e.g. .psd, .mscz"></label>
      <p class="fm-types-sum" role="status">${esc(uploadSummary(field))}</p>
    </div>`;
}

function setUpload(field, types, max) {
  field.allowedTypes = types;
  field.type = uploadKind(types);
  delete field.maxImages;
  delete field.maxFiles;
  delete field.otherTypes;
  field[field.type === 'image' ? 'maxImages' : 'maxFiles'] = max;
}

function updateUploadTypes(card, field) {
  const ticked = [...card.querySelectorAll('[data-f="typeToggle"]:checked')].flatMap((input) => input.value.split(','));
  const other = card.querySelector('[data-f="otherTypes"]');
  const types = parseTypes([...ticked, ...parseTypes(other.value)]);
  setUpload(field, types, uploadLimit(field));
  card.querySelectorAll('[data-f="typeToggle"]').forEach((input) => {
    input.checked = input.value.split(',').some((type) => types.includes(type));
  });
  other.value = otherTypesText(types);
  card.querySelector('.fm-types-sum').textContent = uploadSummary(field);
}

function questionCard(field, index, total, heading) {
  const meta = FIELD_TYPES[field.type];
  const display = Boolean(meta.display);
  let body = '';
  if (meta.choices) {
    const options = field.options || [];
    body = `<ol class="fm-opts fm-opts-${field.type}">${options.map((option, i) => `
      <li><span class="fm-opt-mark"></span>
        <input class="input-text" data-opt="${i}" value="${esc(option)}" maxlength="${LIMITS.option}" placeholder="Option ${i + 1}" aria-label="Option ${i + 1}">
        <button class="fm-x" type="button" data-act="opt-del" data-i="${i}" aria-label="Remove option"${options.length <= 1 ? ' disabled' : ''}>×</button>
      </li>`).join('')}</ol>
      <button class="nav-btn sm" type="button" data-act="opt-add"${options.length >= LIMITS.options ? ' disabled' : ''}>${ico.plus}<span>Add option</span></button>`;
  } else if (field.type === 'scale') {
    const min = field.min === 0 ? 0 : 1;
    const max = Number.isInteger(field.max) ? field.max : 5;
    body = `<div class="fm-scale-cfg">
      <select class="select-input" data-f="min" aria-label="Scale starts at"><option value="0"${min === 0 ? ' selected' : ''}>0</option><option value="1"${min === 1 ? ' selected' : ''}>1</option></select>
      <span>to</span>
      <select class="select-input" data-f="max" aria-label="Scale ends at">${[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<option value="${n}"${max === n ? ' selected' : ''}>${n}</option>`).join('')}</select>
      <input class="input-text" data-f="minLabel" value="${esc(field.minLabel || '')}" maxlength="60" placeholder="Label for lowest (optional)" aria-label="Label for lowest">
      <input class="input-text" data-f="maxLabel" value="${esc(field.maxLabel || '')}" maxlength="60" placeholder="Label for highest (optional)" aria-label="Label for highest">
    </div>`;
  } else if (field.type === 'image' || field.type === 'file') {
    body = uploadEditorHtml(field);
  } else if (field.type === 'group') {
    body = groupEditorHtml(field);
  } else if (!display) {
    const faux = { short: 'Short answer text', paragraph: 'Long answer text', date: 'Day / Month / Year' }[field.type];
    body = `<div class="fm-faux">${esc(faux)}</div>`;
  }
  return `<article class="fm-q" data-type="${esc(field.type)}" data-qid="${esc(field.id)}">
    <header class="fm-q-head">
      <h4 class="fm-q-title">${heading}</h4>
      <select class="select-input fm-q-type" data-f="type" aria-label="Question type">${Object.entries(FIELD_TYPES).filter(([, info]) => !info.hidden).map(([type, info]) => `<option value="${type}"${(field.type === 'image' ? 'file' : field.type) === type ? ' selected' : ''}>${esc(info.name)}</option>`).join('')}</select>
    </header>
    <label class="fm-field"><span>${display ? 'Heading' : 'Question'}</span>
      <input class="input-text fm-q-label" data-f="label" value="${esc(field.label)}" maxlength="${LIMITS.label}" placeholder="${display ? 'Section title' : 'Type your question'}">
    </label>
    <label class="fm-field"><span>Description <small>optional</small></span>
      <textarea class="input-text fm-q-help" data-f="help" rows="4" maxlength="${LIMITS.help}" placeholder="${display ? 'Text shown under the heading' : 'Extra details or instructions for students'}">${esc(field.help || '')}</textarea>
    </label>
    ${body ? `<div class="fm-q-body">${display ? '' : '<span class="fm-q-sub">Answer</span>'}${body}</div>` : ''}
    <footer class="fm-q-foot">
      <div class="fm-q-tools">
        <button class="fm-icon-btn" type="button" data-act="q-up" title="Move up" aria-label="Move up"${index === 0 ? ' disabled' : ''}>${ico.up}</button>
        <button class="fm-icon-btn" type="button" data-act="q-down" title="Move down" aria-label="Move down"${index === total - 1 ? ' disabled' : ''}>${ico.down}</button>
        <button class="fm-icon-btn" type="button" data-act="q-dup" title="Duplicate" aria-label="Duplicate"${total >= LIMITS.fields ? ' disabled' : ''}>${ico.copy}</button>
        <button class="fm-icon-btn danger" type="button" data-act="q-del" title="Delete" aria-label="Delete">${ico.trash}</button>
      </div>
      ${display ? '' : `<label class="fm-switch"><input type="checkbox" data-f="required"${field.required ? ' checked' : ''}><span class="fm-switch-ui"></span><span>Required</span></label>`}
    </footer>
  </article>`;
}

function groupSummary(field) {
  const { min, max } = groupRange(field);
  const boxes = (field.parts || []).filter((part) => String(part.label || '').trim()).length;
  const name = String(field.entryName || '').trim().toLowerCase() || 'entry';
  return `Each response lists ${min === max ? min : `${min} to ${max}`} entries, with ${boxes} box${boxes === 1 ? '' : 'es'} per ${name}.`;
}

function groupEditorHtml(field) {
  const { min, max } = groupRange(field);
  const parts = field.parts || [];
  const full = parts.length >= LIMITS.parts;
  const used = new Set(parts.map((part) => String(part.label || '').trim().toLowerCase()));
  const numbers = (from, selected) => Array.from({ length: LIMITS.entries - from + 1 }, (_, i) => from + i)
    .map((n) => `<option value="${n}"${selected === n ? ' selected' : ''}>${n}</option>`).join('');
  return `<div class="fm-group">
    <div class="fm-group-range">
      <label>Each one is called <input class="input-text" data-f="entryName" value="${esc(field.entryName || '')}" maxlength="${LIMITS.entryName}" placeholder="Member"></label>
      <label>At least <select class="select-input" data-f="minEntries">${numbers(1, min)}</select></label>
      <label>At most <select class="select-input" data-f="maxEntries">${numbers(min, max)}</select></label>
    </div>
    <h4>Boxes to fill in for each one</h4>
    <ol class="fm-parts">${parts.map((part, i) => `
      <li><span>${i + 1}</span><input class="input-text" data-part="${i}" value="${esc(part.label)}" maxlength="${LIMITS.partLabel}" placeholder="Box name" aria-label="Box ${i + 1}">
      <button class="fm-x" type="button" data-act="part-del" data-i="${i}" aria-label="Remove box"${parts.length <= 1 ? ' disabled' : ''}>×</button></li>`).join('')}
    </ol>
    <div class="fm-chips">
      <button class="nav-btn sm" type="button" data-act="part-add"${full ? ' disabled' : ''}>${ico.plus}<span>Add box</span></button>
      ${full ? '' : PART_SUGGESTIONS.filter((label) => !used.has(label.toLowerCase())).map((label) => `<button class="fm-chip-add" type="button" data-act="part-suggest" data-label="${esc(label)}">+ ${esc(label)}</button>`).join('')}
    </div>
    <p class="fm-group-sum">${esc(groupSummary(field))}</p>
  </div>`;
}

function renderSide() {
  const side = $('fm-side');
  if (!side || !editor) return;
  const data = editor.data;
  const saved = !editor.isNew;
  side.innerHTML = `
    <section class="fm-panel">
      <h3>Settings</h3>
      <label class="fm-label" for="fm-max">Response limit</label>
      <input id="fm-max" class="input-text" type="number" inputmode="numeric" min="1" max="${LIMITS.maxResponses}" step="1" data-s="maxResponses" value="${esc(data.maxResponses)}" placeholder="No limit">
      <p class="fm-hint">The form closes by itself once this many students have submitted.</p>
      <label class="fm-label" for="fm-deadline">Deadline <span>(Hong Kong time)</span></label>
      <div class="fm-row">
        <input id="fm-deadline" class="input-text" type="datetime-local" data-s="deadline" value="${esc(data.deadline)}">
        <button class="nav-btn sm" type="button" data-act="clear-deadline">Clear</button>
      </div>
      <p class="fm-hint" id="fm-deadline-hint"></p>
      <label class="fm-label" for="fm-confirmation">Thank-you message</label>
      <textarea id="fm-confirmation" class="input-text" rows="3" maxlength="${LIMITS.confirmation}" data-s="confirmation" placeholder="Shown after a student submits (optional)">${esc(data.confirmation)}</textarea>
    </section>

    ${saved ? `<section class="fm-panel">
      <h3>Student link</h3>
      <div class="fm-row"><input class="input-text fm-link" id="fm-link" readonly value="${esc(formUrl(editor.id))}" aria-label="Student link"><button class="nav-btn sm" type="button" data-act="copy-editor-link">${ico.copy}<span>Copy</span></button></div>
      <p class="fm-hint">${editor.status === 'published' ? 'Share this link with students. It is not listed anywhere on the website.' : 'Students can only open it once the form is published.'}</p>
    </section>

` : ''}`;
  updateDeadlineHint();
  lockEditor();
}

function updateDeadlineHint() {
  const hint = $('fm-deadline-hint');
  if (!hint || !editor) return;
  const date = hktInputToDate(editor.data.deadline);
  if (!date) { hint.textContent = 'No deadline. The form stays open until it is full or you close it.'; return; }
  hint.textContent = `Closes ${formatHkt(date.getTime())} (${relativeTo(date.getTime())}).${date.getTime() < Date.now() ? ' This is in the past, so the form would be closed.' : ''}`;
}

function markDirty() {
  if (!editor) return;
  editor.dirty = true;
  const note = $('fm-dirty');
  if (note) {
    note.textContent = 'Unsaved changes';
    note.classList.add('on');
  }
}

const fieldOf = (id) => editor?.data.fields.find((field) => field.id === id);

function focusQuestion(id, selector = '.fm-q-label') {
  const card = document.querySelector(`.fm-q[data-qid="${CSS.escape(id)}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.querySelector(selector)?.focus({ preventScroll: true });
}

async function leaveEditor() {
  if (editor?.dirty) {
    const discard = await askConfirm({
      title: 'Discard unsaved changes?',
      message: 'You have changes that have not been saved.',
      confirmText: 'Discard',
      cancelText: 'Keep editing',
      danger: true
    });
    if (!discard) return false;
  }
  editor = null;
  return true;
}

async function runStatusChange(status, { title, message, confirmText, danger = false, log }) {
  if (!(await askConfirm({ title, message, confirmText, danger }))) return;
  if (editor.isNew) {
    if (!(await persist())) return;
  }
  if (await persist({ status })) toast(log);
}

async function publishFlow() {
  const { content, errors } = buildContent();
  if (errors.length) { toast(errors[0], true); return; }
  const problems = checkDefinition(content);
  if (problems.length) {
    await persist({ status: 'published' });
    return;
  }
  const max = content.maxResponses ? `up to ${content.maxResponses} students` : 'any number of students';
  const when = content.deadline ? ` until ${formatHkt(content.deadline.toMillis())}` : '';
  if (!(await askConfirm({
    title: 'Publish this form?',
    message: `Students with the link can fill it in right away: ${max}${when}. Each student can submit once and cannot edit their answers.`,
    confirmText: 'Publish'
  }))) return;
  if (editor.isNew && !(await persist())) return;
  if (await persist({ status: 'published' })) {
    toast('Form published.');
    const link = await askConfirm({
      title: 'Form is live',
      message: formUrl(editor.id),
      confirmText: 'Copy link',
      cancelText: 'Done'
    });
    if (link) toast((await copyText(formUrl(editor.id))) ? 'Link copied.' : 'Could not copy the link.', false);
  }
}

async function deleteDraft() {
  if (!(await askConfirm({
    title: 'Delete this draft?',
    message: 'The draft is removed permanently. Only drafts without responses can be deleted. The deletion is recorded in the activity log.',
    confirmText: 'Delete',
    danger: true
  }))) return;
  try {
    const batch = writeBatch(ctx.db);
    batch.delete(doc(ctx.db, 'forms', editor.id));
    batch.set(doc(collection(ctx.db, 'formAdminLogs')), logEntry('form.delete', editor.id, { title: editor.data.title.trim().slice(0, 200) || 'Untitled form' }));
    await batch.commit();
    editor.dirty = false;
    editor = null;
    renderListShell();
    toast('Draft deleted.');
  } catch (error) {
    console.error('Could not delete the draft:', error);
    toast(`Could not delete: ${error.message}`, true);
  }
}

async function openResponses(id) {
  const form = forms.find((item) => item.id === id);
  if (!form || !canRespond()) return;
  if (ui.view === 'editor' && !(await leaveEditor())) return;
  closeResponseModal();
  ui.view = 'responses';
  resp = { formId: id, form, rows: null, error: '', search: '', mode: 'person', qIndex: 0 };
  renderResponsesShell();
  addDoc(collection(ctx.db, 'formAdminLogs'), logEntry('form.responses.view', id, { title: String(form.title || '').slice(0, 200) }))
    .catch((error) => console.error('Could not log the responses view:', error));
  await loadResponses();
}

async function loadResponses({ quiet = false } = {}) {
  if (!resp) return;
  const target = resp;
  if (!quiet) {
    target.rows = null;
    target.error = '';
    renderResponsesBody();
  }
  try {
    const snapshot = await getDocs(query(collection(ctx.db, 'forms', target.formId, 'responses'), orderBy('submittedAt', 'asc'), limit(2000)));
    if (resp !== target) return;
    target.rows = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
    target.error = '';
  } catch (error) {
    console.error('Could not load responses:', error);
    if (resp !== target || (quiet && target.rows)) return;
    target.error = error.message || 'Unknown error';
  }
  renderResponsesBody();
}

function responseColumns() {
  const columns = (resp.form.fields || []).filter((field) => field.type !== 'section').map((field) => ({ id: field.id, label: field.label }));
  const known = new Set(columns.map((column) => column.id));
  for (const row of resp.rows || []) {
    for (const answer of row.answers || []) {
      if (!known.has(answer.id)) {
        known.add(answer.id);
        columns.push({ id: answer.id, label: `(removed) ${answer.label}` });
      }
    }
  }
  return columns;
}

function renderResponsesShell() {
  const form = resp.form;
  root().innerHTML = `
    <div class="fm-bar">
      <button class="nav-btn" type="button" data-act="back">${ico.back}<span>All forms</span></button>
      <div class="fm-bar-title"><strong class="fm-bar-name">${esc(form.title)}</strong>${chip(form)}</div>
      <div class="fm-bar-actions">
        ${canOpenEditor() ? `<button class="nav-btn" type="button" data-act="edit" data-id="${esc(form.id)}">${canWrite() ? 'Edit form' : 'Manage form'}</button>` : ''}
        <button class="nav-btn" type="button" data-act="resp-refresh">Refresh</button>
        ${(form.fields || []).some((field) => field.type === 'file' || field.type === 'image') ? '<button class="nav-btn" type="button" data-act="resp-files">Download files</button>' : ''}
        <button class="btn btn-publish" type="button" data-act="resp-export">Export CSV</button>
      </div>
    </div>
    <div class="fm-stats" id="fm-resp-stats"></div>
    <div class="fm-resp-modebar">
      <div class="subtabs" role="tablist" aria-label="View responses">
        <button class="subtab${resp.mode === 'person' ? ' active' : ''}" type="button" role="tab" data-act="resp-mode" data-mode="person" aria-selected="${resp.mode === 'person'}">By person</button>
        <button class="subtab${resp.mode === 'question' ? ' active' : ''}" type="button" role="tab" data-act="resp-mode" data-mode="question" aria-selected="${resp.mode === 'question'}">By question</button>
      </div>
    </div>
    <div class="fm-toolbar" id="fm-resp-toolbar">
      <div class="search-wrap">${ico.search}<input id="fm-resp-search" class="input-text" type="search" placeholder="Search name, email, student ID, class &amp; number (11a 23), nickname, teacher or answers…" autocomplete="off" value="${esc(resp.search || '')}"></div>
      <span class="fm-count" id="fm-resp-count-text"></span>
    </div>
    <div class="fm-table-wrap" id="fm-person-view"><table class="fm-table"><thead id="fm-resp-head"></thead><tbody id="fm-resp-body"></tbody></table></div>
    <div id="fm-question-view" class="fm-qview" hidden></div>
    <p class="log-note">Use <b>By person</b> to open one student's full response, or <b>By question</b> to see every answer to one question. Responses are read-only: students cannot edit them and admins cannot change them. Opening and exporting this list is recorded in the activity log.</p>`;
  renderResponsesBody();
}

function renderResponsesBody() {
  if (!resp || !$('fm-resp-body')) return;
  const form = resp.form;
  const rows = resp.rows;
  const max = limitOf(form);
  const count = Number(form.responseCount) || 0;
  const last = rows?.length ? rows[rows.length - 1].submittedAt : null;
  $('fm-resp-stats').innerHTML = [
    ['Responses', count],
    ['Limit', max ?? 'None'],
    ['Spots left', max === null ? '—' : Math.max(0, max - count)],
    ['Latest', last ? formatHkt(last) : '—']
  ].map(([label, value]) => `<div class="fm-stat"><b${String(value).length > 8 ? ' style="font-size:1rem"' : ''}>${esc(value)}</b><span>${label}</span></div>`).join('');

  const head = $('fm-resp-head');
  const body = $('fm-resp-body');
  const personMode = resp.mode !== 'question';
  $('fm-person-view').hidden = !personMode;
  $('fm-resp-toolbar').hidden = !personMode;
  $('fm-question-view').hidden = personMode;
  if (!personMode) {
    renderQuestionView();
    return;
  }
  if (resp.error) {
    head.innerHTML = '';
    body.innerHTML = `<tr><td class="fm-empty-cell">Could not load responses. ${esc(resp.error)}</td></tr>`;
    return;
  }
  if (!rows) {
    head.innerHTML = '';
    body.innerHTML = '<tr><td class="fm-empty-cell">Loading responses…</td></tr>';
    return;
  }

  head.innerHTML = '<tr><th>#</th><th>Student</th><th>Submitted (HKT)</th><th></th></tr>';

  const matchesQuery = studentSearch(resp.search || '');
  const visible = rows.map((row, index) => ({ row, index }))
    .filter(({ row }) => matchesQuery([row.email], [row.name, ...(row.answers || []).map((answer) => formatAnswer(answer.value, answer.parts))]));

  $('fm-resp-count-text').textContent = rows.length >= 2000
    ? `Showing the first 2000 responses`
    : `${visible.length} of ${rows.length} shown`;

  if (!visible.length) {
    body.innerHTML = `<tr><td class="fm-empty-cell" colspan="4">${rows.length ? 'No responses match.' : 'No responses yet.'}</td></tr>`;
    return;
  }
  body.innerHTML = visible.map(({ row, index }) => `<tr class="fm-trow" data-rid="${esc(row.id)}">
    <td>${index + 1}</td>
    <td><div class="fm-resp-user">${esc(row.name || '—')}</div><div class="fm-resp-email">${esc(row.email || '—')}</div></td>
    <td class="fm-resp-time">${esc(formatHkt(row.submittedAt))}</td>
    <td class="fm-resp-act"><button class="nav-btn sm" type="button" data-act="resp-view" data-rid="${esc(row.id)}">View</button></td>
  </tr>`).join('');
}

// ------------------------------------------------------ by-question view ----
function questionList() {
  const list = [];
  for (const field of resp.form.fields || []) {
    if (field.type === 'section') continue;
    list.push({ id: field.id, label: field.label || 'Untitled question', field, removed: false });
  }
  const known = new Set(list.map((item) => item.id));
  for (const row of resp.rows || []) {
    for (const answer of row.answers || []) {
      if (!known.has(answer.id)) {
        known.add(answer.id);
        list.push({ id: answer.id, label: answer.label || 'Removed question', field: null, removed: true });
      }
    }
  }
  return list;
}

const hasValue = (value) => (Array.isArray(value) ? value.length > 0 : String(value ?? '').trim() !== '');

function questionChoices(item, answered) {
  const field = item.field;
  if (answered.some(({ value }) => Array.isArray(value) && value.some((entry) => typeof entry === 'object'))) return null;
  let labels = [];
  if (field && FIELD_TYPES[field.type]?.choices) labels = (field.options || []).map(String);
  else if (field?.type === 'scale') {
    for (let n = Number(field.min); n <= Number(field.max); n += 1) labels.push(String(n));
  } else if (!field) {
    labels = [];
  } else {
    return null;
  }
  const counts = new Map(labels.map((label) => [label, 0]));
  let extra = 0;
  for (const { value } of answered) {
    for (const part of (Array.isArray(value) ? value : [value])) {
      const key = String(part);
      if (counts.has(key)) counts.set(key, counts.get(key) + 1);
      else { counts.set(key, 1); extra += 1; }
    }
  }
  if (!field && !extra && !counts.size) return null;
  return [...counts.entries()].map(([label, count], index) => ({ label, count, removed: index >= labels.length }));
}

function renderQuestionView() {
  const box = $('fm-question-view');
  if (!box) return;
  if (resp.error) { box.innerHTML = `<div class="fm-empty">Could not load responses. ${esc(resp.error)}</div>`; return; }
  if (!resp.rows) { box.innerHTML = '<div class="fm-empty">Loading responses…</div>'; return; }
  const questions = questionList();
  if (!questions.length) { box.innerHTML = '<div class="fm-empty">This form has no questions.</div>'; return; }
  if (!resp.rows.length) { box.innerHTML = '<div class="fm-empty">No responses yet.</div>'; return; }

  resp.qIndex = Math.max(0, Math.min(resp.qIndex || 0, questions.length - 1));
  const item = questions[resp.qIndex];
  const answered = [];
  resp.rows.forEach((row, index) => {
    const answer = (row.answers || []).find((entry) => entry.id === item.id);
    if (answer && hasValue(answer.value)) answered.push({ row, index, value: answer.value });
  });
  const skipped = resp.rows.length - answered.length;
  const choices = questionChoices(item, answered);
  const type = item.field ? (FIELD_TYPES[item.field.type]?.name || item.field.type) : 'Removed from form';
  const mostly = choices ? Math.max(1, ...choices.map((choice) => choice.count)) : 1;

  const chart = choices && choices.length ? `<div class="fm-chart" role="list">${choices.map((choice) => {
    const percent = answered.length ? Math.round((choice.count / answered.length) * 100) : 0;
    return `<div class="fm-chart-row" role="listitem">
      <div class="fm-chart-label" title="${esc(choice.label)}">${esc(choice.label)}${choice.removed ? '<span class="fm-resp-removed-tag">Removed option</span>' : ''}</div>
      <div class="fm-chart-track"><div class="fm-chart-fill" style="width:${Math.round((choice.count / mostly) * 100)}%"></div></div>
      <div class="fm-chart-num"><b>${choice.count}</b> <span>${percent}%</span></div>
    </div>`;
  }).join('')}</div>` : '';

  const list = answered.length
    ? answered.map(({ row, index, value }) => `<button class="fm-qans" type="button" data-act="resp-view" data-rid="${esc(row.id)}">
        <span class="fm-qans-who"><b>${esc(row.name || '—')}</b><span>${esc(row.email || '')}</span></span>
        <span class="fm-qans-text">${Array.isArray(value) && value.length && value.every(isFormImageId)
        ? `<span class="img-grid mini">${imageGridHtml(value)}</span>`
        : esc(formatAnswer(value, item.field?.parts || row.answers.find((entry) => entry.id === item.id)?.parts))}</span>
        <span class="fm-qans-num">#${index + 1}</span>
      </button>`).join('')
    : '<div class="fm-empty">Nobody answered this question.</div>';

  box.innerHTML = `
    <div class="fm-qnav">
      <button class="nav-btn sm" type="button" data-act="q-step" data-step="-1"${resp.qIndex === 0 ? ' disabled' : ''} aria-label="Previous question">${ico.back}</button>
      <select class="select-input" id="fm-q-pick" aria-label="Choose a question">
        ${questions.map((q, i) => `<option value="${i}"${i === resp.qIndex ? ' selected' : ''}>${i + 1}. ${esc(shorten(q.label, 90))}</option>`).join('')}
      </select>
      <button class="nav-btn sm" type="button" data-act="q-step" data-step="1"${resp.qIndex === questions.length - 1 ? ' disabled' : ''} aria-label="Next question">${ico.back.replace('<svg', '<svg style="transform:rotate(180deg)"')}</button>
      <span class="fm-count">${resp.qIndex + 1} of ${questions.length}</span>
    </div>
    <section class="fm-qcard">
      <h3 class="fm-qtitle">${esc(item.label)}${item.field?.required ? ' <span class="fm-req">*</span>' : ''}</h3>
      ${item.field?.help ? `<div class="fm-qhelp">${richText(item.field.help)}</div>` : ''}
      <div class="fm-pills"><span class="fm-pill">${esc(type)}</span><span class="fm-pill">${answered.length} response${answered.length === 1 ? '' : 's'}</span>${skipped ? `<span class="fm-pill warn">${skipped} skipped</span>` : ''}</div>
      ${chart}
      <h4 class="fm-qsub">${choices ? 'Who chose what' : 'Answers'}</h4>
      <div class="fm-qans-list">${list}</div>
    </section>`;
  hydrateImages(box, imageToken);
}

function answerHtml(field, answer) {
  const value = answer?.value;
  if (!hasValue(value)) return '<p class="fm-ans-none">No answer</p>';
  if (Array.isArray(value)) {
    if (value.every(isFormImageId)) return `<div class="img-grid">${imageGridHtml(value)}</div>`;
    if (value.every(isFormFile)) return `<ul class="file-list">${value.map((file) => fileRowHtml(file, { disabled: true })).join('')}</ul>`;
    if (value.every((entry) => entry && typeof entry === 'object')) {
      const parts = answer.parts?.length ? answer.parts : (field?.parts || []);
      const columns = parts.length ? parts : Object.keys(value[0]).map((id) => ({ id, label: id }));
      return `<div class="fm-ans-scroll"><table class="fm-ans-table">
        <thead><tr><th>#</th>${columns.map((part) => `<th>${esc(part.label)}</th>`).join('')}</tr></thead>
        <tbody>${value.map((entry, i) => `<tr><td>${i + 1}</td>${columns.map((part) => `<td>${esc(entry[part.id] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>`;
    }
    return `<ul class="fm-ans-chips">${value.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`;
  }
  const scale = field?.type === 'scale';
  const ends = scale ? [field.minLabel && `${field.min} = ${field.minLabel}`, field.maxLabel && `${field.max} = ${field.maxLabel}`].filter(Boolean).join(', ') : '';
  return `<p class="fm-ans-text">${esc(value)}${scale ? ` <small>out of ${esc(field.max)}</small>` : ''}</p>${ends ? `<p class="fm-ans-note">${esc(ends)}</p>` : ''}`;
}

function answerSheet(form, row) {
  const answers = new Map((row.answers || []).map((answer) => [answer.id, answer]));
  const known = new Set((form.fields || []).map((field) => field.id));
  let number = 0;
  const item = (label, body, mark, tag = '') => `<li class="fm-ans">
    <span class="fm-ans-num">${mark}</span>
    <div class="fm-ans-main"><h3>${esc(label)}${tag}</h3>${body}</div>
  </li>`;
  const current = (form.fields || []).map((field) => {
    if (field.type === 'section') return `<li class="fm-ans-section">${esc(field.label)}</li>`;
    number += 1;
    return item(field.label || 'Untitled question', answerHtml(field, answers.get(field.id)), number);
  });
  const removed = (row.answers || []).filter((answer) => !known.has(answer.id))
    .map((answer) => item(answer.label || 'Removed question', answerHtml(null, answer), '×', '<span class="fm-resp-removed-tag">Removed from form</span>'));
  return `<ol class="fm-ans-list form-fields">${current.join('')}${removed.join('')}</ol>`;
}

function openResponseModal(rowId) {
  if (!resp?.rows) return;
  const index = resp.rows.findIndex((item) => item.id === rowId);
  if (index < 0) return;

  const row = resp.rows[index];
  const form = resp.form;
  const dialog = $('forms-response-modal');
  const body = $('fm-resp-dlg-body');
  if (!dialog || !body) return;

  const whoName = row.name || row.email || 'Respondent';
  $('fm-resp-dlg-title').textContent = `${whoName} · Response #${index + 1} of ${resp.rows.length}`;
  const prevBtn = $('fm-resp-prev');
  const nextBtn = $('fm-resp-next');
  if (prevBtn) { prevBtn.disabled = index === 0; prevBtn.dataset.rid = resp.rows[index - 1]?.id || ''; }
  if (nextBtn) { nextBtn.disabled = index === resp.rows.length - 1; nextBtn.dataset.rid = resp.rows[index + 1]?.id || ''; }
  $('fm-resp-dlg-sub').textContent = [row.responseId, row.email, formatHkt(row.submittedAt)].filter(Boolean).join(' · ');

  const changed = Number.isInteger(row.formRevision) && Number.isInteger(form.revision) && row.formRevision !== form.revision;

  body.innerHTML = `<div class="fm-resp-wrap">
    <p class="fm-ans-form">${esc(form.title || 'Untitled form')}</p>
    ${changed ? `<p class="fm-ans-warn">Submitted on revision ${row.formRevision}. The form is now on revision ${form.revision}.</p>` : ''}
    ${answerSheet(form, row)}
    <div class="fm-resp-actions">
      <button class="fm-resp-return-btn" type="button" data-act="resp-close">${ico.back}<span>Return to responses</span></button>
    </div>
  </div>`;

  hydrateImages(body, imageToken);
  document.body.classList.add('fm-modal-open');
  if (!dialog.open) dialog.showModal();
  body.scrollTop = 0;
  $('fm-resp-back-top')?.focus();
}

function closeResponseModal() {
  const dialog = $('forms-response-modal');
  if (dialog?.open) dialog.close();
  document.body.classList.remove('fm-modal-open');
}

const ZIP_PART_BYTES = 1024 * 1024 * 1024;
const IMAGE_EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const safeName = (value, fallback) => String(value || '')
  .replace(/[\u0000-\u001f\\/:*?"<>|]+/g, '_')
  .replace(/^[\s.]+|[\s.]+$/g, '')
  .slice(0, 120) || fallback;

function uniqueName(name, used) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${stem} (${n})${extension}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

function uploadsBySubmitter() {
  const nameCounts = new Map();
  const baseName = (row) => safeName(row.name || row.email, 'Unknown');
  for (const row of resp.rows) {
    const key = baseName(row).toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }
  const folders = new Set();
  return resp.rows.flatMap((row) => {
    const uploads = (row.answers || []).flatMap((answer, question) => (Array.isArray(answer.value) ? answer.value : [])
      .filter((value) => isFormFile(value) || isFormImageId(value))
      .map((value, index) => ({ value, label: `${safeName(answer.label, `question ${question + 1}`).slice(0, 60)} ${index + 1}` })));
    if (!uploads.length) return [];
    let folder = baseName(row);
    if (nameCounts.get(folder.toLowerCase()) > 1) folder = `${folder} (${safeName(String(row.email || row.id).split('@')[0], row.id)})`;
    folder = uniqueName(folder, folders);
    const names = new Set();
    return uploads.map((upload) => ({ ...upload, folder, names }));
  });
}

function saveZip(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

let downloading = false;
async function downloadAllFiles() {
  if (downloading) { toast('A download is already being prepared.'); return; }
  if (!resp?.rows) { toast('Responses are still loading.', true); return; }
  const uploads = uploadsBySubmitter();
  if (!uploads.length) { toast('No files have been uploaded yet.', true); return; }
  const baseName = `aurora-form-${resp.formId}-files`;
  downloading = true;
  toast(`Preparing ${uploads.length} file${uploads.length === 1 ? '' : 's'}. Keep this tab open.`);
  let entries = [];
  let bytes = 0;
  let part = 0;
  const failed = [];
  try {
    const flush = async (last) => {
      if (!entries.length) return;
      part += 1;
      saveZip(await buildZip(entries), last && part === 1 ? `${baseName}.zip` : `${baseName}-part${part}.zip`);
      entries = [];
      bytes = 0;
    };
    for (const { value, label, folder, names } of uploads) {
      try {
        const blob = await fetchUploadBlob(value, imageToken);
        const fileName = typeof value === 'string'
          ? `${label}.${IMAGE_EXTENSIONS[blob.type] || 'jpg'}`
          : safeName(value.name || value.id.split('/').pop(), label);
        if (bytes && bytes + blob.size > ZIP_PART_BYTES) await flush(false);
        entries.push({ name: `${folder}/${uniqueName(fileName, names)}`, blob });
        bytes += blob.size;
      } catch (error) {
        console.error('File download failed:', error);
        failed.push(`${folder}/${typeof value === 'string' ? label : value.name}`);
      }
    }
    if (failed.length && (entries.length || part)) {
      entries.push({ name: '_not_downloaded.txt', blob: new Blob([failed.join('\r\n')], { type: 'text/plain' }) });
    }
    await flush(true);
    toast(failed.length ? `${failed.length} file${failed.length === 1 ? '' : 's'} could not be downloaded.` : 'ZIP downloaded.', failed.length > 0);
  } catch (error) {
    console.error('Could not build the ZIP:', error);
    toast('Could not create the ZIP file.', true);
  } finally {
    downloading = false;
  }
}

const csvCell = (value) => {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

async function exportResponses() {
  if (!canRespond()) return;
  if (!resp?.rows) { toast('Responses are still loading.', true); return; }
  if (!resp.rows.length) { toast('There are no responses to export yet.', true); return; }
  const columns = responseColumns();
  const lines = [['Response ID', 'Name', 'Email', 'Submitted (HKT)', ...columns.map((column) => column.label)].map(csvCell).join(',')];
  for (const row of resp.rows) {
    const answers = new Map((row.answers || []).map((answer) => [answer.id, answer]));
    lines.push([row.responseId, row.name, row.email, formatHkt(row.submittedAt), ...columns.map((column) => formatAnswer(answers.get(column.id)?.value, answers.get(column.id)?.parts))].map(csvCell).join(','));
  }
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  link.href = url;
  link.download = `aurora-form-${resp.formId}-${day}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  addDoc(collection(ctx.db, 'formAdminLogs'), logEntry('form.responses.export', resp.formId, { title: String(resp.form.title || '').slice(0, 200), rows: resp.rows.length }))
    .catch((error) => console.error('Could not log the export:', error));
  toast(`Exported ${resp.rows.length} responses.`);
}

// --------------------------------------------------------- activity log ----
async function openActivity() {
  if (ui.view === 'editor' && !(await leaveEditor())) return;
  ui.view = 'activity';
  logsState = { rows: null, submissions: [], counts: new Map(), error: '', search: '', admin: '', type: 'all' };
  root().innerHTML = `
    <div class="fm-bar">
      <button class="nav-btn" type="button" data-act="back">${ico.back}<span>All forms</span></button>
      <div class="fm-bar-title"><strong class="fm-bar-name">Forms activity log</strong></div>
      <div class="fm-bar-actions"><button class="nav-btn" type="button" data-act="logs-refresh">Refresh</button></div>
    </div>
    <div class="fm-toolbar">
      <div class="search-wrap">${ico.search}<input id="fm-log-search" class="input-text" type="search" placeholder="Search name, email, student ID, class, nickname, form or action…" autocomplete="off"></div>
      <select id="fm-log-type" class="select-input" aria-label="Filter by type"><option value="all">All activity</option><option value="submissions">Form submissions</option><option value="admin">Admin actions</option></select>
      <select id="fm-log-admin" class="select-input" aria-label="Filter by admin"><option value="">All admins</option></select>
      <span class="fm-count" id="fm-log-count"></span>
    </div>
    <div class="fm-table-wrap"><table class="fm-table"><thead><tr><th>Time (HKT)</th><th>Person</th><th>Action</th><th>Form</th><th>Details</th></tr></thead><tbody id="fm-log-body"></tbody></table></div>
    <p class="log-note">Entries are permanent and cannot be edited or deleted from the admin portal. Shows the latest ${ACTIVITY_ROWS} for the chosen type. Open a form's responses to read the answers.</p>`;
  renderLogs();
  await loadLogs();
}

async function loadLogs() {
  const target = logsState;
  if (!target) return;
  target.rows = null;
  target.error = '';
  renderLogs();
  try {
    const list = await currentForms();
    target.counts = new Map(list.map((form) => [form.id, countOf(form)]));
    const [snapshot, groups] = await Promise.all([
      getDocs(query(collection(ctx.db, 'formAdminLogs'), orderBy('createdAt', 'desc'), limit(ACTIVITY_ROWS))),
      Promise.all(list.map((form) => loadSubmissions(form, ACTIVITY_ROWS)))
    ]);
    if (logsState !== target) return;
    target.submissions = newestFirst(groups.flat(), ACTIVITY_ROWS);
    target.rows = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
  } catch (error) {
    console.error('Could not load the forms log:', error);
    if (logsState !== target) return;
    target.error = error.message || 'Unknown error';
  }
  const select = $('fm-log-admin');
  if (select && target.rows) {
    const admins = [...new Map(target.rows.map((row) => [row.actorEmail, row.actorName || row.actorEmail])).entries()];
    select.innerHTML = '<option value="">All admins</option>' + admins.map(([email, name]) => `<option value="${esc(email)}">${esc(name)}</option>`).join('');
  }
  renderLogs();
}

async function addNewSubmissions() {
  const target = logsState;
  if (!target?.rows) return;
  const changed = forms.filter((form) => countOf(form) > (target.counts.get(form.id) || 0));
  if (!changed.length) return;
  const requests = changed.map((form) => {
    const added = countOf(form) - (target.counts.get(form.id) || 0);
    target.counts.set(form.id, countOf(form));
    return loadSubmissions(form, Math.min(added, ACTIVITY_ROWS));
  });
  try {
    const groups = await Promise.all(requests);
    if (logsState !== target) return;
    target.submissions = mergeSubmissions(target.submissions, groups.flat(), ACTIVITY_ROWS);
    renderLogs();
  } catch (error) {
    console.error('Could not load new submissions:', error);
  }
}

function renderLogs() {
  const body = $('fm-log-body');
  if (!body || !logsState) return;
  if (logsState.error) { body.innerHTML = `<tr><td class="fm-empty-cell" colspan="5">Could not load the log. ${esc(logsState.error)}</td></tr>`; return; }
  if (!logsState.rows) { body.innerHTML = '<tr><td class="fm-empty-cell" colspan="5">Loading…</td></tr>'; return; }
  const matchesQuery = studentSearch(logsState.search);
  const source = {
    all: () => newestFirst([...logsState.rows, ...logsState.submissions], ACTIVITY_ROWS),
    submissions: () => logsState.submissions,
    admin: () => logsState.rows
  }[logsState.type]();
  const rows = source
    .filter((row) => !logsState.admin || (row.action !== SUBMIT_ACTION && row.actorEmail === logsState.admin))
    .filter((row) => matchesQuery([row.actorEmail], [row.actorName, ACTION_LABELS[row.action] || row.action, row.details?.title, row.target]));
  $('fm-log-count').textContent = `${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}`;
  body.innerHTML = rows.length ? rows.map((row) => {
    const exists = canOpenEditor() && forms.some((form) => form.id === row.target);
    return `<tr>
      <td>${esc(formatHkt(row.createdAt))}</td>
      <td><div>${esc(row.actorName || '—')}</div><div class="fm-sub">${esc(row.actorUid === 'aurora-ai' ? 'AI assistant' : row.actorEmail || '')}</div></td>
      <td><span class="fm-act fm-act-${esc(String(row.action).split('.')[1] || 'x')}">${esc(ACTION_LABELS[row.action] || row.action)}</span></td>
      <td>${exists ? `<button class="fm-linkbtn" type="button" data-act="edit" data-id="${esc(row.target)}">${esc(shorten(row.details?.title || row.target, 50))}</button>` : esc(shorten(row.details?.title || row.target, 50))}<div class="fm-sub"><code>${esc(row.target)}</code></div></td>
      <td class="fm-detail">${esc(detailText(row))}</td>
    </tr>`;
  }).join('') : '<tr><td class="fm-empty-cell" colspan="5">No activity matches.</td></tr>';
}

// --------------------------------------------------------------- events ----
async function saveCurrentForm() {
  const wasDraft = editor.status === 'draft';
  if (await persist()) {
    toast(wasDraft ? 'Draft saved.' : 'Changes saved.');
    if (wasDraft) {
      if (!(await leaveEditor())) return;
      closeResponseModal();
      resp = null;
      logsState = null;
      renderListShell();
    }
  }
}

function addQuestion(type) {
  if (editor.data.fields.length >= LIMITS.fields) return;
  const field = defaultField(type);
  editor.data.fields.push(field);
  setAddMenu(false);
  markDirty();
  renderQuestionList();
  focusQuestion(field.id);
}

function moveQuestion(questionId, direction) {
  const fields = editor.data.fields;
  const index = fields.findIndex((field) => field.id === questionId);
  const swap = index + direction;
  if (index < 0 || swap < 0 || swap >= fields.length) return;
  [fields[index], fields[swap]] = [fields[swap], fields[index]];
  markDirty();
  renderQuestionList();
  focusQuestion(questionId, direction < 0 ? '[data-act="q-up"]' : '[data-act="q-down"]');
}

function duplicateQuestion(questionId) {
  const fields = editor.data.fields;
  const index = fields.findIndex((field) => field.id === questionId);
  if (index < 0 || fields.length >= LIMITS.fields) return;
  const copy = structuredClone(fields[index]);
  copy.id = defaultField('short').id;
  fields.splice(index + 1, 0, copy);
  markDirty();
  renderQuestionList();
  focusQuestion(copy.id);
}

async function removeQuestion(questionId) {
  const field = fieldOf(questionId);
  if (!field) return;
  if (editor.status !== 'draft' && editor.responseCount > 0 && !(await askConfirm({
    title: 'Delete this question?',
    message: 'Students have already responded. Their saved answers to this question stay in the responses, but new students will not see it.',
    confirmText: 'Delete',
    danger: true
  }))) return;
  editor.data.fields = editor.data.fields.filter((item) => item.id !== questionId);
  markDirty();
  renderQuestionList();
}

function addOption(questionId) {
  const field = fieldOf(questionId);
  if (!field || (field.options || []).length >= LIMITS.options) return;
  field.options = [...(field.options || []), `Option ${(field.options || []).length + 1}`];
  markDirty();
  renderQuestionList();
  document.querySelector(`.fm-q[data-qid="${CSS.escape(questionId)}"] [data-opt="${field.options.length - 1}"]`)?.select();
}

function removeOption(questionId, target) {
  const field = fieldOf(questionId);
  const index = Number(target.dataset.i);
  if (!field || (field.options || []).length <= 1) return;
  field.options.splice(index, 1);
  markDirty();
  renderQuestionList();
}

function updateQuestionParts(action, questionId, target) {
  const field = fieldOf(questionId);
  if (!field) return;
  field.parts = field.parts || [];
  if (action === 'part-del') {
    if (field.parts.length <= 1) return;
    field.parts.splice(Number(target.dataset.i), 1);
  } else {
    if (field.parts.length >= LIMITS.parts) return;
    field.parts.push({ id: newPartId(), label: target.dataset.label || '' });
  }
  markDirty();
  renderQuestionList();
  if (action === 'part-add') {
    document.querySelector(`.fm-q[data-qid="${CSS.escape(questionId)}"] [data-part="${field.parts.length - 1}"]`)?.focus();
  }
}

function setResponseMode(target) {
  if (!resp) return;
  resp.mode = target.dataset.mode === 'question' ? 'question' : 'person';
  document.querySelectorAll('[data-act="resp-mode"]').forEach((button) => {
    const on = button === target;
    button.classList.toggle('active', on);
    button.setAttribute('aria-selected', String(on));
  });
  renderResponsesBody();
}

// An explicit action map keeps the delegated click handler small and makes it
// straightforward to add, audit, or remove a form-editor action.
const CLICK_ACTIONS = Object.freeze({
  new: () => openEditor(newEditor()),
  'open-activity': () => openActivity(),
  'card-log': ({ target }) => toggleCardLog(target.dataset.id),
  'logs-refresh': () => loadLogs(),
  filter: ({ target }) => {
    ui.filter = target.dataset.filter;
    document.querySelectorAll('#fm-filters .dest-btn').forEach((button) => button.classList.toggle('active', button === target));
    renderListBody();
  },
  edit: ({ target }) => startEdit(target.dataset.id),
  responses: ({ target }) => openResponses(target.dataset.id),
  'copy-link': async ({ target }) => {
    toast((await copyText(formUrl(target.dataset.id))) ? 'Link copied.' : 'Could not copy the link.', false);
  },
  'copy-editor-link': async () => {
    toast((await copyText(formUrl(editor.id))) ? 'Link copied.' : 'Could not copy the link.', false);
  },
  back: async () => {
    if (ui.view === 'editor' && !(await leaveEditor())) return;
    closeResponseModal();
    resp = null;
    logsState = null;
    renderListShell();
  },
  mode: ({ target }) => {
    if (editor.mode !== target.dataset.mode) {
      editor.mode = target.dataset.mode;
      renderBar();
      renderMain();
    }
  },
  save: () => saveCurrentForm(),
  publish: () => { publishFlow(); },
  'close-form': () => runStatusChange('closed', {
    title: 'Close this form?',
    message: 'Students will no longer be able to submit. Existing responses are kept and you can reopen the form later.',
    confirmText: 'Close form',
    log: 'Form closed.'
  }),
  reopen: () => runStatusChange('published', {
    title: 'Reopen this form?',
    message: 'Students who have not submitted yet can fill it in again, as long as it is before the deadline and under the limit.',
    confirmText: 'Reopen',
    log: 'Form reopened.'
  }),
  unpublish: () => runStatusChange('draft', {
    title: 'Revert to draft?',
    message: 'Students will no longer be able to open the link until you publish again.',
    confirmText: 'Revert',
    log: 'Form reverted to draft.'
  }),
  delete: () => { deleteDraft(); },
  'clear-deadline': () => {
    editor.data.deadline = '';
    $('fm-deadline').value = '';
    updateDeadlineHint();
    markDirty();
  },
  'load-latest': () => {
    const latest = forms.find((form) => form.id === editor.id);
    if (latest) openEditor(editorFromDoc(latest));
  },
  'add-toggle': () => setAddMenu($('fm-add-menu')?.hidden === true),
  'add-q': ({ target }) => addQuestion(target.dataset.type),
  'q-up': ({ questionId }) => moveQuestion(questionId, -1),
  'q-down': ({ questionId }) => moveQuestion(questionId, 1),
  'q-dup': ({ questionId }) => duplicateQuestion(questionId),
  'q-del': ({ questionId }) => removeQuestion(questionId),
  'opt-add': ({ questionId }) => addOption(questionId),
  'opt-del': ({ questionId, target }) => removeOption(questionId, target),
  'resp-refresh': () => loadResponses(),
  'resp-export': () => exportResponses(),
  'resp-files': () => downloadAllFiles(),
  'part-add': ({ questionId, target }) => updateQuestionParts('part-add', questionId, target),
  'part-suggest': ({ questionId, target }) => updateQuestionParts('part-suggest', questionId, target),
  'part-del': ({ questionId, target }) => updateQuestionParts('part-del', questionId, target),
  'resp-view': ({ target }) => openResponseModal(target.dataset.rid),
  'resp-mode': ({ target }) => setResponseMode(target),
  'q-step': ({ target }) => {
    if (resp) {
      resp.qIndex = (resp.qIndex || 0) + Number(target.dataset.step);
      renderQuestionView();
    }
  },
  'resp-close': () => closeResponseModal()
});

async function onClick(event) {
  const target = event.target.closest('[data-act]');
  if (!target) {
    const card = event.target.closest('.fm-card');
    if (card && ui.view === 'list' && !event.target.closest('.fm-logs')) openCard(card.dataset.id);
    const row = event.target.closest('.fm-trow');
    if (row && resp) openResponseModal(row.dataset.rid);
    return;
  }

  const act = target.dataset.act;
  if (ACTION_GUARDS[act] && !ACTION_GUARDS[act]()) return;
  const handler = CLICK_ACTIONS[act];
  if (handler) await handler({ event, target, questionId: target.closest('.fm-q')?.dataset.qid });
}

function openCard(id) {
  if (canOpenEditor()) startEdit(id);
  else openResponses(id);
}

function startEdit(id) {
  const form = forms.find((item) => item.id === id);
  if (!form || !canOpenEditor()) return;
  const proceed = async () => {
    if (ui.view === 'editor' && editor && editor.id !== id && !(await leaveEditor())) return;
    openEditor(editorFromDoc(form));
  };
  proceed();
}

function onInput(event) {
  const target = event.target;
  if (target.id === 'fm-search') {
    ui.search = target.value;
    renderListBody();
    return;
  }
  if (target.id === 'fm-resp-search' && resp) {
    resp.search = target.value;
    renderResponsesBody();
    return;
  }
  if (target.id === 'fm-log-search' && logsState) {
    logsState.search = target.value;
    renderLogs();
    return;
  }
  if (!editor || ui.view !== 'editor') return;

  if (target.dataset.h) {
    editor.data[target.dataset.h] = target.value;
    markDirty();
  } else if (target.dataset.s) {
    editor.data[target.dataset.s] = target.value;
    if (target.dataset.s === 'deadline') updateDeadlineHint();
    markDirty();
  } else if (target.dataset.part !== undefined) {
    const card = target.closest('.fm-q');
    const field = fieldOf(card?.dataset.qid);
    if (field) {
      field.parts[Number(target.dataset.part)].label = target.value;
      card.querySelector('.fm-group-sum').textContent = groupSummary(field);
      markDirty();
    }
  } else if (target.dataset.opt !== undefined) {
    const field = fieldOf(target.closest('.fm-q')?.dataset.qid);
    if (field) { field.options[Number(target.dataset.opt)] = target.value; markDirty(); }
  } else if (target.dataset.f && target.type !== 'checkbox' && target.tagName !== 'SELECT') {
    const field = fieldOf(target.closest('.fm-q')?.dataset.qid);
    if (field) { field[target.dataset.f] = target.value; markDirty(); }
  }
}

function onChange(event) {
  const target = event.target;
  if (target.id === 'fm-q-pick' && resp) {
    resp.qIndex = Number(target.value) || 0;
    renderQuestionView();
    return;
  }
  if (target.id === 'fm-log-type' && logsState) {
    logsState.type = target.value;
    renderLogs();
    return;
  }
  if (target.id === 'fm-log-admin' && logsState) {
    logsState.admin = target.value;
    renderLogs();
    return;
  }
  if (!editor || ui.view !== 'editor' || !target.dataset.f) return;
  const id = target.closest('.fm-q')?.dataset.qid;
  const field = fieldOf(id);
  if (!field) return;

  switch (target.dataset.f) {
    case 'required':
      field.required = target.checked;
      break;
    case 'type': {
      const next = target.value;
      const wasChoice = FIELD_TYPES[field.type].choices;
      field.type = next;
      if (FIELD_TYPES[next].choices && !wasChoice) field.options = field.options?.length ? field.options : ['Option 1'];
      if (next === 'scale') Object.assign(field, { min: field.min ?? 1, max: field.max ?? 5, minLabel: field.minLabel || '', maxLabel: field.maxLabel || '' });
      if (next === 'file') setUpload(field, parseTypes(field.allowedTypes), fileLimit(field));
      if (next === 'group' && !field.parts?.length) Object.assign(field, defaultGroup());
      if (FIELD_TYPES[next].display) field.required = false;
      renderQuestionList();
      break;
    }
    case 'maxUploads':
      setUpload(field, parseTypes(field.allowedTypes), Number(target.value));
      break;
    case 'typeToggle':
    case 'otherTypes':
      updateUploadTypes(target.closest('.fm-q'), field);
      break;
    case 'entryName':
      return;
    case 'minEntries':
    case 'maxEntries': {
      field[target.dataset.f] = Number(target.value);
      field.maxEntries = groupRange(field).max;
      renderQuestionList();
      break;
    }
    case 'min':
      field.min = Number(target.value);
      if (field.max <= field.min) { field.max = field.min + 1; renderQuestionList(); }
      break;
    case 'max':
      field.max = Number(target.value);
      if (field.max <= field.min) field.min = 1;
      renderQuestionList();
      break;
    default:
      return;
  }
  markDirty();
}

function onKeydown(event) {
  const target = event.target;
  if (event.key === 'Escape' && target.closest?.('.fm-add') && $('fm-add-menu')?.hidden === false) {
    setAddMenu(false);
    document.querySelector('.fm-add-toggle')?.focus();
    return;
  }
  if (target.dataset?.part !== undefined && editor && event.key === 'Enter') {
    event.preventDefault();
    target.closest('.fm-q').querySelector('[data-act="part-add"]').click();
    return;
  }
  if (target.dataset?.opt !== undefined && editor) {
    const field = fieldOf(target.closest('.fm-q')?.dataset.qid);
    const index = Number(target.dataset.opt);
    if (!field) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (field.options.length >= LIMITS.options) return;
      field.options.splice(index + 1, 0, '');
      markDirty();
      renderQuestionList();
      document.querySelector(`.fm-q[data-qid="${CSS.escape(field.id)}"] [data-opt="${index + 1}"]`)?.focus();
    } else if (event.key === 'Backspace' && target.value === '' && field.options.length > 1) {
      event.preventDefault();
      field.options.splice(index, 1);
      markDirty();
      renderQuestionList();
      document.querySelector(`.fm-q[data-qid="${CSS.escape(field.id)}"] [data-opt="${Math.max(0, index - 1)}"]`)?.focus();
    }
  } else if (event.key === 'Enter' && event.target.classList?.contains('fm-card')) {
    openCard(event.target.dataset.id);
  }
}

// ------------------------------------------------------------------ init ----
function refreshStatusColours() {
  const signature = forms.map((form) => `${form.id}:${displayState(form).label}`).join('|');
  if (signature === chipSignature) return;
  chipSignature = signature;
  if (ui.view === 'list') renderListBody();
  else if (ui.view === 'responses' && resp) {
    const holder = document.querySelector('.fm-bar-title .fm-chip');
    if (holder) holder.outerHTML = chip(resp.form);
  }
}

function showRemoteNotice(message, canLoad) {
  const notice = $('fm-remote');
  if (!notice) return;
  notice.classList.toggle('hidden', !message);
  notice.innerHTML = message
    ? `<span>${esc(message)}</span>${canLoad ? '<button class="nav-btn sm" type="button" data-act="load-latest">Discard my edits and load latest</button>' : ''}`
    : '';
}

function onFormsChanged() {
  if (ui.view === 'list') {
    renderListBody();
  } else if (ui.view === 'editor' && editor && !editor.isNew && !editor.saving) {
    const latest = forms.find((form) => form.id === editor.id);
    if (!latest) {
      showRemoteNotice('This form was deleted by another admin.', false);
      return;
    }
    editor.responseCount = countOf(latest);
    renderBar();
    if (latest.revision > editor.revision) {
      showRemoteNotice(`This form was saved${latest.updatedByName ? ` by ${latest.updatedByName}` : ''} after you opened it.`, true);
    }
  } else if (ui.view === 'responses' && resp) {
    const latest = forms.find((form) => form.id === resp.formId);
    if (!latest) return;
    const countChanged = countOf(latest) !== countOf(resp.form);
    resp.form = latest;
    const holder = document.querySelector('.fm-bar-title .fm-chip');
    if (holder) holder.outerHTML = chip(latest);
    if (countChanged) loadResponses({ quiet: true });
    else renderResponsesBody();
  } else if (ui.view === 'activity') {
    renderLogs();
    addNewSubmissions();
  }
}

function startWatching() {
  if (unsubscribe) return;
  unsubscribe = onSnapshot(collection(ctx.db, 'forms'), (snapshot) => {
    forms = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
    formsLoaded = true;
    formsError = '';
    onFormsChanged();
  }, (error) => {
    console.error('Could not load forms:', error);
    formsLoaded = true;
    formsError = error.message || 'Unknown error';
    unsubscribe = null;
    if (ui.view === 'list') renderListBody();
  });
}

export function initAdminForms(options) {
  ctx = options;
  if (!wired) {
    wired = true;
    const container = root();
    container.addEventListener('click', onClick);
    container.addEventListener('input', onInput);
    container.addEventListener('change', onChange);
    onStudentRosterChange(() => {
      if (resp?.rows) renderResponsesBody();
      if (logsState?.rows) renderLogs();
    });
    container.addEventListener('keydown', onKeydown);
    window.addEventListener('beforeunload', (event) => {
      if (editor?.dirty) { event.preventDefault(); event.returnValue = ''; }
    });
    bindGroups(container);
    const modal = $('forms-response-modal');
    if (modal) {
      bindFileDownloads(modal, imageToken, (message) => toast(message, true));
      $('fm-resp-back-top')?.addEventListener('click', closeResponseModal);
      $('fm-resp-close-x')?.addEventListener('click', closeResponseModal);
      $('fm-resp-prev')?.addEventListener('click', (event) => { if (event.currentTarget.dataset.rid) openResponseModal(event.currentTarget.dataset.rid); });
      $('fm-resp-next')?.addEventListener('click', (event) => { if (event.currentTarget.dataset.rid) openResponseModal(event.currentTarget.dataset.rid); });
      modal.addEventListener('keydown', (event) => {
        if (event.target.closest('input, textarea, select')) return;
        if (event.key === 'ArrowLeft') $('fm-resp-prev')?.click();
        else if (event.key === 'ArrowRight') $('fm-resp-next')?.click();
      });
      modal.addEventListener('click', (event) => {
        if (event.target.closest('[data-act="resp-close"]')) {
          closeResponseModal();
          return;
        }
        if (event.target === modal && event.clientX !== 0 && event.clientY !== 0) {
          const rect = modal.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
            closeResponseModal();
          }
        }
      });
      modal.addEventListener('cancel', (event) => {
        event.preventDefault();
        closeResponseModal();
      });
      modal.addEventListener('close', () => document.body.classList.remove('fm-modal-open'));
    }
    renderListShell();
  }
  startWatching();
  if (!chipTimer) chipTimer = setInterval(refreshStatusColours, 30000);
  if (ui.view === 'list') renderListBody();
}

export function resetAdminForms() {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  if (chipTimer) {
    clearInterval(chipTimer);
    chipTimer = null;
  }
  forms = [];
  formsLoaded = false;
  formsError = '';
  editor = null;
  resp = null;
  logsState = null;
  chipSignature = '';
  ui.view = 'list';
  ui.filter = 'all';
  ui.search = '';
  ui.openLogs.clear();
  cardLogs.clear();
  const modal = $('forms-response-modal');
  if (modal?.open) modal.close();
  document.body.classList.remove('fm-modal-open');
}