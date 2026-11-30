import { verifyRequestAppCheck } from './_lib/app-check.js';
// GET  /api/support?device=<id> -> { ok, remainingMs }   (cooldown left for this visitor)
// POST /api/support?device=<id> -> records one support vote
//
// The 10-minute cooldown is enforced per DEVICE (a random id the browser
// generates and keeps, sent as ?device=...) and, when the visitor is signed in
// (Authorization: Bearer <Firebase ID token>), per ACCOUNT as well.
//
//  - Anonymous visitor  -> only the device cooldown applies.
//  - Signed-in visitor  -> BOTH must be clear. Signing in does not dodge a
//                          device cooldown, and using another device does not
//                          dodge an account cooldown.
//
// Each successful vote also writes one short-lived record to `supportLogs`
// containing the visitor's IP address and device details, AES-256-GCM
// encrypted with SUPPORT_ENCRYPTION_KEY (Vercel env). Records are kept
// permanently and are never expired or purged by this code.
// scripts/decrypt-support-ip.js is the only way to read them.
//
// The device id used for the cooldown is only ever stored as a keyed hash.
// A signed-in vote also stores the account's email so admins can see who
// supported.
import { FieldValue } from 'firebase-admin/firestore';
import { getServices } from './_lib/firebase.js';
import { guard, body, hashIp, clientIp, bearerToken } from './_lib/http.js';
import { verifySchoolUser } from './_lib/auth.js';
import { encryptField } from './_lib/crypto.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';

const COOLDOWN_MS = 10 * 60 * 1000;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const IP_COOLDOWN_KEY_PREFIX = 'ip_';

const remainingMs = (data) => {
  const last = data?.lastClickAt?.toMillis?.() ?? 0;
  return Math.max(0, last + COOLDOWN_MS - Date.now());
};

function getDeviceId(req) {
  const raw =
    req.query?.device ??
    new URL(req.url, 'http://localhost').searchParams.get('device');
  return typeof raw === 'string' && DEVICE_ID_RE.test(raw) ? raw : null;
}

const clip = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, '').slice(0, max) : null);

function collectDeviceInfo(req) {
  const sent = body(req);
  const hints = sent.deviceInfo && typeof sent.deviceInfo === 'object' ? sent.deviceInfo : {};
  return {
    userAgent: clip(req.headers['user-agent'], 400),
    model: clip(hints.model, 80),
    platform: clip(hints.platform, 40),
    platformVersion: clip(hints.platformVersion, 40),
    mobile: typeof hints.mobile === 'boolean' ? hints.mobile : null,
    language: clip(req.headers['accept-language'], 80)
  };
}

// Anonymous visitors may vote. A supplied token is only used to attribute the
// vote to a verified Google account on the school domain; a missing, expired,
// revoked or non-school token (for example an admin signed in with a personal
// account in the same browser) is ignored and the visitor votes anonymously
// under the device and IP cooldowns.
async function getUser(req) {
  if (!req.headers.authorization) return { user: null };
  const token = bearerToken(req);
  const decoded = token ? await verifySchoolUser(token) : null;
  return decoded
    ? { user: { uid: decoded.uid, email: decoded.email ?? null } }
    : { user: null };
}

export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  res.setHeader('Content-Type', 'application/json');

  try {
    const { db } = getServices();
    const ipIdentity = hashIp(clientIp(req));
    const readQuota = await takeRateLimit(db, RATE_LIMITS.supportRead, ipIdentity);
    if (!readQuota.allowed) {
      res.setHeader('Retry-After', String(readQuota.retryAfterSeconds));
      return res.status(429).json({ ok: false, error: 'Too many requests. Try again shortly.' });
    }

    const deviceId = getDeviceId(req);
    if (!deviceId) {
      return res.status(400).json({ ok: false, error: 'Missing or invalid device id.' });
    }

    const { user } = await getUser(req);

    const deviceRef = db.collection('supporters').doc(`device_${hashIp(`device:${deviceId}`)}`);
    const accountRef = user ? db.collection('supporters').doc(`user_${user.uid}`) : null;
    const ipRef = db.collection('supporterIpCooldowns').doc(`${IP_COOLDOWN_KEY_PREFIX}${hashIp(clientIp(req))}`);

    if (req.method === 'GET') {
      const [deviceSnap, accountSnap, ipSnap] = await Promise.all([
        deviceRef.get(),
        accountRef ? accountRef.get() : null,
        ipRef.get(),
      ]);
      const remaining = Math.max(
        remainingMs(deviceSnap.data()),
        accountSnap ? remainingMs(accountSnap.data()) : 0,
        remainingMs(ipSnap.data())
      );
      return res.status(200).json({ ok: true, remainingMs: remaining });
    }

    const voteQuota = await takeRateLimit(db, RATE_LIMITS.supportVote, ipIdentity);
    if (!voteQuota.allowed) {
      res.setHeader('Retry-After', String(voteQuota.retryAfterSeconds));
      return res.status(429).json({ ok: false, error: 'Too many support attempts. Try again shortly.' });
    }

    const counterRef = db.collection('counters').doc('supportCounter');
    const logRef = db.collection('supportLogs').doc();

    // The encrypted audit log is a safeguard, not a prerequisite for voting.
    // If the encryption key is missing or malformed, the vote is still counted
    // (the cooldowns are enforced by hashed ids) and no log is written, so the
    // visitor never sees an error and no plaintext IP is ever stored.
    let ipEnc = null;
    let deviceEnc = null;
    try {
      ipEnc = encryptField(clientIp(req));
      deviceEnc = encryptField(JSON.stringify(collectDeviceInfo(req)));
    } catch (encryptionError) {
      console.error('support log skipped - fix SUPPORT_ENCRYPTION_KEY on Vercel:', encryptionError.message);
    }

    const result = await db.runTransaction(async (tx) => {
      // All reads must come before any writes in a transaction.
      const deviceSnap = await tx.get(deviceRef);
      const accountSnap = accountRef ? await tx.get(accountRef) : null;
      const ipSnap = await tx.get(ipRef);

      const remaining = Math.max(
        remainingMs(deviceSnap.data()),
        accountSnap ? remainingMs(accountSnap.data()) : 0,
        remainingMs(ipSnap.data())
      );
      if (remaining > 0) return { ok: false, remainingMs: remaining };

      // The device doc's `clicks` is what adds up to the public total; the
      // account doc is a per-account cooldown + display record (the admin page
      // ignores its clicks when adjusting the counter on delete).
      tx.set(
        deviceRef,
        {
          type: 'device',
          clicks: FieldValue.increment(1),
          lastClickAt: FieldValue.serverTimestamp(),
          ...(user ? { lastUid: user.uid, lastEmail: user.email } : {}),
        },
        { merge: true }
      );

      if (accountRef) {
        tx.set(
          accountRef,
          {
            type: 'account',
            uid: user.uid,
            email: user.email,
            clicks: FieldValue.increment(1),
            lastClickAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }

      tx.set(
        ipRef,
        {
          type: 'ip-cooldown',
          lastClickAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      if (ipEnc && deviceEnc) {
        tx.set(logRef, {
          ipEnc,
          deviceEnc,
          uid: user ? user.uid : null,
          email: user ? user.email : null,
          createdAt: FieldValue.serverTimestamp()
        });
      }

      tx.set(counterRef, { count: FieldValue.increment(1) }, { merge: true });
      return { ok: true, remainingMs: COOLDOWN_MS };
    });

    return res.status(result.ok ? 200 : 429).json(result);
  } catch (err) {
    console.error('support error:', err);
    return res.status(500).json({ ok: false, error: 'Something went wrong.' });
  }
}