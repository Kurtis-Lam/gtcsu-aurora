import { APP_VERSION, initInfo, refreshInfo } from './info.js';
import './fx.js';
import { NEWS_READ_EVENT, getLocalReads, readRevision } from './news-reads.js';
import { API_BASE } from './api-config.js';
import { initConsentBanner } from './consent.js';
import { initTelemetry } from './telemetry.js';

const FIREBASE_AUTH_URL = 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
const FIREBASE_FIRESTORE_URL = 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';

// Firebase is large, so it is loaded on demand and never blocks the page shell
// (navigation, background and floating buttons mount without waiting for it).
let fb = null;
let firebasePromise = null;
let siteProvider = null;

function loadFirebase() {
  if (!firebasePromise) {
    firebasePromise = Promise.all([
      import('./firebase-config.js'),
      import(FIREBASE_AUTH_URL),
      import(FIREBASE_FIRESTORE_URL),
      import('./preload.js')
    ]).then(([config, authApi, firestoreApi, preload]) => {
      fb = { config, authApi, firestoreApi, preload };
      siteProvider = new authApi.GoogleAuthProvider();
      siteProvider.setCustomParameters({ hd: config.ALLOWED_DOMAIN, prompt: 'select_account' });
      startAuthWatch();
      if (readAuthHint() === true) config.getAppCheckToken().catch(() => {});
      return fb;
    }).catch(error => {
      firebasePromise = null;
      console.error('Could not load Firebase:', error);
      throw error;
    });
  }
  return firebasePromise;
}

function runWhenIdle(task, timeout = 3000) {
  if ('requestIdleCallback' in window) window.requestIdleCallback(task, { timeout });
  else setTimeout(task, 400);
}

// Heavy warm-up work (Firebase parsing, prefetching) must never land while the
// visitor is hovering or clicking, or the first interaction after load stutters.
// It waits for a short quiet spell and gives up waiting after `timeout`.
let lastInteraction = 0;
['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach(type => {
  window.addEventListener(type, () => { lastInteraction = performance.now(); }, { passive: true, capture: true });
});

function runWhenQuiet(task, { quietMs = 450, timeout = 8000 } = {}) {
  const started = performance.now();
  const attempt = () => {
    const now = performance.now();
    const busy = now - lastInteraction < quietMs || navigator.scheduling?.isInputPending?.();
    if (busy && now - started < timeout) schedule();
    else task();
  };
  const schedule = () => {
    if ('requestIdleCallback' in window) window.requestIdleCallback(attempt, { timeout: quietMs });
    else setTimeout(attempt, quietMs);
  };
  schedule();
}

function afterPageLoad(task) {
  if (document.readyState === 'complete') task();
  else window.addEventListener('load', task, { once: true });
}

function canPrefetch() {
  if (document.documentElement.classList.contains('fx-lite')) return false;
  const connection = navigator.connection;
  if (!connection) return true;
  return !connection.saveData && !/(^|-)2g$/.test(connection.effectiveType || '');
}

// Shared components are cached per release: a cached copy is used as-is (the key
// carries APP_VERSION, so a new release always refetches) and stale versions are purged.
function purgeOldComponents() {
  try {
    const prefix = 'aurora_component:';
    const current = `${prefix}${APP_VERSION}:`;
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix) && !key.startsWith(current)) localStorage.removeItem(key);
    }
  } catch {}
}

function fetchComponent(file) {
  const key = `aurora_component:${APP_VERSION}:${file}`;
  try {
    const cached = localStorage.getItem(key);
    if (cached) return Promise.resolve(cached);
  } catch {}

  return fetch(file)
    .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.text(); })
    .then(text => {
      try { localStorage.setItem(key, text); } catch {}
      return text;
    })
    .catch(err => { console.error(`Error loading ${file} component:`, err); return null; });
}

const panelFetchPromise = fetchComponent('panel.html');
const backgroundFetchPromise = fetchComponent('background.html');
const infoFetchPromise = fetchComponent('info.html');

const currentLang = () => (localStorage.getItem('aurora_lang') === 'zh' ? 'zh' : 'en');

// Plain-text entries are only written when they actually differ (the page's own
// setLanguage usually ran first), which avoids a second full pass of DOM writes.
function applyLanguage(root) {
  const attr = `data-${currentLang()}`;
  const nodes = root.querySelectorAll('.i18n');
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    const text = el.getAttribute(attr);
    if (!text) continue;
    if (text.indexOf('<') === -1 && text.indexOf('&') === -1) {
      if (el.textContent !== text) el.textContent = text;
    } else {
      el.innerHTML = text;
    }
  }
}

// ---------------------------------------------------------------------------
// "School email required" popup
// ---------------------------------------------------------------------------
const MODAL_TEXT = {
  en: {
    title: 'School email required',
    body: (domain) => `Please sign in with your school Google account (@${domain}). Personal accounts such as Gmail can't be used here.`,
    attempted: 'You tried:',
    retry: 'Use school account',
    close: 'Close'
  },
  zh: {
    title: '需要使用學校電郵',
    body: (domain) => `請使用學校 Google 帳戶（@${domain}）登入。個人帳戶（例如 Gmail）無法使用。`,
    attempted: '你嘗試使用：',
    retry: '使用學校帳戶',
    close: '關閉'
  }
};

let modalEl = null;

function ensureModal() {
  if (modalEl) return modalEl;

  const style = document.createElement('style');
  style.textContent = `
    .aurora-modal { position:fixed; inset:0; z-index:5000; display:flex; align-items:center; justify-content:center;
      padding:20px; background:rgba(5,11,18,0.82);
      opacity:0; visibility:hidden; transition:opacity .25s ease, visibility .25s ease; }
    .aurora-modal.active { opacity:1; visibility:visible; }
    .aurora-modal-card { width:100%; max-width:420px; text-align:center; padding:28px 26px;
      background:rgba(10,26,32,0.96); border:1px solid rgba(127,233,240,0.35); border-radius:16px;
      box-shadow:0 12px 40px rgba(0,0,0,0.5); font-family:'Manrope',sans-serif; color:#dff6f2; }
    .aurora-modal-icon { font-size:2rem; margin-bottom:8px; }
    .aurora-modal-title { font-family:'Cinzel',serif; font-size:1.25rem; color:#eafffb; margin-bottom:10px; }
    .aurora-modal-body { font-size:0.92rem; line-height:1.6; color:rgba(223,246,242,0.85); }
    .aurora-modal-attempt { margin-top:10px; font-size:0.8rem; color:rgba(223,246,242,0.55); word-break:break-all; }
    .aurora-modal-actions { display:flex; gap:10px; justify-content:center; margin-top:20px; flex-wrap:wrap; }
    .aurora-modal-btn { font-family:inherit; font-size:0.88rem; padding:9px 20px; border-radius:999px; cursor:pointer;
      border:1px solid rgba(127,233,240,0.4); background:transparent; color:#eafffb; transition:all .25s ease; }
    .aurora-modal-btn:hover { background:rgba(127,233,240,0.15); border-color:rgba(127,233,240,0.8); }
    .aurora-modal-btn.primary { background:rgba(46,230,184,0.18); border-color:rgba(46,230,184,0.6); }
  `;
  document.head.appendChild(style);

  modalEl = document.createElement('div');
  modalEl.className = 'aurora-modal';
  modalEl.setAttribute('role', 'alertdialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.innerHTML = `
    <div class="aurora-modal-card">
      <div class="aurora-modal-icon">🎓</div>
      <h3 class="aurora-modal-title"></h3>
      <p class="aurora-modal-body"></p>
      <p class="aurora-modal-attempt"></p>
      <div class="aurora-modal-actions">
        <button type="button" class="aurora-modal-btn primary" data-act="retry"></button>
        <button type="button" class="aurora-modal-btn" data-act="close"></button>
      </div>
    </div>`;
  document.body.appendChild(modalEl);

  const close = () => modalEl.classList.remove('active');
  modalEl.addEventListener('click', (e) => {
    if (e.target === modalEl || e.target.dataset.act === 'close') close();
    if (e.target.dataset.act === 'retry') { close(); AuroraAuth.signIn(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  return modalEl;
}

async function showSchoolEmailModal(attemptedEmail) {
  const { config } = fb || await loadFirebase();
  const t = MODAL_TEXT[currentLang()];
  const el = ensureModal();
  el.querySelector('.aurora-modal-title').textContent = t.title;
  el.querySelector('.aurora-modal-body').textContent = t.body(config.ALLOWED_DOMAIN);
  el.querySelector('.aurora-modal-attempt').textContent = attemptedEmail ? `${t.attempted} ${attemptedEmail}` : '';
  el.querySelector('[data-act="retry"]').textContent = t.retry;
  el.querySelector('[data-act="close"]').textContent = t.close;
  el.classList.add('active');
}

// ---------------------------------------------------------------------------
// Site-wide auth, exported for pages (import { AuroraAuth } from './load-components.js')
// Only school accounts count as "signed in" on the public site. Other accounts
// (e.g. an admin's personal Gmail in the same browser) are ignored, not signed
// out, so an admin session in another tab isn't destroyed.
// ---------------------------------------------------------------------------
let currentUser = null;
let authResolved = false;

// Remembers whether this browser was signed in last time, so pages can paint the
// right state immediately while Firebase is still loading. It is only a UI hint:
// the real answer always comes from onAuthStateChanged.
const AUTH_HINT_KEY = 'aurora_auth_hint_v1';
const AUTH_PROFILE_KEY = 'aurora_auth_profile_v1';

function readAuthHint() {
  try {
    const value = window.localStorage.getItem(AUTH_HINT_KEY);
    return value === '1' ? true : value === '0' ? false : null;
  } catch {
    return null;
  }
}

function writeAuthHint(signedIn) {
  try { window.localStorage.setItem(AUTH_HINT_KEY, signedIn ? '1' : '0'); } catch {}
}

function readAuthProfile() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(AUTH_PROFILE_KEY) || 'null');
    if (!parsed || typeof parsed !== 'object') return null;
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
    const photoURL = typeof parsed.photoURL === 'string' ? parsed.photoURL : '';
    return name || photoURL ? { name: name || 'Signed in', photoURL } : null;
  } catch {
    return null;
  }
}

function writeAuthProfile(user) {
  try {
    if (!user) {
      window.localStorage.removeItem(AUTH_PROFILE_KEY);
      return;
    }
    const name = (user.displayName || user.email || 'Signed in').trim();
    const photoURL = typeof user.photoURL === 'string' ? user.photoURL : '';
    window.localStorage.setItem(AUTH_PROFILE_KEY, JSON.stringify({ name, photoURL }));
  } catch {}
}
const authListeners = new Set();
let newsUnsubscribers = [];
let stopLocalReadWatch = null;

function watchUnreadNews(user) {
  newsUnsubscribers.forEach(unsubscribe => unsubscribe());
  newsUnsubscribers = [];
  if (stopLocalReadWatch) {
    stopLocalReadWatch();
    stopLocalReadWatch = null;
  }
  const badge = document.querySelector('.news-unread-dot');
  if (!badge) return;
  badge.classList.remove('visible');
  if (!user || !fb) return;

  let news = [];
  let reads = new Map();
  let localReads = getLocalReads(user.uid);
  let newsReady = false;
  let readsReady = false;
  let failed = false;

  // Only decide once BOTH snapshots have arrived. Otherwise the news list can
  // load before the read receipts and the dot flashes on every page load.
  const render = () => {
    if (failed || !newsReady || !readsReady) {
      badge.classList.remove('visible');
      return;
    }
    const unread = news.some(item => (Number(item.revision) || 1) > readRevision(reads, localReads, item.id));
    badge.classList.toggle('visible', unread);
  };

  const onLocalRead = event => {
    if (event.detail?.uid && event.detail.uid !== user.uid) return;
    localReads = getLocalReads(user.uid);
    render();
  };
  window.addEventListener(NEWS_READ_EVENT, onLocalRead);
  stopLocalReadWatch = () => window.removeEventListener(NEWS_READ_EVENT, onLocalRead);

  let cancelled = false;
  newsUnsubscribers = [() => { cancelled = true; }];

  fb.preload.preloadNews()
    .then(items => {
      if (cancelled) return;
      if (!items) { failed = true; } else { news = items; }
      newsReady = true;
      render();
    });
  fb.preload.preloadReceipts(user)
    .then(serverReads => {
      if (cancelled) return;
      if (serverReads) reads = serverReads;
      readsReady = true;
      render();
    });
}

const SUBSCRIPTION_KEY = 'aurora_news_subscription_v1:';

async function createNewsSubscription(user) {
  const { doc, getDoc, serverTimestamp, setDoc } = fb.firestoreApi;
  const subscriptionRef = doc(fb.config.db, 'newsSubscriptions', user.uid);
  try {
    if (window.localStorage.getItem(SUBSCRIPTION_KEY + user.uid) === '1') return;
  } catch {}
  try {
    const existing = await getDoc(subscriptionRef);
    if (existing.exists()) {
      try { window.localStorage.setItem(SUBSCRIPTION_KEY + user.uid, '1'); } catch {}
      return;
    }
    await setDoc(subscriptionRef, {
      uid: user.uid,
      email: user.email,
      language: currentLang(),
      subscribed: true,
      createdAt: serverTimestamp()
    });
    try { window.localStorage.setItem(SUBSCRIPTION_KEY + user.uid, '1'); } catch {}
  } catch (error) {
    console.error('Could not subscribe to Aurora news:', error);
  }
}

function startAuthWatch() {
  const { auth, isSchoolUser } = fb.config;
  fb.authApi.onAuthStateChanged(auth, (user) => {
    const previousUid = currentUser?.uid || null;
    currentUser = isSchoolUser(user) ? user : null;
    // Only wipe the photo caches on sign-out or an account switch. The first
    // callback after a page load has no previous user, and clearing then threw
    // away the cached gallery and thumbnails on every single page load.
    if (!currentUser || (previousUid && previousUid !== currentUser.uid)) fb.preload.clearPhotoCaches();
    authResolved = true;
    writeAuthHint(!!currentUser);
    writeAuthProfile(currentUser);
    authListeners.forEach(cb => { try { cb(currentUser); } catch (e) { console.error(e); } });
    updateNavAuthUI(currentUser);
    watchUnreadNews(currentUser);
    if (currentUser) createNewsSubscription(currentUser);
    if (canPrefetch()) {
      runWhenQuiet(() => {
        fb.preload.preloadNews();
        if (currentUser) fb.preload.preloadPhotos(currentUser);
      });
    }
  });
}

export const AuroraAuth = {
  getUser: () => currentUser,
  // true / false / null (unknown). Instant, but not authoritative.
  authHint: () => (authResolved ? !!currentUser : readAuthHint()),
  getIdToken: () => (currentUser ? currentUser.getIdToken() : Promise.resolve(null)),
  // Calls back once auth state is known, then on every change. Returns an unsubscribe fn.
  onChange(cb) {
    authListeners.add(cb);
    if (authResolved) cb(currentUser);
    loadFirebase().catch(() => {});
    return () => authListeners.delete(cb);
  },
  async signIn() {
    try {
      // When Firebase is already loaded there is no await before the popup,
      // so the browser still treats it as a direct result of the click.
      const loaded = fb || await loadFirebase();
      const { auth, isSchoolUser } = loaded.config;
      const { user } = await loaded.authApi.signInWithPopup(auth, siteProvider);
      if (!isSchoolUser(user)) {
        const attempted = user.email || '';
        await loaded.authApi.signOut(auth);
        showSchoolEmailModal(attempted);
        return null;
      }
      return user;
    } catch (err) {
      if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') {
        console.error('Sign-in failed:', err);
      }
      return null;
    }
  },
  async signOut() {
    writeAuthHint(false);
    writeAuthProfile(null);
    const loaded = fb || await loadFirebase();
    return loaded.authApi.signOut(loaded.config.auth);
  },
  showSchoolEmailModal
};

function initialsAvatar(name) {
  const letter = (name || '?').trim().charAt(0).toUpperCase() || '?';
  const safe = letter.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#0a1a20"/>` +
    `<text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="sans-serif" font-size="30" fill="#7fe9f0">${safe}</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function updateNavAuthUI(user) {
  const signinBtn = document.getElementById('nav-signin-btn');
  const userBox = document.getElementById('nav-user');
  if (!signinBtn || !userBox) return;

  const hinted = !authResolved && readAuthHint() === true;
  const cachedProfile = hinted ? readAuthProfile() : null;
  const showUser = !!user || !!cachedProfile;
  signinBtn.classList.toggle('hidden', showUser || hinted);
  userBox.classList.toggle('hidden', !showUser);
  if (!showUser) return;

  const name = user
    ? (user.displayName || user.email || 'Signed in')
    : cachedProfile.name;
  const photoURL = user ? user.photoURL : cachedProfile.photoURL;
  const avatar = document.getElementById('nav-user-avatar');
  avatar.referrerPolicy = 'no-referrer';
  const nextSrc = photoURL || initialsAvatar(name);
  if (avatar.getAttribute('src') !== nextSrc) avatar.src = nextSrc;
  const nameEl = document.getElementById('nav-user-name');
  if (nameEl.textContent !== name) nameEl.textContent = name;
}


// ---------------------------------------------------------------------------
// Language toggle (button lives in panel.html). Pages don't need any code for it.
// A page may define window.setLanguage(lang) to re-render its own dynamic
// content; it is called if present. A 'aurora:langchange' event is also fired.
// ---------------------------------------------------------------------------
function syncLangButton() {
  const langText = document.getElementById('lang-text');
  if (langText) langText.textContent = currentLang() === 'en' ? '繁體中文' : 'English';
}

function applyLanguageEverywhere(lang) {
  localStorage.setItem('aurora_lang', lang);
  document.documentElement.lang = lang === 'zh' ? 'zh-Hant' : 'en';
  // A page's own setLanguage already walks every .i18n node (panel and popups included),
  // so the shared pass only runs for pages that do not define one.
  if (typeof window.setLanguage === 'function') window.setLanguage(lang);
  else applyLanguage(document);
  syncLangButton();
  refreshInfo();
  window.dispatchEvent(new CustomEvent('aurora:langchange', { detail: { lang } }));
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const htmlRoot = document.documentElement;
const isLite = () => htmlRoot.classList.contains('fx-lite');

const LANG_OUT_MS = 150;
const LANG_IN_MS = 420;
const LANG_EASE_IN = 'cubic-bezier(0.4, 0, 1, 1)';
const LANG_EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
const LANG_TARGETS = '.wrap, .page-container, main, #news-content, .header-section, footer';
let langBusy = false;

// Page regions that change with the language, minus any region nested inside another
// (so a fade is never applied twice to the same pixels).
function langRegions() {
  const found = Array.from(document.querySelectorAll(LANG_TARGETS));
  return found.filter(node => !found.some(other => other !== node && other.contains(node)));
}

// Fade the content out, swap the text while it is invisible, then fade it back in
// with a short upward settle. Only opacity and transform are animated, so the whole
// transition runs on the compositor and never repaints the page or the video.
function switchLanguage() {
  if (langBusy) return;
  const next = currentLang() === 'en' ? 'zh' : 'en';

  if (reducedMotion.matches || typeof Element.prototype.animate !== 'function') {
    applyLanguageEverywhere(next);
    return;
  }

  langBusy = true;
  htmlRoot.classList.add('fx-lang-busy');

  const lite = isLite();
  const rise = lite ? 0 : 10;
  const regions = langRegions().map(node => ({ node, move: true }));
  const nav = document.querySelector('.nav-links');
  if (nav) regions.push({ node: nav, move: false });

  const frame = (opacity, y, move) => (move ? { opacity, transform: `translate3d(0, ${y}px, 0)` } : { opacity });
  const outs = regions.map(({ node, move }) => node.animate(
    [frame(1, 0, move), frame(0, -rise / 2, move)],
    { duration: LANG_OUT_MS, easing: LANG_EASE_IN, fill: 'forwards' }
  ));

  const button = document.getElementById('lang-btn');
  const icon = button?.querySelector('.lang-icon');
  const label = document.getElementById('lang-text');
  if (icon && !lite) {
    icon.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 620, easing: LANG_EASE_OUT });
  }

  setTimeout(() => {
    applyLanguageEverywhere(next);

    const ins = regions.map(({ node, move }) => {
      const anim = node.animate(
        [frame(0, rise, move), frame(1, 0, move)],
        { duration: LANG_IN_MS, easing: LANG_EASE_OUT }
      );
      return anim;
    });
    outs.forEach(anim => anim.cancel());

    if (label) {
      label.animate(
        [{ opacity: 0, transform: 'translate3d(0, 6px, 0)' }, { opacity: 1, transform: 'translate3d(0, 0, 0)' }],
        { duration: 320, easing: LANG_EASE_OUT }
      );
    }

    const done = () => {
      langBusy = false;
      htmlRoot.classList.remove('fx-lang-busy');
    };
    if (ins.length && ins[0].finished) ins[0].finished.then(done, done);
    else setTimeout(done, LANG_IN_MS);
  }, LANG_OUT_MS);
}

// ---------------------------------------------------------------------------
// Background video: always playing. The file is a short, seamlessly looping,
// keyframe-dense H.264 clip, so playback never needs throttling. This only
// makes sure it starts as early as possible and recovers if a browser pauses it
// (autoplay policies, low-power mode, a page script) without fighting the page.
// ---------------------------------------------------------------------------
function wireBackgroundVideo() {
  const video = document.getElementById('bg-video');
  if (!video) return;

  video.muted = true;
  video.defaultMuted = true;
  video.loop = true;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.disableRemotePlayback = true;
  video.setAttribute('aria-hidden', 'true');
  video.tabIndex = -1;

  let resumeTimer = 0;
  const tryPlay = () => {
    if (document.visibilityState !== 'visible' || !video.paused || video.ended) return;
    const attempt = video.play();
    if (attempt && attempt.catch) attempt.catch(() => {});
  };
  const scheduleResume = () => {
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(tryPlay, 120);
  };

  tryPlay();
  video.addEventListener('canplay', tryPlay);
  video.addEventListener('loadeddata', tryPlay);
  video.addEventListener('pause', scheduleResume);
  video.addEventListener('stalled', scheduleResume);
  video.addEventListener('suspend', scheduleResume);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tryPlay(); });

  // Some mobile browsers refuse autoplay until the first gesture.
  const onGesture = () => {
    tryPlay();
    ['pointerdown', 'touchstart', 'keydown', 'scroll'].forEach(type => window.removeEventListener(type, onGesture));
  };
  ['pointerdown', 'touchstart', 'keydown', 'scroll'].forEach(type => window.addEventListener(type, onGesture, { passive: true }));
}

// ---------------------------------------------------------------------------
// Mount navigation panel + background
// ---------------------------------------------------------------------------
async function mountPanel() {
  const mountPoint = document.getElementById('panel-container');
  const panelHtml = await panelFetchPromise;
  if (!mountPoint || !panelHtml) return;

  mountPoint.innerHTML = panelHtml;
  applyLanguage(mountPoint);

  // Highlight the active route (handles both clean URLs like /news and /news.html)
  const normalisePage = (value) => {
    const clean = String(value || '').split('/').pop().replace(/\.html$/i, '').toLowerCase();
    return clean || 'index';
  };
  const currentPage = normalisePage(window.location.pathname);
  const navLinks = mountPoint.querySelectorAll('.nav-links a[data-page]');
  navLinks.forEach(link => link.classList.toggle('active', normalisePage(link.getAttribute('data-page')) === currentPage));
  const dropdown = mountPoint.querySelector('#info-dropdown');
  const dropdownToggle = mountPoint.querySelector('#info-dropdown-toggle');
  // In the mobile drawer, start expanded when the current page lives under "Info".
  // On desktop the menu is a floating panel, so it only opens on hover/click.
  if (dropdown?.querySelector('a.active') && window.matchMedia('(max-width: 1024px)').matches) dropdown.classList.add('open');
  dropdownToggle?.addEventListener('click', () => {
    const open = dropdown.classList.toggle('open');
    dropdownToggle.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', event => {
    if (!dropdown?.contains(event.target)) {
      dropdown?.classList.remove('open');
      dropdownToggle?.setAttribute('aria-expanded', 'false');
    }
  });
  dropdown?.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      dropdown.classList.remove('open');
      dropdownToggle?.setAttribute('aria-expanded', 'false');
      dropdownToggle?.focus();
    }
  });

  // Mobile hamburger drawer
  const hamburger = mountPoint.querySelector('#hamburger-btn');
  const drawer = mountPoint.querySelector('#nav-links');
  const overlay = mountPoint.querySelector('#nav-overlay');

  const setMenu = (open) => {
    drawer?.classList.toggle('active', open);
    hamburger?.classList.toggle('open', open);
    overlay?.classList.toggle('active', open);
  };
  hamburger?.addEventListener('click', () => setMenu(!drawer.classList.contains('active')));
  overlay?.addEventListener('click', () => setMenu(false));
  navLinks.forEach(link => link.addEventListener('click', () => setMenu(false)));

  // Sign-in / sign-out
  const signInButton = document.getElementById('nav-signin-btn');
  signInButton?.addEventListener('click', () => AuroraAuth.signIn());
  ['pointerenter', 'touchstart', 'focus'].forEach(type => signInButton?.addEventListener(type, () => { loadFirebase().catch(() => {}); }, { once: true, passive: true }));
  document.getElementById('nav-signout-btn')?.addEventListener('click', () => AuroraAuth.signOut());
  updateNavAuthUI(currentUser);
  watchUnreadNews(currentUser);

  // Language toggle
  document.getElementById('lang-btn')?.addEventListener('click', switchLanguage);
  syncLangButton();
}

async function mountInfo() {
  const infoHtml = await infoFetchPromise;
  if (!infoHtml) return;
  const infoMount = document.createElement('div');
  infoMount.id = 'info-container';
  infoMount.innerHTML = infoHtml;
  document.body.appendChild(infoMount);
  applyLanguage(infoMount);
  // The floating info button comes from panel.html, so wait for it to be mounted.
  await panelFetchPromise;
  initInfo(infoMount, document.getElementById('info-btn'));
}

// Pages hide their text until this class is set, so the background is always
// on screen first and the content then fades in over it.
function markBackgroundReady() {
  if (document.body.classList.contains('bg-ready')) return;
  requestAnimationFrame(() => document.body.classList.add('bg-ready'));
}

function whenBackgroundReady(video) {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    markBackgroundReady();
  };
  setTimeout(finish, 1800);
  if (video.readyState >= 2) { finish(); return; }
  video.addEventListener('loadeddata', finish, { once: true });
  video.addEventListener('canplay', finish, { once: true });
  const posterUrl = video.getAttribute('poster');
  if (posterUrl) {
    const img = new Image();
    img.onload = () => (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(finish);
    img.onerror = () => {};
    img.src = posterUrl;
  }
}

async function mountBackground() {
  const bgMountPoint = document.getElementById('background-container');
  const backgroundHtml = await backgroundFetchPromise;
  if (!bgMountPoint || !backgroundHtml) { markBackgroundReady(); return; }
  bgMountPoint.innerHTML = backgroundHtml;
  wireBackgroundVideo();
  const video = document.getElementById('bg-video');
  if (video) whenBackgroundReady(video); else markBackgroundReady();
}

function loadPanel() {
  if (typeof window.setLanguage !== 'function') {
    document.documentElement.lang = currentLang() === 'zh' ? 'zh-Hant' : 'en';
    applyLanguage(document);
  }
  mountBackground();
  mountPanel();
  mountInfo();
  initConsentBanner();
  initTelemetry();
}

// Cheap hint, safe to run immediately: the API host is contacted by analytics on every page.
function preconnectApi() {
  if (document.head.querySelector('link[rel="preconnect"][href="' + API_BASE + '"]')) return;
  const link = document.createElement('link');
  link.rel = 'preconnect';
  link.href = API_BASE;
  link.crossOrigin = '';
  document.head.appendChild(link);
}

// Everything below is optional warm-up and only runs once the page is idle.
function warmUp() {
  if (canPrefetch()) {
    ['js/news-page.js', 'js/photos-page.js'].forEach(href => {
      if (document.head.querySelector('link[rel="modulepreload"][href="' + href + '"]')) return;
      const link = document.createElement('link');
      link.rel = 'modulepreload';
      link.href = href;
      document.head.appendChild(link);
    });
  }
  runWhenQuiet(() => { loadFirebase().catch(() => {}); }, { quietMs: 600, timeout: 10000 });
}

purgeOldComponents();
preconnectApi();
// A returning signed-in visitor needs Firebase right away; don't wait for idle time.
if (readAuthHint() === true) loadFirebase().catch(() => {});
afterPageLoad(() => runWhenIdle(warmUp, 2000));

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', loadPanel);
} else {
  loadPanel();
}