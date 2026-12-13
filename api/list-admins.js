import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, body, bearerToken, clientIp } from './_lib/http.js';
import { collectStatus } from './_lib/status.js';
import { isCronRequest, recordSample, readHistory } from './_lib/history.js';
import { verifiedAdmin } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';
import { isQuotaError, sendQuotaUnavailable } from './_lib/quota.js';

// Lists every Firebase account that carries the `admin: true` custom claim.
// Admins only: the caller is verified through the same Firestore-rules check
// the other admin APIs use. GET is read-only; grant or revoke with
// scripts/set-admin-claims.js. POST recomputes the download-actions counter
// (kept in this file to stay within the Hobby plan's 12 function limit).
const BACKFILL_PAGE_SIZE = 500;

async function backfillDownloadActions(db, apply) {
  const logs = db.collection('photoDownloadLogs');
  const actions = new Set();
  const accounts = new Set();
  let photos = 0;
  let withoutBatch = 0;
  let last = null;

  for (;;) {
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

export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;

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

  if (!(await verifyRequestAppCheck(req, res))) return;

  try {
    const authStartedAt = Date.now();
    const caller = await verifiedAdmin(bearerToken(req));
    if (!caller) return res.status(403).json({ error: 'Admins only.' });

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

    const { auth, db } = getServices();
    if (req.method === 'POST') {
      return res.status(200).json(await backfillDownloadActions(db, body(req)?.apply === true));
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
        admins.push({
          uid: u.uid,
          email: u.email || '',
          displayName: u.displayName || '',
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
    if (err?.code === 'CONCURRENT_CHANGE') return res.status(409).json({ error: err.message });
    if (isQuotaError(err) || err?.code === 'FIRESTORE_TIMEOUT') return sendQuotaUnavailable(res, 'The admin list is unavailable.');
    return res.status(500).json({ error: 'Could not load admins.' });
  }
}