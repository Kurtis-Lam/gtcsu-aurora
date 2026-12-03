import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, bearerToken } from './_lib/http.js';
import { verifiedAdmin } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';
import { isQuotaError, sendQuotaUnavailable } from './_lib/quota.js';

// Lists every Firebase account that carries the `admin: true` custom claim.
// Admins only: the caller is verified through the same Firestore-rules check
// the other admin APIs use. Read-only; grant or revoke with
// scripts/set-admin-claims.js.
export default async function handler(req, res) {
  if (!guard(req, res, 'GET')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  try {
    const caller = await verifiedAdmin(bearerToken(req));
    if (!caller) return res.status(403).json({ error: 'Admins only.' });

    const { auth, db } = getServices();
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
    if (isQuotaError(err) || err?.code === 'FIRESTORE_TIMEOUT') return sendQuotaUnavailable(res, 'The admin list is unavailable.');
    return res.status(500).json({ error: 'Could not load admins.' });
  }
}