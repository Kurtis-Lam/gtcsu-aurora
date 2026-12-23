import { API_BASE } from './api-config.js';
import { CONSENT_EVENT, hasAnalyticsConsent } from './consent.js';

const FIREBASE_AUTH_URL = 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';

const VALID_ROUTES = new Set([
  '/', '/aboutus', '/news', '/activities', '/financial', '/schedule',
  '/welfare', '/photos', '/feedbacks', '/forms', '/disclaimer', '/admin-1277'
]);

function normalisePath() {
  let path = (window.location.pathname || '/').toLowerCase().replace(/\.html$/, '');
  if (path === '/index' || path === '') path = '/';
  if (path === '/supportus' || path === '/feedback') path = '/feedbacks';
  if (path.startsWith('/forms/')) path = '/forms';
  return VALID_ROUTES.has(path) ? path : null;
}

function randomId() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

const path = normalisePath();
if (path) {
  const pageviewId = randomId();
  let sessionToken = null;
  let accumulatedMs = 0;
  let engagedSince = document.visibilityState === 'visible' && document.hasFocus() ? Date.now() : null;
  let opened = false;
  let knownUser = null;
  let identitySentFor = null;

  function isEngaged() {
    return document.visibilityState === 'visible' && document.hasFocus();
  }

  function flushEngagedTime() {
    if (engagedSince !== null) {
      accumulatedMs += Date.now() - engagedSince;
      engagedSince = null;
    }
  }

  function refreshEngagementState() {
    const engaged = isEngaged();
    if (engaged && engagedSince === null) engagedSince = Date.now();
    else if (!engaged && engagedSince !== null) flushEngagedTime();
  }

  function currentDurationSeconds() {
    const liveMs = accumulatedMs + (engagedSince !== null ? Date.now() - engagedSince : 0);
    return Math.max(1, Math.round(liveMs / 1000));
  }

  async function send(action, useBeacon = false) {
    if (!opened || !sessionToken) return false;
    const body = JSON.stringify({
      action,
      pageviewId,
      path,
      token: sessionToken,
      durationSeconds: currentDurationSeconds()
    });

    if (useBeacon && navigator.sendBeacon) {
      return navigator.sendBeacon(
        `${API_BASE}/api/pageview`,
        new Blob([body], { type: 'text/plain;charset=UTF-8' })
      );
    }

    try {
      const response = await fetch(`${API_BASE}/api/pageview`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body,
        keepalive: true
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  function retryOpenSession(attempt) {
    if (attempt >= 3) return;
    setTimeout(() => openSession(attempt + 1), 4000 * (attempt + 1) + Math.random() * 2000);
  }

  async function openSession(attempt = 0) {
    try {
      const response = await fetch(`${API_BASE}/api/pageview`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ action: 'open', pageviewId, path }),
        keepalive: true
      });
      if (!response.ok) {
        if ([429, 502, 503, 504].includes(response.status)) retryOpenSession(attempt);
        return;
      }
      const result = await response.json();
      sessionToken = typeof result.token === 'string' ? result.token : null;
      opened = !!sessionToken;
      if (opened) sendIdentity();
    } catch {
      retryOpenSession(attempt);
    }
  }

  // The signed-in account is attached to this pageview as soon as BOTH the
  // session is open and the account is known, whichever happens last.
  async function sendIdentity() {
    const user = knownUser;
    if (!opened || !user || identitySentFor === user.uid) return;
    identitySentFor = user.uid;
    try {
      const token = await user.getIdToken();
      const response = await fetch(`${API_BASE}/api/pageview`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ action: 'identity', pageviewId, sessionToken, idToken: token }),
        keepalive: true
      });
      if (!response.ok) identitySentFor = null;
    } catch {
      identitySentFor = null;
    }
  }

  function updateDuration() {
    if (isEngaged()) return;
    send('update');
  }

  document.addEventListener('visibilitychange', () => {
    refreshEngagementState();
    if (!isEngaged()) updateDuration();
  });
  window.addEventListener('focus', refreshEngagementState);
  window.addEventListener('blur', () => {
    refreshEngagementState();
    updateDuration();
  });

  // One backup write a minute (was every 15 s) keeps Firestore writes within quota;
  // the real duration is still sent on blur and on exit.
  setInterval(() => {
    if (isEngaged()) send('update');
  }, 60000);

  window.addEventListener('pagehide', () => {
    refreshEngagementState();
    send('exit', true);
  });

  let sessionStarted = false;
  function maybeStartSession() {
    if (sessionStarted || !hasAnalyticsConsent()) return;
    sessionStarted = true;
    openSession();
  }

  maybeStartSession();
  window.addEventListener(CONSENT_EVENT, () => {
    if (hasAnalyticsConsent()) maybeStartSession();
  });

  // Identity is attached after the page has finished loading, so Firebase never competes with first paint.
  const watchIdentity = async () => {
    try {
      const [{ onAuthStateChanged }, { auth }] = await Promise.all([
        import(FIREBASE_AUTH_URL),
        import('./firebase-config.js')
      ]);
      onAuthStateChanged(auth, user => {
        knownUser = user || null;
        if (!user) identitySentFor = null;
        sendIdentity();
      });
    } catch {}
  };

  if (document.readyState === 'complete') watchIdentity();
  else window.addEventListener('load', watchIdentity, { once: true });
}