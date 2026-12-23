import { verifyRequestAppCheck } from './_lib/app-check.js';
import { body, bearerToken, clientIp } from './_lib/http.js';
import { route } from './_lib/route.js';
import { collectStatus } from './_lib/status.js';
import { isCronRequest, recordSample, readHistory } from './_lib/history.js';
import { readTelemetryLogs } from './_lib/telemetry-store.js';
import { purgeExpiredData } from './_lib/retention.js';
import { verifiedAdmin, isAdministrator, hasPanel } from './_lib/auth.js';
import { AccessError, accessFromClaims, assertCanBeAdmin, changeAccess, normaliseAccess } from './_lib/admin-claims.js';
import { getServices } from './_lib/firebase.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';
import { isQuotaError, sendQuotaUnavailable } from './_lib/quota.js';

// Admin management. Everything here is kept in this one file to stay within the
// Hobby plan's 12 function limit.
//   GET  ?view=ping|record|status|history   health checks (status/history need the Backend Status panel)
//   GET                                     lists every account with the `admin: true` claim (administrators only)
//   POST { action: 'add' | 'update' | 'remove', ... }   manage limited admins (administrators only, logged)
//   POST { apply? }                         recomputes the download-actions counter (administrators only)
// The `administrator` permission is granted and revoked only with
// scripts/set-admin-claims.js, so it can never be changed from the website.
const BACKFILL_PAGE_SIZE = 500;

async function backfillDownloadActions(db, apply) {
  const logs = db.collection('photoDownloadLogs');
  const actions = new Set();
  const accounts = new Set();
  let photos = 0;
  let withoutBatch = 0;
  let last = null;

  for (; ;) {
    let q = logs.orderBy('__name__').select('uid', 'batchId', 'downloadId').limit(BACKFILL_PAGE_SIZE);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    for (const docSnap of snap.docs) {
      const data = docSnap.data();
      photos += 1;
      if (!data.batchId) withoutBatch += 1;
      accounts.add(String(data.uid || ''));
      actions.add(`${data.uid || ''}|${data.batchId || data.downloadId || docSnap.id}`);
    }
    last = snap.docs[snap.docs.length - 1];
    if (snap.size < BACKFILL_PAGE_SIZE) break;
  }

  const summaryRef = db.collection('photoDownloadStats').doc('summary');
  const before = (await summaryRef.get()).data() || {};
  const result = {
    applied: apply,
    before: {
      totalDownloads: before.totalDownloads ?? null,
      downloadActions: before.downloadActions ?? null,
      uniqueAccounts: before.uniqueAccounts ?? null
    },
    computed: {
      totalDownloads: photos,
      downloadActions: actions.size,
      uniqueAccounts: accounts.size,
      legacyRowsWithoutBatchId: withoutBatch
    }
  };

  if (apply) {
    await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(summaryRef)).data() || {};
      if (Number(current.totalDownloads || 0) !== photos) {
        const err = new Error('Downloads changed while counting; run again.');
        err.code = 'CONCURRENT_CHANGE';
        throw err;
      }
      transaction.set(summaryRef, { downloadActions: actions.size }, { merge: true });
    });
  }
  return result;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MAX_ADD = 20;

// An email with no account yet gets one created for it. Signing in with Google
// later links to that account, so the access is already in place.
async function addAdmin({ auth, db }, actor, email, access) {
  if (!EMAIL_PATTERN.test(email) || email.length > 254) throw new AccessError('Not a valid email address.');
  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (err) {
    if (err?.code !== 'auth/user-not-found') throw err;
    user = await auth.createUser({ email, emailVerified: true });
  }
  if (user.customClaims?.admin === true) throw new AccessError('Already an admin. Use Edit to change access.', 409);
  const neverSignedIn = !user.providerData?.length && user.emailVerified === true && user.disabled !== true;
  if (!neverSignedIn) assertCanBeAdmin(user);
  await changeAccess({ auth, db, actor, action: 'admin.add', user, access, revokeSessions: false });
}

async function manageAdmin(res, { auth, db }, caller, payload) {
  const action = payload.action;
  const actor = { uid: caller.uid, email: caller.email, name: caller.name, source: 'website' };

  if (action === 'add') {
    const list = Array.isArray(payload.emails) ? payload.emails : [];
    const emails = [...new Set(list.map((e) => (typeof e === 'string' ? e.trim().toLowerCase() : '')).filter(Boolean))];
    if (!emails.length) throw new AccessError('Add at least one email address.');
    if (emails.length > MAX_ADD) throw new AccessError(`Add up to ${MAX_ADD} emails at a time.`);
    const access = normaliseAccess(payload);
    const added = [];
    const failed = [];
    for (const email of emails) {
      try {
        await addAdmin({ auth, db }, actor, email, access);
        added.push(email);
      } catch (err) {
        console.error('admin add error:', err?.code || '', err.message);
        failed.push({ email, error: err instanceof AccessError ? err.message : 'Could not add this email.' });
      }
    }
    return res.status(200).json({ ok: true, added, failed });
  }

  if (action !== 'update' && action !== 'remove') throw new AccessError('Unknown action.');
  const uid = typeof payload.uid === 'string' ? payload.uid : '';
  if (!uid || uid.length > 128) throw new AccessError('Choose an admin.');
  if (uid === caller.uid) throw new AccessError('You cannot change your own access.', 403);
  let user;
  try {
    user = await auth.getUser(uid);
  } catch (err) {
    if (err?.code === 'auth/user-not-found') throw new AccessError('That account no longer exists.', 404);
    throw err;
  }
  if (user.customClaims?.admin !== true) throw new AccessError('That account is not an admin.', 404);
  if (user.customClaims.administrator === true) throw new AccessError('Administrators can only be changed with the offline script (scripts/set-admin-claims.js).', 403);

  // Revoking sessions makes the API reject the person's old tokens straight away.
  if (action === 'remove') {
    const result = await changeAccess({ auth, db, actor, action: 'admin.remove', user, access: null, revokeSessions: true });
    return res.status(200).json({ ok: true, access: result.after });
  }
  const access = normaliseAccess(payload);
  const result = await changeAccess({ auth, db, actor, action: 'admin.update', user, access, revokeSessions: true });
  return res.status(200).json({ ok: true, access: result.after });
}

export default route({ methods: ['GET', 'POST'] }, async function handler(req, res) {

  const view = req.method === 'GET' ? req.query?.view : undefined;
  if (view === 'ping') {
    const limit = await takeRateLimit(null, RATE_LIMITS.adminPing, clientIp(req));
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      return res.status(429).json({ ok: false });
    }
    return res.status(200).json({ ok: true, time: Date.now(), region: process.env.VERCEL_REGION || null });
  }

  if (view === 'record') {
    if (!isCronRequest(bearerToken(req))) return res.status(403).json({ error: 'Forbidden' });
    const limit = await takeRateLimit(null, RATE_LIMITS.adminRecord, 'cron');
    if (!limit.allowed) return res.status(429).json({ error: 'Recorded too recently.' });
    try {
      return res.status(200).json({ ok: true, ...(await recordSample()) });
    } catch (err) {
      console.error('status record error:', err?.code || '', err.message);
      return res.status(503).json({ error: 'Could not record the sample.' });
    }
  }

  if (view === 'purge') {
    if (!isCronRequest(bearerToken(req))) return res.status(403).json({ error: 'Forbidden' });
    const limit = await takeRateLimit(null, RATE_LIMITS.adminPurge, 'cron');
    if (!limit.allowed) return res.status(429).json({ error: 'Purged too recently.' });
    try {
      return res.status(200).json({ ok: true, ...(await purgeExpiredData()) });
    } catch (err) {
      console.error('retention purge error:', err?.code || '', err.message);
      return res.status(503).json({ error: 'Could not purge expired data.' });
    }
  }

  // Public status/cron views above intentionally run before App Check;
  // only the authenticated admin-management branch is gated here.
  if (!(await verifyRequestAppCheck(req, res))) return;

  try {
    const authStartedAt = Date.now();
    const caller = await verifiedAdmin(bearerToken(req));
    if (!caller) return res.status(403).json({ error: 'Admins only.' });

    if ((view === 'status' || view === 'history' || view === 'logs') && !hasPanel(caller, 'status')) {
      return res.status(403).json({ error: 'You do not have access to Backend Status.' });
    }
    if (view !== 'status' && view !== 'history' && view !== 'logs' && !isAdministrator(caller)) {
      return res.status(403).json({ error: 'Administrators only.' });
    }

    if (view === 'status') {
      const limit = await takeRateLimit(null, RATE_LIMITS.adminStatus, String(caller.uid));
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        return res.status(429).json({ error: 'Too many status checks. Wait a moment and try again.' });
      }
      return res.status(200).json(await collectStatus({ deep: req.query?.deep === '1', authMs: Date.now() - authStartedAt }));
    }

    if (view === 'history') {
      const limit = await takeRateLimit(null, RATE_LIMITS.adminStatus, String(caller.uid));
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        return res.status(429).json({ error: 'Too many history requests. Wait a moment and try again.' });
      }
      return res.status(200).json(await readHistory(Number(req.query?.days)));
    }

    if (view === 'logs') {
      const limit = await takeRateLimit(null, RATE_LIMITS.adminStatus, String(caller.uid));
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        return res.status(429).json({ error: 'Too many log requests. Wait a moment and try again.' });
      }
      return res.status(200).json(await readTelemetryLogs());
    }

    const { auth, db } = getServices();
    if (req.method === 'POST') {
      const payload = body(req) || {};
      if (payload.action !== undefined) {
        const manageQuota = await takeRateLimit(db, RATE_LIMITS.manageAdmins, String(caller.uid));
        if (!manageQuota.allowed) {
          res.setHeader('Retry-After', String(manageQuota.retryAfterSeconds));
          return res.status(429).json({ error: 'Too many admin changes. Wait a moment and try again.' });
        }
        return await manageAdmin(res, { auth, db }, caller, payload);
      }
      return res.status(200).json(await backfillDownloadActions(db, payload.apply === true));
    }
    const quota = await takeRateLimit(db, RATE_LIMITS.listAdmins, String(caller.uid));
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many admin-list requests.' });
    }
    const admins = [];
    let pageToken;
    do {
      const page = await auth.listUsers(1000, pageToken);
      for (const u of page.users) {
        if (u.customClaims?.admin !== true) continue;
        const access = accessFromClaims(u.customClaims);
        admins.push({
          role: access.role,
          panels: access.role === 'administrator' ? [] : access.panels,
          perms: access.role === 'administrator' ? [] : access.perms,
          // Granted before panels existed: has no access until re-granted with the offline script.
          legacy: access.role === 'limited' && !Array.isArray(u.customClaims.panels),
          uid: u.uid,
          email: u.email || '',
          displayName: u.displayName || '',
          photoURL: u.photoURL || u.providerData.find((p) => p.providerId === 'google.com')?.photoURL || '',
          emailVerified: u.emailVerified === true,
          disabled: u.disabled === true,
          // The Firestore rules need a verified email in addition to the claim.
          active: u.emailVerified === true && u.disabled !== true,
          createdAt: u.metadata?.creationTime || null,
          lastSignInAt: u.metadata?.lastSignInTime || null
        });
      }
      pageToken = page.pageToken;
    } while (pageToken);

    admins.sort((a, b) => a.email.localeCompare(b.email));
    return res.status(200).json({ admins });
  } catch (err) {
    console.error('list-admins error:', err?.code || '', err.message);
    if (err instanceof AccessError) return res.status(err.status).json({ error: err.message });
    if (err?.code === 'CONCURRENT_CHANGE') return res.status(409).json({ error: err.message });
    if (isQuotaError(err) || err?.code === 'FIRESTORE_TIMEOUT') return sendQuotaUnavailable(res, 'The admin list is unavailable.');
    return res.status(500).json({ error: 'Could not load admins.' });
  }
});
