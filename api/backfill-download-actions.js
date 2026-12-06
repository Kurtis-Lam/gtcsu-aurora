import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, body, bearerToken } from './_lib/http.js';
import { verifiedAdmin } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { isQuotaError, sendQuotaUnavailable } from './_lib/quota.js';

const PAGE_SIZE = 500;

export default async function handler(req, res) {
  if (!guard(req, res, 'POST')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  try {
    const caller = await verifiedAdmin(bearerToken(req));
    if (!caller) return res.status(403).json({ error: 'Admins only.' });

    const apply = body(req)?.apply === true;
    const { db } = getServices();
    const logs = db.collection('photoDownloadLogs');

    const actions = new Set();
    const accounts = new Set();
    let photos = 0;
    let withoutBatch = 0;
    let last = null;

    for (;;) {
      let q = logs.orderBy('__name__').select('uid', 'batchId', 'downloadId').limit(PAGE_SIZE);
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
      if (snap.size < PAGE_SIZE) break;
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
        const liveTotal = Number(current.totalDownloads || 0);
        if (liveTotal !== photos) {
          const err = new Error('Downloads changed while counting; run again.');
          err.code = 'CONCURRENT_CHANGE';
          throw err;
        }
        transaction.set(summaryRef, { downloadActions: actions.size }, { merge: true });
      });
    }

    return res.status(200).json(result);
  } catch (err) {
    console.error('backfill-download-actions error:', err?.code || '', err.message);
    if (err?.code === 'CONCURRENT_CHANGE') return res.status(409).json({ error: err.message });
    if (isQuotaError(err) || err?.code === 'FIRESTORE_TIMEOUT') return sendQuotaUnavailable(res, 'Backfill is unavailable.');
    return res.status(500).json({ error: 'Could not backfill download actions.' });
  }
}