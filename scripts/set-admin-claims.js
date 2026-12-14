import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import os from 'node:os';
import path from 'node:path';
import { assertCanBeAdmin, changeAccess } from '../api/_lib/admin-access.js';

const args = process.argv.slice(2);
const revoke = args[0] === '--revoke';
const email = (revoke ? args[1] : args[0])?.trim().toLowerCase();

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  process.stderr.write(
    'Usage: node scripts/set-admin-claims.js <approved-email>\n' +
    '       node scripts/set-admin-claims.js --revoke <approved-email>\n' +
    'Grants the "administrator" permission (every admin panel, plus adding and removing admins).\n' +
    'Admins with limited panels are added and removed from the Admins panel of the admin page.\n' +
    '--revoke removes all admin access from the account, whatever its permission.\n' +
    'Every change is recorded in the Admins panel activity log.\n' +
    'Uses credentials/service-account.json for Firebase Admin initialization.\n'
  );
  process.exit(2);
}

try {
  const serviceAccountPath = path.join(process.cwd(), 'credentials/service-account.json');
  const app = getApps()[0] ?? initializeApp({ credential: cert(serviceAccountPath) });
  const auth = getAuth(app);
  const db = getFirestore(app);

  const user = await auth.getUserByEmail(email);
  const claims = user.customClaims || {};
  const runBy = os.userInfo().username;
  const actor = { uid: '', email: '', name: `Offline script (${runBy})`, source: 'offline-script', runBy };

  if (revoke) {
    if (claims.admin !== true) {
      process.stdout.write(`${email} is not an admin. Nothing changed.\n`);
    } else {
      await changeAccess({ auth, db, actor, action: 'admin.offline.revoke', user, access: null, revokeSessions: true });
      process.stdout.write(`Revoked all admin access for ${email} and recorded it in the activity log. Their sessions were revoked.\n`);
    }
  } else {
    assertCanBeAdmin(user);
    if (claims.admin === true && claims.administrator === true) {
      process.stdout.write(`${email} is already an administrator. Nothing changed.\n`);
    } else {
      await changeAccess({ auth, db, actor, action: 'admin.offline.grant', user, access: { administrator: true }, revokeSessions: false });
      process.stdout.write(`Granted the administrator permission to ${email} and recorded it in the activity log. The user must sign out, sign in again, and refresh the ID token.\n`);
    }
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(2);
}