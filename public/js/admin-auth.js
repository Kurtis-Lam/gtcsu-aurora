import {
  signInWithPopup, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { readAccess } from './admin-panels.js';

/** Owns admin authentication, permission bootstrap and sign-in UI. */
export function initAdminAuth({
  auth, googleProvider, db, Boot,
  setCurrentUser,
  applyAccess, stopListeners, closeNav,
  adminAnalytics, clearPhotoCaches, clearGalleryCache,
  forgetStudentRosterCache, clearAdminStatusHistory,
  resetFirstLoads, getFirstLoads,
  loadAdminFeedbacks, preloadAdminAi, preloadAdminAiBeta, loadStudentRoster,
  startHktClock, uiError, uiAlert
}) {
  const $ = id => document.getElementById(id);
  let authSeq = 0;
  let lastAdminPhotoUid = null;

  async function isAdminUser() {
    try {
      await getDoc(doc(db, 'adminCheck', 'ping'));
      return true;
    } catch (err) {
      if (err.code === 'permission-denied') return false;
      throw err;
    }
  }

  async function checkAdminAccess(user) {
    const result = await user.getIdTokenResult(true);
    const ok = result.claims.admin === true
      && result.claims.email_verified === true
      && result.signInProvider === 'google.com';
    return ok ? result.claims : null;
  }

  function showLogin() {
    setCurrentUser(null);
    $('login-view').classList.remove('hidden');
    $('admin-view').classList.add('hidden');
  }

  function setLoginBusy(busy) {
    const btn = $('google-login-btn');
    btn.disabled = busy;
    const label = $('google-login-label');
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

  onAuthStateChanged(auth, async (user) => {
    const nextPhotoUid = user?.uid || null;
    if (lastAdminPhotoUid !== null && lastAdminPhotoUid !== nextPhotoUid) void clearPhotoCaches();
    if (!nextPhotoUid && lastAdminPhotoUid === null) void clearPhotoCaches();
    lastAdminPhotoUid = nextPhotoUid;
    const seq = ++authSeq;
    const stale = () => seq !== authSeq;
    setCurrentUser(null);
    stopListeners();
    closeNav();

    if (!user) {
      adminAnalytics.clearCache();
      clearGalleryCache();
      forgetStudentRosterCache();
      clearAdminStatusHistory();
      $('admin-view').classList.add('hidden');
      Boot.finish(null, () => { if (seq === authSeq) showLogin(); }, { quick: true, text: 'Ready to sign in.' });
      return;
    }

    $('login-view').classList.add('hidden');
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

    setCurrentUser(user);
    applyAccess(access);
    $('user-name').textContent = user.displayName || 'Admin User';
    $('user-email').textContent = user.email;
    $('user-avatar').src = user.photoURL || 'assets/aurora-logo.png';
    $('admin-view').classList.remove('hidden');
    startHktClock();

    Boot.stage('data');
    resetFirstLoads();
    const loads = getFirstLoads();
    if (access.hasPanel('analytics')) adminAnalytics.load(); else loads.analytics.resolve();
    if (access.hasPanel('feedback')) loadAdminFeedbacks(); else loads.feedback.resolve();
    if (access.hasPanel('ai')) {
      preloadAdminAi({ auth });
      preloadAdminAiBeta({ auth });
    }
    if (['students', 'downloads', 'forms', 'feedback'].some(key => access.hasPanel(key))) {
      loadStudentRoster().catch(() => { });
    }

    const keys = ['analytics', 'feedback'];
    let finished = 0;
    keys.forEach(key => loads[key].promise.then(() => {
      finished += 1;
      Boot.data(finished, keys.length);
    }));
    await Promise.race([
      loads.analytics.promise,
      new Promise(resolve => setTimeout(resolve, 3000))
    ]);
    if (stale()) return;

    const firstName = String(user.displayName || '').trim().split(/\s+/)[0];
    Boot.finish(firstName, null);

    isAdminUser().then(async ok => {
      if (ok || stale()) return;
      showLogin();
      await uiAlert('This Google account is not authorized to access the admin portal.', { title: 'Not authorized', kind: 'error' });
      await signOut(auth);
    }).catch(err => console.warn('Background admin check failed:', err));
  });

  $('google-login-btn').addEventListener('click', async () => {
    const errorBox = $('login-error');
    errorBox.classList.add('hidden');
    setLoginBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') {
        errorBox.textContent = err.code === 'auth/popup-blocked'
          ? 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.'
          : (err.message || 'Google sign-in failed.');
        errorBox.classList.remove('hidden');
      }
    } finally {
      setLoginBusy(false);
    }
  });

  $('signout-btn').addEventListener('click', () => signOut(auth));
}
