import {
  collection,
  onSnapshot,
  updateDoc,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  addDoc,
  writeBatch,
  setDoc,
  serverTimestamp,
  query,
  where,
  Timestamp,
  orderBy,
  limit
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import {
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { db, auth, googleProvider } from './firebase-config.js';
import { API_BASE, apiFetch } from './api-config.js';
import { fetchPhotoBlob, formatBytes as formatPhotoBytes } from './photo-loader.js';
import { readCachedThumb, storeCachedThumb, clearPhotoCaches, getPhotoCacheGeneration, isPhotoCacheSessionCurrent } from './preload.js';
import { initAdminNews } from './admin-news.js';
import { initAdminForms } from './admin-forms.js';
import { initAdminStudents } from './admin-students.js';
import { showAdminStatus, hideAdminStatus, resetAdminStatus, clearAdminStatusHistory } from './admin-status.js';
import { loadStudentRoster, onStudentRosterChange, clearStudentRoster, forgetStudentRosterCache, studentLabelText, studentSearch } from './student-roster.js';
import { initDriveImport } from './drive-import.js';
import { readAccess } from './admin-access.js';
import { initAdminAdmins } from './admin-admins.js';
import { loadDownloadTrend } from './admin-trends.js';
import { initAdminSearch } from './admin-search.js';
import { loadGalleryImages, saveGalleryImages, clearGalleryCache } from './gallery-sync.js';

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
  firstLoads = { analytics: deferred(), feedback: deferred(), supporters: deferred() };
}

const SUPPORT_COOLDOWN_MS = 10 * 60 * 1000;
let currentUser = null;
let analyticsPollTimer = null;
let analyticsRows = new Map();
let analyticsSyncedAt = 0;
let analyticsFullAt = 0;
let analyticsSyncing = false;
let supportersLoadedAt = 0;
let analyticsRetryTimer = null;
let analyticsRetryAttempts = 0;
let analyticsRenderTimer = null;
let analyticsPendingSnapshot = null;
let analyticsRenderedOnce = false;
let photoAuditUnsubs = [];
let photoAuditLoaded = false;
let photoAuditLogs = [];
let photoAuditPhotoStats = [];
let photoAuditSummary = {};
let photoAuditMode = 'download';
let photoAuditRowIndex = new Map();
let pageViewsChartInstance = null;
let timeSpentChartInstance = null;
let dailyViewsChartInstance = null;

// Analytics route order matches the public navigation and requested admin view.
const DESTINATION_ORDER = [
  '/',
  '/disclaimer',
  '/aboutus',
  '/news',
  '/activities',
  '/financial',
  '/schedule',
  '/welfare',
  '/photos',
  '/feedbacks',
  '/forms'
];
const DESTINATION_LABELS = {
  '/': 'Home',
  '/aboutus': 'About Us',
  '/news': 'Latest News',
  '/activities': 'Activities',
  '/financial': 'Financial',
  '/schedule': 'Schedule',
  '/welfare': 'Welfare',
  '/photos': 'Photos',
  '/feedbacks': 'Feedbacks',
  '/forms': 'Forms',
  '/disclaimer': 'Disclaimer'
};

// Nine main destinations, hues spaced evenly (33.75 degrees apart) from
// yellow through orange, red, pink, purple, blue and cyan to green;
// the disclaimer page gets its own amber.
const routeColors = {
  'all': '#2fe6b8',
  '/admin-1277': '#ffffff',
  '/': '#f4d525',           // Yellow
  '/index': '#f4d525',
  '/aboutus': '#f46025',    // Orange
  '/news': '#f4255e',       // Red
  '/activities': '#f425d2', // Pink
  '/acitivites': '#f425d2',
  '/financial': '#a125f4',  // Purple
  '/schedule': '#2d25f4',   // Blue
  '/welfare': '#2591f4',    // Sky blue
  '/photos': '#25f4e1',     // Cyan
  '/feedbacks': '#25f46d',  // Green
  '/feedback': '#25f46d',
  '/forms': '#b6f425',      // Lime
  '/disclaimer': '#ff9f1c'  // Amber
};

const FALLBACK_PALETTE = ['#f77f00', '#06d6a0', '#ef476f', '#118ab2', '#ffd166', '#8338ec', '#3a86ff', '#fb5607'];

function colorForRoute(route) {
  if (routeColors[route]) return routeColors[route];
  let hash = 0;
  for (let i = 0; i < route.length; i++) hash = (hash * 31 + route.charCodeAt(i)) >>> 0;
  const color = FALLBACK_PALETTE[hash % FALLBACK_PALETTE.length];
  routeColors[route] = color;
  return color;
}

let dailyCountsByRoute = {};
let activeDestinationFilter = 'all';
let activeDateRangeDays = 7;
let allActivityLogs = [];
let currentPage = 1;
const LOGS_PER_PAGE = 20;
let currentSortMode = 'time';

function getHKTDateString(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(date);
}

function formatHKTTime(date) {
  if (!date || isNaN(date.getTime())) return "N/A";
  return date.toLocaleString("en-GB", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true
  }) + " (HKT)";
}

function getHKTTimeString() {
  return formatHKTTime(new Date());
}

function getRelativeTimeAgo(date) {
  if (!date || isNaN(date.getTime())) return "N/A";
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec < 0) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay}d ago`;
}

function maskId(id) {
  if (!id) return 'xxxx...';
  return id.length > 12 ? `${id.slice(0, 8)}...${id.slice(-4)}` : id;
}

const tabAnalyticsBtn = document.getElementById('tab-analytics-btn');
const tabFeedbackBtn = document.getElementById('tab-feedback-btn');
const tabSupportersBtn = document.getElementById('tab-supporters-btn');
const tabPhotosBtn = document.getElementById('tab-photos-btn');
const tabPhotoAuditBtn = document.getElementById('tab-photo-audit-btn');
const tabAdminsBtn = document.getElementById('tab-admins-btn');
const tabNewsBtn = document.getElementById('tab-news-btn');
const tabFormsBtn = document.getElementById('tab-forms-btn');
const tabStudentsBtn = document.getElementById('tab-students-btn');
const tabStatusBtn = document.getElementById('tab-status-btn');

const analyticsSection = document.getElementById('analytics-section');
const feedbackSection = document.getElementById('feedback-section');
const supportersSection = document.getElementById('supporters-section');
const photosSection = document.getElementById('photos-section');
const photoAuditSection = document.getElementById('photo-audit-section');
const adminsSection = document.getElementById('admins-section');
const newsSection = document.getElementById('news-section');
const formsSection = document.getElementById('forms-section');
const studentsSection = document.getElementById('students-section');
const statusSection = document.getElementById('status-section');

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
    btn: tabPhotosBtn, panel: 'photos', section: photosSection, onShow: () => loadPhotosTabData(),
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
    btn: tabSupportersBtn, panel: 'supporters', section: supportersSection, onShow: () => { if (Date.now() - supportersLoadedAt > 15 * 60 * 1000) void loadSupporterList(); },
    title: 'Supporters', sub: 'Who is backing the cabinet and when each can vote again'
  },
  {
    btn: tabStudentsBtn, panel: 'students', section: studentsSection, onShow: () => initAdminStudents(),
    title: 'Student Lookup', sub: 'Find a student by ID, name, nickname, class teacher or classroom'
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

let photosTabLoaded = false;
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
  if (target.onShow && !(target === TAB_PHOTOS && photosTabLoaded)) {
    target.onShow();
    if (target === TAB_PHOTOS) photosTabLoaded = true;
  }
}

ALL_TABS.forEach(t => t.btn.addEventListener('click', () => activateTab(t)));

initAdminSearch({ db, auth });
window.addEventListener('aurora:open-photo', async event => {
  const id = event.detail;
  activateTab(TAB_PHOTOS);
  $id('photos-subtab-library').click();
  for (let tries = 0; tries < 100; tries++) {
    const img = allImages.find(item => item.id === id);
    if (img) {
      openFolder(img.folderId || UNSORTED);
      void openPhotoViewer(id);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
});

const logsModal = document.getElementById('logs-modal');
const openCardBtn = document.getElementById('open-logs-modal-card');
const expandLogsBtn = document.getElementById('expand-logs-btn');
const closeModalBtn = document.getElementById('close-modal-btn');
const prevPageBtn = document.getElementById('prev-page-btn');
const nextPageBtn = document.getElementById('next-page-btn');

openCardBtn.addEventListener('click', () => {
  logsModal.classList.remove('hidden');
  currentPage = 1;
  renderLogsModal();
});

expandLogsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  logsModal.classList.remove('hidden');
  currentPage = 1;
  renderLogsModal();
});

closeModalBtn.addEventListener('click', () => logsModal.classList.add('hidden'));
logsModal.addEventListener('click', (e) => { if (e.target === logsModal) logsModal.classList.add('hidden'); });

const detailModal = document.getElementById('detail-modal');
const closeDetailModalBtn = document.getElementById('close-detail-modal-btn');
closeDetailModalBtn.addEventListener('click', () => detailModal.classList.add('hidden'));
detailModal.addEventListener('click', (e) => { if (e.target === detailModal) detailModal.classList.add('hidden'); });

function showLogDetailsModal(info) {
  const modalBody = document.getElementById('detail-modal-body');
  const cooldownHtml = info.isOnCooldown === true
    ? '<span class="event-tag closed">On cooldown</span>'
    : info.isOnCooldown === false
      ? '<span class="event-tag opened">Ready</span>'
      : 'N/A';
  modalBody.innerHTML = `
    <div class="detail-field">
      <label>${escapeHtml(info.idLabel || 'Supporter ID')}</label>
      <span style="color: var(--aurora-teal);">${escapeHtml(info.deviceId || 'N/A')}</span>
    </div>
    ${info.email ? `
    <div class="detail-field">
      <label>${escapeHtml(info.emailLabel || 'Email')}</label>
      <span style="color: var(--aurora-cyan); font-weight: 600;">${escapeHtml(info.email)}</span>
    </div>` : ''}
    <div class="detail-field">
      <label>Total Votes Cast</label>
      <span style="color: var(--support-blue); font-weight: 700;">${escapeHtml(info.clicks !== undefined ? String(info.clicks) : 'N/A')}</span>
    </div>
    <div class="detail-field">
      <label>Timestamp / Last Action</label>
      <span>${escapeHtml(info.timeStr || 'N/A')} (${escapeHtml(info.timeAgo || 'N/A')})</span>
    </div>
    <div class="detail-field">
      <label>Cooldown Status</label>
      <div>${cooldownHtml}</div>
    </div>
    ${info.note ? `
    <div class="detail-field">
      <label>Admin Note</label>
      <span style="font-family: sans-serif; color: #ffd166;">${escapeHtml(info.note)}</span>
    </div>` : ''}
  `;
  detailModal.classList.remove('hidden');
}

prevPageBtn.addEventListener('click', () => { if (currentPage > 1) { currentPage--; renderLogsModal(); } });
nextPageBtn.addEventListener('click', () => {
  const maxPages = Math.ceil(filteredActivityLogs().length / LOGS_PER_PAGE) || 1;
  if (currentPage < maxPages) { currentPage++; renderLogsModal(); }
});

async function isAdminUser() {
  try {
    await getDoc(doc(db, 'adminCheck', 'ping'));
    return true;
  } catch (err) {
    if (err.code === 'permission-denied') return false;
    throw err;
  }
}

function showLogin() {
  currentUser = null;
  $id('login-view').classList.remove('hidden');
  $id('admin-view').classList.add('hidden');
}

function stopListeners() {
  stopAnalyticsPolling();
  resetAdminStatus();
  if (analyticsRetryTimer) { clearTimeout(analyticsRetryTimer); analyticsRetryTimer = null; }
  analyticsRetryAttempts = 0;
  analyticsRows = new Map();
  analyticsSyncedAt = 0;
  analyticsFullAt = 0;
  supportersLoadedAt = 0;
  clearStudentRoster();
  if (analyticsRenderTimer) { clearTimeout(analyticsRenderTimer); analyticsRenderTimer = null; }
  analyticsPendingSnapshot = null;
  analyticsRenderedOnce = false;
  if (supportersUnsubCounter) { supportersUnsubCounter(); supportersUnsubCounter = null; }
  if (supportersUnsubList) { supportersUnsubList(); supportersUnsubList = null; }
  photoAuditUnsubs.forEach(unsubscribe => unsubscribe());
  photoAuditUnsubs = [];
  photoAuditLoaded = false;
  photoAuditLoadedAt = 0;
  photoAuditLogs = [];
  photoAuditPhotoStats = [];
  if (typeof closeAuditPreview === "function") closeAuditPreview();
  photoAuditSummary = {};
  closePhotoViewer();
  for (const url of adminPhotoObjectUrls.values()) URL.revokeObjectURL(url);
  adminPhotoObjectUrls.clear();
  photosTabLoaded = false;
  feedbackLogView.stop();
  photoLogView.stop();
  adminAccessLogView.stop();
  adminAdmins.reset();
  stopHktClock();
}

// Fast path for the access gate: the signed ID token already carries the admin
// claim, so no Firestore round trip is needed to decide whether to show the
// dashboard and which panels to show. firestore.rules still enforce access on every read and write, and
// isAdminUser() below re-checks against the server in the background.
async function checkAdminAccess(user) {
  const result = await user.getIdTokenResult(true); // always read the current panels and permissions
  const ok = result.claims.admin === true
    && result.claims.email_verified === true
    && result.signInProvider === 'google.com';
  return ok ? result.claims : null;
}

let authSeq = 0;
let lastAdminPhotoUid = null;
onAuthStateChanged(auth, async (user) => {
  const nextPhotoUid = user?.uid || null;
  if (lastAdminPhotoUid !== null && lastAdminPhotoUid !== nextPhotoUid) void clearPhotoCaches();
  if (!nextPhotoUid && lastAdminPhotoUid === null) void clearPhotoCaches();
  lastAdminPhotoUid = nextPhotoUid;
  const seq = ++authSeq;
  const stale = () => seq !== authSeq; // a newer auth event (sign-out, account switch) supersedes this run
  currentUser = null;
  stopListeners();
  closeNav();

  if (!user) {
    clearAnalyticsCache();
    clearGalleryCache();
    forgetStudentRosterCache();
    clearAdminStatusHistory();
    $id('admin-view').classList.add('hidden');
    Boot.finish(null, () => { if (seq === authSeq) showLogin(); }, { quick: true, text: 'Ready to sign in.' });
    return;
  }

  // Signed in (restored session, or just back from the Google popup).
  $id('login-view').classList.add('hidden');
  if (Boot.isVisible()) Boot.stage('access'); else Boot.restart('access');

  let claims = null;
  try {
    claims = await checkAdminAccess(user);
  } catch (err) {
    console.error('Admin check failed:', err);
    if (stale()) return;
    Boot.hide();
    showLogin();
    await uiError('Could not verify admin access. Please try again.', 'Access check failed');
    return;
  }
  if (stale()) return;

  if (!claims) {
    Boot.hide();
    showLogin();
    await uiAlert('This Google account is not authorized to access the admin portal.', { title: 'Not authorized', kind: 'error' });
    await signOut(auth);
    return;
  }

  const access = readAccess(claims);
  if (!access.administrator && !access.panels.size) {
    Boot.hide();
    showLogin();
    await uiAlert('Your admin account has no panels yet. Ask an administrator to give you access. If you were an admin before panels were added, an administrator must re-grant you access.', { title: 'No access', kind: 'error' });
    await signOut(auth);
    return;
  }

  currentUser = user;
  applyAccess(access);
  $id('user-name').textContent = user.displayName || 'Admin User';
  $id('user-email').textContent = user.email;
  $id('user-avatar').src = user.photoURL || 'assets/aurora-logo.png';
  // The dashboard is laid out underneath the (opaque) loading screen so charts
  // can measure themselves while the data loads.
  $id('admin-view').classList.remove('hidden');
  startHktClock();

  Boot.stage('data');
  resetFirstLoads();
  const loads = firstLoads;
  // Only load what this admin may read; the rest resolves at once so the loader is not held up.
  if (access.hasPanel('analytics')) loadAnalyticsData(); else loads.analytics.resolve();
  if (access.hasPanel('feedback')) loadAdminFeedbacks(); else loads.feedback.resolve();
  if (access.hasPanel('supporters')) loadSupportersData(); else loads.supporters.resolve();
  if (['students', 'supporters', 'downloads', 'forms', 'feedback'].some(key => access.hasPanel(key))) loadStudentRoster().catch(() => { });

  const keys = ['analytics', 'feedback', 'supporters'];
  let finished = 0;
  keys.forEach(k => loads[k].promise.then(() => { finished += 1; Boot.data(finished, keys.length); }));
  // Only analytics gates the loader, capped at 3 s; feedback and supporters fill in as they arrive.
  await Promise.race([
    loads.analytics.promise,
    new Promise(resolve => setTimeout(resolve, 3000))
  ]);
  if (stale()) return;

  const firstName = String(user.displayName || '').trim().split(/\s+/)[0];
  Boot.finish(firstName, null);

  // Authoritative server-side confirmation, off the critical path.
  isAdminUser().then(async ok => {
    if (ok || stale()) return;
    showLogin();
    await uiAlert('This Google account is not authorized to access the admin portal.', { title: 'Not authorized', kind: 'error' });
    await signOut(auth);
  }).catch(err => console.warn('Background admin check failed:', err));
});

function setLoginBusy(busy) {
  const btn = $id('google-login-btn');
  btn.disabled = busy;
  const label = $id('google-login-label');
  label.textContent = busy ? 'Waiting for Google…' : 'Sign in with Google';
  const existing = btn.querySelector('.spinner');
  if (busy && !existing) {
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    btn.prepend(spinner);
    btn.querySelector('svg')?.classList.add('hidden');
  } else if (!busy && existing) {
    existing.remove();
    btn.querySelector('svg')?.classList.remove('hidden');
  }
}

$id('google-login-btn').addEventListener('click', async () => {
  const errorBox = $id('login-error');
  errorBox.classList.add('hidden');
  setLoginBusy(true);
  try { await signInWithPopup(auth, googleProvider); }
  catch (err) {
    if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') {
      errorBox.textContent = err.code === 'auth/popup-blocked'
        ? 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.'
        : (err.message || 'Google sign-in failed.');
      errorBox.classList.remove('hidden');
    }
  } finally { setLoginBusy(false); }
});

$id('signout-btn').addEventListener('click', () => signOut(auth));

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

const MAX_RANGE_DAYS = 365;

const ALLOWED_DESTINATIONS = new Set([
  '/',
  '/aboutus',
  '/news',
  '/activities',
  '/financial',
  '/schedule',
  '/welfare',
  '/photos',
  '/feedbacks',
  '/feedback',
  '/forms',
  '/disclaimer',
  '/admin-1277'
]);

function showAnalyticsLoadError(error) {
  const preview = document.getElementById('log-preview-list');
  if (!preview) return;

  const code = typeof error?.code === 'string' ? error.code : 'unknown';
  const message = code === 'permission-denied'
    ? 'Access to page activity was denied. Sign out and back in with an administrator account, then try again.'
    : `Page activity could not be loaded (${code}). Check the connection and retry.`;

  preview.replaceChildren();
  const text = document.createElement('p');
  text.style.cssText = 'text-align:center;color:rgba(223,246,242,0.75);padding:14px 12px;';
  text.textContent = message;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'dest-btn';
  retry.textContent = 'Retry';
  retry.style.cssText = 'display:block;margin:0 auto 14px;';
  retry.addEventListener('click', loadAnalyticsData);
  preview.append(text, retry);
}

const ANALYTICS_MAX_DOCS = 10000;
const ANALYTICS_RENDER_INTERVAL_MS = 1500;

function analyticsQuery() {
  const cutoff = Timestamp.fromMillis(Date.now() - (MAX_RANGE_DAYS + 1) * 24 * 60 * 60 * 1000);
  return query(
    collection(db, "pageviews"),
    where('timestamp', '>=', cutoff),
    orderBy('timestamp', 'desc'),
    limit(ANALYTICS_MAX_DOCS)
  );
}

function renderAnalyticsSnapshot(querySnapshot) {
  let totalViews = 0;
  let totalTimeSeconds = 0;

  const discoveredRoutes = new Set();
  querySnapshot.forEach(docSnap => {
    let path = (docSnap.data().path || '/').toLowerCase().replace(/\.html$/, '');
    if (path === '/index' || path === '') path = '/';
    if (path === '/acitivites') path = '/activities';
    if (path === '/feedback') path = '/feedbacks';
    if (path === '/supportus') path = '/feedbacks';

    if (ALLOWED_DESTINATIONS.has(path)) {
      discoveredRoutes.add(path);
    }
  });

  // Sort discovered routes according to the strict sub-destination order
  const validRoutes = Array.from(discoveredRoutes).sort((a, b) => {
    const indexA = DESTINATION_ORDER.indexOf(a);
    const indexB = DESTINATION_ORDER.indexOf(b);
    if (indexA !== -1 && indexB !== -1) return indexA - indexB;
    if (indexA !== -1) return -1;
    if (indexB !== -1) return 1;
    return a.localeCompare(b);
  });

  const metricRoutes = [
    ...DESTINATION_ORDER,
    ...validRoutes.filter(r => r !== '/admin-1277' && !DESTINATION_ORDER.includes(r))
  ];
  metricRoutes.forEach(colorForRoute);

  const pageMetrics = {};
  metricRoutes.forEach(route => { pageMetrics[route] = { views: 0, totalTime: 0 }; });

  dailyCountsByRoute = { 'all': {} };
  metricRoutes.forEach(route => dailyCountsByRoute[route] = {});

  const now = new Date();
  for (let i = MAX_RANGE_DAYS - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    const key = getHKTDateString(d);
    dailyCountsByRoute['all'][key] = 0;
    metricRoutes.forEach(route => dailyCountsByRoute[route][key] = 0);
  }

  allActivityLogs = [];

  querySnapshot.forEach(docSnap => {
    const data = docSnap.data();
    let path = (data.path || '/').toLowerCase().replace(/\.html$/, '');
    if (path === '/index' || path === '') path = '/';
    if (path === '/acitivites') path = '/activities';
    if (path === '/feedback') path = '/feedbacks';
    if (path === '/supportus') path = '/feedbacks';

    if (!validRoutes.includes(path)) return;

    const duration = Number(data.durationSeconds) || 0;
    let openDate = data.openedAt?.toDate ? data.openedAt.toDate() : (data.timestamp?.toDate ? data.timestamp.toDate() : (data.openedAt ? new Date(data.openedAt) : null));
    let closeDate = data.closedAt?.toDate ? data.closedAt.toDate() : (data.closedAt ? new Date(data.closedAt) : null);
    let dateStr = openDate ? getHKTDateString(openDate) : data.dateStr;

    const userLabel = data.userEmail || data.userName || (path === '/admin-1277' ? 'Admin (identity not recorded)' : null);

    if (path !== '/admin-1277') {
      totalViews++;
      totalTimeSeconds += duration;
      if (pageMetrics[path]) {
        pageMetrics[path].views++;
        pageMetrics[path].totalTime += duration;
      }
      if (dailyCountsByRoute['all'].hasOwnProperty(dateStr)) {
        dailyCountsByRoute['all'][dateStr]++;
        if (dailyCountsByRoute[path]) dailyCountsByRoute[path][dateStr]++;
      }
    }

    if (openDate && !isNaN(openDate.getTime())) {
      allActivityLogs.push({ path, event: 'Opened', date: openDate, timestamp: openDate.getTime(), user: userLabel, email: data.userEmail || '', name: data.userName || '' });
    }
    if (closeDate && !isNaN(closeDate.getTime())) {
      allActivityLogs.push({ path, event: 'Closed', date: closeDate, timestamp: closeDate.getTime(), user: userLabel, email: data.userEmail || '', name: data.userName || '' });
    }
  });

  allActivityLogs.sort((a, b) => b.timestamp - a.timestamp);

  document.getElementById('kpi-total-views').textContent = totalViews.toLocaleString();
  const hours = Math.floor(totalTimeSeconds / 3600);
  const mins = Math.floor((totalTimeSeconds % 3600) / 60);
  document.getElementById('kpi-total-time').textContent = `${hours}h ${mins}m`;

  const avgSecs = totalViews > 0 ? Math.round(totalTimeSeconds / totalViews) : 0;
  document.getElementById('kpi-avg-time').textContent = `${Math.floor(avgSecs / 60)}m ${avgSecs % 60}s`;

  const topPage = Object.entries(pageMetrics)
    .sort((a, b) => b[1].views - a[1].views
      || DESTINATION_ORDER.indexOf(a[0]) - DESTINATION_ORDER.indexOf(b[0]))[0];
  document.getElementById('kpi-top-page').textContent = topPage?.[1].views
    ? DESTINATION_LABELS[topPage[0]]
    : 'None';

  renderDestinationFilterButtons(metricRoutes);
  renderCharts(pageMetrics);
  renderLogPreview();
}

function flushAnalyticsRender() {
  if (analyticsRenderTimer) { clearTimeout(analyticsRenderTimer); analyticsRenderTimer = null; }
  const snapshot = analyticsPendingSnapshot;
  analyticsPendingSnapshot = null;
  if (!snapshot) return;
  try {
    renderAnalyticsSnapshot(snapshot);
    analyticsRenderedOnce = true;
  } finally {
    firstLoads?.analytics.resolve();
  }
}

function scheduleAnalyticsRender(snapshot) {
  analyticsPendingSnapshot = snapshot;
  if (!analyticsRenderedOnce) { flushAnalyticsRender(); return; }
  if (!analyticsRenderTimer) analyticsRenderTimer = setTimeout(flushAnalyticsRender, ANALYTICS_RENDER_INTERVAL_MS);
}

const ANALYTICS_CACHE_KEY = 'aurora_admin_pageviews_v1';
const ANALYTICS_FULL_RELOAD_MS = 14 * 24 * 60 * 60 * 1000;
const ANALYTICS_POLL_MS = 10 * 60 * 1000;
const ANALYTICS_OVERLAP_MS = 3 * 60 * 1000;
const ANALYTICS_QUOTA_RETRY_MS = 5 * 60 * 1000;

function clearAnalyticsCache() {
  try { window.localStorage.removeItem(ANALYTICS_CACHE_KEY); } catch { }
}

function readAnalyticsCache(uid) {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(ANALYTICS_CACHE_KEY) || 'null');
    if (!parsed || parsed.uid !== uid || !Array.isArray(parsed.rows)) return null;
    if (!Number.isFinite(parsed.syncedAt) || !Number.isFinite(parsed.fullAt)) return null;
    return { rows: new Map(parsed.rows.map(row => [row.id, row])), syncedAt: parsed.syncedAt, fullAt: parsed.fullAt };
  } catch {
    return null;
  }
}

function writeAnalyticsCache(uid) {
  try {
    window.localStorage.setItem(ANALYTICS_CACHE_KEY, JSON.stringify({
      uid, syncedAt: analyticsSyncedAt, fullAt: analyticsFullAt, rows: [...analyticsRows.values()]
    }));
  } catch {
    clearAnalyticsCache();
  }
}

const rowMillis = value => (value?.toMillis ? value.toMillis() : (Number(value) || 0));

function pageviewRow(docSnap) {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    path: data.path || '/',
    dur: Number(data.durationSeconds) || 0,
    day: data.dateStr || '',
    ts: rowMillis(data.timestamp),
    op: rowMillis(data.openedAt),
    cl: rowMillis(data.closedAt),
    em: data.userEmail || '',
    nm: data.userName || ''
  };
}

function trimAnalyticsRows() {
  const cutoff = Date.now() - (MAX_RANGE_DAYS + 1) * 24 * 60 * 60 * 1000;
  for (const [id, row] of analyticsRows) {
    if (row.ts && row.ts < cutoff) analyticsRows.delete(id);
  }
  if (analyticsRows.size > ANALYTICS_MAX_DOCS) {
    const newest = [...analyticsRows.values()].sort((a, b) => b.ts - a.ts).slice(0, ANALYTICS_MAX_DOCS);
    analyticsRows = new Map(newest.map(row => [row.id, row]));
  }
}

function pageviewSnapshot() {
  const rows = [...analyticsRows.values()].sort((a, b) => b.ts - a.ts);
  const stamp = millis => (millis ? { toDate: () => new Date(millis) } : null);
  return {
    forEach(callback) {
      rows.forEach(row => callback({
        id: row.id,
        data: () => ({
          path: row.path,
          durationSeconds: row.dur,
          dateStr: row.day,
          timestamp: stamp(row.ts),
          openedAt: stamp(row.op),
          closedAt: stamp(row.cl),
          userEmail: row.em,
          userName: row.nm
        })
      }));
    }
  };
}

function stopAnalyticsPolling() {
  if (analyticsPollTimer) { clearInterval(analyticsPollTimer); analyticsPollTimer = null; }
}

function startAnalyticsPolling() {
  stopAnalyticsPolling();
  analyticsPollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && currentUser) void syncAnalytics(false);
  }, ANALYTICS_POLL_MS);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentUser && analyticsSyncedAt
    && Date.now() - analyticsSyncedAt > ANALYTICS_POLL_MS) void syncAnalytics(false);
});

async function syncAnalytics(forceFull) {
  if (analyticsSyncing || !currentUser) return;
  analyticsSyncing = true;
  const uid = currentUser.uid;
  try {
    const startedAt = Date.now();
    const full = forceFull || !analyticsSyncedAt || startedAt - analyticsFullAt >= ANALYTICS_FULL_RELOAD_MS;
    const snapshot = await getDocs(full ? analyticsQuery() : query(
      collection(db, "pageviews"),
      where('lastActiveAt', '>=', Timestamp.fromMillis(analyticsSyncedAt - ANALYTICS_OVERLAP_MS)),
      orderBy('lastActiveAt', 'desc'),
      limit(ANALYTICS_MAX_DOCS)
    ));
    if (!currentUser || currentUser.uid !== uid) return;
    const next = full ? new Map() : analyticsRows;
    snapshot.forEach(docSnap => next.set(docSnap.id, pageviewRow(docSnap)));
    analyticsRows = next;
    if (full) analyticsFullAt = startedAt;
    analyticsSyncedAt = startedAt;
    trimAnalyticsRows();
    writeAnalyticsCache(uid);
    analyticsRetryAttempts = 0;
    scheduleAnalyticsRender(pageviewSnapshot());
  } catch (err) {
    console.error('Error loading pageviews:', err);
    firstLoads?.analytics.resolve();
    if (!analyticsRenderedOnce) showAnalyticsLoadError(err);

    const retryableErrors = new Set([
      'cancelled', 'deadline-exceeded', 'internal', 'resource-exhausted',
      'unavailable', 'unknown'
    ]);
    if (!retryableErrors.has(err?.code) || !currentUser || analyticsRetryTimer) return;

    const delay = err.code === 'resource-exhausted'
      ? ANALYTICS_QUOTA_RETRY_MS
      : Math.min(30000, 2000 * (2 ** Math.min(analyticsRetryAttempts, 4)));
    analyticsRetryAttempts += 1;
    analyticsRetryTimer = setTimeout(() => {
      analyticsRetryTimer = null;
      if (currentUser && auth.currentUser?.uid === currentUser.uid) void syncAnalytics(false);
    }, delay);
  } finally {
    analyticsSyncing = false;
  }
}

function loadAnalyticsData() {
  stopAnalyticsPolling();
  if (analyticsRetryTimer) { clearTimeout(analyticsRetryTimer); analyticsRetryTimer = null; }
  if (!currentUser) return;
  if (!analyticsRows.size) {
    const cached = readAnalyticsCache(currentUser.uid);
    if (cached) {
      analyticsRows = cached.rows;
      analyticsSyncedAt = cached.syncedAt;
      analyticsFullAt = cached.fullAt;
      scheduleAnalyticsRender(pageviewSnapshot());
    }
  }
  const preview = document.getElementById('log-preview-list');
  if (preview && !allActivityLogs.length) {
    preview.textContent = 'Loading page activity…';
  }
  void syncAnalytics(false);
  startAnalyticsPolling();
}
document.querySelectorAll('#range-filter-container .dest-btn').forEach(btn => {
  btn.addEventListener('click', (e) => {
    activeDateRangeDays = parseInt(e.currentTarget.getAttribute('data-range'), 10);
    document.querySelectorAll('#range-filter-container .dest-btn').forEach(b => b.classList.remove('active'));
    e.currentTarget.classList.add('active');
    updateDailyViewsChart();
  });
});

function renderDestinationFilterButtons(validRoutes) {
  const container = document.getElementById('destination-filter-container');
  const routes = ['all', ...validRoutes];
  let html = '';
  routes.forEach(route => {
    const isActive = route === activeDestinationFilter ? 'active' : '';
    const label = route === 'all' ? 'All Destinations' : route;
    html += `<button class="dest-btn ${isActive}" data-dest="${escapeHtml(route)}">${escapeHtml(label)}</button>`;
  });
  container.innerHTML = html;

  container.querySelectorAll('.dest-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      activeDestinationFilter = e.target.getAttribute('data-dest');
      container.querySelectorAll('.dest-btn').forEach(b => b.classList.remove('active'));
      e.target.classList.add('active');
      updateDailyViewsChart();
    });
  });
}

function renderLogPreview() {
  const container = document.getElementById('log-preview-list');
  if (!allActivityLogs.length) {
    container.innerHTML = `<p style="text-align:center; color:rgba(223,246,242,0.5); padding: 20px;">No page activity recorded yet.</p>`;
    return;
  }
  const previewLogs = allActivityLogs.slice(0, 5);
  let html = '';
  previewLogs.forEach(log => {
    const pColor = colorForRoute(log.path);
    const isOpened = log.event === 'Opened';
    const relativeAgo = getRelativeTimeAgo(log.date);
    const userInfo = log.user ? `<span class="log-user-tag" title="${escapeHtml(log.user)}">${escapeHtml(log.user)}</span>` : '';
    html += `
      <div class="log-item" style="border-left-color: ${pColor};">
        <div class="log-item-left">
          <span class="page-pill" style="background-color: ${pColor};">${escapeHtml(log.path)}</span>
          <span class="event-tag ${isOpened ? 'opened' : 'closed'}">${log.event.toUpperCase()}</span>
          ${userInfo}
          ${log.email && studentLabelText(log.email) ? `<span class="log-user-tag">${escapeHtml(studentLabelText(log.email))}</span>` : ''}
        </div>
        <div style="text-align: right;">
          <div class="log-time-ago">${relativeAgo}</div>
          <div class="log-hkt-time">${formatHKTTime(log.date)}</div>
        </div>
      </div>
    `;
  });
  container.innerHTML = html;
}

function filteredActivityLogs() {
  const matches = studentSearch(document.getElementById('logs-search').value);
  return allActivityLogs.filter(log => matches([log.email], [log.user || 'Visitor (Anonymous)', log.name || '', log.path, log.event]));
}

document.getElementById('logs-search').addEventListener('input', () => { currentPage = 1; renderLogsModal(); });

function renderLogsModal() {
  const tbody = document.getElementById('logs-table-body');
  const pageInfo = document.getElementById('pagination-info');
  const logs = filteredActivityLogs();
  const totalLogs = logs.length;
  const totalPages = Math.ceil(totalLogs / LOGS_PER_PAGE) || 1;

  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIndex = (currentPage - 1) * LOGS_PER_PAGE;
  const pageLogs = logs.slice(startIndex, startIndex + LOGS_PER_PAGE);

  if (!pageLogs.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:rgba(223,246,242,0.5); padding: 30px;">${allActivityLogs.length ? 'No logs match your search.' : 'No logs available'}</td></tr>`;
  } else {
    let rows = '';
    pageLogs.forEach(log => {
      const pColor = colorForRoute(log.path);
      const isOpened = log.event === 'Opened';
      const userText = log.user
        ? `<span style="color: var(--aurora-cyan); font-weight: 600;">${escapeHtml(log.user)}</span>${log.name && log.name !== log.user ? `<br><span style="color:rgba(223,246,242,.5);">${escapeHtml(log.name)}</span>` : ''}`
        : `<span style="color: rgba(223,246,242,0.4);">Visitor (Anonymous)</span>`;
      rows += `
        <tr>
          <td><span class="page-pill" style="background-color: ${pColor};">${escapeHtml(log.path)}</span></td>
          <td><span class="event-tag ${isOpened ? 'opened' : 'closed'}">${log.event.toUpperCase()}</span></td>
          <td>${userText}</td>
          <td style="font-family: monospace;">${formatHKTTime(log.date)}</td>
          <td><strong style="color: var(--aurora-cyan);">${getRelativeTimeAgo(log.date)}</strong></td>
        </tr>
      `;
    });
    tbody.innerHTML = rows;
  }
  pageInfo.textContent = `Page ${currentPage} of ${totalPages} (${totalLogs}${totalLogs === allActivityLogs.length ? ' logs total' : ` of ${allActivityLogs.length} logs`})`;
  prevPageBtn.disabled = currentPage <= 1;
  nextPageBtn.disabled = currentPage >= totalPages;
}

function renderCharts(pageMetrics) {
  const labels = Object.keys(pageMetrics);
  const viewsData = labels.map(l => pageMetrics[l].views);
  const avgTimeData = labels.map(l => pageMetrics[l].views > 0 ? Math.round(pageMetrics[l].totalTime / pageMetrics[l].views) : 0);
  const chartColors = labels.map(route => colorForRoute(route));

  if (!pageViewsChartInstance) {
    const ctxViews = document.getElementById('viewsByPageChart').getContext('2d');
    pageViewsChartInstance = new Chart(ctxViews, {
      type: 'doughnut',
      data: { labels: labels, datasets: [{ data: viewsData, backgroundColor: chartColors, borderWidth: 0, hoverOffset: 6 }] },
      options: {
        responsive: true, maintainAspectRatio: false, cutout: '62%',
        plugins: { legend: { position: 'bottom', labels: { color: '#dff6f2', boxWidth: 12, boxHeight: 12, padding: 12, font: { size: 11 } } } }
      }
    });
  } else {
    pageViewsChartInstance.data.labels = labels;
    pageViewsChartInstance.data.datasets[0].data = viewsData;
    pageViewsChartInstance.data.datasets[0].backgroundColor = chartColors;
    pageViewsChartInstance.update();
  }

  if (!timeSpentChartInstance) {
    const ctxTime = document.getElementById('timeSpentChart').getContext('2d');
    timeSpentChartInstance = new Chart(ctxTime, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{ label: 'Avg Time (s)', data: avgTimeData, backgroundColor: chartColors, borderColor: chartColors, borderWidth: 1, borderRadius: 6, maxBarThickness: 28 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        scales: { x: { ticks: { color: '#dff6f2', maxRotation: 60, font: { size: 10 } }, grid: { display: false } }, y: { ticks: { color: '#dff6f2' }, grid: { color: 'rgba(127, 233, 240, 0.1)' } } },
        plugins: { legend: { display: false } }
      }
    });
  } else {
    timeSpentChartInstance.data.labels = labels;
    timeSpentChartInstance.data.datasets[0].data = avgTimeData;
    timeSpentChartInstance.data.datasets[0].backgroundColor = chartColors;
    timeSpentChartInstance.data.datasets[0].borderColor = chartColors;
    timeSpentChartInstance.update();
  }

  updateDailyViewsChart();
}

const RANGE_LABELS = { 7: 'Last 7 Days', 14: 'Last 14 Days', 30: 'Last 30 Days', 60: 'Last 60 Days', 90: 'Last 90 Days', 365: 'Last Year' };

function updateDailyViewsChart() {
  const dest = activeDestinationFilter;
  const fullMap = dailyCountsByRoute[dest] || dailyCountsByRoute['all'];
  const allKeys = Object.keys(fullMap);
  const sliceKeys = allKeys.slice(Math.max(0, allKeys.length - activeDateRangeDays));

  const dailyLabels = sliceKeys;
  const dailyData = sliceKeys.map(k => fullMap[k]);
  const lineColor = colorForRoute(dest);
  const fillColor = dest === 'all' ? 'rgba(46, 230, 184, 0.15)' : `${lineColor}22`;
  const label = `Daily Visitor Views (${dest === 'all' ? 'All Pages' : dest})`;

  const titleEl = document.getElementById('daily-chart-title');
  if (titleEl) titleEl.textContent = `Daily Visitor Views (${RANGE_LABELS[activeDateRangeDays] || 'Last 7 Days'} - HKT)`;

  const pointRadius = activeDateRangeDays > 90 ? 0 : (activeDateRangeDays > 30 ? 1 : 3);

  if (!dailyViewsChartInstance) {
    const ctxDaily = document.getElementById('dailyViewsChart').getContext('2d');
    dailyViewsChartInstance = new Chart(ctxDaily, {
      type: 'line',
      data: {
        labels: dailyLabels,
        datasets: [{ label, data: dailyData, fill: true, backgroundColor: fillColor, borderColor: lineColor, tension: 0.3, pointRadius, pointHitRadius: 30 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: { ticks: { color: '#dff6f2', maxTicksLimit: 12, autoSkip: true } },
          y: { ticks: { color: '#dff6f2', precision: 0 }, grid: { color: 'rgba(127, 233, 240, 0.1)' }, beginAtZero: true }
        },
        plugins: { legend: { labels: { color: '#dff6f2' } }, tooltip: { mode: 'index', intersect: false } }
      }
    });
  } else {
    dailyViewsChartInstance.data.labels = dailyLabels;
    dailyViewsChartInstance.data.datasets[0].data = dailyData;
    dailyViewsChartInstance.data.datasets[0].label = label;
    dailyViewsChartInstance.data.datasets[0].borderColor = lineColor;
    dailyViewsChartInstance.data.datasets[0].backgroundColor = fillColor;
    dailyViewsChartInstance.data.datasets[0].pointRadius = pointRadius;
    dailyViewsChartInstance.update();
  }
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
    const badge = kind === 'unchecked'
      ? `<span class="badge pending" title="The AI spam check was unavailable when this was submitted">Spam check skipped</span>` : '';
    const reply = item.userEmail
      ? `<a class="btn btn-ghost" href="mailto:${escapeHtml(item.userEmail)}?subject=${encodeURIComponent('Re: ' + (item.title || 'Your feedback'))}">Reply</a>` : '';
    return `
      <article class="embed ${kind}">
        <div class="embed-bar"></div>
        <div class="embed-body">
          <div class="embed-author">
            <span class="embed-avatar">${escapeHtml(initial)}</span>
            <span class="embed-who">
              <span class="embed-name">${escapeHtml(name)}</span>
              ${named && item.userName && item.userEmail ? `<span class="embed-email">${escapeHtml(item.userEmail)}</span>` : ''}
              ${named && item.userEmail && studentLabelText(item.userEmail) ? `<span class="embed-email">Student: ${escapeHtml(studentLabelText(item.userEmail))}</span>` : ''}
            </span>
            <span class="embed-time" title="${escapeHtml(submitted)}">${escapeHtml(ago)}</span>
          </div>
          <div class="embed-title">${escapeHtml(item.title)}</div>
          <div class="embed-desc ${long ? 'clamped' : ''}">${escapeHtml(desc)}</div>
          ${long ? `<button class="embed-more" data-more>Show more</button>` : ''}
          <div class="embed-footer">
            <span>${escapeHtml(submitted)}</span>
            ${badge}
            <div class="embed-actions">
              ${reply}
              <button class="btn btn-delete" data-action="delete" data-id="${escapeHtml(item.id)}">Delete</button>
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

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

let supportersUnsubCounter = null;
let supportersUnsubList = null;
let latestSupporterDocs = [];

document.getElementById('supporters-sort-select').addEventListener('change', (e) => {
  currentSortMode = e.target.value;
  renderSupportersTable();
});

function loadSupportersData() {
  if (supportersUnsubCounter) supportersUnsubCounter();
  if (supportersUnsubList) supportersUnsubList();

  supportersUnsubCounter = null;
  supportersUnsubList = null;

  getDoc(doc(db, "counters", "supportCounter"))
    .then((snap) => {
      const total = snap.exists() ? (snap.data().count || 0) : 0;
      document.getElementById('kpi-total-supports').textContent = total.toLocaleString();
    })
    .catch((err) => console.error('Could not load support counter:', err))
    .finally(() => firstLoads?.supporters.resolve());
}

async function loadSupporterList() {
  const loads = firstLoads;
  try {
    const querySnapshot = await getDocs(collection(db, "supporters"));
    latestSupporterDocs = [];
    querySnapshot.forEach((docSnap) => latestSupporterDocs.push({ id: docSnap.id, ...docSnap.data() }));
    supportersLoadedAt = Date.now();
    renderSupportersTable();
  } catch (err) {
    console.error('Could not load supporters:', err);
    $id('supporters-table-body').innerHTML = `<tr><td colspan="5" class="empty-cell">Could not load supporters (${escapeHtml(err?.code || 'error')}).</td></tr>`;
  } finally {
    loads?.supporters.resolve();
  }
}

function tsToMillis(ts) { return ts && ts.toMillis ? ts.toMillis() : 0; }

function supporterKind(s) {
  if (s.type === 'account' || String(s.id).startsWith('user_')) return 'account';
  if (String(s.id).startsWith('ip_')) return 'legacy';
  return 'device';
}
function supporterEmail(s) {
  return supporterKind(s) === 'account' ? (s.email || null) : (s.lastEmail || null);
}

function supporterClicks(s) {
  const value = Number(s?.clicks);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
function supporterCellHtml(s) {
  const kind = supporterKind(s);
  const email = supporterEmail(s);
  const tag = (t) => `<span style="font-size:0.7rem; color:rgba(223,246,242,0.5);">${t}</span>`;
  if (kind === 'account') {
    return `<strong style="color: var(--aurora-cyan);">${escapeHtml(email || '(no email)')}</strong> ${tag('account')}`;
  }
  const label = kind === 'legacy' ? 'legacy IP' : 'device';
  return `${escapeHtml(maskId(s.id))} ${tag(label)}` +
    (email ? `<div style="font-size:0.75rem; color: var(--aurora-cyan); margin-top:2px;">signed in as ${escapeHtml(email)}</div>` : '');
}

function renderSupportersTable() {
  const tbody = document.getElementById('supporters-table-body');
  document.getElementById('kpi-unique-supporters').textContent = latestSupporterDocs.filter(s => supporterKind(s) !== 'account').length.toLocaleString();

  if (!latestSupporterDocs.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:rgba(223,246,242,0.5); padding: 30px;">No supporters yet.</td></tr>`;
    document.getElementById('kpi-last-support').textContent = 'None yet';
    return;
  }

  const sorted = [...latestSupporterDocs].sort((a, b) => {
    const lastA = tsToMillis(a.lastClickAt);
    const lastB = tsToMillis(b.lastClickAt);
    const isCooldownA = lastA ? (SUPPORT_COOLDOWN_MS - (Date.now() - lastA)) > 0 : false;
    const isCooldownB = lastB ? (SUPPORT_COOLDOWN_MS - (Date.now() - lastB)) > 0 : false;

    if (currentSortMode === 'votes') return supporterClicks(b) - supporterClicks(a) || lastB - lastA;
    if (currentSortMode === 'cooldown') {
      if (isCooldownA !== isCooldownB) return isCooldownA ? -1 : 1;
      return lastB - lastA;
    }
    return lastB - lastA;
  });

  const mostRecent = [...latestSupporterDocs].sort((a, b) => tsToMillis(b.lastClickAt) - tsToMillis(a.lastClickAt))[0];
  const mostRecentMillis = mostRecent ? tsToMillis(mostRecent.lastClickAt) : 0;
  document.getElementById('kpi-last-support').textContent = mostRecentMillis ? getRelativeTimeAgo(new Date(mostRecentMillis)) : 'None yet';

  let rows = '';
  sorted.forEach((s) => {
    const lastClickMillis = tsToMillis(s.lastClickAt);
    const lastClickDate = lastClickMillis ? new Date(lastClickMillis) : null;
    const remainingMs = lastClickDate ? SUPPORT_COOLDOWN_MS - (Date.now() - lastClickDate.getTime()) : 0;
    const isCooldown = remainingMs > 0;
    const cooldownLabel = isCooldown ? `<span class="event-tag closed">On cooldown</span>` : `<span class="event-tag opened">Ready</span>`;

    rows += `
      <tr class="clickable-row" data-id="${escapeHtml(s.id)}">
        <td title="Click to view details">${supporterCellHtml(s)}</td>
        <td>${supporterClicks(s).toLocaleString()}</td>
        <td><strong style="color: var(--support-blue);">${lastClickDate ? getRelativeTimeAgo(lastClickDate) : 'N/A'}</strong></td>
        <td>${cooldownLabel}</td>
        <td class="note-cell">
          <div style="display: flex; gap: 6px; align-items: center;">
            <input type="text" class="input-text supporter-note-input" data-id="${escapeHtml(s.id)}" value="${escapeHtml(s.note || '')}" placeholder="Who is this?" style="padding: 6px 8px; font-size: 0.8rem;">
            <button class="btn btn-publish save-note-btn" data-id="${escapeHtml(s.id)}" style="padding: 6px 10px; font-size: 0.75rem;">Save</button>
          </div>
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = rows;

  tbody.querySelectorAll('.clickable-row').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.note-cell')) return; // editing a note must not open the detail popup
      const docId = row.getAttribute('data-id');
      const s = sorted.find(item => item.id === docId);
      if (!s) return;
      const lastClickMillis = tsToMillis(s.lastClickAt);
      const lastClickDate = lastClickMillis ? new Date(lastClickMillis) : null;
      const remainingMs = lastClickDate ? SUPPORT_COOLDOWN_MS - (Date.now() - lastClickDate.getTime()) : 0;

      const kind = supporterKind(s);
      showLogDetailsModal({
        idLabel: kind === 'account' ? 'Account ID (Firebase UID)' : kind === 'legacy' ? 'Supporter ID (Legacy Keyed Hash of IP)' : 'Device ID (Keyed Hash)',
        emailLabel: kind === 'account' ? 'Account Email' : 'Last Signed-in Email',
        email: supporterEmail(s),
        deviceId: kind === 'account' ? s.id.replace(/^user_/, '') : s.id,
        clicks: supporterClicks(s),
        timeStr: lastClickDate ? formatHKTTime(lastClickDate) : 'N/A',
        timeAgo: lastClickDate ? getRelativeTimeAgo(lastClickDate) : 'N/A',
        isOnCooldown: remainingMs > 0,
        note: s.note
      });
    });
  });

  tbody.querySelectorAll('.save-note-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const id = e.target.getAttribute('data-id');
      const input = tbody.querySelector(`.supporter-note-input[data-id="${CSS.escape(id)}"]`);
      const note = input ? input.value.trim() : '';
      try {
        await updateDoc(doc(db, "supporters", id), { note });
        toast("Note saved");
      } catch (err) { uiError(err.message, "Couldn't save note"); }
    });
  });
}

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
  photoAuditLoaded = true;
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

/* =========================================================================
   PHOTOS TAB — private Cloudinary uploads and server-proxied previews
   ========================================================================= */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const SHRINK_TARGET_BYTES = 9.4 * 1024 * 1024;
const SHRINK_MAX_DIMENSION = 6000;

function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not compress photo'))), 'image/jpeg', quality);
  });
}

async function shrinkToLimit(file) {
  if (file.size <= MAX_UPLOAD_BYTES) return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Photo is over 10 MB and could not be compressed');
  }
  try {
    let scale = Math.min(1, SHRINK_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    let quality = 0.92;
    const canvas = document.createElement('canvas');
    for (let attempt = 0; attempt < 10; attempt++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await canvasToJpeg(canvas, quality);
      if (blob.size <= SHRINK_TARGET_BYTES) {
        const name = file.name.replace(/\.[^/.]+$/, '') + '.jpg';
        return new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified });
      }
      if (quality > 0.78) quality -= 0.07;
      else scale *= 0.85;
    }
    throw new Error('Photo could not be compressed under 10 MB');
  } finally {
    bitmap.close?.();
  }
}
let allFolders = [];
let allImages = [];
const UNSORTED = '__unsorted__';   // photos uploaded before folders were required
let selectedFolderId = null;       // folder id, UNSORTED, or null when there are no folders

const folderTreeEl = document.getElementById('folder-tree');
let folderDrag = null;
let swallowFolderClick = false;
const folderCrumbsEl = document.getElementById('folder-crumbs');
const subfolderGridEl = document.getElementById('subfolder-grid');
const photosGridAdminEl = document.getElementById('photos-grid-admin');
const currentFolderTitleEl = document.getElementById('current-folder-title');
const newSubfolderBtn = document.getElementById('new-subfolder-btn');
const newRootFolderBtn = document.getElementById('new-root-folder-btn');
const massRenameBtn = document.getElementById('mass-rename-btn');
const uploadStatusEl = document.getElementById('upload-status');
const dropOverlayEl = document.getElementById('drop-overlay');
const folderThumbPreviewEl = document.getElementById('current-folder-thumb');
const photoSelectBarEl = document.getElementById('photo-select-bar');
const fileInputEl = document.getElementById('upload-file-input');
const uploadProgressListEl = document.getElementById('upload-progress-list');
const folderInputEl = document.getElementById('upload-folder-input');
const zipInputEl = document.getElementById('upload-zip-input');
const folderUploadMenuEl = document.getElementById('folder-upload-menu');
const chooseUploadFolderBtn = document.getElementById('choose-upload-folder');
const chooseUploadZipBtn = document.getElementById('choose-upload-zip');
const uploadActionsEl = document.getElementById('upload-actions');
const uploadPhotosBtn = document.getElementById('act-upload-photos');
const uploadFolderBtn = document.getElementById('act-upload-folder');
const driveBtnEl = document.getElementById('drive-import-btn');
const uploadThumbBtn = document.getElementById('act-upload-thumb');
const uploadThumbLabelEl = document.getElementById('act-upload-thumb-label');
const removeThumbBtn = document.getElementById('act-remove-thumb');
const thumbInputEl = document.getElementById('upload-thumb-input');

async function apiPost(path, payload) {
  const token = await auth.currentUser.getIdToken();
  let res;
  try {
    res = await apiFetch(API_BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload || {})
    });
  } catch (cause) {
    const err = new Error('Could not reach the server. Retrying…');
    err.status = 0;
    err.cause = cause;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.retryAfter = Number(res.headers.get('Retry-After')) || 0;
    throw err;
  }
  return data;
}

const adminPhotoObjectUrls = new Map(); // imageId -> object URL, kept across re-renders so thumbnails never refetch
async function loadAdminPhotoImage(imageEl) {
  if (imageEl.dataset.loading === 'true' || imageEl.dataset.loaded === 'true') return;
  const user = auth.currentUser;
  if (!user) return;
  const generation = getPhotoCacheGeneration();
  const imageId = imageEl.dataset.adminPhotoImage;
  const cachedUrl = adminPhotoObjectUrls.get(imageId);
  if (cachedUrl) { imageEl.src = cachedUrl; imageEl.dataset.loaded = 'true'; return; }
  imageEl.dataset.loading = 'true';
  const card = imageEl.closest('.photo-admin-card');
  try {
    let blob = await readCachedThumb(imageId, user.uid);
    if (!isPhotoCacheSessionCurrent(user, generation)) return;
    if (!blob) {
      blob = await fetchPhotoBlob(imageId, 'thumb', () => user.getIdToken(), {
        userKey: user.uid,
        isCancelled: () => !imageEl.isConnected || !isPhotoCacheSessionCurrent(user, generation)
      });
      if (!isPhotoCacheSessionCurrent(user, generation)) return;
      await storeCachedThumb(imageId, blob, generation, user.uid);
    }
    if (!imageEl.isConnected || !isPhotoCacheSessionCurrent(user, generation)) return;
    let objectUrl = adminPhotoObjectUrls.get(imageId);
    if (!objectUrl) {
      objectUrl = URL.createObjectURL(blob);
      adminPhotoObjectUrls.set(imageId, objectUrl);
    }
    imageEl.src = objectUrl;
    imageEl.dataset.loaded = 'true';
    card?.classList.remove('failed');
  } catch {
    if (imageEl.isConnected && isPhotoCacheSessionCurrent(user, generation)) {
      const tries = Number(imageEl.dataset.retries || 0);
      if (tries < 4) {
        imageEl.dataset.retries = String(tries + 1);
        setTimeout(() => {
          if (imageEl.isConnected && imageEl.dataset.loaded !== 'true') loadAdminPhotoImage(imageEl);
        }, 6000 * (tries + 1) + Math.random() * 2000);
      } else {
        card?.classList.add('failed');
      }
    }
  } finally {
    imageEl.dataset.loading = 'false';
  }
}

function observeAdminPhotoImages() {
  const images = photosGridAdminEl.querySelectorAll('img[data-admin-photo-image]:not([data-loaded])');
  if ('IntersectionObserver' in window) {
    adminPhotoObserver = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) { adminPhotoObserver.unobserve(entry.target); loadAdminPhotoImage(entry.target); }
    }), { rootMargin: '300px' });
    images.forEach(image => adminPhotoObserver.observe(image));
  } else images.forEach(loadAdminPhotoImage);
}

async function loadPhotosTabData() {
  folderTreeEl.innerHTML = '<p class="empty-state">Loading folders…</p>';
  try {
    const [foldersSnap, images] = await Promise.all([
      getDocs(collection(db, "galleryFolders")),
      loadGalleryImages(auth.currentUser.uid)
    ]);
    allFolders = foldersSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    allImages = images;
  } catch (err) {
    folderTreeEl.innerHTML = `<p class="empty-state" style="color:var(--aurora-red);">Failed to load: ${escapeHtml(err.message)}</p>`;
    return;
  }
  refreshPhotosUi();
}

// Local state is the source of truth after the first load; every change updates it
// and repaints immediately, then syncs with Firestore in the background.
function refreshPhotosUi() {
  renderFolderTree();
  renderSubfolderBrowser();
  renderPhotosGridAdmin();
  saveGalleryImages(allImages);
}

// Subfolders: digit-leading names first in numeric order (001, 002, 10), then everything else alphabetically (abc, xyz).
const byName = (a, b) => {
  const na = String(a.name || '').trim();
  const nb = String(b.name || '').trim();
  const aNum = /^\d/.test(na);
  const bNum = /^\d/.test(nb);
  if (aNum !== bNum) return aNum ? -1 : 1;
  return na.localeCompare(nb, undefined, { numeric: true, sensitivity: 'base' })
    || na.localeCompare(nb)
    || (na < nb ? -1 : na > nb ? 1 : 0);
};
// Top-level folders carry an optional numeric `order` (manual); those without one come last, A-Z. Subfolders are always sorted by name.
const folderOrderOf = f => (Number.isFinite(f.order) ? f.order : Infinity);
const byFolderOrder = (a, b) => {
  const oa = folderOrderOf(a), ob = folderOrderOf(b);
  return oa !== ob ? (oa < ob ? -1 : 1) : byName(a, b);
};
function childrenOf(parentId) {
  return allFolders.filter(f => (f.parentId || null) === (parentId || null)).sort(parentId ? byName : byFolderOrder);
}
// Order for a folder about to be added under parentId: after the last one when the siblings are
// already manually ordered, otherwise null (left unordered, so it sorts A-Z like before).
function nextFolderOrder(parentId, pool = allFolders) {
  if (parentId) return null;
  const sibs = pool.filter(f => (f.parentId || null) === (parentId || null));
  if (!sibs.length || sibs.some(f => !Number.isFinite(f.order))) return null;
  return Math.max(...sibs.map(f => f.order)) + 1;
}
function descendantIds(folderId) {
  const ids = [];
  const walk = id => childrenOf(id).forEach(child => { ids.push(child.id); walk(child.id); });
  walk(folderId);
  return ids;
}
const hasUnsortedImages = () => allImages.some(img => !img.folderId);
// null only when there is nothing to show yet (no folders and no unsorted photos).
function ensureValidSelection() {
  const valid = (selectedFolderId === UNSORTED && hasUnsortedImages())
    || allFolders.some(f => f.id === selectedFolderId);
  if (valid) return;
  const first = childrenOf(null)[0];
  selectedFolderId = first ? first.id : (hasUnsortedImages() ? UNSORTED : null);
}

const markedFolderIds = new Set();
let markAnchorId = null;

function folderTrail(folderId) {
  const trail = [];
  for (let f = allFolders.find(x => x.id === folderId); f && !trail.includes(f); f = allFolders.find(x => x.id === f.parentId)) trail.unshift(f);
  return trail;
}

function totalPhotoCount(folderId) {
  const ids = new Set([folderId, ...descendantIds(folderId)]);
  return allImages.filter(img => !img.thumbnailOnly && ids.has(img.folderId)).length;
}

const FOLDER_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

function folderCover(folder) {
  if (!folder?.thumbImageId) return null;
  return allImages.find(img => img.id === folder.thumbImageId && img.publicId) || null;
}

function folderThumbHtml(folder) {
  const cover = folderCover(folder);
  if (!cover) return '';
  const cachedUrl = adminPhotoObjectUrls.get(cover.id);
  return `<img data-admin-photo-image="${escapeHtml(cover.id)}" alt="" draggable="false"${cachedUrl ? ` src="${cachedUrl}" data-loaded="true"` : ''}>`;
}

function loadFolderThumbs(container) {
  container.querySelectorAll('img[data-admin-photo-image]:not([data-loaded])').forEach(loadAdminPhotoImage);
}

function renderFolderTree() {
  cancelFolderDrag();
  ensureValidSelection();
  markedFolderIds.forEach(id => { if (!allFolders.some(f => f.id === id)) markedFolderIds.delete(id); });

  const activeRootId = folderTrail(selectedFolderId)[0]?.id;
  const roots = childrenOf(null);
  const rootNodes = roots.map(folder => `
      <div class="folder-node ${activeRootId === folder.id ? 'active' : ''}${markedFolderIds.has(folder.id) ? ' marked' : ''}" data-folder-id="${escapeHtml(folder.id)}" data-parent-id="">
        <span class="folder-grip" aria-hidden="true" title="Drag to reorder">⋮⋮</span>
        <span class="folder-thumb">${folderThumbHtml(folder) || FOLDER_ICON}</span>
        <span class="folder-name">${escapeHtml(folder.name)}</span>
        <span class="folder-count">${totalPhotoCount(folder.id)}</span>
      </div>`).join('');

  const unsorted = hasUnsortedImages()
    ? `<div class="folder-node ${selectedFolderId === UNSORTED ? 'active' : ''}" data-folder-id="${UNSORTED}"><span class="folder-name">Unsorted</span><span class="folder-count">${allImages.filter(i => !i.folderId).length}</span></div>`
    : '';
  const tree = rootNodes + unsorted;
  folderTreeEl.innerHTML = tree || '<p class="empty-state">No folders yet.<br>Use New Folder to create one.</p>';
  loadFolderThumbs(folderTreeEl);
  loadFolderThumbs(folderThumbPreviewEl);

  renderFolderSelectionBar();

  const activeFolder = allFolders.find(f => f.id === selectedFolderId);
  const atRoot = selectedFolderId === null;
  currentFolderTitleEl.textContent = activeFolder ? activeFolder.name : (selectedFolderId === UNSORTED ? 'Unsorted' : 'Photos');
  newSubfolderBtn.classList.toggle('hidden', !activeFolder);
  massRenameBtn.classList.toggle('hidden', !activeFolder);
  massRenameBtn.disabled = uploadsRunning;
  document.getElementById('upload-target').classList.toggle('hidden', selectedFolderId === UNSORTED);
  document.getElementById('upload-target-label').textContent = activeFolder ? activeFolder.path : 'Top level';
  uploadActionsEl.classList.toggle('hidden', selectedFolderId === UNSORTED);
  uploadPhotosBtn.classList.toggle('hidden', selectedFolderId === UNSORTED);
  const coverImg = activeFolder ? allImages.find(img => img.id === activeFolder.thumbImageId && img.thumbnailOnly) : null;
  uploadThumbBtn.classList.toggle('hidden', !activeFolder);
  uploadThumbLabelEl.textContent = coverImg ? 'Replace folder thumbnail' : 'Upload folder thumbnail';
  removeThumbBtn.classList.toggle('hidden', !coverImg);
  folderThumbPreviewEl.classList.toggle('hidden', !folderCover(activeFolder));
  folderThumbPreviewEl.innerHTML = folderThumbHtml(activeFolder);
  if (!uploadsRunning) setUploadStatus('');
  [uploadPhotosBtn, uploadFolderBtn, driveBtnEl, chooseUploadFolderBtn, chooseUploadZipBtn, uploadThumbBtn, removeThumbBtn].forEach(b => { b.disabled = uploadsRunning; });
}

function openFolder(folderId) {
  markedFolderIds.clear();
  markAnchorId = null;
  clearPhotoSelection();
  selectedFolderId = folderId;
  photosGridAdminEl.scrollTop = 0;
  refreshPhotosUi();
}

function renderSubfolderBrowser() {
  const trail = folderTrail(selectedFolderId);
  const current = trail[trail.length - 1];

  folderCrumbsEl.classList.toggle('hidden', trail.length < 2);
  folderCrumbsEl.innerHTML = trail.length < 2 ? '' : `
    <button type="button" class="nav-btn sm" data-open-folder="${escapeHtml(trail[trail.length - 2].id)}">← Back</button>
    <ol>${trail.map(f => (f === current
    ? `<li aria-current="page">${escapeHtml(f.name)}</li>`
    : `<li><button type="button" data-open-folder="${escapeHtml(f.id)}">${escapeHtml(f.name)}</button></li>`)).join('')}</ol>`;

  const subfolders = current ? childrenOf(current.id) : [];
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  subfolderGridEl.classList.toggle('hidden', !subfolders.length);
  subfolderGridEl.innerHTML = subfolders.map(folder => {
    const nested = childrenOf(folder.id).length;
    return `
    <button type="button" class="subfolder-card${markedFolderIds.has(folder.id) ? ' marked' : ''}" data-folder-id="${escapeHtml(folder.id)}" data-parent-id="${escapeHtml(folder.parentId)}" title="${escapeHtml(folder.name)}">
      <span class="subfolder-thumb">${folderThumbHtml(folder) || FOLDER_ICON}</span>
      <span class="subfolder-text">
        <span class="subfolder-name">${escapeHtml(folder.name)}</span>
        <span class="subfolder-meta">${plural(totalPhotoCount(folder.id), 'photo')}${nested ? `, ${plural(nested, 'folder')}` : ''}</span>
      </span>
    </button>`;
  }).join('');
  loadFolderThumbs(subfolderGridEl);
}

folderCrumbsEl.addEventListener('click', (e) => {
  const button = e.target.closest('[data-open-folder]');
  if (button) openFolder(button.dataset.openFolder);
});

function handleFolderClick(e) {
  if (swallowFolderClick) { swallowFolderClick = false; return; }
  const node = e.target.closest('[data-folder-id]');
  if (!node) return;
  const id = node.dataset.folderId;
  if (id !== UNSORTED && (e.shiftKey || e.metaKey || e.ctrlKey)) { markFolder(id, e.shiftKey, e.currentTarget); return; }
  openFolder(id);
}
folderTreeEl.addEventListener('click', handleFolderClick);
subfolderGridEl.addEventListener('click', handleFolderClick);

function markFolder(id, range, container) {
  const order = [...container.querySelectorAll('[data-folder-id]')].map(n => n.dataset.folderId).filter(x => x !== UNSORTED);
  const anchor = order.includes(markAnchorId) ? markAnchorId : (order.includes(selectedFolderId) ? selectedFolderId : id);
  if (range) {
    const [from, to] = [order.indexOf(anchor), order.indexOf(id)].sort((a, b) => a - b);
    markedFolderIds.clear();
    order.slice(from, to + 1).forEach(x => markedFolderIds.add(x));
    markAnchorId = anchor;
  } else {
    if (!markedFolderIds.size && order.includes(selectedFolderId)) markedFolderIds.add(selectedFolderId);
    if (markedFolderIds.has(id)) markedFolderIds.delete(id);
    else markedFolderIds.add(id);
    markAnchorId = id;
  }
  refreshPhotosUi();
}

function clearFolderMarks() {
  markedFolderIds.clear();
  markAnchorId = null;
  refreshPhotosUi();
}

function renderFolderSelectionBar() {
  const count = markedFolderIds.size;
  document.getElementById('folder-select-bar').classList.toggle('hidden', !count && !folderDeleteStatus);
  document.getElementById('folder-select-count').textContent = folderDeleteStatus || `${count} folder${count === 1 ? '' : 's'} selected`;
  ['folder-select-delete', 'folder-select-clear'].forEach(id => document.getElementById(id).classList.toggle('hidden', !!folderDeleteStatus));
}

document.getElementById('folder-select-delete').addEventListener('click', () => deleteFolders([...markedFolderIds]));
document.getElementById('folder-select-clear').addEventListener('click', clearFolderMarks);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !markedFolderIds.size) return;
  if (!document.getElementById('ui-dialog').classList.contains('hidden')) return;
  clearFolderMarks();
});

function handleFolderContextMenu(e) {
  const node = e.target.closest('[data-folder-id]');
  if (!node) return;
  const id = node.dataset.folderId;
  if (id === UNSORTED) { e.preventDefault(); return; }
  if (markedFolderIds.size > 1 && markedFolderIds.has(id) && adminAccess.hasPerm('photos.delete')) {
    openContextMenu(e, node, [
      { label: `Delete ${markedFolderIds.size} folders`, danger: true, run: () => deleteFolders([...markedFolderIds]) },
      { label: 'Clear selection', run: () => clearFolderMarks() }
    ]);
    return;
  }
  const isTopLevel = !node.dataset.parentId;
  const canEdit = adminAccess.hasPerm('photos.edit');
  const folderItems = [
    ...(isTopLevel && canEdit ? [
      { label: 'Move up', run: () => moveFolderBy(id, -1) },
      { label: 'Move down', run: () => moveFolderBy(id, 1) }
    ] : []),
    ...(canEdit ? [{ label: 'Rename', run: () => renameFolder(id) }] : []),
    ...(adminAccess.hasPerm('photos.delete') ? [{ label: 'Delete', danger: true, run: () => deleteFolder(id) }] : [])
  ];
  if (!folderItems.length) return;
  openContextMenu(e, node, folderItems);
}
folderTreeEl.addEventListener('contextmenu', handleFolderContextMenu);
subfolderGridEl.addEventListener('contextmenu', handleFolderContextMenu);

/* ---------- reorder top-level folders (students see exactly this order; subfolders are sorted by name) ---------- */
let folderReorderBusy = false;
// Place folderId at `index` among its siblings, then save the whole sibling set as 0..n-1.
async function reorderFolder(folderId, index) {
  if (folderReorderBusy) return;
  const folder = allFolders.find(f => f.id === folderId);
  if (!folder || folder.parentId) return;
  const sibs = childrenOf(folder.parentId);
  const from = sibs.findIndex(f => f.id === folderId);
  const to = Math.max(0, Math.min(sibs.length - 1, index));
  if (from < 0 || (from === to && sibs.every(f => Number.isFinite(f.order)))) return;
  sibs.splice(to, 0, sibs.splice(from, 1)[0]);

  const previous = new Map(sibs.map(f => [f.id, f.order]));
  const changed = [];
  sibs.forEach((f, i) => { if (f.order !== i) { f.order = i; changed.push(f); } });
  refreshPhotosUi();
  if (!changed.length) return;

  folderReorderBusy = true;
  try {
    const CHUNK = 400;
    for (let i = 0; i < changed.length; i += CHUNK) {
      const batch = writeBatch(db);
      changed.slice(i, i + CHUNK).forEach(f => batch.update(doc(db, "galleryFolders", f.id), { order: f.order }));
      await batch.commit();
    }
    toast('Folder order saved');
  } catch (err) {
    sibs.forEach(f => { if (previous.get(f.id) === undefined) delete f.order; else f.order = previous.get(f.id); });
    refreshPhotosUi();
    uiError(err.message, "Couldn't save folder order");
  } finally {
    folderReorderBusy = false;
  }
}
function moveFolderBy(folderId, delta) {
  const folder = allFolders.find(f => f.id === folderId);
  if (!folder || folder.parentId) return;
  const index = childrenOf(folder.parentId).findIndex(f => f.id === folderId);
  if (index >= 0) reorderFolder(folderId, index + delta);
}

// Drag to reorder (mouse, pen and touch): the row follows the pointer, siblings slide aside live,
// and the row eases into its slot on release. Folders can only be moved among their own siblings.
const FOLDER_DRAG_THRESHOLD = 5;
const FOLDER_DRAG_EDGE = 44;

function cancelFolderDrag() {
  const d = folderDrag;
  if (!d) return;
  folderDrag = null;
  cancelAnimationFrame(d.raf);
  clearTimeout(d.settleTimer);
  window.removeEventListener('pointermove', onFolderDragMove);
  window.removeEventListener('pointerup', onFolderDragEnd);
  window.removeEventListener('pointercancel', onFolderDragCancel);
  window.removeEventListener('keydown', onFolderDragKey, true);
  try { d.node.releasePointerCapture(d.pointerId); } catch (_) { /* already released */ }
  folderTreeEl.classList.remove('is-reordering');
  (d.items || [d.node]).forEach(el => {
    el.style.transform = '';
    el.classList.remove('dragging', 'settling');
  });
}

folderTreeEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || folderDrag || folderReorderBusy || !can('photos.edit')) return;
  if (e.shiftKey || e.metaKey || e.ctrlKey) return;
  const node = e.target.closest('.folder-node');
  if (!node || node.dataset.folderId === UNSORTED || node.dataset.parentId) return;
  if (e.pointerType === 'touch' && !e.target.closest('.folder-grip')) return;
  if (childrenOf(null).length < 2) return;
  folderDrag = { node, id: node.dataset.folderId, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, clientY: e.clientY, active: false };
  window.addEventListener('pointermove', onFolderDragMove);
  window.addEventListener('pointerup', onFolderDragEnd);
  window.addEventListener('pointercancel', onFolderDragCancel);
});

function beginFolderDrag() {
  const d = folderDrag;
  const items = [...folderTreeEl.querySelectorAll('.folder-node[data-parent-id=""]')];
  const from = items.indexOf(d.node);
  if (from < 0) { cancelFolderDrag(); return; }
  const treeTop = folderTreeEl.getBoundingClientRect().top;
  const gap = parseFloat(getComputedStyle(folderTreeEl).rowGap) || 0;
  d.items = items;
  d.from = from;
  d.to = from;
  d.gap = gap;
  d.startScroll = folderTreeEl.scrollTop;
  d.tops = items.map(el => el.getBoundingClientRect().top - treeTop + folderTreeEl.scrollTop);
  d.heights = items.map(el => el.offsetHeight);
  d.active = true;
  try { d.node.setPointerCapture(d.pointerId); } catch (_) { /* pointer already gone */ }
  folderTreeEl.classList.add('is-reordering');
  d.node.classList.add('dragging');
  window.addEventListener('keydown', onFolderDragKey, true);
  d.raf = requestAnimationFrame(folderDragFrame);
}

function onFolderDragMove(e) {
  const d = folderDrag;
  if (!d || e.pointerId !== d.pointerId) return;
  d.clientY = e.clientY;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < FOLDER_DRAG_THRESHOLD) return;
    beginFolderDrag();
  }
}

function folderDragFrame() {
  const d = folderDrag;
  if (!d || !d.active) return;
  const rect = folderTreeEl.getBoundingClientRect();
  if (folderTreeEl.scrollHeight > folderTreeEl.clientHeight) {
    const fromTop = d.clientY - rect.top;
    const fromBottom = rect.bottom - d.clientY;
    if (fromTop < FOLDER_DRAG_EDGE) folderTreeEl.scrollTop -= Math.ceil((FOLDER_DRAG_EDGE - fromTop) / 4);
    else if (fromBottom < FOLDER_DRAG_EDGE) folderTreeEl.scrollTop += Math.ceil((FOLDER_DRAG_EDGE - fromBottom) / 4);
  }
  const { items, from, tops, heights, gap } = d;
  const last = items.length - 1;
  const minDy = tops[0] - tops[from];
  const maxDy = tops[last] + heights[last] - heights[from] - tops[from];
  const rawDy = d.clientY - d.startY + (folderTreeEl.scrollTop - d.startScroll);
  const dy = Math.max(minDy, Math.min(maxDy, rawDy));
  d.node.style.transform = `translate3d(0, ${dy}px, 0) scale(1.02)`;

  const center = tops[from] + heights[from] / 2 + dy;
  let to = 0;
  items.forEach((_, i) => { if (i !== from && tops[i] + heights[i] / 2 < center) to++; });
  if (to !== d.to) {
    d.to = to;
    const shift = heights[from] + gap;
    items.forEach((el, i) => {
      if (i === from) return;
      let offset = 0;
      if (from < to && i > from && i <= to) offset = -shift;
      else if (from > to && i >= to && i < from) offset = shift;
      el.style.transform = offset ? `translate3d(0, ${offset}px, 0)` : '';
    });
  }
  d.raf = requestAnimationFrame(folderDragFrame);
}

function onFolderDragEnd(e) {
  const d = folderDrag;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.active) { cancelFolderDrag(); return; }
  cancelAnimationFrame(d.raf);
  swallowFolderClick = true;
  setTimeout(() => { swallowFolderClick = false; }, 0);
  window.removeEventListener('pointermove', onFolderDragMove);
  window.removeEventListener('pointerup', onFolderDragEnd);
  window.removeEventListener('pointercancel', onFolderDragCancel);

  const { items, from, to, tops, heights, gap, node, id } = d;
  let settle = 0;
  if (to > from) for (let i = from + 1; i <= to; i++) settle += heights[i] + gap;
  else if (to < from) for (let i = to; i < from; i++) settle -= heights[i] + gap;
  node.classList.add('settling');
  node.style.transform = `translate3d(0, ${settle}px, 0)`;

  let done = false;
  const finish = (ev) => {
    if (ev && ev.propertyName !== 'transform') return;
    if (done) return;
    done = true;
    node.removeEventListener('transitionend', finish);
    if (folderDrag !== d) return;
    cancelFolderDrag();
    if (to !== from) reorderFolder(id, to);
  };
  node.addEventListener('transitionend', finish);
  d.settleTimer = setTimeout(() => finish(), 320);
}

function onFolderDragCancel(e) {
  if (folderDrag && e.pointerId === folderDrag.pointerId) cancelFolderDrag();
}
function onFolderDragKey(e) {
  if (e.key !== 'Escape' || !folderDrag) return;
  e.stopPropagation();
  cancelFolderDrag();
}

// Folder names become part of the "a/b/c" path stored on every photo.
async function cleanFolderName(raw, parentId, ignoreId) {
  const name = String(raw ?? '').trim();
  if (!name) return null;
  if (name.includes('/')) { await uiAlert('Folder names cannot contain "/".', { title: 'Invalid name' }); return null; }
  if (name.length > 80) { await uiAlert('Folder names can be at most 80 characters.', { title: 'Name too long' }); return null; }
  const clash = childrenOf(parentId).some(f => f.id !== ignoreId && f.name.toLowerCase() === name.toLowerCase());
  if (clash) { await uiAlert('A folder with that name already exists here.', { title: 'Name taken' }); return null; }
  return name;
}

async function createFolder(parentId) {
  if (!can('photos.upload')) return;
  const raw = await uiPrompt(parentId ? 'Name for the new subfolder:' : 'Name for the new folder:', { title: parentId ? 'New subfolder' : 'New folder', placeholder: 'e.g. Summer Camp 2026', okText: 'Create' });
  const name = await cleanFolderName(raw, parentId);
  if (!name) return;
  const parent = allFolders.find(f => f.id === parentId);
  const path = parent ? `${parent.path}/${name}` : name;

  // Show it right away; the write happens in the background.
  const ref = doc(collection(db, "galleryFolders"));
  const order = nextFolderOrder(parentId || null);
  const folder = { id: ref.id, name, parentId: parentId || null, path };
  if (order !== null) folder.order = order;
  const previousSelection = selectedFolderId;
  allFolders.push(folder);
  selectedFolderId = folder.id;
  refreshPhotosUi();
  folderTreeEl.querySelector(`[data-folder-id="${CSS.escape(folder.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  try {
    const batch = writeBatch(db);
    batch.set(ref, { name, parentId: parentId || null, path, ...(order !== null ? { order } : {}), createdAt: serverTimestamp() });
    addAdminLog(batch, 'photoAdminLogs', 'folder.create', path, {
      folderId: ref.id,
      folderName: name,
      parentPath: parent ? parent.path : undefined
    });
    await batch.commit();
    return folder;
  } catch (err) {
    allFolders = allFolders.filter(f => f.id !== folder.id);
    selectedFolderId = previousSelection;
    refreshPhotosUi();
    uiError(err.message, "Couldn't create folder");
  }
}

async function renameFolder(folderId) {
  const folder = allFolders.find(f => f.id === folderId);
  if (!folder) return;
  const raw = await uiPrompt('New name for this folder:', { title: 'Rename folder', defaultValue: folder.name, okText: 'Rename' });
  if (raw === null) return;
  const name = await cleanFolderName(raw, folder.parentId, folder.id);
  if (!name || name === folder.name) return;

  const parent = allFolders.find(f => f.id === folder.parentId);
  const oldPath = folder.path;
  const newPath = parent ? `${parent.path}/${name}` : name;
  const affectedIds = new Set([folder.id, ...descendantIds(folder.id)]);
  const repath = p => newPath + String(p).slice(oldPath.length);

  // Subfolders and photos store the full path, so they all need the new one.
  const writes = [];
  allFolders.forEach(f => {
    if (!affectedIds.has(f.id)) return;
    const fields = f.id === folder.id ? { name, path: newPath } : { path: repath(f.path) };
    Object.assign(f, fields);
    writes.push({ ref: doc(db, "galleryFolders", f.id), fields });
  });
  allImages.forEach(img => {
    if (!affectedIds.has(img.folderId)) return;
    const folderPath = allFolders.find(f => f.id === img.folderId).path;
    img.folderPath = folderPath;
    writes.push({ ref: doc(db, "galleryImages", img.id), fields: { folderPath, updatedAt: serverTimestamp() } });
  });
  refreshPhotosUi();

  try {
    const CHUNK = 399; // 400-write batch limit, minus one slot for the log entry
    for (let i = 0; i < writes.length; i += CHUNK) {
      const batch = writeBatch(db);
      writes.slice(i, i + CHUNK).forEach(w => batch.update(w.ref, w.fields));
      // The log goes in the final commit, so it only exists if every rewrite succeeded.
      if (i + CHUNK >= writes.length) {
        addAdminLog(batch, 'photoAdminLogs', 'folder.rename', newPath, {
          folderId: folder.id,
          oldPath,
          newPath,
          subfolders: affectedIds.size - 1,
          photos: allImages.filter(img => affectedIds.has(img.folderId)).length
        });
      }
      await batch.commit();
    }
  } catch (err) {
    uiError(err.message, "Couldn't rename folder");
    loadPhotosTabData();
  }
}

const PHOTO_DELETE_CHUNK = 100;
let folderDeleteStatus = '';

const deleteFolder = folderId => deleteFolders([folderId]);

function setFolderDeleteStatus(text) {
  folderDeleteStatus = text;
  renderFolderSelectionBar();
}

async function fetchFolderPhotos(folderIds) {
  const photos = [];
  for (let i = 0; i < folderIds.length; i += 30) {
    const snap = await getDocs(query(collection(db, "galleryImages"), where('folderId', 'in', folderIds.slice(i, i + 30))));
    snap.forEach(d => photos.push({ id: d.id, ...d.data() }));
  }
  return photos;
}

async function deletePhotoChunk(imageIds) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiPost('/api/delete-photo', { imageIds });
    } catch (err) {
      const status = Number(err.status) || 0;
      const transient = status === 0 || status === 429 || status >= 500;
      if (!transient || attempt >= 5) throw err;
      await new Promise(r => setTimeout(r, (err.retryAfter || 2 ** (attempt + 1)) * 1000));
    }
  }
}

function forgetPhotos(ids) {
  allImages = allImages.filter(img => !ids.has(img.id));
  ids.forEach(id => {
    const url = adminPhotoObjectUrls.get(id);
    if (url) { URL.revokeObjectURL(url); adminPhotoObjectUrls.delete(id); }
  });
}

async function deleteFolders(folderIds) {
  if (uploadsRunning) { toast('Please wait for the current task to finish', true); return; }
  const chosen = allFolders.filter(f => folderIds.includes(f.id));
  if (!chosen.length) return;
  const targetIds = new Set(chosen.flatMap(f => [f.id, ...descendantIds(f.id)]));

  setUploadsBusy(true);
  const warnUnload = e => { e.preventDefault(); e.returnValue = ''; };
  try {
    const photos = await fetchFolderPhotos([...targetIds]);
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const names = chosen.slice(0, 5).map(f => `"${f.name}"`).join(', ') + (chosen.length > 5 ? ` and ${chosen.length - 5} more` : '');
    const extra = targetIds.size - chosen.length;
    const message = `${names}${extra ? `, including ${plural(extra, 'more subfolder')},` : ''} and ${plural(photos.length, 'photo')} inside will be permanently deleted. This cannot be undone.`;
    if (!await uiConfirm(message, { title: chosen.length === 1 ? 'Delete folder and photos?' : 'Delete folders and photos?', okText: 'Delete' })) return;

    window.addEventListener('beforeunload', warnUnload);
    markedFolderIds.clear();
    markAnchorId = null;
    const keptPhotoFolders = new Set();
    let removedPhotos = 0;
    for (let i = 0; i < photos.length; i += PHOTO_DELETE_CHUNK) {
      setFolderDeleteStatus(`Deleting photos ${i} / ${photos.length}…`);
      const part = photos.slice(i, i + PHOTO_DELETE_CHUNK);
      const failed = new Set((await deletePhotoChunk(part.map(p => p.id))).failed || []);
      part.forEach(p => { if (failed.has(p.id)) keptPhotoFolders.add(p.folderId); });
      const gone = new Set(part.filter(p => !failed.has(p.id)).map(p => p.id));
      removedPhotos += gone.size;
      forgetPhotos(gone);
      refreshPhotosUi();
    }

    setFolderDeleteStatus('Deleting folders…');
    const keptIds = new Set();
    keptPhotoFolders.forEach(id => {
      for (let f = allFolders.find(x => x.id === id); f; f = allFolders.find(x => x.id === f.parentId)) keptIds.add(f.id);
    });
    const targets = allFolders.filter(f => targetIds.has(f.id) && !keptIds.has(f.id))
      .sort((a, b) => String(b.path).split('/').length - String(a.path).split('/').length);
    const CHUNK = 150;
    for (let i = 0; i < targets.length; i += CHUNK) {
      const part = targets.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      part.forEach(f => {
        batch.delete(doc(db, "galleryFolders", f.id));
        addAdminLog(batch, 'photoAdminLogs', 'folder.delete', f.path, { folderId: f.id, folderName: f.name });
      });
      await batch.commit();
      const gone = new Set(part.map(f => f.id));
      let next = selectedFolderId;
      while (gone.has(next)) next = allFolders.find(f => f.id === next)?.parentId || null;
      selectedFolderId = next;
      allFolders = allFolders.filter(f => !gone.has(f.id));
    }

    if (keptIds.size) uiError('Some photos could not be deleted, so their folders were kept. Try deleting those folders again.', "Couldn't delete everything");
    else toast(`${plural(targets.length, 'folder')} and ${plural(removedPhotos, 'photo')} deleted`);
  } catch (err) {
    console.error('Folder deletion failed:', err);
    uiError(`${err.message} Anything not yet deleted is still there, so you can try again.`, "Couldn't delete everything");
  } finally {
    window.removeEventListener('beforeunload', warnUnload);
    setUploadsBusy(false);
    folderDeleteStatus = '';
    refreshPhotosUi();
  }
}

newRootFolderBtn.addEventListener('click', () => createFolder(null));
newSubfolderBtn.addEventListener('click', () => { if (allFolders.some(f => f.id === selectedFolderId)) createFolder(selectedFolderId); });

let adminPhotoObserver = null;
const photoLabel = img => String(img.title || img.name || '');
const byPhotoLabel = (a, b) => photoLabel(a).localeCompare(photoLabel(b), undefined, { numeric: true, sensitivity: 'base' });

// Current name order, with the folder's starred (thumbnail) photo always first.
function sortedFolderImages(imgs, thumbId) {
  const rest = imgs.filter(img => img.id !== thumbId).sort(byPhotoLabel);
  const star = thumbId ? imgs.find(img => img.id === thumbId) : null;
  return star ? [star, ...rest] : rest;
}

function adminVisibleImages() {
  ensureValidSelection();
  if (selectedFolderId === null) return [];
  if (selectedFolderId === UNSORTED) return allImages.filter(img => !img.folderId).sort(byPhotoLabel);
  const thumbId = allFolders.find(f => f.id === selectedFolderId)?.thumbImageId || null;
  return sortedFolderImages(allImages.filter(img => !img.thumbnailOnly && img.folderId === selectedFolderId), thumbId);
}

const STAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5z"/></svg>';

function starButton(img, folderThumbId) {
  if (!img.publicId || !allFolders.some(f => f.id === img.folderId)) return '';
  const active = folderThumbId === img.id;
  const label = active ? 'Remove as folder thumbnail' : 'Use as folder thumbnail';
  return `<button type="button" class="photo-admin-star${active ? ' active' : ''}" data-star-id="${escapeHtml(img.id)}" aria-pressed="${active}" aria-label="${label}" title="${label}">${STAR_ICON}</button>`;
}

let folderThumbBusy = false;
async function toggleFolderThumbnail(imageId, folderId) {
  if (folderThumbBusy) return;
  const img = allImages.find(x => x.id === imageId);
  const folder = allFolders.find(f => f.id === (folderId || (img && img.folderId)));
  if (!img || !folder) return;
  const previous = folder.thumbImageId || null;
  const next = previous === imageId ? null : imageId;
  folderThumbBusy = true;
  folder.thumbImageId = next;
  refreshPhotosUi();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "galleryFolders", folder.id), { thumbImageId: next });
    addAdminLog(batch, 'photoAdminLogs', 'folder.thumbnail', folder.path, {
      folderId: folder.id,
      folderPath: folder.path,
      photoTitle: img.title || img.name,
      imageId,
      removed: !next
    });
    await batch.commit();
    await discardCoverImage(previous);
    toast(next ? 'Folder thumbnail set' : 'Folder thumbnail removed');
  } catch (err) {
    folder.thumbImageId = previous;
    refreshPhotosUi();
    uiError(err.message, "Couldn't update folder thumbnail");
  } finally {
    folderThumbBusy = false;
  }
}

function renderPhotosGridAdmin() {
  if (adminPhotoObserver) { adminPhotoObserver.disconnect(); adminPhotoObserver = null; }
  const imgs = adminVisibleImages();
  const visibleIds = new Set(imgs.map(img => img.id));
  selectedPhotoIds.forEach(id => { if (!visibleIds.has(id)) selectedPhotoIds.delete(id); });
  renderPhotoSelectionBar();

  if (imgs.length === 0) {
    photosGridAdminEl.innerHTML = selectedFolderId === null
      ? (allFolders.length ? '' : '<div class="empty-state">No folders yet.<br>Create one, upload a folder, or import one from Google Drive.</div>')
      : childrenOf(selectedFolderId).length && selectedFolderId !== UNSORTED
        ? ''
        : '<div class="empty-state">No photos here yet.<br>Upload photos or a folder, or import from Google Drive.</div>';
    return;
  }

  const folderThumbId = allFolders.find(f => f.id === selectedFolderId)?.thumbImageId || null;
  const movable = can('photos.edit');
  photosGridAdminEl.innerHTML = imgs.map(img => {
    const picked = selectedPhotoIds.has(img.id);
    const cachedUrl = adminPhotoObjectUrls.get(img.id);
    return `
    <div class="photo-admin-card${folderThumbId === img.id ? ' is-thumb' : ''}${picked ? ' selected' : ''}" draggable="${movable}" data-img-id="${escapeHtml(img.id)}" tabindex="0" role="button" aria-label="View ${escapeHtml(img.title || img.name || 'photo')}">
      ${img.publicId
        ? `<img data-admin-photo-image="${escapeHtml(img.id)}" alt="${escapeHtml(img.title || img.name || '')}" loading="lazy" draggable="false"${cachedUrl ? ` src="${cachedUrl}" data-loaded="true"` : ''}>
           <div class="photo-admin-fail">Preview unavailable<br><span>Click to open</span></div>`
        : `<div style="padding:10px; font-size:0.75rem; color:#ffb3b3; overflow-wrap:anywhere;" title="Old record without a private file. Remove it and re-upload.">${escapeHtml(img.name || 'Old photo')} (no file)</div>`}
      ${movable ? `<button type="button" class="photo-admin-check" data-select-id="${escapeHtml(img.id)}" aria-pressed="${picked}" aria-label="Select photo" title="Select photo"></button>` : ''}
      ${starButton(img, folderThumbId)}
      <div class="photo-admin-cap">${escapeHtml(img.title || img.name || '')}</div>
    </div>`;
  }).join('');

  observeAdminPhotoImages();
}

/* ---------- full-size viewer (click a photo; arrows or buttons move between photos) ---------- */
const viewerEl = document.getElementById('photo-viewer');
const viewerImgEl = document.getElementById('photo-viewer-img');
const viewerTitleEl = document.getElementById('photo-viewer-title');
const viewerMetaEl = document.getElementById('photo-viewer-meta');
const viewerPrevBtn = document.getElementById('photo-viewer-prev');
const viewerNextBtn = document.getElementById('photo-viewer-next');
const viewerCloseBtn = document.getElementById('photo-viewer-close');
let viewerImageId = null;
let viewerSequence = 0;
let viewerFullUrl = null;

function releaseViewerUrl() {
  if (viewerFullUrl) URL.revokeObjectURL(viewerFullUrl);
  viewerFullUrl = null;
}

async function openPhotoViewer(imageId) {
  const list = adminVisibleImages();
  const index = list.findIndex(img => img.id === imageId);
  if (index < 0) return;
  const img = list[index];
  const user = auth.currentUser;
  if (!user) return;
  const generation = getPhotoCacheGeneration();
  const sequence = ++viewerSequence;
  viewerImageId = imageId;
  releaseViewerUrl();
  viewerImgEl.removeAttribute('src');
  viewerImgEl.alt = img.title || img.name || '';
  viewerTitleEl.textContent = img.title || img.name || '';
  const size = formatPhotoBytes(img.bytes);
  viewerMetaEl.textContent = [`${index + 1} / ${list.length}`, img.folderPath || '', size !== '—' ? size : ''].filter(Boolean).join(' · ');
  viewerPrevBtn.disabled = index === 0;
  viewerNextBtn.disabled = index === list.length - 1;
  viewerEl.classList.remove('hidden');
  viewerEl.classList.remove('failed');
  viewerEl.classList.add('loading');

  const thumbUrl = adminPhotoObjectUrls.get(imageId);
  if (thumbUrl) viewerImgEl.src = thumbUrl;
  if (!img.publicId) { viewerEl.classList.remove('loading'); viewerEl.classList.add('failed'); return; }

  try {
    const blob = await fetchPhotoBlob(imageId, 'view', () => user.getIdToken(), {
      priority: true,
      userKey: user.uid,
      isCancelled: () => sequence !== viewerSequence || !isPhotoCacheSessionCurrent(user, generation)
    });
    if (sequence !== viewerSequence || !isPhotoCacheSessionCurrent(user, generation)) return;
    viewerFullUrl = URL.createObjectURL(blob);
    viewerImgEl.src = viewerFullUrl;
    viewerEl.classList.remove('loading');
  } catch {
    if (sequence !== viewerSequence || !isPhotoCacheSessionCurrent(user, generation)) return;
    viewerEl.classList.remove('loading');
    if (!viewerImgEl.getAttribute('src')) viewerEl.classList.add('failed');
  }
}

function stepPhotoViewer(offset) {
  if (!viewerImageId) return;
  const list = adminVisibleImages();
  const index = list.findIndex(img => img.id === viewerImageId);
  const next = list[index + offset];
  if (index >= 0 && next) openPhotoViewer(next.id);
}

function closePhotoViewer() {
  viewerSequence++;
  viewerImageId = null;
  viewerEl.classList.add('hidden');
  viewerImgEl.removeAttribute('src');
  releaseViewerUrl();
}

viewerPrevBtn.addEventListener('click', () => stepPhotoViewer(-1));
viewerNextBtn.addEventListener('click', () => stepPhotoViewer(1));
viewerCloseBtn.addEventListener('click', closePhotoViewer);
viewerEl.addEventListener('click', (e) => { if (e.target === viewerEl) closePhotoViewer(); });
let viewerTouchStartX = null;
viewerEl.addEventListener('touchstart', e => { viewerTouchStartX = e.touches[0]?.clientX ?? null; }, { passive: true });
viewerEl.addEventListener('touchend', e => {
  if (viewerTouchStartX === null) return;
  const delta = (e.changedTouches[0]?.clientX ?? viewerTouchStartX) - viewerTouchStartX;
  viewerTouchStartX = null;
  if (Math.abs(delta) > 60) stepPhotoViewer(delta < 0 ? 1 : -1);
}, { passive: true });
document.addEventListener('keydown', (e) => {
  if (viewerEl.classList.contains('hidden')) return;
  if (e.key === 'Escape') closePhotoViewer();
  else if (e.key === 'ArrowLeft') { e.preventDefault(); stepPhotoViewer(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stepPhotoViewer(1); }
});

photosGridAdminEl.addEventListener('click', (e) => {
  const star = e.target.closest('[data-star-id]');
  if (star) { if (adminAccess.hasPerm('photos.edit')) toggleFolderThumbnail(star.dataset.starId); return; }
  const card = e.target.closest('.photo-admin-card');
  if (!card) return;
  const picking = e.target.closest('[data-select-id]') || e.shiftKey || e.metaKey || e.ctrlKey;
  if (picking && can('photos.edit')) selectPhoto(card.dataset.imgId, e.shiftKey);
  else openPhotoViewer(card.dataset.imgId);
});
photosGridAdminEl.addEventListener('keydown', (e) => {
  const card = e.target.closest('.photo-admin-card');
  if (!card || e.target !== card) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPhotoViewer(card.dataset.imgId); }
});

photosGridAdminEl.addEventListener('contextmenu', (e) => {
  const card = e.target.closest('.photo-admin-card');
  if (!card) return;
  const id = card.dataset.imgId;
  const photo = allImages.find(x => x.id === id);
  const owner = photo && allFolders.find(f => f.id === photo.folderId);
  const items = [];
  if (adminAccess.hasPerm('photos.edit')) {
    const moving = selectedPhotoIds.has(id) ? [...selectedPhotoIds] : [id];
    items.push({ label: moving.length > 1 ? `Move ${moving.length} photos to…` : 'Move to…', run: () => chooseMoveTarget(moving) });
    items.push({ label: 'Rename', run: () => renamePhoto(id) });
  }
  if (owner && photo.publicId && adminAccess.hasPerm('photos.edit')) {
    items.push({
      label: owner.thumbImageId === id ? 'Remove as folder thumbnail' : 'Use as folder thumbnail',
      run: () => toggleFolderThumbnail(id, owner.id)
    });
    const parent = allFolders.find(f => f.id === owner.parentId);
    if (parent) {
      items.push({
        label: parent.thumbImageId === id ? `Remove as "${parent.name}" thumbnail` : `Set as "${parent.name}" thumbnail`,
        run: () => toggleFolderThumbnail(id, parent.id)
      });
    }
  }
  if (adminAccess.hasPerm('photos.delete')) items.push({ label: 'Delete', danger: true, run: () => deletePhoto(id) });
  if (!items.length) return;
  openContextMenu(e, card, items);
});

/* ---------- select photos and move them to another folder ---------- */
const PHOTO_DRAG_TYPE = 'application/x-aurora-photos';
const selectedPhotoIds = new Set();
let photoSelectAnchor = null;
let draggedPhotoIds = [];

function renderPhotoSelectionBar() {
  const count = selectedPhotoIds.size;
  photoSelectBarEl.classList.toggle('hidden', !count);
  document.getElementById('photo-select-count').textContent = `${count} photo${count === 1 ? '' : 's'} selected`;
  photosGridAdminEl.classList.toggle('selecting', !!count);
}

function syncPhotoSelection() {
  photosGridAdminEl.querySelectorAll('.photo-admin-card').forEach(card => {
    const picked = selectedPhotoIds.has(card.dataset.imgId);
    card.classList.toggle('selected', picked);
    card.querySelector('.photo-admin-check')?.setAttribute('aria-pressed', String(picked));
  });
  renderPhotoSelectionBar();
}

function selectPhoto(id, range) {
  const order = adminVisibleImages().map(img => img.id);
  if (range && order.includes(photoSelectAnchor)) {
    const [from, to] = [order.indexOf(photoSelectAnchor), order.indexOf(id)].sort((a, b) => a - b);
    order.slice(from, to + 1).forEach(x => selectedPhotoIds.add(x));
  } else {
    if (selectedPhotoIds.has(id)) selectedPhotoIds.delete(id);
    else selectedPhotoIds.add(id);
    photoSelectAnchor = id;
  }
  syncPhotoSelection();
}

function clearPhotoSelection() {
  selectedPhotoIds.clear();
  photoSelectAnchor = null;
  syncPhotoSelection();
}

document.getElementById('photo-select-all').addEventListener('click', () => {
  adminVisibleImages().forEach(img => selectedPhotoIds.add(img.id));
  syncPhotoSelection();
});
document.getElementById('photo-select-clear').addEventListener('click', clearPhotoSelection);
document.getElementById('photo-select-move').addEventListener('click', () => chooseMoveTarget([...selectedPhotoIds]));
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !selectedPhotoIds.size) return;
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;
  clearPhotoSelection();
});

function chooseMoveTarget(imageIds) {
  if (!can('photos.edit') || !imageIds.length) return;
  if (!allFolders.length) { toast('Create a folder first.', true); return; }
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Move photos to a folder');
  const rows = [];
  const walk = (parentId, depth) => childrenOf(parentId).forEach(folder => {
    const here = folder.id === selectedFolderId;
    rows.push(`<button type="button" class="move-option" style="--depth:${depth}" data-move-to="${escapeHtml(folder.id)}" data-path="${escapeHtml(folder.path.toLowerCase())}"${here ? ' disabled' : ''}>
      <span class="folder-thumb">${folderThumbHtml(folder) || FOLDER_ICON}</span>
      <span class="folder-name">${escapeHtml(folder.name)}</span>${here ? '<span class="move-here">Current folder</span>' : ''}
    </button>`);
    walk(folder.id, depth + 1);
  });
  walk(null, 0);
  overlay.innerHTML = `
    <div class="dlg move-dlg">
      <div class="dlg-title">Move ${imageIds.length} photo${imageIds.length === 1 ? '' : 's'} to…</div>
      <input type="search" class="input-text" placeholder="Find a folder" aria-label="Find a folder" autocomplete="off">
      <div class="move-list">${rows.join('')}</div>
      <div class="dlg-actions"><button type="button" class="btn btn-ghost" data-move-cancel>Cancel</button></div>
    </div>`;
  const close = () => { document.removeEventListener('keydown', onKey, true); overlay.remove(); };
  const onKey = e => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  overlay.addEventListener('click', e => {
    if (e.target === overlay || e.target.closest('[data-move-cancel]')) { close(); return; }
    const option = e.target.closest('[data-move-to]');
    if (!option || option.disabled) return;
    close();
    void movePhotos(imageIds, option.dataset.moveTo);
  });
  const search = overlay.querySelector('input');
  search.addEventListener('input', () => {
    const term = search.value.trim().toLowerCase();
    overlay.querySelectorAll('[data-move-to]').forEach(option => option.classList.toggle('hidden', !option.dataset.path.includes(term)));
  });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  loadFolderThumbs(overlay);
  search.focus();
}

async function movePhotos(imageIds, folderId) {
  if (!can('photos.edit')) return;
  if (uploadsRunning) { toast('Please wait for the current task to finish', true); return; }
  const target = allFolders.find(f => f.id === folderId);
  const photos = allImages.filter(img => imageIds.includes(img.id) && !img.thumbnailOnly && img.folderId !== folderId);
  if (!target || !photos.length) return;

  const movedIds = new Set(photos.map(img => img.id));
  const sourcePath = commonFolderPath(photos.map(img => img.folderPath));
  const staleCovers = allFolders.filter(f => movedIds.has(f.thumbImageId) && f.id !== target.id && !descendantIds(f.id).includes(target.id));
  const previousCovers = new Map(staleCovers.map(f => [f.id, f.thumbImageId]));
  const previous = new Map(photos.map(img => [img.id, { folderId: img.folderId, folderPath: img.folderPath }]));

  staleCovers.forEach(f => { f.thumbImageId = null; });
  photos.forEach(img => { img.folderId = target.id; img.folderPath = target.path; });
  selectedPhotoIds.clear();
  setUploadsBusy(true);
  refreshPhotosUi();

  let moved = 0;
  let coversSaved = false;
  const logMove = async () => {
    if (!moved) return;
    try {
      const batch = writeBatch(db);
      addAdminLog(batch, 'photoAdminLogs', 'photo.move', target.path, {
        count: moved,
        folderPath: target.path,
        fromPath: sourcePath
      });
      await batch.commit();
    } catch (err) {
      console.error('Could not save the move activity entry:', err);
      toast('Photos were moved, but the activity log entry could not be saved.', true);
    }
  };
  try {
    const CHUNK = 300;
    for (let i = 0; i < photos.length; i += CHUNK) {
      const chunk = photos.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      chunk.forEach(img => batch.update(doc(db, "galleryImages", img.id), { folderId: target.id, folderPath: target.path, updatedAt: serverTimestamp() }));
      if (!coversSaved) staleCovers.forEach(f => batch.update(doc(db, "galleryFolders", f.id), { thumbImageId: null }));
      await batch.commit();
      coversSaved = true;
      moved += chunk.length;
    }
    await logMove();
    toast(`${moved} photo${moved === 1 ? '' : 's'} moved to ${target.name}`);
  } catch (err) {
    photos.slice(moved).forEach(img => Object.assign(img, previous.get(img.id)));
    if (!coversSaved) staleCovers.forEach(f => { f.thumbImageId = previousCovers.get(f.id); });
    await logMove();
    uiError(err.message, "Couldn't move all photos");
  } finally {
    setUploadsBusy(false);
    refreshPhotosUi();
  }
}

photosGridAdminEl.addEventListener('dragstart', e => {
  const card = e.target.closest('.photo-admin-card');
  if (!card || !can('photos.edit')) return;
  const id = card.dataset.imgId;
  draggedPhotoIds = selectedPhotoIds.has(id) ? [...selectedPhotoIds] : [id];
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData(PHOTO_DRAG_TYPE, draggedPhotoIds.join(','));
});

function photoDropTarget(e) {
  if (!e.dataTransfer.types.includes(PHOTO_DRAG_TYPE)) return null;
  const node = e.target.closest('[data-folder-id], [data-open-folder]');
  const id = node?.dataset.folderId || node?.dataset.openFolder;
  return id && id !== selectedFolderId && allFolders.some(f => f.id === id) ? { node, id } : null;
}

function clearDropHighlight() {
  document.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target'));
}

[folderTreeEl, subfolderGridEl, folderCrumbsEl].forEach(container => {
  container.addEventListener('dragover', e => {
    const target = photoDropTarget(e);
    if (!target) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!target.node.classList.contains('drop-target')) {
      clearDropHighlight();
      target.node.classList.add('drop-target');
    }
  });
  container.addEventListener('dragleave', e => {
    if (!container.contains(e.relatedTarget)) clearDropHighlight();
  });
  container.addEventListener('drop', e => {
    const target = photoDropTarget(e);
    clearDropHighlight();
    if (!target) return;
    e.preventDefault();
    internalDrag = false;
    void movePhotos(draggedPhotoIds, target.id);
  });
});
photosGridAdminEl.addEventListener('dragend', clearDropHighlight);

massRenameBtn.addEventListener('click', () => massRenameFolder());

async function massRenameFolder() {
  const folder = allFolders.find(f => f.id === selectedFolderId);
  if (!folder) return;
  if (uploadsRunning) { toast('Wait for uploads to finish first.', true); return; }

  // Groups: the folder itself (PREFIX_0001) plus every subfolder at any depth (PREFIX_Sub_0001, PREFIX_Sub_Deeper_0001).
  const cleanPart = v => String(v || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().replace(/\s+/g, ' ');
  const groups = [{ folder, label: '' }];
  const walk = (parent, trail) => childrenOf(parent.id).forEach(child => {
    const next = [...trail, cleanPart(child.name)];
    groups.push({ folder: child, label: next.join('_') });
    walk(child, next);
  });
  walk(folder, []);
  groups.forEach(g => { g.images = sortedFolderImages(allImages.filter(img => !img.thumbnailOnly && img.folderId === g.folder.id), g.folder.thumbImageId || null); });
  const total = groups.reduce((n, g) => n + g.images.length, 0);
  if (!total) { toast('No photos in this folder.', true); return; }
  const hasSub = groups.length > 1;

  const raw = await uiPrompt(
    hasSub
      ? `Rename all ${total} photo(s) in "${folder.name}" and its subfolders. Photos here become PREFIX_0001…; photos in a subfolder become PREFIX_SUBFOLDER_0001…, in current name order. Each folder's starred thumbnail becomes 0001.`
      : `Rename all ${total} photo(s) in "${folder.name}" to PREFIX_0001, PREFIX_0002… in current name order. The starred thumbnail (if set) becomes 0001.`,
    { title: 'Mass rename', placeholder: 'Prefix, e.g. ABC', okText: 'Preview' }
  );
  if (raw === null) return;
  const prefix = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().replace(/[_\s]+$/, '').slice(0, 100);
  if (!prefix) { await uiAlert('Enter a prefix made of letters or numbers, e.g. ABC.', { title: 'Invalid prefix' }); return; }

  const plan = [];
  groups.forEach(g => {
    const width = Math.max(4, String(g.images.length).length);
    g.images.forEach((img, i) => {
      const ext = (String(img.name || '').match(/\.[A-Za-z0-9]{1,5}$/) || ['.jpg'])[0].toLowerCase();
      const baseName = `${prefix}_${g.label ? g.label + '_' : ''}${String(i + 1).padStart(width, '0')}`;
      plan.push({ img, baseName, fileName: baseName + ext, folderPath: g.folder.path });
    });
  });
  const sample = plan.length > 2 ? `${plan[0].fileName} … ${plan[plan.length - 1].fileName}` : plan.map(p => p.fileName).join(', ');
  const ok = await openDialog({
    title: 'Confirm mass rename', kind: 'prompt', showCancel: true, okText: 'Rename',
    message: `${plan.length} photo(s)${hasSub ? ` across ${groups.length} folders` : ''} will be renamed: ${sample}. This can't be undone automatically.`
  });
  if (!ok) return;

  massRenameBtn.disabled = true;
  const previous = new Map(plan.map(p => [p.img.id, { name: p.img.name, title: p.img.title }]));
  plan.forEach(p => { p.img.name = p.fileName; p.img.title = p.fileName; });
  renderPhotosGridAdmin();
  try {
    let renamed = 0;
    let failure = null;
    try {
      for (let i = 0; i < plan.length; i += 400) {
        const chunk = plan.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach(p => batch.update(doc(db, "galleryImages", p.img.id), { name: p.fileName, title: p.fileName, updatedAt: serverTimestamp() }));
        await batch.commit();
        renamed += chunk.length;
      }
    } catch (err) {
      failure = err;
    }
    if (renamed) {
      try {
        const logBatch = writeBatch(db);
        addAdminLog(logBatch, 'photoAdminLogs', 'photo.massrename', folder.path, {
          count: renamed,
          planned: plan.length,
          prefix,
          folderPath: folder.path,
          folderCount: groups.filter(g => g.images.length).length
        });
        await logBatch.commit();
      } catch (logErr) {
        console.error('Could not save the mass rename activity entry:', logErr);
        toast('Photos were renamed, but the activity log entry could not be saved.', true);
      }
    }
    if (failure) throw failure;
    toast(`Renamed ${plan.length} photo(s)`);
  } catch (err) {
    // Roll the screen back for anything the server did not accept.
    plan.forEach(p => { const old = previous.get(p.img.id); p.img.name = old.name; p.img.title = old.title; });
    try { await loadPhotosTabData(); } catch { renderPhotosGridAdmin(); }
    uiError(err.message, "Couldn't finish renaming");
  } finally {
    massRenameBtn.disabled = uploadsRunning;
  }
}

async function renamePhoto(imageId) {
  const img = allImages.find(x => x.id === imageId);
  if (!img) return;
  const current = img.title || String(img.name || '').replace(/\.[^/.]+$/, '');
  const raw = await uiPrompt('New name for this photo:', { title: 'Rename photo', defaultValue: current, okText: 'Rename' });
  if (raw === null) return;
  const title = raw.trim().slice(0, 200);
  if (!title || title === img.title) return;

  const previousTitle = img.title;
  img.title = title;
  renderPhotosGridAdmin();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "galleryImages", imageId), { title, updatedAt: serverTimestamp() });
    addAdminLog(batch, 'photoAdminLogs', 'photo.rename', title, {
      imageId,
      oldTitle: previousTitle || current,
      newTitle: title,
      fileName: img.name,
      folderPath: img.folderPath
    });
    await batch.commit();
  } catch (err) {
    img.title = previousTitle;
    renderPhotosGridAdmin();
    uiError(err.message, "Couldn't rename photo");
  }
}

async function deletePhoto(imageId) {
  const img = allImages.find(x => x.id === imageId);
  if (!img || !await uiConfirm('This photo will be permanently deleted.', { title: 'Delete photo?', okText: 'Delete' })) return;
  try {
    await apiPost('/api/delete-photo', { imageId });
  } catch (err) {
    uiError(err.message, "Couldn't delete photo");
    return;
  }
  allFolders.filter(f => f.thumbImageId === imageId).forEach(f => {
    f.thumbImageId = null;
    updateDoc(doc(db, "galleryFolders", f.id), { thumbImageId: null }).catch(() => { });
  });
  allImages = allImages.filter(x => x.id !== imageId);
  const url = adminPhotoObjectUrls.get(imageId);
  if (url) { URL.revokeObjectURL(url); adminPhotoObjectUrls.delete(imageId); }
  refreshPhotosUi();
  toast('Photo deleted');
}

/* ---------- uploaded folder thumbnails (thumbnail-only images, hidden from the photo gallery) ---------- */
// Deletes an uploaded thumbnail (never a regular gallery photo) and forgets it locally.
async function discardCoverImage(imageId) {
  const cover = imageId && allImages.find(x => x.id === imageId && x.thumbnailOnly);
  if (!cover) return;
  try {
    await apiPost('/api/delete-photo', { imageId });
  } catch (err) {
    console.error('Could not delete the old folder thumbnail:', err);
    return;
  }
  allImages = allImages.filter(x => x.id !== imageId);
  const url = adminPhotoObjectUrls.get(imageId);
  if (url) { URL.revokeObjectURL(url); adminPhotoObjectUrls.delete(imageId); }
}

async function handleThumbnailUpload(file) {
  if (!file || !file.type.startsWith('image/')) { toast('Choose an image file for the thumbnail.', true); return; }
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  const folder = allFolders.find(f => f.id === selectedFolderId);
  if (!folder) { toast('Open a folder first, then upload its thumbnail.', true); return; }
  const previous = folder.thumbImageId || null;
  setUploadsBusy(true);
  toast('Uploading folder thumbnail…');
  try {
    const result = await uploadToCloudinary(file, null);
    const record = await recordUploadedPhoto(file, folder, result, { thumbnailOnly: true });
    const created = allImages[allImages.length - 1];
    if (!created || created.publicId !== record.publicId) throw new Error('Thumbnail was saved but could not be linked.');
    const batch = writeBatch(db);
    batch.update(doc(db, "galleryFolders", folder.id), { thumbImageId: created.id });
    addAdminLog(batch, 'photoAdminLogs', 'folder.thumbnail', folder.path, {
      folderId: folder.id,
      folderPath: folder.path,
      photoTitle: file.name,
      uploaded: true
    });
    await batch.commit();
    folder.thumbImageId = created.id;
    await discardCoverImage(previous);
    toast('Folder thumbnail set');
  } catch (err) {
    console.error(err);
    uiError(err.message, "Couldn't upload folder thumbnail");
  } finally {
    setUploadsBusy(false);
    refreshPhotosUi();
  }
}

async function removeUploadedThumbnail() {
  const folder = allFolders.find(f => f.id === selectedFolderId);
  const previous = folder?.thumbImageId || null;
  if (!folder || !allImages.some(x => x.id === previous && x.thumbnailOnly)) return;
  if (!await uiConfirm('The uploaded thumbnail will be permanently deleted. The folder goes back to the default icon.', { title: 'Remove thumbnail?', okText: 'Remove' })) return;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "galleryFolders", folder.id), { thumbImageId: null });
    addAdminLog(batch, 'photoAdminLogs', 'folder.thumbnail', folder.path, {
      folderId: folder.id,
      folderPath: folder.path,
      removed: true,
      uploaded: true
    });
    await batch.commit();
    folder.thumbImageId = null;
    await discardCoverImage(previous);
    toast('Folder thumbnail removed');
  } catch (err) {
    uiError(err.message, "Couldn't remove folder thumbnail");
  } finally {
    refreshPhotosUi();
  }
}

uploadThumbBtn.addEventListener('click', () => {
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  thumbInputEl.click();
});
thumbInputEl.addEventListener('change', e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) void handleThumbnailUpload(file);
});
removeThumbBtn.addEventListener('click', () => { void removeUploadedThumbnail(); });

/* ---------- right-click menu ---------- */
let ctxMenuEl = null;
let ctxTarget = null;
function closeContextMenu() {
  if (!ctxMenuEl) return;
  ctxMenuEl.remove();
  ctxTarget?.classList.remove('ctx-open');
  ctxMenuEl = null;
  ctxTarget = null;
}
function openContextMenu(event, target, items) {
  event.preventDefault();
  closeContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  items.forEach(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ctx-item' + (item.danger ? ' danger' : '');
    button.setAttribute('role', 'menuitem');
    button.textContent = item.label;
    button.addEventListener('click', () => { closeContextMenu(); item.run(); });
    menu.appendChild(button);
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const buttons = Array.from(menu.querySelectorAll('.ctx-item'));
    const next = buttons.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
    buttons[(next + buttons.length) % buttons.length].focus();
  });
  document.body.appendChild(menu);
  menu.style.left = Math.max(4, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 4)) + 'px';
  target.classList.add('ctx-open');
  ctxMenuEl = menu;
  ctxTarget = target;
  menu.querySelector('.ctx-item').focus();
}
document.addEventListener('pointerdown', (e) => { if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closeContextMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeContextMenu(); });
window.addEventListener('scroll', closeContextMenu, true);
window.addEventListener('resize', closeContextMenu);
window.addEventListener('blur', closeContextMenu);

async function signUploadWithRetry() {
  const maxAttempts = 8;
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiPost('/api/sign-upload');
    } catch (err) {
      const status = Number(err.status) || 0;
      const transient = status === 0 || status === 408 || status === 429 || status >= 500;
      if (!transient || attempt >= maxAttempts - 1) throw err;
      const base = err.retryAfter || Math.min(20, 2 ** (attempt + 1));
      const waitMs = (base + Math.random() * 1.5) * 1000;
      await new Promise(r => setTimeout(r, waitMs));
    }
  }
}

async function uploadToCloudinaryOnce(file, progress) {
  const report = typeof progress === 'function' ? progress : (pct) => {
    if (!progress) return;
    progress.querySelector('.upload-progress-pct').textContent = `${pct}%`;
    progress.querySelector('.up-bar-fill').style.width = pct + '%';
  };
  const s = await signUploadWithRetry();
  const form = new FormData();
  form.append('file', file);
  form.append('api_key', s.apiKey);
  ['timestamp', 'signature', 'folder', 'public_id', 'overwrite', 'type', 'allowed_formats'].forEach(k => form.append(k, String(s[k])));

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `https://api.cloudinary.com/v1_1/${encodeURIComponent(s.cloudName)}/image/upload`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        report(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText));
      else {
        let detail = '';
        try { detail = JSON.parse(xhr.responseText)?.error?.message || ''; } catch { }
        const err = new Error(detail ? `Upload rejected: ${detail}` : `Cloudinary upload failed (${xhr.status})`);
        err.status = xhr.status;
        err.permanent = xhr.status >= 400 && xhr.status < 500 && xhr.status !== 408 && xhr.status !== 429;
        reject(err);
      }
    };
    xhr.onerror = () => { const err = new Error('Network error during upload.'); err.status = 0; reject(err); };
    xhr.ontimeout = () => { const err = new Error('Upload timed out.'); err.status = 408; reject(err); };
    xhr.send(form);
  });
}

async function uploadToCloudinary(originalFile, progress) {
  const file = await shrinkToLimit(originalFile);
  const maxAttempts = 3;
  for (let attempt = 0; ; attempt++) {
    try {
      return await uploadToCloudinaryOnce(file, progress);
    } catch (err) {
      const status = Number(err.status) || 0;
      const retryable = !err.permanent && (status === 0 || status === 408 || status === 429 || status >= 500);
      if (!retryable || attempt >= maxAttempts - 1) throw err;
      await new Promise(r => setTimeout(r, (2 ** (attempt + 1) + Math.random()) * 1000));
    }
  }
}

let dlgQueue = Promise.resolve();
function openDialog(opts) {
  const run = () => new Promise((resolve) => {
    const ov = document.getElementById('ui-dialog');
    const box = document.getElementById('ui-dlg-box');
    const okBtn = document.getElementById('ui-dlg-ok');
    const cancelBtn = document.getElementById('ui-dlg-cancel');
    const inputWrap = document.getElementById('ui-dlg-input-wrap');
    const input = document.getElementById('ui-dlg-input');
    const kind = opts.kind || 'info';
    box.className = 'dlg ' + kind;
    document.getElementById('ui-dlg-title').textContent = opts.title || '';
    document.getElementById('ui-dlg-msg').textContent = opts.message || '';
    okBtn.textContent = opts.okText || 'OK';
    okBtn.className = 'btn ' + (kind === 'danger' ? 'btn-danger' : 'btn-publish');
    cancelBtn.textContent = opts.cancelText || 'Cancel';
    cancelBtn.classList.toggle('hidden', !opts.showCancel);
    inputWrap.classList.toggle('hidden', !opts.input);
    if (opts.input) { input.value = opts.defaultValue || ''; input.placeholder = opts.placeholder || ''; input.type = opts.inputType || 'text'; }
    ov.classList.remove('hidden');
    setTimeout(() => (opts.input ? input : okBtn).focus(), 30);

    function done(val) {
      ov.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      ov.removeEventListener('mousedown', onBackdrop);
      document.removeEventListener('keydown', onKey, true);
      resolve(val);
    }
    const onOk = () => done(opts.input ? input.value : true);
    const onCancel = () => done(opts.input ? null : false);
    const onBackdrop = (e) => { if (e.target === ov) onCancel(); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); onOk(); }
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    ov.addEventListener('mousedown', onBackdrop);
    document.addEventListener('keydown', onKey, true);
  });
  dlgQueue = dlgQueue.then(run, run);
  return dlgQueue;
}
const uiAlert = (message, o = {}) => openDialog({ title: 'Notice', kind: 'info', okText: 'Got it', ...o, message });
const uiError = (message, title = 'Something went wrong') => openDialog({ title, kind: 'error', okText: 'Close', message });
const uiConfirm = (message, o = {}) => openDialog({ title: 'Are you sure?', kind: 'danger', showCancel: true, okText: 'Confirm', ...o, message });
const uiPrompt = (message, o = {}) => openDialog({ title: 'Enter a value', kind: 'prompt', showCancel: true, input: true, okText: 'Save', ...o, message });

function toast(msg, isError) {
  const wrap = document.getElementById('toast-wrap');
  const t = document.createElement('div');
  t.className = 'toast' + (isError ? ' error' : '');
  t.textContent = msg;
  wrap.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

function makeProgressRow(file) {
  const row = document.createElement('div');
  row.className = 'upload-progress-row';
  row.innerHTML = `
    <div class="up-thumb"><img alt=""></div>
    <div class="up-meta">
      <span class="upload-progress-name">${escapeHtml(file.name)}</span>
      <div class="up-bar"><div class="up-bar-fill"></div></div>
    </div>
    <span class="upload-progress-pct">Waiting</span>`;
  try {
    const img = row.querySelector('img');
    const url = URL.createObjectURL(file);
    img.src = url;
    img.onload = () => URL.revokeObjectURL(url);
  } catch (e) { }
  uploadProgressListEl.appendChild(row);
  return row;
}

function markRow(row, ok, msg) {
  row.classList.add(ok ? 'done' : 'failed');
  row.querySelector('.upload-progress-pct').textContent = ok ? 'Done' : 'Failed';
  row.querySelector('.up-bar-fill').style.width = '100%';
  if (!ok && msg) {
    const e = document.createElement('span');
    e.className = 'up-error';
    e.textContent = msg;
    row.querySelector('.up-meta').appendChild(e);
  }
}

async function recordUploadedPhoto(file, folder, result, { thumbnailOnly = false } = {}) {
  const record = {
    folderId: folder.id,
    folderPath: folder.path,
    publicId: result.public_id,
    name: file.name,
    title: file.name.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' '),
    bytes: Number(result.bytes) || Number(file.size) || 0,
    ...(thumbnailOnly ? { thumbnailOnly: true } : {})
  };
  const docRef = doc(collection(db, "galleryImages"));
  await setDoc(docRef, { ...record, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  allImages.push({ id: docRef.id, ...record });
  return record;
}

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

// One activity entry for a whole upload (computer, folder, ZIP or Drive) instead of one per photo.
async function logUploadSummary({ source, count, failed = 0, bytes = 0, folders }) {
  if (!count) return;
  const paths = folders.map(f => f.path);
  const folderPath = commonFolderPath(paths);
  const batch = writeBatch(db);
  addAdminLog(batch, 'photoAdminLogs', 'photo.upload', folderPath || 'Multiple folders', {
    source,
    count,
    failed,
    sizeBytes: bytes,
    folderPath,
    folderCount: new Set(folders.map(f => f.id)).size
  });
  try {
    await batch.commit();
  } catch (err) {
    console.error('Could not save the upload activity entry:', err);
    toast('Photos were uploaded, but the activity log entry could not be saved.', true);
  }
}

let uploadsRunning = false;

function setUploadStatus(text) {
  uploadStatusEl.textContent = text;
  uploadStatusEl.classList.toggle('hidden', !text);
}

function setUploadsBusy(on) {
  uploadsRunning = on;
  if (!on) setUploadStatus('');
  [uploadPhotosBtn, uploadFolderBtn, driveBtnEl, chooseUploadFolderBtn, chooseUploadZipBtn, uploadThumbBtn, removeThumbBtn].forEach(b => { b.disabled = on; });
}

// entries: [{ file, folder }]. Callers have already checked uploadsRunning and set it.
async function runUploads(entries, source = 'computer') {
  setUploadStatus(`Uploading ${entries.length} photo${entries.length > 1 ? 's' : ''}…`);
  uploadProgressListEl.innerHTML = '';

  const rows = entries.map(e => makeProgressRow(e.file));
  let okCount = 0, next = 0, okBytes = 0;
  const okFolders = [];

  async function worker() {
    while (next < entries.length) {
      const i = next++;
      const { file, folder } = entries[i], row = rows[i];
      try {
        const result = await uploadToCloudinary(file, row);
        const saved = await recordUploadedPhoto(file, folder, result);
        refreshPhotosUiSoon();
        okCount++;
        okBytes += saved.bytes;
        okFolders.push(folder);
        markRow(row, true);
      } catch (err) {
        console.error(err);
        markRow(row, false, err.message);
      }
    }
  }
  await Promise.all([worker(), worker()]);

  const failed = entries.length - okCount;
  await logUploadSummary({ source, count: okCount, failed, bytes: okBytes, folders: okFolders });
  toast(failed ? `${okCount} uploaded, ${failed} failed` : `${okCount} photo${okCount > 1 ? 's' : ''} uploaded`, failed > 0);
  setUploadsBusy(false);
  setTimeout(() => { if (!uploadsRunning) uploadProgressListEl.innerHTML = ''; }, failed ? 12000 : 4000);
  refreshPhotosUi();
}

// Loose photos go into the folder that is currently open.
async function handleFiles(fileList) {
  if (!can('photos.upload')) return;
  const all = Array.from(fileList);
  const files = all.filter(f => f.type.startsWith('image/'));
  const skipped = all.length - files.length;
  if (skipped) toast(`${skipped} file${skipped > 1 ? 's' : ''} skipped (not an image)`, true);
  if (files.length === 0) return;
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  let folder = allFolders.find(f => f.id === selectedFolderId);
  if (!folder && selectedFolderId === null) {
    folder = await createFolder(null);
    if (!folder) return;
  }
  if (!folder) { toast('Choose a folder before uploading images.', true); return; }
  setUploadsBusy(true);
  await runUploads(files.map(file => ({ file, folder })));
}

const folderLabel = raw => String(raw ?? '').replace(/\//g, '-').replace(/\s+/g, ' ').trim().slice(0, 80).trim() || 'Untitled';

// items: [{ file, path }] where path is "Folder/Sub/photo.jpg". Every directory that
// holds a photo becomes a folder under parentId (null = top level).
async function handleFolderUpload(items, parentId, source = 'folder') {
  if (!can('photos.upload')) return;
  const imgs = items.filter(it => it.file.type.startsWith('image/'));
  if (imgs.length === 0) { toast('No photos found in that folder', true); return; }
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  const parentFolder = allFolders.find(f => f.id === parentId) || null;
  const nested = imgs.filter(it => it.path.split('/').filter(Boolean).length > 1);
  const loose = imgs.filter(it => it.path.split('/').filter(Boolean).length <= 1);
  if (loose.length && !parentFolder) toast(`${loose.length} loose photo${loose.length > 1 ? 's' : ''} skipped. Open a folder to upload photos without a folder`, true);

  setUploadsBusy(true);
  setUploadStatus('Creating folders…');
  const entries = [];
  try {
    const dirs = new Set();
    nested.forEach(it => {
      const parts = it.path.split('/').filter(Boolean).slice(0, -1);
      for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    });
    const used = new Map(); // parent key -> lowercase names already taken
    const takenAt = key => {
      if (!used.has(key)) used.set(key, new Set(key === '' ? childrenOf(parentId).map(f => f.name.toLowerCase()) : []));
      return used.get(key);
    };
    const nameFor = new Map();
    const orderedDirs = [...dirs].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
    const folderItems = orderedDirs.map(dir => {
      const parts = dir.split('/');
      const parentKey = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
      const base = folderLabel(parts[parts.length - 1]);
      let name = base, n = 2;
      const taken = takenAt(parentKey);
      while (taken.has(name.toLowerCase())) name = `${base.slice(0, 74)} (${n++})`;
      taken.add(name.toLowerCase());
      nameFor.set(dir, name);
      return { key: dir, name, parentKey: parentKey || null };
    });
    const made = folderItems.length ? await createFolderTree(folderItems, parentId) : new Map();
    nested.forEach(it => {
      const parts = it.path.split('/').filter(Boolean);
      entries.push({ file: it.file, folder: made.get(parts.slice(0, -1).join('/')) });
    });
    if (parentFolder) loose.forEach(it => entries.push({ file: it.file, folder: parentFolder }));
    const tops = folderItems.filter(it => it.parentKey === null).map(it => made.get(it.key));
    if (!parentId && tops.length === 1) { selectedFolderId = tops[0].id; refreshPhotosUi(); }
  } catch (err) {
    console.error(err);
    setUploadsBusy(false);
    refreshPhotosUi();
    uiError(err.message || 'Could not create the folders.', 'Folder upload failed');
    return;
  }
  if (!entries.length) { setUploadsBusy(false); refreshPhotosUi(); return; }
  await runUploads(entries, source);
}

async function handleZipUpload(zipFile, parentId) {
  if (!can('photos.upload')) return;
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  if (zipFile.size > 250 * 1024 * 1024) { toast('ZIP files must be 250 MB or smaller.', true); return; }
  if (!window.JSZip) { toast('The ZIP reader could not be loaded. Refresh and try again.', true); return; }

  try {
    const archive = await window.JSZip.loadAsync(zipFile, { checkCRC32: false });
    const imageEntries = Object.values(archive.files).filter(entry => {
      if (entry.dir) return false;
      return /\.(jpe?g|png|webp)$/i.test(entry.name);
    });
    if (!imageEntries.length) { toast('No JPG, PNG or WebP images were found in that ZIP.', true); return; }
    if (imageEntries.length > 500) { toast('A ZIP can contain at most 500 images per upload.', true); return; }

    const zipBaseName = folderLabel(zipFile.name.replace(/\.zip$/i, ''));
    const items = await Promise.all(imageEntries.map(async entry => {
      const path = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
      const blob = await entry.async('blob');
      const ext = path.split('.').pop().toLowerCase();
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'image/webp';
      const file = new File([blob], path.split('/').pop(), { type: mime, lastModified: zipFile.lastModified || Date.now() });
      return { file, path };
    }));

    if (!parentId) {
      const hasNestedItems = items.some(item => item.path.includes('/'));
      if (!hasNestedItems) {
        items.forEach(item => { item.path = `${zipBaseName}/${item.path}`; });
      } else {
        items.forEach(item => {
          if (!item.path.includes('/')) item.path = `${zipBaseName}/${item.path}`;
        });
      }
    }
    await handleFolderUpload(items, parentId, 'zip');
  } catch (err) {
    console.error('ZIP upload failed:', err);
    toast(err.message || 'Could not read this ZIP file.', true);
  }
}

const currentParentId = () => (allFolders.some(f => f.id === selectedFolderId) ? selectedFolderId : null);

function closeFolderUploadMenu() {
  folderUploadMenuEl.classList.add('hidden');
  uploadFolderBtn.setAttribute('aria-expanded', 'false');
}

uploadPhotosBtn.addEventListener('click', () => {
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  fileInputEl.click();
});
uploadFolderBtn.addEventListener('click', () => {
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  const open = folderUploadMenuEl.classList.contains('hidden');
  folderUploadMenuEl.classList.toggle('hidden', !open);
  uploadFolderBtn.setAttribute('aria-expanded', String(open));
});
chooseUploadFolderBtn.addEventListener('click', () => {
  closeFolderUploadMenu();
  if (!uploadsRunning) folderInputEl.click();
});
chooseUploadZipBtn.addEventListener('click', () => {
  closeFolderUploadMenu();
  if (!uploadsRunning) zipInputEl.click();
});
document.addEventListener('click', e => {
  if (!e.target.closest('.upload-folder-wrap')) closeFolderUploadMenu();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeFolderUploadMenu();
});
fileInputEl.addEventListener('change', (e) => { void handleFiles(e.target.files); e.target.value = ''; });
folderInputEl.addEventListener('change', (e) => {
  const items = Array.from(e.target.files).map(file => ({ file, path: file.webkitRelativePath || file.name }));
  e.target.value = '';
  void handleFolderUpload(items, currentParentId());
});
zipInputEl.addEventListener('change', e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) void handleZipUpload(file, currentParentId());
});
document.addEventListener('paste', (e) => {
  if (photosSection.classList.contains('hidden') || !photosLogsPane.classList.contains('hidden')) return;
  const imgs = Array.from(e.clipboardData?.files || []).filter(f => f.type.startsWith('image/'));
  if (imgs.length) handleFiles(imgs);
});

async function readEntryFiles(entry, base, out) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.push({ file, path: base + file.name });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    let batch;
    do {
      batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      for (const child of batch) await readEntryFiles(child, `${base}${entry.name}/`, out);
    } while (batch.length);
  }
}
// Must be called synchronously from the drop event: the DataTransfer is emptied afterwards.
function collectDropped(dt) {
  const entries = Array.from(dt.items || []).map(i => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
  const plain = Array.from(dt.files || []).map(file => ({ file, path: file.name }));
  return (async () => {
    if (!entries.length) return plain;
    const out = [];
    for (const entry of entries) await readEntryFiles(entry, '', out);
    return out;
  })();
}

let internalDrag = false;
document.addEventListener('dragstart', () => { internalDrag = true; });
document.addEventListener('dragend', () => { internalDrag = false; });
document.addEventListener('pointerdown', () => { internalDrag = false; }, true);

const isFileDrag = e => !internalDrag && Array.from(e.dataTransfer?.types || []).includes('Files');
const canDropUpload = () => can('photos.upload')
  && !photosSection.classList.contains('hidden')
  && photosLogsPane.classList.contains('hidden')
  && !document.querySelector('.modal-overlay:not(.hidden)');

function showDropOverlay() {
  const folder = allFolders.find(f => f.id === selectedFolderId);
  const [title, hint] = uploadsRunning
    ? ['An upload is already running', 'Wait for it to finish, then drop again.']
    : folder
      ? [`Drop to upload to ${folder.path}`, 'Folders become subfolders. JPG, PNG, WebP. Photos over 10 MB are compressed.']
      : selectedFolderId === UNSORTED
        ? ['Open a folder to upload', 'Photos cannot be added to Unsorted.']
        : ['Drop folders to upload', 'Open a folder first to upload loose photos.'];
  document.getElementById('drop-overlay-title').textContent = title;
  document.getElementById('drop-overlay-hint').textContent = hint;
  dropOverlayEl.classList.remove('hidden');
}
const hideDropOverlay = () => dropOverlayEl.classList.add('hidden');

window.addEventListener('dragenter', e => {
  if (!isFileDrag(e) || !canDropUpload()) return;
  e.preventDefault();
  showDropOverlay();
});
window.addEventListener('dragover', e => {
  if (!isFileDrag(e) || !canDropUpload()) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  if (dropOverlayEl.classList.contains('hidden')) showDropOverlay();
});
dropOverlayEl.addEventListener('dragleave', e => {
  if (!dropOverlayEl.contains(e.relatedTarget)) hideDropOverlay();
});
window.addEventListener('dragend', hideDropOverlay);
dropOverlayEl.addEventListener('click', hideDropOverlay);
window.addEventListener('keydown', e => { if (e.key === 'Escape') hideDropOverlay(); });

window.addEventListener('drop', async e => {
  hideDropOverlay();
  if (!isFileDrag(e) || !canDropUpload()) return;
  e.preventDefault();
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  if (selectedFolderId === UNSORTED) return;
  const list = await collectDropped(e.dataTransfer);
  const inFolder = allFolders.some(f => f.id === selectedFolderId);
  const loose = list.filter(it => !it.path.includes('/'));
  const nested = list.filter(it => it.path.includes('/'));
  if (loose.length) {
    if (inFolder) await handleFiles(loose.map(it => it.file));
    else toast('Open a folder to upload loose photos. At the top level you can only upload folders.', true);
  }
  if (nested.length) await handleFolderUpload(nested, currentParentId());
});

const refreshPhotosUiSoon = (() => {
  let timer = null;
  return () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; refreshPhotosUi(); }, 700);
  };
})();

// Parents always come before their children in `items`. Nothing is added to local
// state until every Firestore write has succeeded.
async function createFolderTree(items, rootParentId) {
  const rootParent = allFolders.find(f => f.id === rootParentId) || null;
  const made = new Map();
  const created = [];
  items.forEach(it => {
    const parent = it.parentKey === null || it.parentKey === undefined ? rootParent : made.get(it.parentKey);
    const ref = doc(collection(db, "galleryFolders"));
    const path = parent ? `${parent.path}/${it.name}` : it.name;
    const folder = { id: ref.id, name: it.name, parentId: parent ? parent.id : null, path };
    const order = nextFolderOrder(folder.parentId, allFolders.concat(created.map(c => c.folder)));
    if (order !== null) folder.order = order;
    made.set(it.key, folder);
    created.push({ folder, parentPath: parent ? parent.path : undefined });
  });
  const CHUNK = 150;
  for (let i = 0; i < created.length; i += CHUNK) {
    const batch = writeBatch(db);
    created.slice(i, i + CHUNK).forEach(({ folder, parentPath }) => {
      batch.set(doc(db, "galleryFolders", folder.id), { name: folder.name, parentId: folder.parentId, path: folder.path, ...(Number.isFinite(folder.order) ? { order: folder.order } : {}), createdAt: serverTimestamp() });
      if (created.length === 1) addAdminLog(batch, 'photoAdminLogs', 'folder.create', folder.path, { folderId: folder.id, folderName: folder.name, parentPath });
    });
    if (i === 0 && created.length > 1) {
      const top = created[0];
      addAdminLog(batch, 'photoAdminLogs', 'folder.create', top.folder.path, { count: created.length, folderName: top.folder.name, parentPath: top.parentPath });
    }
    await batch.commit();
  }
  created.forEach(({ folder }) => allFolders.push(folder));
  refreshPhotosUi();
  return made;
}

initDriveImport({
  button: driveBtnEl,
  maxBytes: Infinity,
  getFolders: () => allFolders,
  getCurrentFolderId: currentParentId,
  getUserEmail: () => auth.currentUser?.email || '',
  isBusy: () => uploadsRunning,
  setBusy(on) {
    setUploadsBusy(on);
    if (!on) refreshPhotosUi();
  },
  createFolderTree,
  async uploadPhoto(file, folder, onProgress) {
    const result = await uploadToCloudinary(file, onProgress);
    const saved = await recordUploadedPhoto(file, folder, result);
    refreshPhotosUiSoon();
    return saved;
  },
  logImport: ({ count, failed, bytes, folders }) => logUploadSummary({ source: 'drive', count, failed, bytes, folders }),
  showFolder(folderId) {
    selectedFolderId = folderId;
    refreshPhotosUi();
  },
  toast,
  alert: uiError
});

/* =========================================================================
   ADMIN ACTIVITY LOGS (feedback deletions, photo uploads / renames / deletes)
   Entries are append-only (see firestore.rules). Client-side actions write
   their entry in the same batch as the change itself; photo deletion is logged
   by the server (api/delete-photo.js) in the same commit as the deletion.
   ========================================================================= */
function cleanLogDetails(details) {
  const out = {};
  for (const [key, value] of Object.entries(details || {})) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = typeof value === 'string' ? value.slice(0, 500) : value;
  }
  return out;
}

// Adds a log entry to an existing write batch, stamped with the signed-in admin.
function addAdminLog(batch, collectionName, action, target, details) {
  const user = auth.currentUser;
  if (!user) throw new Error('You are signed out.');
  const entry = {
    action,
    actorUid: user.uid,
    actorEmail: user.email || '',
    createdAt: serverTimestamp(),
    target: String(target || '').slice(0, 500),
    details: cleanLogDetails(details)
  };
  const name = String(user.displayName || '').slice(0, 200);
  if (name) entry.actorName = name;
  batch.set(doc(collection(db, collectionName)), entry);
}

const ADMIN_ACCESS_ACTIONS = {
  'admin.add': { label: 'Added admin', group: 'add', cls: 'create' },
  'admin.update': { label: 'Changed access', group: 'update', cls: 'update' },
  'admin.remove': { label: 'Removed admin', group: 'remove', cls: 'delete' },
  'admin.offline.grant': { label: 'Offline: granted administrator', group: 'offline', cls: 'offline' },
  'admin.offline.revoke': { label: 'Offline: revoked access', group: 'offline', cls: 'offline' }
};

const FEEDBACK_ACTIONS = {
  'feedback.delete': { label: 'Deleted feedback', group: 'delete', cls: 'delete' }
};
const PHOTO_ACTIONS = {
  'photo.upload': { label: 'Uploaded photo', group: 'upload', cls: 'upload' },
  'photo.rename': { label: 'Renamed photo', group: 'rename', cls: 'rename' },
  'photo.massrename': { label: 'Mass renamed', group: 'rename', cls: 'rename' },
  'photo.move': { label: 'Moved photos', group: 'move', cls: 'rename' },
  'folder.thumbnail': { label: 'Folder thumbnail', group: 'thumbnail', cls: 'create' },
  'photo.delete': { label: 'Deleted photo', group: 'delete', cls: 'delete' },
  'folder.create': { label: 'Created folder', group: 'create', cls: 'create' },
  'folder.rename': { label: 'Renamed folder', group: 'rename', cls: 'rename' },
  'folder.delete': { label: 'Deleted folder', group: 'delete', cls: 'delete' }
};

function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  return v >= 1048576 ? `${(v / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`;
}

function logActorHtml(row) {
  const label = row.actorName || row.actorEmail || 'Unknown admin';
  const initial = String(label).trim().charAt(0).toUpperCase() || '?';
  return `<div class="log-actor">
    <span class="log-actor-av">${escapeHtml(initial)}</span>
    <span class="log-actor-txt"><b>${escapeHtml(label)}</b>${row.actorName && row.actorEmail ? `<span>${escapeHtml(row.actorEmail)}</span>` : ''}</span>
  </div>`;
}

function logTimeHtml(row) {
  if (!row.date) return '<span class="log-note">just now</span>';
  return `${escapeHtml(formatHKTTime(row.date))}<small>${escapeHtml(getRelativeTimeAgo(row.date))}</small>`;
}

const kv = (label, value) => value ? `<div class="log-detail">${escapeHtml(label)}: ${escapeHtml(value)}</div>` : '';

function feedbackLogCells(row) {
  const d = row.details || {};
  const author = d.anonymous ? 'Anonymous' : [d.authorName, d.authorEmail].filter(Boolean).join(' · ');
  return `<td><div class="log-target">${escapeHtml(row.target || '(untitled)')}</div>
    ${d.excerpt ? `<div class="log-detail">${escapeHtml(d.excerpt)}${d.excerpt.length >= 200 ? '…' : ''}</div>` : ''}
    ${kv('From', author)}${kv('Submitted', d.submittedAt)}</td>`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const UPLOAD_SOURCE_TEXT = { drive: ' from Drive', folder: ' from a folder', zip: ' from a ZIP file' };

function photoLogSentence(row) {
  const d = row.details || {};
  const bold = value => `<b>${escapeHtml(value)}</b>`;
  const who = bold(row.actorName || row.actorEmail || 'An admin');
  const folder = d.folderPath ? bold(d.folderPath) : 'multiple folders';
  const count = Number(d.count) || 0;
  switch (row.action) {
    case 'photo.upload': {
      if (d.source || count > 1) {
        const failed = Number(d.failed) ? ` (${Number(d.failed)} failed)` : '';
        return `${who} uploaded ${plural(count, 'photo')}${UPLOAD_SOURCE_TEXT[d.source] || ''} to ${folder}${failed}`;
      }
      return `${who} uploaded photo ${bold(d.fileName || row.target || 'untitled')} to ${folder}`;
    }
    case 'photo.move':
      return `${who} moved ${plural(count, 'photo')} from ${d.fromPath ? bold(d.fromPath) : 'multiple folders'} to ${folder}`;
    case 'photo.massrename':
    case 'photo.rename': {
      if (row.action === 'photo.massrename' || d.imageId === 'mass-rename') {
        const n = count || parseInt(d.oldTitle, 10) || 0;
        const prefix = d.prefix || String(d.fileName || '').replace(/_\*$/, '');
        const partial = Number(d.planned) > n ? ` (${n} of ${Number(d.planned)} finished)` : '';
        return `${who} mass renamed ${plural(n, 'photo')} in ${folder} with prefix “${escapeHtml(prefix)}”${partial}`;
      }
      return `${who} renamed photo ${bold(d.oldTitle || '—')} to ${bold(d.newTitle || row.target || '—')}${d.folderPath ? ` in ${folder}` : ''}`;
    }
    case 'photo.delete':
      if (count > 1) return `${who} deleted ${plural(count, 'photo')} from ${folder}`;
      return `${who} deleted photo ${bold(d.fileName || row.target || 'untitled')}${d.folderPath ? ` from ${folder}` : ''}`;
    case 'folder.create':
      if (count > 1) return `${who} created ${plural(count, 'folder')} in ${d.parentPath ? bold(d.parentPath) : 'the top level'}`;
      return `${who} created folder ${bold(row.target || d.folderName || '—')}${d.parentPath ? ` inside ${bold(d.parentPath)}` : ''}`;
    case 'folder.rename': {
      const extra = Number(d.subfolders) || Number(d.photos) ? ` (also updated ${plural(Number(d.subfolders) || 0, 'subfolder')} and ${plural(Number(d.photos) || 0, 'photo')})` : '';
      return `${who} renamed folder ${bold(d.oldPath || '—')} to ${bold(d.newPath || row.target || '—')}${extra}`;
    }
    case 'folder.delete':
      return `${who} deleted folder ${bold(row.target || d.folderName || '—')}`;
    case 'folder.thumbnail':
      if (d.removed) return `${who} removed the thumbnail of ${folder}`;
      if (d.uploaded) return `${who} uploaded a custom thumbnail for ${folder}`;
      return `${who} set ${bold(d.photoTitle || 'a photo')} as the thumbnail of ${folder}`;
    default:
      return `${who} ${escapeHtml(row.action)} ${bold(row.target || '')}`;
  }
}

function photoLogRowHtml(row, meta) {
  const d = row.details || {};
  const size = (d.source || Number(d.count) > 1) ? formatBytes(d.sizeBytes) : '';
  const sub = [row.actorName ? row.actorEmail : '', size, Number(d.folderCount) > 1 ? `${d.folderCount} folders` : ''].filter(Boolean).join(' · ');
  return `<tr>
    <td class="t-time">${logTimeHtml(row)}</td>
    <td><span class="act-badge ${meta.cls}">${escapeHtml(meta.label)}</span></td>
    <td class="log-sentence">${photoLogSentence(row)}${sub ? `<div class="log-detail">${escapeHtml(sub)}</div>` : ''}</td>
  </tr>`;
}

// Entries written before summaries existed are one row per photo. Fold a run of them
// (same admin, seconds apart) into a single line.
function collapsePhotoLogs(rows) {
  const GAP_MS = 2 * 60 * 1000;
  const out = [];
  for (const row of rows) {
    const d = row.details || {};
    const legacy = (row.action === 'photo.upload' && !d.source && !d.count) || (row.action === 'photo.delete' && !d.count);
    if (!legacy || !row.date) { out.push(row); continue; }
    const prev = out[out.length - 1];
    if (prev && prev._fold === row.action && prev.actorUid === row.actorUid && prev._oldest - row.date.getTime() <= GAP_MS) {
      prev._paths.push(d.folderPath);
      prev._oldest = row.date.getTime();
      prev.details.count += 1;
      prev.details.sizeBytes += Number(d.sizeBytes) || 0;
      prev.details.folderPath = commonFolderPath(prev._paths);
      continue;
    }
    out.push({ ...row, details: { ...d, count: 1, sizeBytes: Number(d.sizeBytes) || 0 }, _fold: row.action, _oldest: row.date.getTime(), _paths: [d.folderPath] });
  }
  return out;
}

function accessSummaryText(value) {
  if (!value || value.role === 'none') return 'No access';
  if (value.role === 'administrator') return 'Administrator (all panels)';
  const panels = (value.panels || []).join(', ') || 'no panels';
  const perms = (value.perms || []).join(', ');
  return perms ? `${panels} · ${perms}` : `${panels} · view only`;
}

function adminAccessLogCells(row) {
  const d = row.details || {};
  const change = row.action === 'admin.add' || row.action === 'admin.offline.grant'
    ? kv('Access', accessSummaryText(d.after))
    : row.action === 'admin.update'
      ? kv('Before', accessSummaryText(d.before)) + kv('After', accessSummaryText(d.after))
      : kv('Had', accessSummaryText(d.before));
  return `<td><div class="log-target">${escapeHtml(row.target || '(unknown)')}</div>${change}${d.failed ? kv('Failed', d.failure || 'The change was not applied') : ''}</td>`;
}

const LOG_PAGE_SIZE = 200;
const LOG_MAX_ROWS = 1000;
const LOG_REFETCH_MS = 30 * 1000;

function createLogView(cfg) {
  const els = {
    body: $id(cfg.bodyId), count: $id(cfg.countId), search: $id(cfg.searchId),
    admin: $id(cfg.adminId), exportBtn: $id(cfg.exportId)
  };
  const view = { rows: [], unsub: null, loaded: false, error: null, query: '', actor: '', group: 'all', fetching: false, fetchedAt: 0, latest: null };
  const columns = cfg.columns;

  function skeleton() {
    els.body.innerHTML = Array.from({ length: 5 }, () =>
      `<tr class="skeleton-row">${Array.from({ length: columns }, () => '<td><div class="skeleton-bar"></div></td>').join('')}</tr>`).join('');
  }

  function filtered() {
    const matches = studentSearch(view.query);
    const isIdKey = key => /(Id|Ids|Uid)$/.test(key);
    return view.rows.filter(row => {
      if (view.actor && row.actorEmail !== view.actor) return false;
      if (view.group !== 'all' && (cfg.actions[row.action]?.group) !== view.group) return false;
      const ids = [row.actorUid];
      const details = JSON.stringify(row.details || {}, (key, value) => {
        if (!isIdKey(key)) return value;
        ids.push(value);
        return undefined;
      });
      const emails = [row.actorEmail, ...(details.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || [])];
      return matches(emails, [row.actorName, row.target, cfg.actions[row.action]?.label, details], ids);
    });
  }

  function refreshActorOptions() {
    const emails = [...new Set(view.rows.map(r => r.actorEmail).filter(Boolean))].sort();
    const previous = view.actor;
    els.admin.innerHTML = '<option value="">All admins</option>'
      + emails.map(e => `<option value="${escapeHtml(e)}">${escapeHtml(e)}</option>`).join('');
    els.admin.value = emails.includes(previous) ? previous : '';
    view.actor = els.admin.value;
  }

  function render() {
    if (view.error) {
      const denied = view.error.code === 'permission-denied';
      els.body.innerHTML = `<tr><td colspan="${columns}" class="empty-cell">${denied
        ? 'Access to the activity log was denied. Deploy the latest firestore.rules, then sign out and back in.'
        : `The activity log could not be loaded (${escapeHtml(view.error.code || 'error')}).`}</td></tr>`;
      els.count.textContent = '';
      return;
    }
    if (!view.loaded) { skeleton(); return; }
    const matched = filtered();
    const rows = cfg.collapse ? cfg.collapse(matched) : matched;
    els.count.textContent = cfg.collapse
      ? `${rows.length} activit${rows.length === 1 ? 'y' : 'ies'}`
      : `${rows.length} of ${view.rows.length} entr${view.rows.length === 1 ? 'y' : 'ies'}`;
    if (!rows.length) {
      els.body.innerHTML = `<tr><td colspan="${columns}" class="empty-cell">${view.rows.length
        ? 'No entries match your filters.' : 'No activity recorded yet. New actions will appear here instantly.'}</td></tr>`;
      return;
    }
    els.body.innerHTML = rows.map(row => {
      const meta = cfg.actions[row.action] || { label: row.action, cls: 'rename' };
      if (cfg.rowHtml) return cfg.rowHtml(row, meta);
      return `<tr>
        <td class="t-time">${logTimeHtml(row)}</td>
        <td>${logActorHtml(row)}</td>
        <td><span class="act-badge ${meta.cls}">${escapeHtml(meta.label)}</span></td>
        ${cfg.cells(row)}
      </tr>`;
    }).join('');
  }

  const toRow = docSnap => {
    const data = docSnap.data({ serverTimestamps: 'estimate' });
    return { id: docSnap.id, ...data, date: data.createdAt?.toDate ? data.createdAt.toDate() : null };
  };

  view.start = function start() {
    if (view.fetching) return;
    if (view.loaded && Date.now() - view.fetchedAt < LOG_REFETCH_MS) return;
    view.fetching = true;
    if (!view.loaded) { view.error = null; render(); }
    const base = [collection(db, cfg.collection)];
    const request = view.loaded && view.latest
      ? query(...base, where('createdAt', '>', view.latest), orderBy('createdAt', 'desc'), limit(LOG_PAGE_SIZE))
      : query(...base, orderBy('createdAt', 'desc'), limit(LOG_PAGE_SIZE));
    getDocs(request).then(snap => {
      const fresh = snap.docs.map(toRow);
      const known = new Set(view.rows.map(row => row.id));
      view.rows = [...fresh.filter(row => !known.has(row.id)), ...view.rows].slice(0, LOG_MAX_ROWS);
      const newest = snap.docs[0]?.data()?.createdAt;
      if (newest?.toMillis) view.latest = newest;
      view.loaded = true; view.error = null; view.fetchedAt = Date.now();
      refreshActorOptions();
      render();
    }).catch(err => {
      console.error(`Could not load ${cfg.collection}:`, err);
      if (!view.loaded) { view.error = err; render(); }
    }).finally(() => { view.fetching = false; });
  };

  view.stop = function stop() {
    view.rows = []; view.loaded = false; view.error = null; view.latest = null; view.fetchedAt = 0;
    els.body.innerHTML = '';
    els.count.textContent = '';
  };

  view.setGroup = group => { view.group = group; render(); };
  view.render = render;

  els.search.addEventListener('input', () => { view.query = els.search.value; render(); });
  els.admin.addEventListener('change', () => { view.actor = els.admin.value; render(); });
  // Refresh the "x minutes ago" labels without refetching anything.
  setInterval(() => { if (view.loaded && els.body.offsetParent !== null) render(); }, 60000);

  els.exportBtn.addEventListener('click', () => {
    const rows = filtered();
    if (!rows.length) { toast('Nothing to export', true); return; }
    const cell = value => {
      let text = String(value ?? '');
      if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`; // neutralise spreadsheet formulas
      return `"${text.replace(/"/g, '""')}"`;
    };
    const header = ['time_hkt', 'admin_email', 'admin_name', 'admin_uid', 'action', 'item', 'details'];
    const lines = rows.map(row => [
      row.date ? formatHKTTime(row.date) : '', row.actorEmail, row.actorName || '', row.actorUid,
      cfg.actions[row.action]?.label || row.action, row.target || '', JSON.stringify(row.details || {})
    ].map(cell).join(','));
    const csv = [header.join(','), ...lines].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${cfg.fileName}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });

  return view;
}

const feedbackLogView = createLogView({
  collection: 'feedbackAdminLogs', actions: FEEDBACK_ACTIONS, cells: feedbackLogCells, columns: 4,
  bodyId: 'fblog-body', countId: 'fblog-count', searchId: 'fblog-search', adminId: 'fblog-admin', exportId: 'fblog-export',
  fileName: 'aurora-feedback-activity-log'
});
const photoLogView = createLogView({
  collection: 'photoAdminLogs', actions: PHOTO_ACTIONS, rowHtml: photoLogRowHtml, collapse: collapsePhotoLogs, columns: 3,
  bodyId: 'plog-body', countId: 'plog-count', searchId: 'plog-search', adminId: 'plog-admin', exportId: 'plog-export',
  fileName: 'aurora-photo-activity-log'
});

const adminAccessLogView = createLogView({
  collection: 'adminAccessLogs', actions: ADMIN_ACCESS_ACTIONS, cells: adminAccessLogCells, columns: 4,
  bodyId: 'alog-body', countId: 'alog-count', searchId: 'alog-search', adminId: 'alog-admin', exportId: 'alog-export',
  fileName: 'aurora-admin-activity-log'
});

const adminsLogsPane = $id('admins-logs-pane');
const photosLogsPane = $id('photos-logs-pane');

function bindSubtabs(buttons, panes, onOpen) {
  const entries = Object.entries(buttons);
  entries.forEach(([name, btn]) => btn.addEventListener('click', () => {
    entries.forEach(([n, b]) => {
      const on = n === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      panes[n].classList.toggle('hidden', !on);
    });
    if (onOpen) onOpen(name);
  }));
}
bindSubtabs(
  { inbox: $id('fb-subtab-inbox'), logs: $id('fb-subtab-logs') },
  { inbox: $id('fb-inbox-pane'), logs: $id('fb-logs-pane') },
  name => { if (name === 'logs') feedbackLogView.start(); }
);
bindSubtabs(
  { list: $id('admins-subtab-list'), logs: $id('admins-subtab-logs') },
  { list: $id('admins-list-pane'), logs: adminsLogsPane },
  name => { if (name === 'logs') adminAccessLogView.start(); }
);
bindSubtabs(
  { library: $id('photos-subtab-library'), logs: $id('photos-subtab-logs') },
  { library: $id('photos-library-pane'), logs: photosLogsPane },
  name => { if (name === 'logs') photoLogView.start(); }
);
$id('plog-filters').addEventListener('click', e => {
  const btn = e.target.closest('[data-pa]');
  if (!btn) return;
  $id('plog-filters').querySelectorAll('.dest-btn').forEach(b => b.classList.toggle('active', b === btn));
  photoLogView.setGroup(btn.getAttribute('data-pa'));
});

onStudentRosterChange(() => {
  if (latestSupporterDocs.length) renderSupportersTable();
  if (photoAuditLogs.length) renderPhotoDownloadAudit();
  if (allActivityLogs.length) { renderLogPreview(); renderLogsModal(); }
  if (feedbackItems.length) renderFeedbackList();
  [feedbackLogView, photoLogView, adminAccessLogView].forEach(view => { if (view.loaded) view.render(); });
});