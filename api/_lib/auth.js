import { getServices } from './firebase.js';

export const SCHOOL_DOMAIN = 'gtcollege.edu.hk';

function isSchoolEmail(email) {
  return typeof email === 'string'
    && email.length <= 254
    && /^[^@\s]+@gtcollege[.]edu[.]hk$/i.test(email);
}

async function verifyActiveToken(idToken) {
  if (typeof idToken !== 'string' || idToken.length < 20 || idToken.length > 4096) return null;
  try {
    return await getServices().auth.verifyIdToken(idToken, true);
  } catch {
    return null;
  }
}

// Verifies a Firebase ID token (including revocation and disabled-account
// checks) and returns the decoded token, but only when it belongs to a
// verified Google account on the school domain. Otherwise null.
export async function verifySchoolUser(idToken) {
  const decoded = await verifyActiveToken(idToken);
  if (!decoded) return null;
  const ok =
    decoded.email_verified === true &&
    decoded.firebase?.sign_in_provider === 'google.com' &&
    isSchoolEmail(decoded.email);
  return ok ? decoded : null;
}

// Admins are defined by the signed admin claim plus verified Google-account
// requirements, the same conditions firestore.rules (isAdmin()) enforces. The
// ID token is verified with revocation and disabled-account checks above.
export async function verifiedAdmin(idToken) {
  const decoded = await verifyActiveToken(idToken);
  if (
    !decoded
    || decoded.admin !== true
    || decoded.email_verified !== true
    || decoded.firebase?.sign_in_provider !== 'google.com'
  ) return null;
  return decoded;
}

// Administrators (claim set only by scripts/set-admin-claims.js) see every panel
// and manage admins. Other admins only get the panels and permissions listed in
// their `panels` and `perms` claims. Mirrors hasPanel()/hasPerm() in firestore.rules.
export function isAdministrator(decoded) {
  return decoded?.admin === true && decoded.administrator === true;
}

export function hasPanel(decoded, panel) {
  if (decoded?.admin !== true) return false;
  return decoded.administrator === true || (Array.isArray(decoded.panels) && decoded.panels.includes(panel));
}

export function hasPerm(decoded, perm) {
  if (decoded?.admin !== true) return false;
  return decoded.administrator === true || (Array.isArray(decoded.perms) && decoded.perms.includes(perm));
}

const hasGalleryPanel = (decoded) => hasPanel(decoded, 'photos') || hasPanel(decoded, 'downloads');

// School accounts may use the gallery. Admins get the admin view of it, and
// admins outside the school get in at all, only with a gallery panel.
export async function authenticateGalleryUser(idToken) {
  const school = await verifySchoolUser(idToken);
  if (school) return { decoded: school, admin: hasGalleryPanel(school) };
  const adminDecoded = await verifiedAdmin(idToken);
  return adminDecoded && hasGalleryPanel(adminDecoded) ? { decoded: adminDecoded, admin: true } : null;
}

// School accounts may use Aurora AI (Beta) on the public website. Authorised
// admins with the AI panel may also access it (including admin misuse-tracing).
export async function authenticateAiBetaUser(idToken) {
  const school = await verifySchoolUser(idToken);
  if (school) return { decoded: school, admin: hasPanel(school, 'ai'), school: true };
  const adminDecoded = await verifiedAdmin(idToken);
  return adminDecoded && hasPanel(adminDecoded, 'ai')
    ? { decoded: adminDecoded, admin: true, school: false }
    : null;
}