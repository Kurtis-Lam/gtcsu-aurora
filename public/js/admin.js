import {
  collection,
  doc,
  getDoc,
  getDocs,
  writeBatch,
  query,
  orderBy,
  limit
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { db, auth, googleProvider } from './firebase-config.js';
import { API_BASE, apiFetch } from './api-config.js';
import { fetchPhotoBlob } from './photo-loader.js';
import { clearPhotoCaches } from './preload.js';
import { initAdminNews, resetAdminNews } from './admin-news.js';
import { initAdminForms, resetAdminForms } from './admin-forms.js';
import { initAdminStudents } from './admin-students.js';
import { showAdminAi, resetAdminAi, preloadAdminAi } from './admin-ai.js';
import { showAdminAiBeta, resetAdminAiBeta, preloadAdminAiBeta } from './admin-ai-beta.js';
import { showAdminAiStudentChats, refreshAdminAiStudentChatsRoster, resetAdminAiStudentChats } from './admin-ai-student-chats.js';
import { showAdminAiProvider, resetAdminAiProvider } from './admin-ai-provider.js';
import { showAdminStatus, hideAdminStatus, resetAdminStatus, clearAdminStatusHistory } from './admin-status.js';
import { loadStudentRoster, onStudentRosterChange, clearStudentRoster, forgetStudentRosterCache, studentLabelText, studentSearch } from './student-roster.js';
import { readAccess } from './admin-panels.js';
import { initAdminAdmins } from './admin-admins.js';
import { loadDownloadTrend } from './admin-trends.js';
import { initAdminAnalytics } from './admin-analytics.js';
import { initAdminLogs } from './admin-logs.js';
import { initAdminAuth } from './admin-auth.js';
import { initAdminGallery } from './admin-gallery.js';
import { initAdminDialogs } from './admin-dialogs.js';
import { escapeHtml, html, toast, formatHKTTime, getRelativeTimeAgo } from './util.js';
import { initAdminSearch, resetAdminSearch } from './admin-search.js';

function commonFolderPath(paths) {
  const lists = [...new Set(paths.filter(Boolean))].map(p => p.split('/'));
  if (!lists.length) return '';
  const first = lists[0];
  let n = first.length;
  for (const list of lists) {
    let i = 0;
    while (i < n && i < list.length && list[i] === first[i]) i++;
    n = i;
  }
  return first.slice(0, n).join('/');
}

const { openDialog, uiAlert, uiError, uiConfirm, uiPrompt } = initAdminDialogs();
const adminLogs = initAdminLogs({ db, auth, toast, commonFolderPath });
const { addAdminLog, feedbackLogView, photoLogView, adminAccessLogView, adminsLogsPane } = adminLogs;

/* ---------- loading screen bridge (js/admin-boot.js) ---------- */
const Boot = window.AdminBoot || {
  stage() { }, data() { }, restart() { }, hide() { }, fail() { },
  isVisible: () => false,
  finish(_name, done) { if (done) done(); }
};
const $id = id => document.getElementById(id);
// The Firebase modules have been downloaded and this script is running.
Boot.stage('auth');

if (window.Chart) {
  Chart.defaults.color = '#cfeee9';
  Chart.defaults.font.family = "'Manrope', system-ui, sans-serif";
  Chart.defaults.borderColor = 'rgba(127, 233, 240, 0.1)';
}

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
// One promise per dashboard dataset; the loading screen waits for all of them.
let firstLoads = null;
function resetFirstLoads() {
  firstLoads = { analytics: deferred(), feedback: deferred() };
}

let currentUser = null;
const adminAnalytics = initAdminAnalytics({
  db, auth,
  getCurrentUser: () => currentUser,
  getFirstLoads: () => firstLoads
});
let photoAuditLogs = [];
let photoAuditPhotoStats = [];
let photoAuditSummary = {};
let photoAuditMode = 'download';
let photoAuditRowIndex = new Map();

const tabAnalyticsBtn = document.getElementById('tab-analytics-btn');
const tabFeedbackBtn = document.getElementById('tab-feedback-btn');
const tabPhotosBtn = document.getElementById('tab-photos-btn');
const tabPhotoAuditBtn = document.getElementById('tab-photo-audit-btn');
const tabAdminsBtn = document.getElementById('tab-admins-btn');
const tabNewsBtn = document.getElementById('tab-news-btn');
const tabFormsBtn = document.getElementById('tab-forms-btn');
const tabStudentsBtn = document.getElementById('tab-students-btn');
const tabStatusBtn = document.getElementById('tab-status-btn');
const tabAiBtn = document.getElementById('tab-ai-btn');
const tabAiBetaBtn = document.getElementById('tab-ai-beta-btn');
const tabAiStudentChatsBtn = document.getElementById('tab-ai-student-chats-btn');
const tabAiProviderBtn = document.getElementById('tab-ai-provider-btn');

const analyticsSection = document.getElementById('analytics-section');
const feedbackSection = document.getElementById('feedback-section');
const photosSection = document.getElementById('photos-section');
const photoAuditSection = document.getElementById('photo-audit-section');
const adminsSection = document.getElementById('admins-section');
const newsSection = document.getElementById('news-section');
const formsSection = document.getElementById('forms-section');
const studentsSection = document.getElementById('students-section');
const statusSection = document.getElementById('status-section');
const aiSection = document.getElementById('ai-section');
const aiBetaSection = document.getElementById('ai-beta-section');
const aiStudentChatsSection = document.getElementById('ai-student-chats-section');
const aiProviderSection = document.getElementById('ai-provider-section');

const ALL_TABS = [
  {
    btn: tabAnalyticsBtn, panel: 'analytics', section: analyticsSection, onShow: null,
    title: 'Site Analytics', sub: 'Live traffic, engagement and page activity'
  },
  {
    btn: tabStatusBtn, panel: 'status', section: statusSection, onShow: () => showAdminStatus({ db, auth }),
    title: 'Backend Status', sub: 'Live health, ping and latency of everything behind the site'
  },
  {
    btn: tabNewsBtn, panel: 'news', section: newsSection, onShow: () => initAdminNews({ db, auth, apiBase: API_BASE, can }),
    title: 'News', sub: 'Write, publish and email announcements'
  },
  {
    btn: tabFormsBtn, panel: 'forms', section: formsSection, onShow: () => initAdminForms({ db, auth, apiBase: API_BASE, can }),
    title: 'Forms', sub: 'Build forms, set limits and deadlines, and collect responses'
  },
  {
    btn: tabPhotosBtn, panel: 'photos', section: photosSection, onShow: () => adminGallery.load(),
    title: 'Photo Gallery', sub: 'Manage the gallery and see who changed what'
  },
  {
    btn: tabPhotoAuditBtn, panel: 'downloads', section: photoAuditSection, onShow: () => { void loadPhotoDownloadAudit(); void loadDownloadTrend(db); },
    title: 'Photo Downloads', sub: 'Audit of every watermarked photo download'
  },
  {
    btn: tabFeedbackBtn, panel: 'feedback', section: feedbackSection, onShow: null,
    title: 'Feedbacks', sub: 'Messages from students, plus a log of every deletion'
  },
  {
    btn: tabStudentsBtn, panel: 'students', section: studentsSection, onShow: () => initAdminStudents(),
    title: 'Student Lookup', sub: 'Find a student by ID, name, nickname, class teacher or classroom'
  },
  {
    btn: tabAiBtn, panel: 'ai', section: aiSection, onShow: () => showAdminAi({ auth, confirm: (...args) => uiConfirm(...args) }),
    title: 'Aurora AI (Admin)', sub: 'Shared chats that can look things up and draft news'
  },
  {
    btn: tabAiBetaBtn, panel: 'ai', section: aiBetaSection, onShow: () => showAdminAiBeta({ auth }),
    title: 'Aurora AI (Beta)', sub: 'Test assistant that answers student questions about the Student Union and this website'
  },
  {
    btn: tabAiStudentChatsBtn, panel: 'ai', section: aiStudentChatsSection, onShow: () => showAdminAiStudentChats({ auth }),
    title: 'Student Chats', sub: 'Select a student to review their Aurora AI (Beta) conversations (misuse tracing only)'
  },
  {
    btn: tabAiProviderBtn, panel: 'ai', section: aiProviderSection, onShow: () => showAdminAiProvider({ auth }),
    title: 'AI Provider', sub: 'OpenRouter API key usage, credits remaining, rate limits and active model info'
  },
  {
    btn: tabAdminsBtn, panel: 'admins', section: adminsSection, onShow: () => adminAdmins.load(),
    title: 'Admins', sub: 'Add or remove admins and choose what each can see and do'
  }
];
const TAB_PHOTOS = ALL_TABS.find(t => t.btn === tabPhotosBtn);

// ---------- Access (panels and permissions from the signed claims) ----------
let adminAccess = readAccess({});
const can = perm => adminAccess.hasPerm(perm);
const adminGallery = initAdminGallery({
  db, auth, can, addAdminLog, commonFolderPath, toast,
  uiError, uiAlert, uiConfirm, uiPrompt, openDialog
});
const adminAdmins = initAdminAdmins({
  auth,
  apiBase: API_BASE,
  apiFetch,
  toast: (...args) => toast(...args),
  confirm: (...args) => uiConfirm(...args),
  onChanged: () => { adminAccessLogView.stop(); if (!adminsLogsPane.classList.contains('hidden')) adminAccessLogView.start(); }
});

const tabAllowed = tab => (tab.panel === 'admins' ? adminAccess.administrator : adminAccess.hasPanel(tab.panel));

// Shows only the panels this admin may open and hides the buttons for actions
// they may not do. firestore.rules and the API enforce the same permissions.
function applyAccess(access) {
  adminAccess = access;
  document.body.dataset.deny = access.denied().join(' ');
  ALL_TABS.forEach(tab => tab.btn.classList.toggle('hidden', !tabAllowed(tab)));
  document.querySelectorAll('.nav .nav-label').forEach(label => {
    let any = false;
    for (let el = label.nextElementSibling; el && !el.classList.contains('nav-label'); el = el.nextElementSibling) {
      if (el.classList.contains('tab-btn') && !el.classList.contains('hidden')) any = true;
    }
    label.classList.toggle('hidden', !any);
  });
  const canSearch = ['news', 'forms', 'photos', 'students'].some(key => access.hasPanel(key));
  $id('global-search-btn').classList.toggle('hidden', !canSearch);
  const current = ALL_TABS.find(tab => tab.btn.classList.contains('active'));
  if (!current || !tabAllowed(current)) activateTab(ALL_TABS.find(tabAllowed));
}

function activateTab(target) {
  if (!target || !tabAllowed(target)) return;
  ALL_TABS.forEach(t => {
    const isActive = t === target;
    t.btn.classList.toggle('active', isActive);
    t.btn.setAttribute('aria-current', isActive ? 'page' : 'false');
    t.section.classList.toggle('hidden', !isActive);
  });
  $id('page-title').textContent = target.title;
  $id('page-sub').textContent = target.sub;
  closeNav();
  window.scrollTo({ top: 0 });
  if (target.btn !== tabStatusBtn) hideAdminStatus();
  if (target.onShow && !(target === TAB_PHOTOS && adminGallery?.isLoaded)) {
    target.onShow();
  }
}

ALL_TABS.forEach(t => t.btn.addEventListener('click', () => activateTab(t)));

initAdminSearch({ db, auth, hasPanel: key => adminAccess.hasPanel(key) });
window.addEventListener('aurora:open-photo', event => {
  activateTab(TAB_PHOTOS);
  $id('photos-subtab-library').click();
  void adminGallery.openPhotoById(event.detail);
});

function stopListeners() {
  adminAnalytics.stop();
  resetAdminStatus();
  resetAdminAi();
  resetAdminAiBeta();
  resetAdminAiStudentChats();
  resetAdminAiProvider();
  resetAdminSearch();
  resetAdminNews();
  resetAdminForms();
  clearStudentRoster();
  photoAuditLoadedAt = 0;
  photoAuditLogs = [];
  photoAuditPhotoStats = [];
  if (typeof closeAuditPreview === "function") closeAuditPreview();
  photoAuditSummary = {};
  adminGallery.stop();
  adminLogs.stop();
  adminAdmins.reset();
  stopHktClock();
}

/* ---------- navigation drawer (mobile) and clock ---------- */
function closeNav() { document.body.classList.remove('nav-open'); }
$id('menu-btn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
$id('nav-scrim').addEventListener('click', closeNav);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeNav(); });
window.matchMedia('(min-width: 981px)').addEventListener('change', closeNav);

let clockTimer = null;
function startHktClock() {
  if (clockTimer) return;
  const el = $id('hkt-clock');
  const tick = () => {
    el.textContent = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Hong_Kong', hour12: false }) + ' HKT';
  };
  tick();
  clockTimer = setInterval(tick, 1000);
}
function stopHktClock() {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
}

let feedbackItems = [];
let fbFilter = 'all';
let fbQuery = '';

async function loadAdminFeedbacks() {
  const loads = firstLoads;
  const container = document.getElementById('admin-container');
  container.innerHTML = `<p style="grid-column:1/-1; text-align:center; color:rgba(223,246,242,0.5); padding: 40px;">Loading feedback…</p>`;
  try {
    const querySnapshot = await getDocs(collection(db, "feedbacks"));
    feedbackItems = querySnapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    feedbackItems.sort((a, b) => tsToMillis(b.createdAt) - tsToMillis(a.createdAt));
    renderFeedbackList();
  } catch (err) {
    container.innerHTML = `<p style="grid-column:1/-1; text-align:center; color:var(--aurora-red); padding: 40px;">Failed to load feedback: ${escapeHtml(err.message)}</p>`;
  } finally {
    loads?.feedback.resolve();
  }
}

function fbKind(item) {
  if (item.moderation === 'unchecked') return 'unchecked';
  return item.isAnonymous === false && (item.userName || item.userEmail) ? 'named' : 'anon';
}

function renderFeedbackList() {
  const container = document.getElementById('admin-container');
  const matchesQuery = studentSearch(fbQuery);
  const list = feedbackItems.filter(item => {
    if (fbFilter === 'named' && !(item.isAnonymous === false && (item.userName || item.userEmail))) return false;
    if (fbFilter === 'anon' && !(item.isAnonymous !== false || !(item.userName || item.userEmail))) return false;
    if (fbFilter === 'unchecked' && item.moderation !== 'unchecked') return false;
    return matchesQuery([item.userEmail], [item.title, item.description, item.userName]);
  });
  document.getElementById('fb-count').textContent = `${list.length} of ${feedbackItems.length} message${feedbackItems.length === 1 ? '' : 's'}`;

  if (!feedbackItems.length) {
    container.innerHTML = `<div class="empty-state">No feedback yet.</div>`;
    return;
  }
  if (!list.length) {
    container.innerHTML = `<div class="empty-state">No feedback matches your filter.</div>`;
    return;
  }

  container.innerHTML = list.map(item => {
    const kind = fbKind(item);
    const date = item.createdAt?.toDate ? item.createdAt.toDate() : null;
    const submitted = date ? formatHKTTime(date) : (item.submittedAtHKT || 'N/A');
    const ago = date ? getRelativeTimeAgo(date) : '';
    const named = item.isAnonymous === false && (item.userName || item.userEmail);
    const name = named ? (item.userName || item.userEmail) : 'Anonymous';
    const initial = named ? String(name).trim().charAt(0).toUpperCase() : '?';
    const desc = String(item.description ?? '');
    const long = desc.length > 320 || desc.split('\n').length > 6;
    const studentLabel = named && item.userEmail ? studentLabelText(item.userEmail) : '';
    const badge = kind === 'unchecked'
      ? html`<span class="badge pending" title="The AI spam check was unavailable when this was submitted">Spam check skipped</span>` : '';
    const reply = item.userEmail
      ? html`<a class="btn btn-ghost" href="mailto:${item.userEmail}?subject=${encodeURIComponent('Re: ' + (item.title || 'Your feedback'))}">Reply</a>` : '';
    return html`
      <article class="embed ${kind}">
        <div class="embed-bar"></div>
        <div class="embed-body">
          <div class="embed-author">
            <span class="embed-avatar">${initial}</span>
            <span class="embed-who">
              <span class="embed-name">${name}</span>
              ${named && item.userName && item.userEmail ? html`<span class="embed-email">${item.userEmail}</span>` : ''}
              ${studentLabel ? html`<span class="embed-email">Student: ${studentLabel}</span>` : ''}
            </span>
            <span class="embed-time" title="${submitted}">${ago}</span>
          </div>
          <div class="embed-title">${item.title}</div>
          <div class="embed-desc ${long ? 'clamped' : ''}">${desc}</div>
          ${long ? html`<button class="embed-more" data-more>Show more</button>` : ''}
          <div class="embed-footer">
            <span>${submitted}</span>
            ${badge}
            <div class="embed-actions">
              ${reply}
              <button class="btn btn-delete" data-action="delete" data-id="${item.id}">Delete</button>
            </div>
          </div>
        </div>
      </article>`;
  }).join('');

  container.querySelectorAll('button[data-action="delete"]').forEach(btn => {
    btn.addEventListener('click', () => deleteItem(btn.getAttribute('data-id')));
  });
  container.querySelectorAll('[data-more]').forEach(btn => {
    btn.addEventListener('click', () => {
      const d = btn.previousElementSibling;
      const open = d.classList.toggle('clamped');
      btn.textContent = open ? 'Show more' : 'Show less';
    });
  });
}

document.getElementById('fb-filters').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fb]');
  if (!b) return;
  fbFilter = b.getAttribute('data-fb');
  document.querySelectorAll('#fb-filters .dest-btn').forEach(x => x.classList.toggle('active', x === b));
  renderFeedbackList();
});
document.getElementById('fb-search').addEventListener('input', (e) => { fbQuery = e.target.value; renderFeedbackList(); });

async function deleteItem(id) {
  const item = feedbackItems.find(f => f.id === id);
  if (!item) return;
  if (!await uiConfirm("This feedback will be permanently removed. The deletion is recorded in the activity log under your name.", { title: "Delete feedback?", okText: "Delete" })) return;
  try {
    // Delete and log in one atomic commit: a feedback can never disappear
    // without a record of which admin removed it.
    const named = item.isAnonymous === false && (item.userName || item.userEmail);
    const created = item.createdAt?.toDate ? item.createdAt.toDate() : null;
    const batch = writeBatch(db);
    batch.delete(doc(db, "feedbacks", id));
    addAdminLog(batch, 'feedbackAdminLogs', 'feedback.delete', item.title || '(untitled)', {
      feedbackId: id,
      excerpt: String(item.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
      anonymous: !named,
      authorName: named ? item.userName : undefined,
      authorEmail: named ? item.userEmail : undefined,
      submittedAt: created ? formatHKTTime(created) : (item.submittedAtHKT || undefined)
    });
    await batch.commit();
    feedbackItems = feedbackItems.filter(f => f.id !== id);
    renderFeedbackList();
    toast('Feedback deleted');
  } catch (err) { uiError(err.message, "Couldn't delete feedback"); }
}


function tsToMillis(ts) { return ts && ts.toMillis ? ts.toMillis() : 0; }

function auditHkt(value) {
  if (!value) return '—';
  const date = value.toDate ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function auditEsc(value) { return escapeHtml(value ?? ''); }

function renderPhotoAuditActions() {
  const stored = photoAuditSummary && photoAuditSummary.downloadActions;
  const value = Number.isFinite(Number(stored)) && stored !== undefined && stored !== null
    ? Number(stored)
    : new Set(photoAuditLogs.map(item => item.batchId || item.downloadId)).size;
  document.getElementById('photo-audit-actions').textContent = value.toLocaleString();
}

function groupPhotoDownloads(logs) {
  const map = new Map();
  logs.forEach(item => {
    const key = `${item.uid || ''}|${item.batchId || item.downloadId || item.id}`;
    let group = map.get(key);
    if (!group) {
      group = { key, batchId: item.batchId || '', items: [], time: item.eventTime || item.downloadedAt };
      map.set(key, group);
    }
    group.items.push(item);
  });
  const millis = value => (value && value.toMillis ? value.toMillis() : new Date(value || 0).getTime()) || 0;
  return [...map.values()].map(group => {
    group.items.sort((a, b) => millis(a.eventTime || a.downloadedAt) - millis(b.eventTime || b.downloadedAt));
    group.time = group.items[group.items.length - 1].eventTime || group.items[group.items.length - 1].downloadedAt;
    return group;
  }).sort((a, b) => millis(b.time) - millis(a.time));
}

// ---- Download preview (single image, or left/right + arrow-key navigation) ----
let auditPreviewEl = null;
let auditPreviewItems = [];
let auditPreviewIndex = 0;
let auditPreviewUrl = null;
let auditPreviewSeq = 0;

function ensureAuditPreview() {
  if (auditPreviewEl) return auditPreviewEl;
  auditPreviewEl = document.createElement('div');
  auditPreviewEl.className = 'modal-overlay hidden';
  auditPreviewEl.innerHTML = `
    <div class="modal-content" role="dialog" aria-modal="true" aria-label="Downloaded photo preview" style="max-width:980px;">
      <div class="modal-header"><span class="modal-title" data-ap-title>Preview</span><button class="modal-close-btn" type="button" data-ap-close aria-label="Close">&times;</button></div>
      <div class="modal-body" style="display:flex;align-items:center;justify-content:center;gap:12px;min-height:320px;overflow:hidden;">
        <button class="nav-btn" type="button" data-ap-prev aria-label="Previous photo">&#8249;</button>
        <div style="flex:1;min-width:0;text-align:center;">
          <img data-ap-img alt="" style="max-width:100%;max-height:60vh;border-radius:12px;display:none;">
          <p data-ap-status class="log-note" style="margin:8px 0;"></p>
        </div>
        <button class="nav-btn" type="button" data-ap-next aria-label="Next photo">&#8250;</button>
      </div>
      <p data-ap-meta class="log-note" style="text-align:center;margin:0;"></p>
    </div>`;
  document.body.appendChild(auditPreviewEl);
  auditPreviewEl.addEventListener('click', event => {
    if (event.target === auditPreviewEl || event.target.closest('[data-ap-close]')) closeAuditPreview();
    else if (event.target.closest('[data-ap-prev]')) stepAuditPreview(-1);
    else if (event.target.closest('[data-ap-next]')) stepAuditPreview(1);
  });
  return auditPreviewEl;
}

async function showAuditPreviewItem() {
  const el = ensureAuditPreview();
  const item = auditPreviewItems[auditPreviewIndex];
  const total = auditPreviewItems.length;
  const seq = ++auditPreviewSeq;
  const img = el.querySelector('[data-ap-img]');
  const status = el.querySelector('[data-ap-status]');
  el.querySelector('[data-ap-title]').textContent = total > 1 ? `Photo ${auditPreviewIndex + 1} of ${total}` : 'Downloaded photo';
  el.querySelector('[data-ap-meta]').textContent = `${item.photoTitle || item.photoDocId || 'Untitled'} · ${item.folderPath || 'Uncategorized'} · ${item.email || ''}`;
  el.querySelector('[data-ap-prev]').style.visibility = total > 1 ? 'visible' : 'hidden';
  el.querySelector('[data-ap-next]').style.visibility = total > 1 ? 'visible' : 'hidden';
  el.querySelector('[data-ap-prev]').disabled = auditPreviewIndex === 0;
  el.querySelector('[data-ap-next]').disabled = auditPreviewIndex === total - 1;
  img.style.display = 'none';
  status.textContent = 'Loading…';
  try {
    const user = auth.currentUser;
    const blob = await fetchPhotoBlob(item.photoDocId, 'view', () => user.getIdToken(), { priority: true, userKey: user.uid, isCancelled: () => seq !== auditPreviewSeq });
    if (seq !== auditPreviewSeq) return;
    if (auditPreviewUrl) URL.revokeObjectURL(auditPreviewUrl);
    auditPreviewUrl = URL.createObjectURL(blob);
    img.src = auditPreviewUrl;
    img.alt = item.photoTitle || '';
    img.style.display = 'inline-block';
    status.textContent = '';
  } catch (err) {
    if (seq !== auditPreviewSeq) return;
    status.textContent = err && err.status === 404 ? 'This photo has since been deleted from the gallery.' : 'Could not load this photo.';
  }
}

function openAuditPreview(items) {
  auditPreviewItems = items.filter(item => item.photoDocId);
  if (!auditPreviewItems.length) return;
  auditPreviewIndex = 0;
  ensureAuditPreview().classList.remove('hidden');
  showAuditPreviewItem();
}

function stepAuditPreview(offset) {
  const next = auditPreviewIndex + offset;
  if (next < 0 || next >= auditPreviewItems.length) return;
  auditPreviewIndex = next;
  showAuditPreviewItem();
}

function closeAuditPreview() {
  if (!auditPreviewEl) return;
  auditPreviewSeq++;
  auditPreviewEl.classList.add('hidden');
  const img = auditPreviewEl.querySelector('[data-ap-img]');
  img.removeAttribute('src');
  if (auditPreviewUrl) { URL.revokeObjectURL(auditPreviewUrl); auditPreviewUrl = null; }
}

document.addEventListener('keydown', event => {
  if (!auditPreviewEl || auditPreviewEl.classList.contains('hidden')) return;
  if (event.key === 'ArrowLeft') { event.preventDefault(); stepAuditPreview(-1); }
  else if (event.key === 'ArrowRight') { event.preventDefault(); stepAuditPreview(1); }
  else if (event.key === 'Escape') { event.preventDefault(); closeAuditPreview(); }
});

document.getElementById('photo-audit-logs-body').addEventListener('click', event => {
  const button = event.target.closest('[data-audit-preview]');
  if (!button) return;
  openAuditPreview(photoAuditRowIndex.get(button.dataset.auditPreview) || []);
});

document.getElementById('photo-audit-mode').addEventListener('click', event => {
  const tab = event.target.closest('[data-mode]');
  if (!tab) return;
  photoAuditMode = tab.dataset.mode === 'photo' ? 'photo' : 'download';
  document.querySelectorAll('#photo-audit-mode .subtab').forEach(btn => {
    const active = btn === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  renderPhotoDownloadAudit();
});

function renderPhotoDownloadAudit() {
  const matches = studentSearch(document.getElementById('photo-audit-search').value);
  const logs = photoAuditLogs.filter(item => matches([item.email], [item.displayName, item.photoTitle, item.folderPath], [item.uid, item.downloadId, item.watermarkRef, item.batchId]));
  renderPhotoAuditActions();
  const logBody = document.getElementById('photo-audit-logs-body');
  const muted = text => `<span style="color:rgba(223,246,242,.5);">${text}</span>`;
  const previewBtn = (key) => `<button class="nav-btn" type="button" data-audit-preview="${auditEsc(key)}" style="padding:6px 12px;">Preview</button>`;
  const groups = groupPhotoDownloads(logs);
  photoAuditRowIndex = new Map();
  if (photoAuditMode === 'photo') {
    document.getElementById('photo-audit-photo-th').textContent = 'Photo / folder';
    logBody.innerHTML = logs.length ? logs.map(item => {
      photoAuditRowIndex.set(item.id, [item]);
      return `
    <tr>
      <td>${auditEsc(auditHkt(item.eventTime || item.downloadedAt))}</td>
      <td>${auditEsc(item.email || '—')}<br>${muted(auditEsc(item.displayName || ''))}</td>
      <td title="${auditEsc(item.uid || '')}">${auditEsc(item.uid || '—')}</td>
      <td>${auditEsc(item.photoTitle || item.photoDocId || '—')}<br>${muted(auditEsc(item.folderPath || 'Uncategorized'))}</td>
      <td title="${auditEsc(item.downloadId || '')}">${auditEsc(item.watermarkRef || item.downloadId || '—')}<br>${muted(`Batch: ${auditEsc(item.batchId || 'single')}`)}</td>
      <td>${auditEsc(item.device || 'Unknown')} / ${auditEsc(item.browser || 'Unknown')}</td>
      <td title="Keyed IP hash; not a raw IP">${auditEsc(item.networkHash || 'Not configured')}</td>
      <td style="text-align:right;">${item.photoDocId ? previewBtn(item.id) : '—'}</td>
    </tr>`;
    }).join('') : '<tr><td colspan="8">No matching download records.</td></tr>';
  } else {
    document.getElementById('photo-audit-photo-th').textContent = 'Photos';
    logBody.innerHTML = groups.length ? groups.map(group => {
      photoAuditRowIndex.set(group.key, group.items);
      const first = group.items[0];
      const titles = group.items.slice(0, 3).map(item => auditEsc(item.photoTitle || item.photoDocId || 'Untitled')).join(', ');
      const more = group.items.length > 3 ? ` +${group.items.length - 3} more` : '';
      const refs = group.items.map(item => item.watermarkRef || '').filter(Boolean);
      return `
    <tr>
      <td>${auditEsc(auditHkt(group.time))}</td>
      <td>${auditEsc(first.email || '—')}<br>${muted(auditEsc(first.displayName || ''))}</td>
      <td title="${auditEsc(first.uid || '')}">${auditEsc(first.uid || '—')}</td>
      <td><strong>${group.items.length} photo${group.items.length === 1 ? '' : 's'}</strong><br>${muted(`${titles}${more}`)}</td>
      <td title="${auditEsc(group.batchId || '')}">${auditEsc(refs.length > 1 ? `${refs[0]} +${refs.length - 1}` : (refs[0] || '—'))}<br>${muted(`Batch: ${auditEsc(group.batchId || 'single')}`)}</td>
      <td>${auditEsc(first.device || 'Unknown')} / ${auditEsc(first.browser || 'Unknown')}</td>
      <td title="Keyed IP hash; not a raw IP">${auditEsc(first.networkHash || 'Not configured')}</td>
      <td style="text-align:right;">${group.items.some(item => item.photoDocId) ? previewBtn(group.key) : '—'}</td>
    </tr>`;
    }).join('') : '<tr><td colspan="8">No matching download records.</td></tr>';
  }
  document.getElementById('photo-audit-caption').textContent = photoAuditMode === 'photo'
    ? `Showing ${logs.length} photo downloads from the latest ${photoAuditLogs.length} records. Audit logs are kept permanently.`
    : `Showing ${groups.length} downloads (${logs.length} photos) from the latest ${photoAuditLogs.length} records. A download at the edge of the loaded window may show fewer photos. Audit logs are kept permanently.`;

  const popularBody = document.getElementById('photo-audit-popular-body');
  const popular = photoAuditPhotoStats.filter(item => item.photoDocId).sort((a, b) => Number(b.totalDownloads || 0) - Number(a.totalDownloads || 0)).slice(0, 20);
  popularBody.innerHTML = popular.length ? popular.map(item => `
    <tr><td>${auditEsc(item.photoTitle || item.photoDocId)}</td><td>${auditEsc(item.folderPath || 'Uncategorized')}</td><td>${Number(item.totalDownloads || 0).toLocaleString()}</td><td>${auditEsc(auditHkt(item.lastDownloadedAt))}</td></tr>`).join('') : '<tr><td colspan="4">No photo downloads recorded yet.</td></tr>';
}

let photoAuditLoadedAt = 0;
let photoAuditFetching = false;
const PHOTO_AUDIT_FRESH_MS = 5 * 60 * 1000;

async function loadPhotoDownloadAudit(force = false) {
  if (photoAuditFetching) return;
  if (!force && photoAuditLoadedAt && Date.now() - photoAuditLoadedAt < PHOTO_AUDIT_FRESH_MS) return;
  photoAuditFetching = true;
  try {
    const [summarySnap, logsSnap, statsSnap] = await Promise.all([
      getDoc(doc(db, 'photoDownloadStats', 'summary')),
      getDocs(query(collection(db, 'photoDownloadLogs'), orderBy('eventTime', 'desc'), limit(500))),
      getDocs(collection(db, 'photoDownloadStats'))
    ]);
    const data = summarySnap.exists() ? summarySnap.data() : {};
    document.getElementById('photo-audit-total').textContent = Number(data.totalDownloads || 0).toLocaleString();
    document.getElementById('photo-audit-people').textContent = Number(data.uniqueAccounts ?? data.uniquePeople ?? 0).toLocaleString();
    photoAuditSummary = data;
    photoAuditLogs = logsSnap.docs.map(item => ({ id: item.id, ...item.data() }));
    photoAuditPhotoStats = statsSnap.docs.filter(item => item.id !== 'summary').map(item => ({ id: item.id, ...item.data() }));
    photoAuditLoadedAt = Date.now();
    renderPhotoAuditActions();
    renderPhotoDownloadAudit();
  } catch (err) {
    console.error('Could not load photo download audit:', err);
  } finally {
    photoAuditFetching = false;
  }
}

document.getElementById('photo-audit-search').addEventListener('input', renderPhotoDownloadAudit);
document.getElementById('photo-audit-export-btn').addEventListener('click', () => {
  const fields = ['downloadedAtHKT', 'eventTimeHkt', 'email', 'displayName', 'uid', 'photoTitle', 'folderPath', 'photoDocId', 'downloadId', 'watermarkRef', 'batchId', 'action', 'device', 'browser', 'networkHash', 'outputFormat', 'outputBytes', 'maxWidth', 'status'];
  const csvCell = value => {
    let text = String(value ?? '');
    if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const rows = photoAuditLogs.map(item => ({ ...item, downloadedAtHKT: auditHkt(item.eventTime || item.downloadedAt) }));
  const csv = [fields.join(','), ...rows.map(item => fields.map(field => csvCell(item[field])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `aurora-photo-download-audit-${new Date().toISOString().slice(0, 10)}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
});



onStudentRosterChange(() => {
  if (photoAuditLogs.length) renderPhotoDownloadAudit();
  if (feedbackItems.length) renderFeedbackList();
  refreshAdminAiStudentChatsRoster();
  adminLogs.refreshAfterRosterChange();
});

initAdminAuth({
  auth, googleProvider, db, Boot,
  setCurrentUser: user => { currentUser = user; },
  applyAccess, stopListeners, closeNav,
  adminAnalytics, clearPhotoCaches, clearGalleryCache: adminGallery.clearCache,
  forgetStudentRosterCache, clearAdminStatusHistory,
  resetFirstLoads, getFirstLoads: () => firstLoads,
  loadAdminFeedbacks, preloadAdminAi, preloadAdminAiBeta, loadStudentRoster,
  startHktClock, uiError, uiAlert
});