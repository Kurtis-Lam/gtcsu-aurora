import { apiFetch } from './api-config.js';

import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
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
    loading:'Loading announcements…', loadFailed:'Could not load announcements.',
    empty:'No announcements or drafts yet.', published:'Published', deleted:'Deleted',
    draft:'Draft', edit:'Edit', remove:'Delete', restore:'Restore', logs:'Activity log',
    save:'Saving draft…', saved:'Draft saved automatically.', saveFailed:'Draft could not be saved.',
    publishing:'Publishing…', confirmPublish:'Publish this announcement? Students will be able to read it immediately.',
    confirmPublishEdit:'Publish the edited announcement? The old version will be permanently deleted and the new version will be published as a new announcement. No email is sent until you press Send email.',
    confirmPublishTitle:'Publish announcement', confirmDeleteTitle:'Delete announcement', confirmRestoreTitle:'Restore announcement',
    confirmDraftTitle:'Delete draft', confirmDraft:'Permanently delete this draft?', notice:'Notice', publish:'Publish',
    missing:'Complete both language titles and announcement texts before publishing.',
    confirmDelete:'Move this announcement to deleted items?', confirmRestore:'Restore and republish this announcement?',
    ok:'OK', cancel:'Cancel',
    sendEmail:'Send email', sentEmail:'Sent', resumeEmail:'Resume sending', sendingEmail:'Sending…',
    confirmSendTitle:'Send this announcement by email?',
    confirmSend:n => `It will be emailed to ${n} active subscriber${n === 1 ? '' : 's'}. This can only be done once and cannot be undone or resent.`,
    sentInfoTitle:'Email already sent',
    sentInfo:(who,when) => `This announcement was emailed by ${who} on ${when}. Emails can only be sent once, so it cannot be sent again.`,
    inProgress:(who) => `${who} is sending this email right now. Please check again in a minute.`,
    emailResult:(sent,failed,skipped) => `Email delivery: ${sent} sent, ${failed} failed, ${skipped} already delivered.`,
    emailPartial:left => `Sending paused with ${left} recipient${left === 1 ? '' : 's'} left. Press Resume sending to finish. Nobody receives it twice.`,
    emailNone:'Nothing was delivered, so this email is not marked as sent. You can try again.',
    emailFailed:'Could not send the emails. Nothing was marked as sent, so you can try again.',
    attachNone:'No form', formClosedTag:'closed', formDraftTag:'draft',
    noLogs:'No activity has been recorded.', saveFirst:'Start typing to create an auto-saved draft.',
    subscribers:'News subscribers', subActive:'active', subLoading:'Loading subscribers…',
    subFailed:'Could not load subscribers.', subSearch:'Search by email…', subRefresh:'Refresh',
    subFilterActive:'Active only', subFilterUnsub:'Unsubscribed only', subFilterAll:'All',
    subStatActive:'Active subscribers', subStatUnsub:'Unsubscribed', subStatTotal:'Total sign-ups',
    subEmail:'Email', subLanguage:'Language', subStatus:'Status', subSince:'Subscribed on', subUntil:'Unsubscribed on',
    subStatusActive:'Subscribed', subStatusOff:'Unsubscribed', subEmpty:'No subscribers match.',
    subShowing:(shown,total) => `Showing ${shown} of ${total}`
  }
};

const t = () => messages.en;
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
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

const showNotice = message => askConfirm({ title:t().notice, message, hideCancel:true });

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
      } else {
        const draftRef = await addDoc(collection(services.db, 'newsDrafts'), {
          ...payload,
          createdAt:serverTimestamp(),
          createdBy:services.auth.currentUser?.email || ''
        });
        targetEditor.draftId = draftRef.id;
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
  return snapshot.docs.map(item => ({ id:item.id, ...item.data() }));
}

async function loadNewsData() {
  const list = $('news-admin-list');
  if (!newsItems.length && !drafts.length) list.innerHTML = `<div class="fm-empty">${escapeHtml(t().loading)}</div>`;
  try {
    const [newsSnapshot, draftSnapshot, formSnapshot, statusSnapshot] = await Promise.all([
      getDocs(collection(services.db, 'news')),
      getDocs(collection(services.db, 'newsDrafts')),
      getDocs(collection(services.db, 'forms')).catch(() => null),
      getDocs(collection(services.db, 'newsEmailStatus')).catch(() => null)
    ]);
    newsItems = newsSnapshot.docs.map(item => ({ id:item.id, ...item.data() }));
    drafts = draftSnapshot.docs.map(item => ({ id:item.id, ...item.data() }));
    if (formSnapshot) allForms = formSnapshot.docs.map(item => ({ id:item.id, ...item.data() }));
    if (statusSnapshot) emailStatus = new Map(statusSnapshot.docs.map(item => [item.id, item.data()]));
    renderNewsList();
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
const formatDate = value => {
  const ms = timeMillis(value);
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-HK', { dateStyle:'medium', timeStyle:'short' });
};

async function loadSubscribers() {
  const table = $('news-sub-table');
  if (table && !subscribersLoaded) table.innerHTML = `<div class="news-sub-empty">${escapeHtml(t().subLoading)}</div>`;
  try {
    const snapshot = await getDocs(collection(services.db, 'newsSubscriptions'));
    subscribers = snapshot.docs.map(item => ({ id:item.id, ...item.data() }));
    subscribersError = '';
    subscribersLoaded = true;
  } catch (error) {
    console.error('Could not load news subscribers:', error);
    subscribers = [];
    subscribersError = error.message || '';
  }
  renderSubscribers();
  renderNewsStats();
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

  const query = $('news-sub-search').value.trim().toLowerCase();
  const filter = $('news-sub-filter').value;
  const rows = subscribers
    .filter(item => filter === 'all' || (filter === 'active' ? item.subscribed === true : item.subscribed !== true))
    .filter(item => !query || String(item.email || '').toLowerCase().includes(query))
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
          <td>${escapeHtml(formatDate(item.createdAt))}</td>
          <td>${escapeHtml(item.subscribed === true ? '—' : formatDate(item.unsubscribedAt))}</td>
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

function emailButton(item) {
  const status = emailStatus.get(item.id);
  const id = escapeHtml(item.id);
  const busy = sendingIds.has(item.id) ? ' disabled' : '';
  if (status?.status === 'sent') return `<button class="nav-btn nx-sent" data-email-news="${id}">&#10003; ${escapeHtml(t().sentEmail)}</button>`;
  if (status?.status === 'partial') return `<button class="nav-btn" data-email-news="${id}"${busy}>${escapeHtml(t().resumeEmail)}${Number.isFinite(status.remaining) ? ` (${status.remaining})` : ''}</button>`;
  if (status?.status === 'sending' && Date.now() - timeMillis(status.claimedAt) < 10 * 60 * 1000) return `<button class="nav-btn" data-email-news="${id}">${escapeHtml(t().sendingEmail)}</button>`;
  return `<button class="nav-btn nx-send" data-email-news="${id}"${busy}>${escapeHtml(sendingIds.has(item.id) ? t().sendingEmail : t().sendEmail)}</button>`;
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
  const sortedNews = [...newsItems].sort((a,b) => timeMillis(b.updatedAt) - timeMillis(a.updatedAt))
    .filter(matches)
    .filter(item => newsFilter === 'all' || (newsFilter === 'published' && item.deleted !== true) || (newsFilter === 'deleted' && item.deleted === true));
  const sortedDrafts = [...drafts].sort((a,b) => timeMillis(b.updatedAt) - timeMillis(a.updatedAt))
    .filter(matches)
    .filter(() => newsFilter === 'all' || newsFilter === 'drafts');

  if (!sortedNews.length && !sortedDrafts.length) {
    list.innerHTML = `<div class="fm-empty">${escapeHtml(newsItems.length || drafts.length ? 'Nothing matches.' : t().empty)}</div>`;
    return;
  }

  const draftCards = sortedDrafts.map(draft => {
    const form = draft.formId ? formById(draft.formId) : null;
    return `<article class="nx-card nx-draft">
      <div class="nx-card-top"><span class="fm-chip fm-chip-draft">${escapeHtml(t().draft)}</span><span class="nx-when">Saved ${escapeHtml(formatDate(draft.updatedAt))}${draft.updatedBy ? ` by ${escapeHtml(draft.updatedBy)}` : ''}</span></div>
      <h3 class="nx-title">${escapeHtml(draft.titleEn || draft.titleZh || 'Untitled draft')}</h3>
      <p class="nx-sub">${escapeHtml(draft.newsId ? 'Editing a published announcement' : 'New announcement draft')}</p>
      ${form ? `<div class="nx-tags"><span class="nx-tag">Form: ${escapeHtml(form.title || 'Untitled form')}</span></div>` : ''}
      <div class="nx-actions"><button class="nav-btn" data-edit-draft="${escapeHtml(draft.id)}">${escapeHtml(t().edit)}</button><button class="nav-btn nav-btn-danger" data-delete-draft="${escapeHtml(draft.id)}">${escapeHtml(t().remove)}</button></div>
    </article>`;
  }).join('');

  const articleCards = sortedNews.map(item => {
    const removed = item.deleted === true;
    const id = escapeHtml(item.id);
    const status = emailStatus.get(item.id);
    return `<article class="nx-card${removed ? ' nx-removed' : ''}" data-article="${id}">
      <div class="nx-card-top">
        <span class="fm-chip ${removed ? 'fm-chip-closed' : 'fm-chip-live'}">${escapeHtml(removed ? t().deleted : t().published)}</span>
        ${removed ? '' : emailChip(item)}
        <span class="nx-when">${escapeHtml(formatDate(item.publishedAt || item.updatedAt))}</span>
      </div>
      <h3 class="nx-title">${escapeHtml(item.titleEn || item.titleZh || '')}</h3>
      <p class="nx-sub">${escapeHtml(item.titleZh || '')}</p>
      ${item.formId ? `<div class="nx-tags"><span class="nx-tag">Form: ${escapeHtml(item.formTitle || formById(item.formId)?.title || item.formId)}</span></div>` : ''}
      ${status?.status === 'sent' ? `<p class="nx-sentline">Emailed by ${escapeHtml(status.startedByName || status.startedByEmail || 'an admin')} · ${escapeHtml(formatDate(status.startedAt))}</p>` : ''}
      <div class="nx-actions">
        <button class="nav-btn" data-edit-news="${id}">${escapeHtml(t().edit)}</button>
        ${removed
          ? `<button class="nav-btn" data-restore-news="${id}">${escapeHtml(t().restore)}</button>`
          : `${emailButton(item)}<button class="nav-btn nav-btn-danger" data-delete-news="${id}">${escapeHtml(t().remove)}</button>`}
        <button class="nav-btn" data-show-logs="${id}">${escapeHtml(t().logs)}</button>
      </div>
      <ol class="news-log-list hidden" data-log-list="${id}"></ol>
    </article>`;
  }).join('');
  list.innerHTML = draftCards + articleCards;
}

function startNewDraft() {
  showEditor({ newsId:null, draftId:null });
}

function editDraft(draftId) {
  const draft = drafts.find(item => item.id === draftId);
  if (draft) showEditor({ newsId:draft.newsId || null, draftId:draft.id }, draft);
}

function editNews(newsId) {
  const article = newsItems.find(item => item.id === newsId);
  if (!article) return;
  const existingDraft = drafts.find(item => item.newsId === newsId);
  showEditor(
    { newsId, draftId:existingDraft?.id || null },
    existingDraft || article
  );
}

async function actorDetails() {
  const user = services.auth.currentUser;
  return { actorName:user?.displayName || user?.email || 'Admin', actorEmail:user?.email || '' };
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
    title:t().confirmPublishTitle,
    message:oldId ? t().confirmPublishEdit : t().confirmPublish,
    confirmText:t().publish
  });
  if (!confirmed) return;
  $('news-publish-btn').disabled = true;
  setEditorStatus(t().publishing);
  try {
    if (!(await saveDraft())) throw new Error(t().saveFailed);
    const { actorName, actorEmail } = await actorDetails();
    const articleRef = doc(collection(services.db, 'news'));
    const batch = writeBatch(services.db);
    const attachedForm = formById($('news-form-select').value);
    batch.set(articleRef, {
      ...values,
      formId:attachedForm?.id || null,
      formTitle:attachedForm?.title || null,
      status:'published',
      deleted:false,
      revision:1,
      updatedAt:serverTimestamp(),
      createdAt:serverTimestamp(),
      publishedAt:serverTimestamp()
    });
    batch.set(doc(collection(articleRef, 'logs')), {
      action:oldId ? 'edited' : 'announced',
      actorName,
      actorEmail,
      timestamp:serverTimestamp()
    });
    if (oldId) {
      const oldRef = doc(services.db, 'news', oldId);
      const oldLogs = await getDocs(collection(oldRef, 'logs'));
      oldLogs.docs.forEach(item => batch.delete(item.ref));
      batch.delete(oldRef);
      drafts.filter(item => item.newsId === oldId).forEach(item => batch.delete(doc(services.db, 'newsDrafts', item.id)));
    }
    if (editor.draftId) batch.delete(doc(services.db, 'newsDrafts', editor.draftId));
    await batch.commit();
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
  if (!(await askConfirm({ title:t().confirmDraftTitle, message:t().confirmDraft, confirmText:t().remove, danger:true }))) return;
  try {
    await deleteDoc(doc(services.db, 'newsDrafts', draftId));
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
    title:deleted ? t().confirmDeleteTitle : t().confirmRestoreTitle,
    message:deleted ? t().confirmDelete : t().confirmRestore,
    confirmText:deleted ? t().remove : t().restore,
    danger:deleted
  });
  if (!accepted) return;
  try {
    const { actorName, actorEmail } = await actorDetails();
    const articleRef = doc(services.db, 'news', newsId);
    const batch = writeBatch(services.db);
    const article = newsItems.find(item => item.id === newsId);
    batch.update(articleRef, { deleted, revision:(Number(article?.revision) || 0) + 1, updatedAt:serverTimestamp() });
    batch.set(doc(collection(articleRef, 'logs')), {
      action:deleted ? 'deleted' : 'restored',
      actorName,
      actorEmail,
      timestamp:serverTimestamp()
    });
    await batch.commit();
    await loadNewsData();
  } catch (error) {
    console.error('Could not update news visibility:', error);
    await showNotice(error.message);
  }
}

async function showLogs(newsId) {
  const logList = document.querySelector(`[data-log-list="${CSS.escape(newsId)}"]`);
  if (!logList) return;
  if (!logList.classList.contains('hidden')) {
    logList.classList.add('hidden');
    return;
  }
  logList.classList.remove('hidden');
  logList.textContent = t().loading;
  try {
    const snapshot = await getDocs(collection(services.db, 'news', newsId, 'logs'));
    const logs = snapshot.docs.map(item => item.data()).sort((a,b) => timeMillis(b.timestamp) - timeMillis(a.timestamp));
    logList.innerHTML = logs.length ? logs.map(entry => {
      const action = entry.action;
      const date = entry.timestamp?.toDate?.();
      const dateText = date ? new Intl.DateTimeFormat('en-GB', { dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Hong_Kong' }).format(date) : '';
      return `<li>${escapeHtml(action)} — ${escapeHtml(entry.actorName || entry.actorEmail)} ${entry.actorEmail ? `(${escapeHtml(entry.actorEmail)})` : ''} ${dateText ? `· ${escapeHtml(dateText)} HKT` : ''}</li>`;
    }).join('') : `<li>${escapeHtml(t().noLogs)}</li>`;
  } catch (error) {
    console.error('Could not load news audit log:', error);
    logList.textContent = error.message;
  }
}

function whoWhen(info) {
  return {
    who: info?.sentByName || info?.startedByName || info?.sentByEmail || info?.startedByEmail || 'an admin',
    when: formatDate(info?.sentAt ?? info?.startedAt)
  };
}

async function sendNewsEmail(button) {
  const newsId = button.dataset.emailNews;
  const status = emailStatus.get(newsId);
  if (status?.status === 'sent') {
    const { who, when } = whoWhen(status);
    const email = status.startedByEmail ? ` (${status.startedByEmail})` : '';
    await askConfirm({ title:t().sentInfoTitle, message:t().sentInfo(who + email, when), hideCancel:true });
    return;
  }
  if (status?.status === 'sending' && Date.now() - timeMillis(status.claimedAt) < 10 * 60 * 1000) {
    await askConfirm({ title:t().sentInfoTitle, message:t().inProgress(whoWhen(status).who), hideCancel:true });
    return;
  }
  const resuming = status?.status === 'partial';
  if (!subscribersLoaded) await loadSubscribers();
  if (!resuming) {
    const confirmed = await askConfirm({
      title:t().confirmSendTitle,
      message:t().confirmSend(activeSubscribers()),
      confirmText:t().sendEmail
    });
    if (!confirmed) return;
  }
  sendingIds.add(newsId);
  renderNewsList();
  try {
    const token = await services.auth.currentUser.getIdToken();
    const response = await apiFetch(`${services.apiBase}/api/publish-news`, {
      method:'POST',
      headers:{ 'Content-Type':'application/json', Authorization:`Bearer ${token}` },
      body:JSON.stringify({ newsId })
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 409 && result.status) {
      emailStatus.set(newsId, { ...result.status, startedByName:result.status.sentByName, startedByEmail:result.status.sentByEmail, startedAt:{ toMillis:() => result.status.sentAt } });
      const { who, when } = whoWhen(result.status);
      await askConfirm({
        title:t().sentInfoTitle,
        message:result.code === 'ALREADY_SENT' ? t().sentInfo(who, when) : t().inProgress(who),
        hideCancel:true
      });
    } else if (!response.ok) {
      throw new Error(result.error || t().emailFailed);
    } else if (result.status === 'sent') {
      await showNotice(t().emailResult(result.sent || 0, result.failed || 0, result.skipped || 0));
    } else if (result.status === 'partial') {
      await showNotice(t().emailPartial(result.deferred || 0));
    } else if (result.status === 'failed') {
      await showNotice(t().emailNone);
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

export function initAdminNews(options) {
  services = options;
  if (!initialized) {
    initialized = true;
    $('news-new-btn').addEventListener('click', startNewDraft);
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
      else if ((node = hit('data-email-news'))) sendNewsEmail(node);
    });
    $('news-sub-search').addEventListener('input', renderSubscribers);
    $('news-sub-filter').addEventListener('change', renderSubscribers);
    $('news-sub-refresh').addEventListener('click', loadSubscribers);
    renderNewsList();
    renderSubscribers();
    fields.forEach(field => $(fieldElements[field]).addEventListener('input', scheduleSave));
  }
  return loadNewsData();
}