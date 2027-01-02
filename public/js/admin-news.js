import { apiFetch } from './api-config.js';
import { studentSearch, onStudentRosterChange } from './student-roster.js';
import { renderSubscriberTrend } from './admin-trends.js';
import { escapeHtml, formatDate } from './util.js';

import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";

let initialized = false;
let services;
let newsItems = [];
let drafts = [];
let allForms = [];
let emailStatus = new Map();
let newsFilter = 'all';
let newsSearch = '';
let sendingIds = new Set();
let subscribers = [];
let subscribersError = '';
let subscribersLoaded = false;
let editor = null;
let editorDirty = false;
let saveTimer = null;
let pendingSave = null;
let statusUnsubscribe = null;
const logCache = new Map();
const openLogs = new Set();

const $ = id => document.getElementById(id);
const fields = ['titleEn', 'bodyEn', 'titleZh', 'bodyZh'];
const fieldElements = {
  titleEn: 'news-title-en',
  bodyEn: 'news-body-en',
  titleZh: 'news-title-zh',
  bodyZh: 'news-body-zh'
};
const messages = {
  en: {
    loading: 'Loading announcements…', loadFailed: 'Could not load announcements.',
    empty: 'No announcements or drafts yet.', published: 'Published', deleted: 'Deleted',
    draft: 'Draft', edit: 'Edit', remove: 'Delete', restore: 'Restore', logs: 'Activity log',
    save: 'Saving draft…', saved: 'Draft saved automatically.', saveFailed: 'Draft could not be saved.',
    publishing: 'Publishing…', confirmPublish: 'Publish this announcement? Students will be able to read it immediately.',
    confirmPublishEdit: 'Publish the edited announcement? The old version will be permanently deleted and the new version will be published as a new announcement. No email is sent until you press Send email.',
    confirmPublishTitle: 'Publish announcement', confirmDeleteTitle: 'Delete announcement', confirmRestoreTitle: 'Restore announcement',
    confirmDraftTitle: 'Delete draft', confirmDraft: 'Permanently delete this draft?', notice: 'Notice', publish: 'Publish',
    missing: 'Complete both language titles and announcement texts before publishing.',
    confirmDelete: 'Move this announcement to deleted items?', confirmRestore: 'Restore and republish this announcement?',
    ok: 'OK', cancel: 'Cancel',
    sendEmail: 'Send email', sentEmail: 'Sent', resumeEmail: 'Resume sending', sendingEmail: 'Sending…',
    confirmSendTitle: 'Send this announcement by email?',
    confirmSend: n => `It will be emailed to ${n} active subscriber${n === 1 ? '' : 's'}. This can only be done once and cannot be undone or resent.`,
    sentInfoTitle: 'Email already sent',
    sentInfo: (who, when) => `This announcement was emailed by ${who} on ${when}. Emails can only be sent once, so it cannot be sent again.`,
    inProgress: (who) => `${who} is sending this email right now. Please check again in a minute.`,
    emailResult: (sent, failed, skipped) => `Email delivery: ${sent} sent, ${failed} failed, ${skipped} already delivered.`,
    emailPartial: left => `Sending paused with ${left} recipient${left === 1 ? '' : 's'} left. Press Resume sending to finish. Nobody receives it twice.`,
    emailNone: 'Nothing was delivered, so this email is not marked as sent. You can try again.',
    emailFailed: 'Could not send the emails. Nothing was marked as sent, so you can try again.',
    viewResults: 'Results', resultsTitle: 'Email results', startingSend: 'Starting…',
    progressText: (done, total) => `Sending ${done} of ${total}`,
    resultSent: 'This announcement was emailed to all subscribers.',
    resultPartial: left => `Sending paused with ${left} recipient${left === 1 ? '' : 's'} left. Press Resume sending to finish.`,
    resultFailed: 'Nothing was delivered, so this email is not marked as sent.',
    resultManual: 'Marked as sent manually with the offline script. No delivery numbers were recorded.',
    resultBy: (who, when) => `Sent by ${who} on ${when}.`,
    resultRun: (sent, skipped) => `${sent} sent in the last run, ${skipped} had already received it.`,
    resultTook: seconds => `Took ${seconds} second${seconds === 1 ? '' : 's'}.`,
    failedHeading: n => `Failed recipients (${n})`,
    failedMore: n => `…and ${n} more not listed.`,
    attachNone: 'No form', formClosedTag: 'closed', formDraftTag: 'draft',
    noLogs: 'No activity has been recorded.', saveFirst: 'Start typing to create an auto-saved draft.',
    subscribers: 'News subscribers', subActive: 'active', subLoading: 'Loading subscribers…',
    subFailed: 'Could not load subscribers.', subSearch: 'Search email, student ID, class, nickname, teacher or name…', subRefresh: 'Refresh',
    subFilterActive: 'Active only', subFilterUnsub: 'Unsubscribed only', subFilterAll: 'All',
    subStatActive: 'Active subscribers', subStatUnsub: 'Unsubscribed', subStatTotal: 'Total sign-ups',
    subEmail: 'Email', subLanguage: 'Language', subStatus: 'Status', subSince: 'Subscribed on', subUntil: 'Unsubscribed on',
    subStatusActive: 'Subscribed', subStatusOff: 'Unsubscribed', subEmpty: 'No subscribers match.',
    subShowing: (shown, total) => `Showing ${shown} of ${total}`
  }
};

const t = () => messages.en;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Short, readable ID shown on every announcement. Older announcements that were
// published before codes existed use the first characters of their document ID,
// which is what scripts/mark-news-sent.mjs derives too.
const legacyCode = id => `N-${String(id).slice(0, 6).toUpperCase()}`;
const codeOf = item => item.newsCode || legacyCode(item.id);
function makeNewsCode() {
  const taken = new Set(newsItems.map(codeOf));
  for (let attempt = 0; attempt < 50; attempt++) {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const code = `N-${Array.from(bytes, byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('')}`;
    if (!taken.has(code)) return code;
  }
  throw new Error('Could not create a unique announcement ID. Try again.');
}
const timeMillis = value => (typeof value === 'number' ? value : value instanceof Date ? value.getTime() : value?.toMillis?.() || 0);

function setEditorStatus(message, isError = false) {
  const status = $('news-editor-status');
  status.textContent = message;
  status.style.color = isError ? 'var(--aurora-red)' : 'var(--aurora-teal)';
}

function editorValues() {
  return Object.fromEntries(fields.map(field => [field, $(fieldElements[field]).value.trim()]));
}

function setModalOpen(open) {
  document.body.classList.toggle('news-modal-open', open);
}

function updateCounters() {
  $('news-count-en').textContent = `${$('news-body-en').value.length} / 10000`;
  $('news-count-zh').textContent = `${$('news-body-zh').value.length} / 10000`;
}

function fillFormSelect(selectedId) {
  const select = $('news-form-select');
  const options = allForms
    .filter(form => form.status === 'published' || form.id === selectedId)
    .sort((a, b) => timeMillis(b.updatedAt) - timeMillis(a.updatedAt));
  select.innerHTML = `<option value="">${escapeHtml(t().attachNone)}</option>` + options.map(form => {
    const tag = form.status === 'closed' ? ` (${t().formClosedTag})` : form.status === 'draft' ? ` (${t().formDraftTag})` : '';
    return `<option value="${escapeHtml(form.id)}">${escapeHtml((form.title || 'Untitled form') + tag)}</option>`;
  }).join('');
  select.value = options.some(form => form.id === selectedId) ? selectedId : '';
}

async function showEditor(nextEditor, values = {}) {
  if (editor && editorDirty) {
    clearTimeout(saveTimer);
    if (!(await saveDraft())) return;
    if (editorDirty && !(await saveDraft())) return;
  }
  editor = nextEditor;
  editorDirty = false;
  fields.forEach(field => { $(fieldElements[field]).value = values[field] || ''; });
  fillFormSelect(values.formId || '');
  updateCounters();
  $('news-editor-title').textContent = editor.newsId ? 'Edit announcement' : 'New announcement';
  setModalOpen(true);
  $('news-editor').showModal();
  setEditorStatus(editor.draftId ? t().saved : t().saveFirst);
  $('news-title-en').focus();
}

async function closeEditor(savePending = false) {
  clearTimeout(saveTimer);
  if (savePending && editor && editorDirty) {
    if (!(await saveDraft())) return;
    if (editorDirty && !(await saveDraft())) return;
  }
  $('news-editor').close();
  setModalOpen(false);
  editor = null;
  editorDirty = false;
}

function askConfirm({ title, message, confirmText = t().ok, cancelText = t().cancel, danger = false, hideCancel = false }) {
  const dialog = $('news-confirm');
  const ok = $('news-confirm-ok');
  const cancel = $('news-confirm-cancel');
  $('news-confirm-title').textContent = title;
  $('news-confirm-message').textContent = message;
  ok.textContent = confirmText;
  cancel.textContent = cancelText;
  cancel.classList.toggle('hidden', hideCancel);
  ok.classList.toggle('nav-btn-danger', danger);
  return new Promise(resolve => {
    const finish = result => {
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      dialog.removeEventListener('cancel', onEsc);
      dialog.close();
      resolve(result);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onEsc = event => { event.preventDefault(); finish(false); };
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    dialog.addEventListener('cancel', onEsc);
    dialog.showModal();
    (hideCancel ? ok : cancel).focus();
  });
}

const showNotice = message => askConfirm({ title: t().notice, message, hideCancel: true });

function scheduleSave() {
  if (!editor) return;
  editorDirty = true;
  clearTimeout(saveTimer);
  setEditorStatus(t().save);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveDraft();
  }, 700);
}

const DRAFT_KEY = 'd:';
const DRAFT_EDIT_LOG_GAP_MS = 10 * 60 * 1000;
const lastDraftEditLog = new Map();
const draftKey = draftId => DRAFT_KEY + draftId;
const logCollection = key => key.startsWith(DRAFT_KEY)
  ? collection(services.db, 'newsDrafts', key.slice(DRAFT_KEY.length), 'logs')
  : collection(services.db, 'news', key, 'logs');

async function logDraft(draftId, action) {
  try {
    const { actorName, actorEmail } = await actorDetails();
    await addDoc(collection(services.db, 'newsDrafts', draftId, 'logs'), {
      action, actorName, actorEmail, timestamp: serverTimestamp()
    });
    const key = draftKey(draftId);
    logCache.delete(key);
    if (openLogs.has(key)) fetchLogs(key, null);
  } catch (error) {
    console.error('Could not write the draft activity log:', error);
  }
}

function logDraftEdit(draftId) {
  const now = Date.now();
  if (now - (lastDraftEditLog.get(draftId) || 0) < DRAFT_EDIT_LOG_GAP_MS) return;
  lastDraftEditLog.set(draftId, now);
  logDraft(draftId, 'draft edited');
}

async function saveDraft() {
  if (!editor) return false;
  if (pendingSave) return pendingSave;
  const targetEditor = editor;
  const values = editorValues();
  const payload = {
    ...values,
    newsId: targetEditor.newsId || null,
    formId: $('news-form-select').value || null,
    updatedAt: serverTimestamp(),
    updatedBy: services.auth.currentUser?.email || ''
  };
  pendingSave = (async () => {
    try {
      if (targetEditor.draftId) {
        await updateDoc(doc(services.db, 'newsDrafts', targetEditor.draftId), payload);
        logDraftEdit(targetEditor.draftId);
      } else {
        const draftRef = await addDoc(collection(services.db, 'newsDrafts'), {
          ...payload,
          createdAt: serverTimestamp(),
          createdBy: services.auth.currentUser?.email || ''
        });
        targetEditor.draftId = draftRef.id;
        lastDraftEditLog.set(draftRef.id, Date.now());
        logDraft(draftRef.id, targetEditor.newsId ? 'draft created from published announcement' : 'draft created');
      }
      drafts = await loadDrafts();
      if (editor === targetEditor) {
        editorDirty = fields.some(field => $(fieldElements[field]).value.trim() !== values[field]);
        setEditorStatus(t().saved);
      }
      renderNewsList();
      return true;
    } catch (error) {
      console.error('Could not save news draft:', error);
      if (editor === targetEditor) setEditorStatus(t().saveFailed, true);
      return false;
    } finally {
      pendingSave = null;
    }
  })();
  return pendingSave;
}

async function loadDrafts() {
  const snapshot = await getDocs(collection(services.db, 'newsDrafts'));
  return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}

async function loadNewsData() {
  const list = $('news-admin-list');
  if (!newsItems.length && !drafts.length) list.innerHTML = `<div class="fm-empty">${escapeHtml(t().loading)}</div>`;
  try {
    const [newsSnapshot, draftSnapshot, formSnapshot, statusSnapshot] = await Promise.all([
      getDocs(collection(services.db, 'news')),
      getDocs(collection(services.db, 'newsDrafts')),
      getDocs(query(collection(services.db, 'forms'), where('status', 'in', ['published', 'closed']))).catch(() => null),
      getDocs(collection(services.db, 'newsEmailStatus')).catch(() => null)
    ]);
    newsItems = newsSnapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    drafts = draftSnapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    if (formSnapshot) allForms = formSnapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    if (statusSnapshot) emailStatus = new Map(statusSnapshot.docs.map(item => [item.id, item.data()]));
    renderNewsList();
    preloadAllLogs();
    loadSubscribers();
  } catch (error) {
    console.error('Could not load news management data:', error);
    list.innerHTML = `<div class="fm-empty">${escapeHtml(t().loadFailed)} ${escapeHtml(error.message)}</div>`;
  }
}

// ---------------------------------------------------------------------------
// Subscribers: who signed up for news emails and when. Admins can read
// newsSubscriptions under firestore.rules, so no extra API is needed.
// ---------------------------------------------------------------------------


async function loadSubscribers() {
  const table = $('news-sub-table');
  if (table && !subscribersLoaded) table.innerHTML = `<div class="news-sub-empty">${escapeHtml(t().subLoading)}</div>`;
  try {
    const snapshot = await getDocs(collection(services.db, 'newsSubscriptions'));
    subscribers = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    subscribersError = '';
    subscribersLoaded = true;
  } catch (error) {
    console.error('Could not load news subscribers:', error);
    subscribers = [];
    subscribersError = error.message || '';
  }
  renderSubscribers();
  renderNewsStats();
  if (subscribersLoaded) renderSubscriberTrend(subscribers);
}

function renderSubscribers() {
  const summary = $('news-sub-summary');
  if (!summary) return;
  const text = t();
  const activeCount = subscribers.filter(item => item.subscribed === true).length;
  const unsubCount = subscribers.length - activeCount;

  summary.textContent = subscribersLoaded
    ? `${text.subscribers}: ${activeCount} ${text.subActive}`
    : text.subscribers;
  $('news-sub-search').placeholder = text.subSearch;
  $('news-sub-refresh').textContent = text.subRefresh;
  const options = $('news-sub-filter').options;
  options[0].textContent = text.subFilterActive;
  options[1].textContent = text.subFilterUnsub;
  options[2].textContent = text.subFilterAll;

  $('news-sub-stats').innerHTML = `
    <div class="news-sub-stat"><b>${activeCount}</b><span>${escapeHtml(text.subStatActive)}</span></div>
    <div class="news-sub-stat"><b>${unsubCount}</b><span>${escapeHtml(text.subStatUnsub)}</span></div>
    <div class="news-sub-stat"><b>${subscribers.length}</b><span>${escapeHtml(text.subStatTotal)}</span></div>`;

  const table = $('news-sub-table');
  if (!subscribersLoaded) {
    table.innerHTML = subscribersError
      ? `<div class="news-sub-empty">${escapeHtml(text.subFailed)} ${escapeHtml(subscribersError)}</div>`
      : `<div class="news-sub-empty">${escapeHtml(text.subLoading)}</div>`;
    return;
  }

  const matchesQuery = studentSearch($('news-sub-search').value);
  const filter = $('news-sub-filter').value;
  const rows = subscribers
    .filter(item => filter === 'all' || (filter === 'active' ? item.subscribed === true : item.subscribed !== true))
    .filter(item => matchesQuery([item.email]))
    .sort((a, b) => timeMillis(b.createdAt) - timeMillis(a.createdAt));

  if (!rows.length) {
    table.innerHTML = `<div class="news-sub-empty">${escapeHtml(text.subEmpty)}</div>`;
    return;
  }

  table.innerHTML = `
    <table class="news-sub-table">
      <thead><tr>
        <th>#</th><th>${escapeHtml(text.subEmail)}</th><th>${escapeHtml(text.subLanguage)}</th>
        <th>${escapeHtml(text.subStatus)}</th><th>${escapeHtml(text.subSince)}</th><th>${escapeHtml(text.subUntil)}</th>
      </tr></thead>
      <tbody>${rows.map((item, index) => `
        <tr>
          <td>${index + 1}</td>
          <td>${escapeHtml(item.email || '—')}</td>
          <td>${item.language === 'zh' ? '中文' : item.language === 'en' ? 'English' : '—'}</td>
          <td><span class="news-sub-badge ${item.subscribed === true ? 'on' : 'off'}">${escapeHtml(item.subscribed === true ? text.subStatusActive : text.subStatusOff)}</span></td>
          <td>${escapeHtml(formatDate(item.createdAt, 'en-HK', { dateStyle: 'medium', timeStyle: 'short' }))}</td>
          <td>${escapeHtml(item.subscribed === true ? '—' : formatDate(item.unsubscribedAt, 'en-HK', { dateStyle: 'medium', timeStyle: 'short' }))}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <div class="news-sub-empty" style="padding:10px;">${escapeHtml(text.subShowing(rows.length, subscribers.length))}</div>`;
}

const formById = id => allForms.find(form => form.id === id);
const activeSubscribers = () => subscribers.filter(item => item.subscribed === true).length;

function emailChip(item) {
  const status = emailStatus.get(item.id);
  if (!status || status.status === 'failed') return '<span class="fm-chip fm-chip-draft">Email not sent</span>';
  if (status.status === 'sending') return '<span class="fm-chip fm-chip-ended">Sending…</span>';
  if (status.status === 'partial') return `<span class="fm-chip fm-chip-ended">Email partly sent</span>`;
  return `<span class="fm-chip fm-chip-live">Email sent</span>`;
}

const isSendingNow = (id, status = emailStatus.get(id)) => sendingIds.has(id)
  || (status?.status === 'sending' && Date.now() - timeMillis(status.claimedAt) < 10 * 60 * 1000);

const hasResults = status => ['sent', 'partial', 'failed'].includes(status?.status)
  && (status.manual === true || Number.isFinite(status.total) || Number.isFinite(status.delivered) || Number.isFinite(status.failed));

function emailButton(item) {
  const status = emailStatus.get(item.id);
  const id = escapeHtml(item.id);
  const busy = sendingIds.has(item.id) ? ' disabled' : '';
  const results = hasResults(status) && status.status !== 'sent'
    ? `<button class="nav-btn" data-results-news="${id}">${escapeHtml(t().viewResults)}</button>` : '';
  if (status?.status === 'sent') return `<button class="nav-btn nx-sent" data-email-news="${id}">&#10003; ${escapeHtml(t().sentEmail)}</button>`;
  if (!services.can('news.send')) return results;
  if (status?.status === 'partial') return `${results}<button class="nav-btn" data-email-news="${id}"${busy}>${escapeHtml(t().resumeEmail)}${Number.isFinite(status.remaining) ? ` (${status.remaining})` : ''}</button>`;
  if (isSendingNow(item.id, status)) return `<button class="nav-btn" data-email-news="${id}" disabled>${escapeHtml(t().sendingEmail)}</button>`;
  return `${results}<button class="nav-btn nx-send" data-email-news="${id}"${busy}>${escapeHtml(t().sendEmail)}</button>`;
}

function progressNumbers(status) {
  const total = Number(status?.total);
  const done = Number(status?.processed) || 0;
  return { total: Number.isFinite(total) && total > 0 ? total : 0, done };
}

function progressHtml(item) {
  if (!isSendingNow(item.id)) return '';
  const { total, done } = progressNumbers(emailStatus.get(item.id));
  const status = emailStatus.get(item.id) || {};
  const bar = total ? `<progress max="${total}" value="${Math.min(done, total)}"></progress>` : '<progress></progress>';
  const text = total ? t().progressText(Math.min(done, total), total) : t().startingSend;
  const detail = total ? `${Number(status.sent) || 0} sent · ${Number(status.failed) || 0} failed · ${Number(status.skipped) || 0} already delivered` : '';
  return `<div class="nx-progress" data-progress="${escapeHtml(item.id)}">${bar}<span class="nx-progress-text">${escapeHtml(text)}</span><span class="nx-progress-detail">${escapeHtml(detail)}</span></div>`;
}

// Updates the progress bars in place so open activity logs are not collapsed.
function refreshProgressBars() {
  document.querySelectorAll('[data-progress]').forEach(node => {
    const id = node.dataset.progress;
    const status = emailStatus.get(id);
    const { total, done } = progressNumbers(status);
    const bar = node.querySelector('progress');
    if (total) { bar.max = total; bar.value = Math.min(done, total); } else { bar.removeAttribute('value'); }
    node.querySelector('.nx-progress-text').textContent = total ? t().progressText(Math.min(done, total), total) : t().startingSend;
    node.querySelector('.nx-progress-detail').textContent = total
      ? `${Number(status?.sent) || 0} sent · ${Number(status?.failed) || 0} failed · ${Number(status?.skipped) || 0} already delivered` : '';
  });
}

// Live email status for every announcement. Progress is written by
// api/publish-news.js while it sends, so this drives the progress bar.
function startStatusListener() {
  if (statusUnsubscribe) return;
  statusUnsubscribe = onSnapshot(collection(services.db, 'newsEmailStatus'), snapshot => {
    const previous = emailStatus;
    emailStatus = new Map(snapshot.docs.map(item => [item.id, item.data()]));
    const changed = [...new Set([...previous.keys(), ...emailStatus.keys()])]
      .some(id => previous.get(id)?.status !== emailStatus.get(id)?.status);
    if (changed) renderNewsList(); else refreshProgressBars();
    renderNewsStats();
  }, error => {
    console.error('Could not watch email status:', error);
    statusUnsubscribe = null;
  });
}

export function resetAdminNews() {
  if (statusUnsubscribe) {
    statusUnsubscribe();
    statusUnsubscribe = null;
  }
  clearTimeout(saveTimer);
  saveTimer = null;
  pendingSave = null;
  newsItems = [];
  drafts = [];
  allForms = [];
  emailStatus = new Map();
  sendingIds = new Set();
  subscribers = [];
  subscribersError = '';
  subscribersLoaded = false;
  editor = null;
  editorDirty = false;
  logCache.clear();
  openLogs.clear();
  if ($('news-editor')?.open) $('news-editor').close();
  if ($('news-confirm')?.open) $('news-confirm').close();
  if ($('news-result')?.open) $('news-result').close();
}

function renderNewsStats() {
  const published = newsItems.filter(item => item.deleted !== true).length;
  const sent = [...emailStatus.values()].filter(item => item.status === 'sent').length;
  $('news-stats').innerHTML = [
    ['Published', published], ['Drafts', drafts.length], ['Emails sent', sent], ['Active subscribers', subscribersLoaded ? activeSubscribers() : '—']
  ].map(([label, value]) => `<div class="fm-stat"><b>${value}</b><span>${label}</span></div>`).join('');
}

function renderNewsList() {
  const list = $('news-admin-list');
  if (!list) return;
  renderNewsStats();
  const needle = newsSearch.trim().toLowerCase();
  const matches = item => !needle || `${item.titleEn || ''} ${item.titleZh || ''}`.toLowerCase().includes(needle);
  const sortedNews = [...newsItems].sort((a, b) => timeMillis(b.updatedAt) - timeMillis(a.updatedAt))
    .filter(item => matches(item) || (needle && codeOf(item).toLowerCase().includes(needle)))
    .filter(item => newsFilter === 'all' || (newsFilter === 'published' && item.deleted !== true) || (newsFilter === 'deleted' && item.deleted === true));
  const sortedDrafts = [...drafts].sort((a, b) => timeMillis(b.updatedAt) - timeMillis(a.updatedAt))
    .filter(matches)
    .filter(() => newsFilter === 'all' || newsFilter === 'drafts');

  if (!sortedNews.length && !sortedDrafts.length) {
    list.innerHTML = `<div class="fm-empty">${escapeHtml(newsItems.length || drafts.length ? 'Nothing matches.' : t().empty)}</div>`;
    return;
  }

  const canWrite = services.can('news.write');
  const canTest = canWrite || services.can('news.send');

  const draftCards = sortedDrafts.map(draft => {
    const form = draft.formId ? formById(draft.formId) : null;
    return `<article class="nx-card nx-draft">
      <div class="nx-main">
        <div class="nx-card-top"><span class="fm-chip fm-chip-draft">${escapeHtml(t().draft)}</span><span class="nx-when">Saved ${escapeHtml(formatDate(draft.updatedAt, 'en-HK', { dateStyle: 'medium', timeStyle: 'short' }))}${draft.updatedBy ? ` by ${escapeHtml(draft.updatedBy)}` : ''}</span></div>
        <h3 class="nx-title">${escapeHtml(draft.titleEn || draft.titleZh || 'Untitled draft')}</h3>
        <p class="nx-sub">${escapeHtml(draft.newsId ? 'Editing a published announcement' : 'New announcement draft')}</p>
        ${form ? `<div class="nx-tags"><span class="nx-tag">Form: ${escapeHtml(form.title || 'Untitled form')}</span></div>` : ''}
      </div>
      <div class="nx-actions">${canWrite ? `<button class="nav-btn" data-edit-draft="${escapeHtml(draft.id)}">${escapeHtml(t().edit)}</button>` : ''}${canTest ? `<button class="nav-btn" data-test-news="${escapeHtml(draft.id)}" data-test-draft="1">Send me a test</button>` : ''}${canWrite ? `<button class="nav-btn nav-btn-danger" data-delete-draft="${escapeHtml(draft.id)}">${escapeHtml(t().remove)}</button>` : ''}
        <button class="nav-btn nx-log-toggle" data-show-logs="${escapeHtml(draftKey(draft.id))}" aria-expanded="${openLogs.has(draftKey(draft.id))}">${escapeHtml(t().logs)}</button>
      </div>
      <div class="nx-logs${openLogs.has(draftKey(draft.id)) ? ' open' : ''}" data-log-wrap="${escapeHtml(draftKey(draft.id))}"><div class="nx-logs-inner"><ol class="news-log-list" data-log-list="${escapeHtml(draftKey(draft.id))}">${logItemsHtml(draftKey(draft.id))}</ol></div></div>
    </article>`;
  }).join('');

  const articleCards = sortedNews.map(item => {
    const removed = item.deleted === true;
    const id = escapeHtml(item.id);
    const status = emailStatus.get(item.id);
    return `<article class="nx-card${removed ? ' nx-removed' : ''}" data-article="${id}">
      <div class="nx-main">
        <div class="nx-card-top">
          <code class="nx-code" title="Document ID: ${id}">${escapeHtml(codeOf(item))}</code>
          <span class="fm-chip ${removed ? 'fm-chip-closed' : 'fm-chip-live'}">${escapeHtml(removed ? t().deleted : t().published)}</span>
          ${removed ? '' : emailChip(item)}
          <span class="nx-when">${escapeHtml(formatDate(item.publishedAt || item.updatedAt, 'en-HK', { dateStyle: 'medium', timeStyle: 'short' }))}</span>
        </div>
        <h3 class="nx-title">${escapeHtml(item.titleEn || item.titleZh || '')}${item.titleZh && item.titleEn ? ` <span class="nx-title-zh">${escapeHtml(item.titleZh)}</span>` : ''}</h3>
        ${item.formId ? `<div class="nx-tags"><span class="nx-tag">Form: ${escapeHtml(item.formTitle || formById(item.formId)?.title || item.formId)}</span></div>` : ''}
        ${status?.status === 'sent' ? `<p class="nx-sentline">${status.manual ? 'Marked as sent manually' : `Emailed by ${escapeHtml(status.startedByName || status.startedByEmail || 'an admin')}`} · ${escapeHtml(formatDate(status.startedAt, 'en-HK', { dateStyle: 'medium', timeStyle: 'short' }))}</p>` : ''}
        ${removed ? '' : progressHtml(item)}
      </div>
      <div class="nx-actions">
        ${canWrite ? `<button class="nav-btn" data-edit-news="${id}">${escapeHtml(t().edit)}</button>` : ''}
        ${removed
        ? (canWrite ? `<button class="nav-btn" data-restore-news="${id}">${escapeHtml(t().restore)}</button>` : '')
        : `${emailButton(item)}${canTest ? `<button class="nav-btn" data-test-news="${id}">Send me a test</button>` : ''}${canWrite ? `<button class="nav-btn nav-btn-danger" data-delete-news="${id}">${escapeHtml(t().remove)}</button>` : ''}`}
        <button class="nav-btn nx-log-toggle" data-show-logs="${id}" aria-expanded="${openLogs.has(item.id)}">${escapeHtml(t().logs)}</button>
      </div>
      <div class="nx-logs${openLogs.has(item.id) ? ' open' : ''}" data-log-wrap="${id}"><div class="nx-logs-inner"><ol class="news-log-list" data-log-list="${id}">${logItemsHtml(item.id)}</ol></div></div>
    </article>`;
  }).join('');
  list.innerHTML = draftCards + articleCards;
}

function startNewDraft() {
  showEditor({ newsId: null, draftId: null });
}

function editDraft(draftId) {
  const draft = drafts.find(item => item.id === draftId);
  if (draft) showEditor({ newsId: draft.newsId || null, draftId: draft.id }, draft);
}

function editNews(newsId) {
  const article = newsItems.find(item => item.id === newsId);
  if (!article) return;
  const existingDraft = drafts.find(item => item.newsId === newsId);
  showEditor(
    { newsId, draftId: existingDraft?.id || null },
    existingDraft || article
  );
}

async function actorDetails() {
  const user = services.auth.currentUser;
  return { actorName: user?.displayName || user?.email || 'Admin', actorEmail: user?.email || '' };
}

const CARRY_LOGS_IN_BATCH = 150;
const LOG_BATCH_SIZE = 200;

async function finishCarryingLogs(articleRef, oldLogDocs, carriedOver) {
  try {
    for (let start = carriedOver; start < oldLogDocs.length; start += LOG_BATCH_SIZE) {
      const batch = writeBatch(services.db);
      oldLogDocs.slice(start, start + LOG_BATCH_SIZE).forEach(item => batch.set(doc(collection(articleRef, 'logs')), item.data()));
      await batch.commit();
    }
    for (let start = 0; start < oldLogDocs.length; start += LOG_BATCH_SIZE) {
      const batch = writeBatch(services.db);
      oldLogDocs.slice(start, start + LOG_BATCH_SIZE).forEach(item => batch.delete(item.ref));
      await batch.commit();
    }
  } catch (error) {
    console.error('Could not finish moving the news activity log:', error);
  }
}

async function publishDraft() {
  if (!editor) return;
  const values = editorValues();
  if (fields.some(field => !values[field])) {
    setEditorStatus(t().missing, true);
    return;
  }
  const oldId = editor.newsId || null;
  const confirmed = await askConfirm({
    title: t().confirmPublishTitle,
    message: oldId ? t().confirmPublishEdit : t().confirmPublish,
    confirmText: t().publish
  });
  if (!confirmed) return;
  $('news-publish-btn').disabled = true;
  setEditorStatus(t().publishing);
  try {
    if (!(await saveDraft())) throw new Error(t().saveFailed);
    const { actorName, actorEmail } = await actorDetails();
    const articleRef = doc(collection(services.db, 'news'));
    const newsCode = makeNewsCode();
    const batch = writeBatch(services.db);
    const attachedForm = formById($('news-form-select').value);
    batch.set(articleRef, {
      ...values,
      newsCode,
      formId: attachedForm?.id || null,
      formTitle: attachedForm?.title || null,
      status: 'published',
      deleted: false,
      revision: 1,
      updatedAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      publishedAt: serverTimestamp()
    });
    batch.set(doc(collection(articleRef, 'logs')), {
      action: oldId ? 'edited' : 'announced',
      actorName,
      actorEmail,
      timestamp: serverTimestamp()
    });
    let oldLogDocs = [];
    const draftIds = new Set(drafts.filter(item => oldId && item.newsId === oldId).map(item => item.id));
    if (editor.draftId) draftIds.add(editor.draftId);
    if (oldId) {
      const oldRef = doc(services.db, 'news', oldId);
      const oldLogs = await getDocs(collection(oldRef, 'logs'));
      oldLogDocs = oldLogs.docs;
      batch.delete(oldRef);
    }
    for (const id of draftIds) {
      const draftLogs = await getDocs(collection(services.db, 'newsDrafts', id, 'logs'));
      oldLogDocs = oldLogDocs.concat(draftLogs.docs);
    }
    const carriedOver = Math.min(oldLogDocs.length, CARRY_LOGS_IN_BATCH);
    oldLogDocs.slice(0, carriedOver).forEach(item => batch.set(doc(collection(articleRef, 'logs')), item.data()));
    draftIds.forEach(id => batch.delete(doc(services.db, 'newsDrafts', id)));
    await batch.commit();
    if (oldLogDocs.length) await finishCarryingLogs(articleRef, oldLogDocs, carriedOver);
    await closeEditor();
    await loadNewsData();
  } catch (error) {
    console.error('Could not publish news:', error);
    setEditorStatus(error.message || t().loadFailed, true);
  } finally {
    $('news-publish-btn').disabled = false;
  }
}

async function removeDraft(draftId) {
  if (!(await askConfirm({ title: t().confirmDraftTitle, message: t().confirmDraft, confirmText: t().remove, danger: true }))) return;
  try {
    const draftLogs = await getDocs(collection(services.db, 'newsDrafts', draftId, 'logs'));
    for (let start = 0; start < draftLogs.docs.length; start += LOG_BATCH_SIZE) {
      const batch = writeBatch(services.db);
      draftLogs.docs.slice(start, start + LOG_BATCH_SIZE).forEach(item => batch.delete(item.ref));
      await batch.commit();
    }
    await deleteDoc(doc(services.db, 'newsDrafts', draftId));
    logCache.delete(draftKey(draftId));
    openLogs.delete(draftKey(draftId));
    drafts = drafts.filter(item => item.id !== draftId);
    if (editor?.draftId === draftId) await closeEditor();
    renderNewsList();
  } catch (error) {
    console.error('Could not delete draft:', error);
    await showNotice(error.message);
  }
}

async function setDeleted(newsId, deleted) {
  const accepted = await askConfirm({
    title: deleted ? t().confirmDeleteTitle : t().confirmRestoreTitle,
    message: deleted ? t().confirmDelete : t().confirmRestore,
    confirmText: deleted ? t().remove : t().restore,
    danger: deleted
  });
  if (!accepted) return;
  try {
    const { actorName, actorEmail } = await actorDetails();
    const articleRef = doc(services.db, 'news', newsId);
    const batch = writeBatch(services.db);
    const article = newsItems.find(item => item.id === newsId);
    batch.update(articleRef, { deleted, revision: (Number(article?.revision) || 0) + 1, updatedAt: serverTimestamp() });
    batch.set(doc(collection(articleRef, 'logs')), {
      action: deleted ? 'deleted' : 'restored',
      actorName,
      actorEmail,
      timestamp: serverTimestamp()
    });
    await batch.commit();
    await loadNewsData();
  } catch (error) {
    console.error('Could not update news visibility:', error);
    await showNotice(error.message);
  }
}

const logDateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Hong_Kong' });

function logItemsHtml(newsId) {
  const cached = logCache.get(newsId);
  if (!cached) return `<li>${escapeHtml(t().loading)}</li>`;
  if (cached.error) return `<li>${escapeHtml(cached.error)}</li>`;
  if (!cached.logs.length) return `<li>${escapeHtml(t().noLogs)}</li>`;
  return cached.logs.map(entry => {
    const date = entry.timestamp?.toDate?.();
    const dateText = date ? logDateFormat.format(date) : '';
    return `<li>${escapeHtml(entry.action)} — ${escapeHtml(entry.actorName || entry.actorEmail)} ${entry.actorEmail ? `(${escapeHtml(entry.actorEmail)})` : ''}${entry.requestedBy ? ` · asked by ${escapeHtml(entry.requestedBy)}` : ''} ${dateText ? `· ${escapeHtml(dateText)} HKT` : ''}</li>`;
  }).join('');
}

function paintLogs(newsId) {
  const list = document.querySelector(`[data-log-list="${CSS.escape(newsId)}"]`);
  if (list) list.innerHTML = logItemsHtml(newsId);
}

async function fetchLogs(newsId, revision) {
  const cached = logCache.get(newsId);
  if (cached && !cached.error && cached.revision === revision) return;
  try {
    const snapshot = await getDocs(logCollection(newsId));
    const logs = snapshot.docs.map(item => item.data()).sort((a, b) => timeMillis(b.timestamp) - timeMillis(a.timestamp));
    logCache.set(newsId, { revision, logs });
  } catch (error) {
    console.error('Could not load news audit log:', error);
    logCache.set(newsId, { revision, error: error.message, logs: [] });
  }
  paintLogs(newsId);
}

// Every announcement's log is fetched as soon as the list loads, so opening one is instant.
async function preloadAllLogs() {
  const queue = [
    ...newsItems.map(item => [item.id, item.revision ?? null]),
    ...drafts.map(item => [draftKey(item.id), null])
  ];
  const worker = async () => {
    while (queue.length) {
      const [id, revision] = queue.shift();
      await fetchLogs(id, revision);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

function showLogs(newsId) {
  const wrap = document.querySelector(`[data-log-wrap="${CSS.escape(newsId)}"]`);
  if (!wrap) return;
  const open = !wrap.classList.contains('open');
  wrap.classList.toggle('open', open);
  document.querySelector(`[data-show-logs="${CSS.escape(newsId)}"]`)?.setAttribute('aria-expanded', String(open));
  if (open) openLogs.add(newsId); else openLogs.delete(newsId);
  if (open && !logCache.get(newsId)?.logs?.length && !logCache.get(newsId)?.error) {
    const article = newsItems.find(item => item.id === newsId);
    fetchLogs(newsId, article?.revision ?? null);
  }
}

function whoWhen(info) {
  return {
    who: info?.sentByName || info?.startedByName || info?.sentByEmail || info?.startedByEmail || 'an admin',
    when: formatDate(info?.sentAt ?? info?.startedAt, 'en-HK', { dateStyle: 'medium', timeStyle: 'short' })
  };
}

// Works for a newsEmailStatus document and for the JSON returned by the API.
function normaliseResult(raw) {
  const num = value => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);
  const failed = num(raw.failed);
  const delivered = num(raw.delivered);
  const remaining = num(raw.remaining ?? raw.deferred);
  const total = num(raw.total) ?? (delivered !== null && failed !== null ? delivered + failed + (remaining || 0) : null);
  return {
    status: raw.status,
    manual: raw.manual === true,
    total, delivered, failed, remaining,
    sent: num(raw.sent), skipped: num(raw.skipped),
    durationMs: num(raw.durationMs),
    who: raw.startedByName || raw.sentByName || raw.startedByEmail || raw.sentByEmail || 'an admin',
    when: formatDate(raw.startedAt ?? raw.sentAt, 'en-HK', { dateStyle: 'medium', timeStyle: 'short' }),
    failedList: Array.isArray(raw.failedList) ? raw.failedList : []
  };
}

function showResults(raw) {
  const r = normaliseResult(raw);
  const text = t();
  const stat = (value, label, tone = '') => `<div class="nx-res-stat ${tone}"><b>${value === null ? '—' : value}</b><span>${escapeHtml(label)}</span></div>`;
  const notes = [];
  if (r.manual) notes.push(text.resultManual);
  else if (r.status === 'sent') notes.push(text.resultSent);
  else if (r.status === 'partial') notes.push(text.resultPartial(r.remaining || 0));
  else if (r.status === 'failed') notes.push(text.resultFailed);
  if (!r.manual) notes.push(text.resultBy(r.who, r.when));
  if (r.sent !== null && r.skipped !== null && r.skipped > 0) notes.push(text.resultRun(r.sent, r.skipped));
  if (r.durationMs) notes.push(text.resultTook(Math.max(1, Math.round(r.durationMs / 1000))));
  const shown = r.failedList.length;
  const missing = Math.max(0, (r.failed || 0) - shown);
  $('news-result-title').textContent = text.resultsTitle;
  $('news-result-body').innerHTML = `
    <div class="nx-res-grid">
      ${stat(r.total, 'Recipients')}
      ${stat(r.delivered, 'Successful', 'ok')}
      ${stat(r.failed, 'Failed', r.failed ? 'bad' : '')}
      ${r.remaining ? stat(r.remaining, 'Not attempted yet', 'warn') : ''}
    </div>
    ${notes.map(note => `<p class="nx-res-note">${escapeHtml(note)}</p>`).join('')}
    ${shown ? `<details class="nx-res-failed"><summary>${escapeHtml(text.failedHeading(r.failed ?? shown))}</summary>
      <ul>${r.failedList.map(item => `<li><span>${escapeHtml(item.email)}</span><em>${escapeHtml(item.reason)}</em></li>`).join('')}</ul>
      ${missing ? `<p class="nx-res-note">${escapeHtml(text.failedMore(missing))}</p>` : ''}</details>` : ''}`;
  const dialog = $('news-result');
  return new Promise(resolve => {
    const close = () => { dialog.removeEventListener('close', close); resolve(); };
    dialog.addEventListener('close', close);
    if (!dialog.open) dialog.showModal();
  });
}

async function sendNewsEmail(button) {
  const newsId = button.dataset.emailNews;
  const status = emailStatus.get(newsId);
  if (status?.status === 'sent') {
    await showResults(status);
    return;
  }
  if (status?.status === 'sending' && Date.now() - timeMillis(status.claimedAt) < 10 * 60 * 1000) {
    await askConfirm({ title: t().sentInfoTitle, message: t().inProgress(whoWhen(status).who), hideCancel: true });
    return;
  }
  const resuming = status?.status === 'partial';
  if (!subscribersLoaded) await loadSubscribers();
  if (!resuming) {
    const confirmed = await askConfirm({
      title: t().confirmSendTitle,
      message: t().confirmSend(activeSubscribers()),
      confirmText: t().sendEmail
    });
    if (!confirmed) return;
  }
  sendingIds.add(newsId);
  renderNewsList();
  try {
    const token = await services.auth.currentUser.getIdToken();
    const response = await apiFetch(`${services.apiBase}/api/publish-news`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ newsId })
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 409 && result.status) {
      emailStatus.set(newsId, { ...result.status, startedByName: result.status.sentByName, startedByEmail: result.status.sentByEmail, startedAt: { toMillis: () => result.status.sentAt } });
      const { who, when } = whoWhen(result.status);
      await askConfirm({
        title: t().sentInfoTitle,
        message: result.code === 'ALREADY_SENT' ? t().sentInfo(who, when) : t().inProgress(who),
        hideCancel: true
      });
    } else if (!response.ok) {
      throw new Error(result.error || t().emailFailed);
    } else if (result.status) {
      sendingIds.delete(newsId);
      renderNewsList();
      await showResults({ ...result, ...(result.info || {}), status: result.status });
    } else {
      await showNotice('There are no active subscribers to email yet.');
    }
  } catch (error) {
    console.error('Could not send news email:', error);
    await showNotice(error.message || t().emailFailed);
  } finally {
    sendingIds.delete(newsId);
    try {
      const snapshot = await getDocs(collection(services.db, 'newsEmailStatus'));
      emailStatus = new Map(snapshot.docs.map(item => [item.id, item.data()]));
    } catch (error) {
      console.error('Could not refresh email status:', error);
    }
    renderNewsList();
  }
}

async function sendTestEmail(button) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Sending…';
  try {
    const token = await services.auth.currentUser.getIdToken();
    const response = await apiFetch(`${services.apiBase}/api/publish-news`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ newsId: button.dataset.testNews, test: true, draft: button.dataset.testDraft === '1' })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.test) throw new Error(result.error || t().emailFailed);
    const logKey = button.dataset.testDraft === '1' ? draftKey(button.dataset.testNews) : button.dataset.testNews;
    logCache.delete(logKey);
    if (openLogs.has(logKey)) fetchLogs(logKey, null);
    await showNotice(`Test email sent to ${result.to}.`);
  } catch (error) {
    console.error('Could not send test email:', error);
    await showNotice(error.message || t().emailFailed);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

export function initAdminNews(options) {
  services = options;
  if (!initialized) {
    initialized = true;
    $('news-new-btn').addEventListener('click', startNewDraft);
    $('news-result-close').addEventListener('click', () => $('news-result').close());
    $('news-cancel-btn').addEventListener('click', () => closeEditor(true));
    $('news-editor').addEventListener('cancel', event => {
      event.preventDefault();
      if (!$('news-confirm').open) closeEditor(true);
    });
    $('news-publish-btn').addEventListener('click', publishDraft);
    $('news-close-x').addEventListener('click', () => closeEditor(true));
    $('news-form-select').addEventListener('change', scheduleSave);
    $('news-body-en').addEventListener('input', updateCounters);
    $('news-body-zh').addEventListener('input', updateCounters);
    $('news-search').addEventListener('input', event => { newsSearch = event.target.value; renderNewsList(); });
    $('news-filters').addEventListener('click', event => {
      const button = event.target.closest('[data-nf]');
      if (!button) return;
      newsFilter = button.dataset.nf;
      $('news-filters').querySelectorAll('.dest-btn').forEach(item => item.classList.toggle('active', item === button));
      renderNewsList();
    });
    const newsList = $('news-admin-list');
    newsList.addEventListener('click', event => {
      const hit = attr => event.target.closest(`[${attr}]`);
      let node;
      if ((node = hit('data-edit-draft'))) editDraft(node.dataset.editDraft);
      else if ((node = hit('data-delete-draft'))) removeDraft(node.dataset.deleteDraft);
      else if ((node = hit('data-edit-news'))) editNews(node.dataset.editNews);
      else if ((node = hit('data-delete-news'))) setDeleted(node.dataset.deleteNews, true);
      else if ((node = hit('data-restore-news'))) setDeleted(node.dataset.restoreNews, false);
      else if ((node = hit('data-show-logs'))) showLogs(node.dataset.showLogs);
      else if ((node = hit('data-results-news'))) { const info = emailStatus.get(node.dataset.resultsNews); if (info) showResults(info); }
      else if ((node = hit('data-email-news'))) sendNewsEmail(node);
      else if ((node = hit('data-test-news'))) sendTestEmail(node);
    });
    $('news-sub-search').addEventListener('input', renderSubscribers);
    $('news-sub-filter').addEventListener('change', renderSubscribers);
    $('news-sub-refresh').addEventListener('click', loadSubscribers);
    onStudentRosterChange(() => { if (subscribersLoaded) renderSubscribers(); });
    renderNewsList();
    renderSubscribers();
    fields.forEach(field => $(fieldElements[field]).addEventListener('input', scheduleSave));
  }
  startStatusListener();
  return loadNewsData();
}