import { verifyRequestAppCheck } from './_lib/app-check.js';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { guard, body, bearerToken, clientIp, hashIp } from './_lib/http.js';
import { authenticateGalleryUser } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { getGalleryImage, fetchDownloadSource } from './_lib/cloudinary-gallery.js';
import { embedWatermark, isWatermarkConfigured, WATERMARK_METHOD } from './_lib/watermark.js';
import { acquireProcessingSlot, reserveDownload, settleDownload } from './_lib/download-guard.js';
import { isQuotaError, sendQuotaUnavailable } from './_lib/quota.js';

const CONSENT_VERSION = '2026-12-v1';
const STREAM_CHUNK_BYTES = 64 * 1024;

const LIMIT_MESSAGES = {
  RATE_LIMITED: 'Too many downloads in a short time. Please try again later.',
  USER_DAILY_LIMIT: 'You have reached your download limit for today.',
  SITE_DAILY_LIMIT: 'The gallery has reached its download limit for today.',
  SITE_MONTHLY_LIMIT: 'The gallery has reached its monthly download limit.'
};

function* chunksOf(buffer) {
  for (let offset = 0; offset < buffer.length; offset += STREAM_CHUNK_BYTES) {
    yield buffer.subarray(offset, offset + STREAM_CHUNK_BYTES);
  }
}

function getClientDetails(userAgent = '') {
  const value = String(userAgent).slice(0, 1000);
  const browser = /Edg\//i.test(value) ? 'Edge'
    : /Firefox\//i.test(value) ? 'Firefox'
      : /Chrome\//i.test(value) ? 'Chrome'
        : /Safari\//i.test(value) ? 'Safari'
          : 'Other';
  const device = /iPad|Tablet/i.test(value) ? 'Tablet'
    : /Mobi|Android|iPhone|iPod/i.test(value) ? 'Mobile'
      : value ? 'Desktop or unknown' : 'Unknown';
  return { browser, device };
}

function escapeFilename(value) {
  const safe = String(value || 'aurora-photo').normalize('NFKC').replace(/[^A-Za-z0-9._ -]/g, '_').replace(/[. ]+$/g, '').slice(0, 100);
  return safe || 'aurora-photo';
}

function hongKongTime(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

export default async function handler(req, res) {
  if (!guard(req, res, 'POST')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  let release = null;
  let reservation = null;

  try {
    const session = await authenticateGalleryUser(bearerToken(req));
    if (!session) return res.status(403).json({ error: 'A verified school account is required.' });
    const decoded = session.decoded;

    const { imageId, batchId, consent, consentVersion } = body(req);
    if (typeof imageId !== 'string' || (batchId !== undefined && (typeof batchId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(batchId)))) {
      return res.status(400).json({ error: 'Invalid photo request.' });
    }
    if (consent !== true || consentVersion !== CONSENT_VERSION) {
      return res.status(400).json({ error: 'The download audit notice must be accepted before downloading.', code: 'CONSENT_REQUIRED' });
    }

    const accountHashSecret = process.env.ANALYTICS_HMAC_SECRET;
    if (!accountHashSecret || Buffer.byteLength(accountHashSecret) < 32) {
      return res.status(503).json({ error: 'Photo audit service is not configured.' });
    }

    if (!isWatermarkConfigured()) {
      return res.status(503).json({ error: 'Photo protection service is not configured.' });
    }

    const image = await getGalleryImage(imageId);
    if (!image) return res.status(404).json({ error: 'Photo not found.' });

    const now = new Date();
    const accountHash = crypto.createHmac('sha256', accountHashSecret).update(String(decoded.uid)).digest('hex');
    const { db } = getServices();

    const downloadId = crypto.randomUUID();
    const timeHkt = hongKongTime(now);
    const email = String(decoded.email || 'verified-user').slice(0, 254);
    const watermarkId = downloadId.replace(/-/g, '').slice(0, 16).toLowerCase();
    const watermarkRef = watermarkId.slice(0, 8).toUpperCase();
    release = await acquireProcessingSlot();
    if (!release) {
      res.setHeader('Retry-After', '10');
      return res.status(503).json({ error: 'The server is busy preparing other photos.', code: 'BUSY', retryAfterSeconds: 10 });
    }

    const quota = await reserveDownload(db, { accountHash, admin: session.admin, sourceBytes: image.bytes });
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: LIMIT_MESSAGES[quota.code], code: quota.code, retryAfterSeconds: quota.retryAfterSeconds });
    }
    reservation = quota.reservation;

    let source = await fetchDownloadSource(image);
    const delivered = await embedWatermark(source.buffer, watermarkId);
    source = null;
    release();
    release = null;
    const { browser, device } = getClientDetails(req.headers['user-agent']);
    let networkHash;
    if (process.env.IP_HASH_SECRET) {
      try {
        const address = clientIp(req);
        if (address && address !== 'unknown') networkHash = hashIp(address);
      } catch { }
    }

    const logRef = db.collection('photoDownloadLogs').doc(downloadId);
    const summaryRef = db.collection('photoDownloadStats').doc('summary');
    const photoStatsRef = db.collection('photoDownloadStats').doc(`photo_${image.id}`);
    const userStatsRef = db.collection('photoDownloadUsers').doc(accountHash);
    const batchRef = typeof batchId === 'string' ? db.collection('photoDownloadBatches').doc(`${accountHash.slice(0, 16)}_${batchId}`) : null;
    const log = {
      downloadId,
      batchId: typeof batchId === 'string' ? batchId : null,
      uid: String(decoded.uid || '').slice(0, 128),
      email,
      displayName: String(decoded.name || '').slice(0, 150),
      photoDocId: image.id,
      photoTitle: String(image.title || image.name || 'Untitled').slice(0, 200),
      folderPath: String(image.folderPath || 'Uncategorized').slice(0, 300),
      downloadedAt: FieldValue.serverTimestamp(),
      eventTime: Timestamp.fromDate(now),
      eventTimeHkt: `${timeHkt} HKT`,
      status: 'response-generated',
      action: 'invisible-watermarked-download-generated',
      consentAccepted: true,
      consentVersion: CONSENT_VERSION,
      consentRecordedAt: Timestamp.fromDate(now),
      watermarkMethod: WATERMARK_METHOD,
      watermarkId,
      outputFormat: 'jpg',
      outputBytes: delivered.buffer.length,
      maxWidth: delivered.width,
      browser,
      device,
      watermarkRef,
      ...(networkHash ? { networkHash } : {})
    };

    await db.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(userStatsRef);
      const batchSnap = batchRef ? await transaction.get(batchRef) : null;
      const newAction = !batchSnap || !batchSnap.exists;
      if (batchRef && newAction) transaction.create(batchRef, { createdAt: FieldValue.serverTimestamp() });
      transaction.create(logRef, log);
      transaction.set(summaryRef, {
        totalDownloads: FieldValue.increment(1),
        downloadActions: FieldValue.increment(newAction ? 1 : 0),
        uniqueAccounts: FieldValue.increment(userSnap.exists ? 0 : 1),
        lastDownloadAt: FieldValue.serverTimestamp()
      }, { merge: true });
      transaction.set(photoStatsRef, {
        photoDocId: image.id,
        photoTitle: log.photoTitle,
        folderPath: log.folderPath,
        totalDownloads: FieldValue.increment(1),
        lastDownloadedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      transaction.set(userStatsRef, {
        totalDownloads: FieldValue.increment(1),
        lastDownloadedAt: FieldValue.serverTimestamp()
      }, { merge: true });
    });

    const filename = `${escapeFilename(image.name || image.title || 'aurora-photo').replace(/\.[^.]+$/, '')}-aurora.jpg`;
    await settleDownload(db, reservation, delivered.buffer.length);
    reservation = null;

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.statusCode = 200;
    await pipeline(Readable.from(chunksOf(delivered.buffer), { objectMode: false }), res);
  } catch (err) {
    console.error('photo-download error:', err.message);
    if (res.headersSent) return res.destroy();
    if (isQuotaError(err)) return sendQuotaUnavailable(res, 'Downloads are unavailable.');
    return res.status(502).json({ error: 'Could not prepare the protected download.' });
  } finally {
    release?.();
    if (reservation) await settleDownload(getServices().db, reservation, 0);
  }
}