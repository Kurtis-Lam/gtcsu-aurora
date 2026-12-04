import { apiFetch } from './api-config.js';

import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
  updateDoc,
  writeBatch
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";

let initialized = false;
let services;
let newsItems = [];
let drafts = [];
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
    confirmPublishEdit:'Publish the edited announcement? The old version will be permanently deleted and the new version will be published and emailed to subscribers as a new announcement.',
    confirmPublishTitle:'Publish announcement', confirmDeleteTitle:'Delete announcement', confirmRestoreTitle:'Restore announcement',
    confirmDraftTitle:'Delete draft', confirmDraft:'Permanently delete this draft?', notice:'Notice', publish:'Publish',
    missing:'Complete both language titles and announcement texts before publishing.',
    confirmDelete:'Move this announcement to deleted items?', confirmRestore:'Restore and republish this announcement?',
    ok:'OK', cancel:'Cancel',
    pastNews:'Past news', sendEmails:'Send / retry subscriber emails',
    emailResult:(sent,failed,skipped) => `Email delivery: ${sent} sent, ${failed} failed, ${skipped} already sent.`,
    emailFailed:'Could not send news emails. The announcement is published; use Send / retry subscriber emails to try again.',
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
const timeMillis = value => value?.toMillis?.() || 0;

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

async function showEditor(nextEditor, values = {}) {
  if (editor && editorDirty) {
    clearTimeout(saveTimer);
    if (!(await saveDraft())) return;
    if (editorDirty && !(await saveDraft())) return;
  }
  editor = nextEditor;
  editorDirty = false;
  fields.forEach(field => { $(fieldElements[field]).value = values[field] || ''; });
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
  list.textContent = t().loading;
  try {
    const [newsSnapshot, draftSnapshot] = await Promise.all([
      getDocs(collection(services.db, 'news')),
      getDocs(collection(services.db, 'newsDrafts'))
    ]);
    newsItems = newsSnapshot.docs.map(item => ({ id:item.id, ...item.data() }));
    drafts = draftSnapshot.docs.map(item => ({ id:item.id, ...item.data() }));
    renderNewsList();
    loadSubscribers();
  } catch (error) {
    console.error('Could not load news management data:', error);
    list.textContent = `${t().loadFailed} ${error.message}`;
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

function renderNewsList() {
  const list = $('news-admin-list');
  if (!list) return;
  const sortedNews = [...newsItems].sort((a,b) => timeMillis(b.updatedAt) - timeMillis(a.updatedAt));
  const sortedDrafts = [...drafts].sort((a,b) => timeMillis(b.updatedAt) - timeMillis(a.updatedAt));
  if (!sortedNews.length && !sortedDrafts.length) {
    list.textContent = t().empty;
    return;
  }

  const draftCards = sortedDrafts.map(draft => `
    <article class="news-admin-card">
      <strong>${escapeHtml(t().draft)}</strong>
      <h3>${escapeHtml(draft.titleEn || draft.titleZh || 'Untitled draft')}</h3>
      <div>${escapeHtml(draft.newsId ? 'Editing an announcement' : 'New announcement draft')}</div>
      <div class="news-admin-actions"><button class="nav-btn" data-edit-draft="${escapeHtml(draft.id)}">${escapeHtml(t().edit)}</button><button class="nav-btn nav-btn-danger" data-delete-draft="${escapeHtml(draft.id)}">${escapeHtml(t().remove)}</button></div>
    </article>`).join('');

  const articleCards = sortedNews.map(item => {
    const removed = item.deleted === true;
    return `<article class="news-admin-card" data-article="${escapeHtml(item.id)}">
      <strong>${escapeHtml(removed ? t().deleted : t().published)}</strong>
      <h3>${escapeHtml(item.titleEn || item.titleZh || '')}</h3>
      <div>${escapeHtml(item.titleZh || '')}</div>
      <div class="news-admin-actions">
        <button class="nav-btn" data-edit-news="${escapeHtml(item.id)}">${escapeHtml(t().edit)}</button>
        ${removed
          ? `<button class="nav-btn" data-restore-news="${escapeHtml(item.id)}">${escapeHtml(t().restore)}</button>`
          : `<button class="nav-btn nav-btn-danger" data-delete-news="${escapeHtml(item.id)}">${escapeHtml(t().remove)}</button><button class="nav-btn" data-email-news="${escapeHtml(item.id)}">${escapeHtml(t().sendEmails)}</button>`}
        <button class="nav-btn" data-show-logs="${escapeHtml(item.id)}">${escapeHtml(t().logs)}</button>
      </div>
      <ol class="news-log-list hidden" data-log-list="${escapeHtml(item.id)}"></ol>
    </article>`;
  }).join('');
  list.innerHTML = `${draftCards}${articleCards ? `<h3 class="news-step-title">${escapeHtml(t().pastNews)}</h3>${articleCards}` : ''}`;
  list.querySelectorAll('[data-edit-draft]').forEach(button => button.addEventListener('click', () => editDraft(button.dataset.editDraft)));
  list.querySelectorAll('[data-delete-draft]').forEach(button => button.addEventListener('click', () => removeDraft(button.dataset.deleteDraft)));
  list.querySelectorAll('[data-edit-news]').forEach(button => button.addEventListener('click', () => editNews(button.dataset.editNews)));
  list.querySelectorAll('[data-delete-news]').forEach(button => button.addEventListener('click', () => setDeleted(button.dataset.deleteNews, true)));
  list.querySelectorAll('[data-restore-news]').forEach(button => button.addEventListener('click', () => setDeleted(button.dataset.restoreNews, false)));
  list.querySelectorAll('[data-show-logs]').forEach(button => button.addEventListener('click', () => showLogs(button.dataset.showLogs)));
  list.querySelectorAll('[data-email-news]').forEach(button => button.addEventListener('click', () => retryNewsEmails(button)));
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
    batch.set(articleRef, {
      ...values,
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
    try {
      const delivery = await sendNewsEmails(articleRef.id, false);
      if (delivery.failed) await showNotice(t().emailResult(delivery.sent, delivery.failed, delivery.skipped));
    } catch (error) {
      console.error('Announcement published, but subscriber emails could not be delivered:', error);
      await showNotice(t().emailFailed);
    }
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

async function sendNewsEmails(newsId, report = true) {
  const token = await services.auth.currentUser.getIdToken();
  const response = await apiFetch(`${services.apiBase}/api/publish-news`, {
    method:'POST',
    headers:{ 'Content-Type':'application/json', Authorization:`Bearer ${token}` },
    body:JSON.stringify({ newsId })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || t().emailFailed);
  if (report) {
    await showNotice(t().emailResult(result.sent || 0, result.failed || 0, result.skipped || 0));
  }
  return result;
}

async function retryNewsEmails(button) {
  button.disabled = true;
  try {
    await sendNewsEmails(button.dataset.emailNews, true);
  } catch (error) {
    console.error('Could not retry news email delivery:', error);
    await showNotice(error.message || t().emailFailed);
  } finally {
    button.disabled = false;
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
    $('news-sub-search').addEventListener('input', renderSubscribers);
    $('news-sub-filter').addEventListener('change', renderSubscribers);
    $('news-sub-refresh').addEventListener('click', loadSubscribers);
    renderNewsList();
    renderSubscribers();
    fields.forEach(field => $(fieldElements[field]).addEventListener('input', scheduleSave));
  }
  return loadNewsData();
}