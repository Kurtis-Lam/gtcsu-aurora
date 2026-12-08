// Offline helper: mark announcements as "email sent" without sending anything.
// Use it when the emails went out some other way (or a send was cut off and you
// do not want it resent). The admin panel then shows the announcement as Sent.
//
// Usage:
//   node scripts/mark-news-sent.mjs --list                  show announcements, IDs and email status
//   node scripts/mark-news-sent.mjs N-7K3F9Q                mark one announcement as sent
//   node scripts/mark-news-sent.mjs N-7K3F9Q N-A2B3C4       mark several
//   node scripts/mark-news-sent.mjs --all-unsent            mark every published, unsent announcement
//   node scripts/mark-news-sent.mjs --unmark N-7K3F9Q       undo a manual mark (never touches real sends)
//
// An ID can be the announcement code shown in the admin panel (N-XXXXXX), or the
// full document ID. Options:
//   --by "Name"     who to show as the sender (default: "Marked manually (script)")
//   --dry-run       show what would change without writing anything
//   --force         also overwrite a send that is in progress, partial or failed
//
// Uses credentials/service-account.json, like the other scripts in this folder.

import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import path from 'node:path';

const SENDING_LOCK_MS = 10 * 60 * 1000;

// Must match legacyCode() in public/js/admin-news.js: announcements published
// before codes existed use the first characters of their document ID.
const legacyCode = (id) => `N-${String(id).slice(0, 6).toUpperCase()}`;
const codeOf = (id, data) => data.newsCode || legacyCode(id);

function parseArgs(argv) {
  const out = { ids: [], list: false, allUnsent: false, unmark: false, dryRun: false, force: false, by: '' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--list') out.list = true;
    else if (arg === '--all-unsent') out.allUnsent = true;
    else if (arg === '--unmark') out.unmark = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--force') out.force = true;
    else if (arg === '--by') out.by = String(argv[++i] || '').trim();
    else if (arg.startsWith('--')) fail(`Unknown option ${arg}`);
    else out.ids.push(arg.trim());
  }
  return out;
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const args = parseArgs(process.argv.slice(2));
if (!args.list && !args.allUnsent && args.ids.length === 0) args.list = true;
if (args.unmark && (args.list || args.allUnsent)) fail('--unmark needs one or more announcement IDs.');

const serviceAccountPath = path.join(process.cwd(), 'credentials/service-account.json');
const app = getApps()[0] ?? initializeApp({ credential: cert(serviceAccountPath) });
const db = getFirestore(app);

const [newsSnapshot, statusSnapshot] = await Promise.all([
  db.collection('news').get(),
  db.collection('newsEmailStatus').get()
]);
const news = newsSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
const statuses = new Map(statusSnapshot.docs.map((doc) => [doc.id, doc.data()]));

const millis = (value) => value?.toMillis?.() || (value instanceof Date ? value.getTime() : 0);
const stateOf = (item) => {
  const status = statuses.get(item.id);
  if (!status) return 'not sent';
  if (status.status === 'sending' && Date.now() - millis(status.claimedAt) >= SENDING_LOCK_MS) return 'stale lock';
  const label = status.manual ? `${status.status} (manual)` : status.status;
  return label;
};
const dateOf = (item) => {
  const ms = millis(item.publishedAt) || millis(item.updatedAt);
  return ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '—';
};

function printList(items) {
  if (!items.length) {
    process.stdout.write('No announcements found.\n');
    return;
  }
  process.stdout.write(`${'CODE'.padEnd(10)}${'EMAIL'.padEnd(16)}${'PUBLISHED'.padEnd(18)}TITLE\n`);
  for (const item of items) {
    const deleted = item.deleted === true ? ' [deleted]' : '';
    process.stdout.write(`${codeOf(item.id, item).padEnd(10)}${stateOf(item).padEnd(16)}${dateOf(item).padEnd(18)}${item.titleEn || item.titleZh || '(untitled)'}${deleted}\n`);
  }
  process.stdout.write(`\nDocument IDs are accepted too. Run with a code to mark it, e.g. node scripts/mark-news-sent.mjs ${codeOf(items[0].id, items[0])}\n`);
}

function resolve(token) {
  const needle = token.toLowerCase();
  const matches = news.filter((item) => item.id.toLowerCase() === needle || codeOf(item.id, item).toLowerCase() === needle);
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) fail(`No announcement matches "${token}". Run with --list to see the IDs.`);
  return fail(`"${token}" matches ${matches.length} announcements (${matches.map((item) => item.id).join(', ')}). Use the full document ID.`);
}

if (args.list) {
  printList([...news].sort((a, b) => (millis(b.publishedAt) || millis(b.updatedAt)) - (millis(a.publishedAt) || millis(a.updatedAt))));
  process.exit(0);
}

const targets = args.allUnsent
  ? news.filter((item) => item.status === 'published' && item.deleted !== true && !statuses.has(item.id))
  : [...new Map(args.ids.map((token) => { const item = resolve(token); return [item.id, item]; })).values()];

if (!targets.length) {
  process.stdout.write('Nothing to do.\n');
  process.exit(0);
}

let changed = 0;
for (const item of targets) {
  const label = `${codeOf(item.id, item)}  ${item.titleEn || item.titleZh || item.id}`;
  const status = statuses.get(item.id);
  const statusRef = db.collection('newsEmailStatus').doc(item.id);

  if (args.unmark) {
    if (!status) { process.stdout.write(`SKIP    ${label}: no email status to remove.\n`); continue; }
    if (status.manual !== true) { process.stdout.write(`SKIP    ${label}: this was a real send, not a manual mark. It is never undone here.\n`); continue; }
    process.stdout.write(`${args.dryRun ? 'WOULD UNMARK' : 'UNMARKED'}  ${label}\n`);
    if (!args.dryRun) {
      await statusRef.delete();
      await db.collection('news').doc(item.id).collection('logs').add({
        action: 'manual sent mark removed', actorName: args.by || 'Offline script', actorEmail: '', timestamp: new Date()
      });
    }
    changed++;
    continue;
  }

  if (item.status !== 'published') { process.stdout.write(`SKIP    ${label}: not published.\n`); continue; }
  if (status?.status === 'sent') { process.stdout.write(`SKIP    ${label}: already marked as sent.\n`); continue; }
  const sendingNow = status?.status === 'sending' && Date.now() - millis(status.claimedAt) < SENDING_LOCK_MS;
  if (sendingNow && !args.force) { process.stdout.write(`SKIP    ${label}: a send is in progress right now. Wait for it, or use --force.\n`); continue; }
  if (status && !args.force && status.status !== 'failed' && status.status !== 'sending') {
    process.stdout.write(`SKIP    ${label}: has a ${status.status} send. Use --force to mark it as sent anyway.\n`);
    continue;
  }
  if (item.deleted === true) process.stdout.write(`NOTE    ${label}: this announcement is in deleted items.\n`);

  const now = new Date();
  process.stdout.write(`${args.dryRun ? 'WOULD MARK' : 'MARKED'}  ${label}\n`);
  if (!args.dryRun) {
    await statusRef.set({
      newsId: item.id,
      revision: Number(item.revision) || 1,
      status: 'sent',
      manual: true,
      startedAt: Timestamp.fromDate(now),
      completedAt: Timestamp.fromDate(now),
      startedByUid: '',
      startedByEmail: '',
      startedByName: args.by || 'Marked manually (script)',
      updatedAt: Timestamp.fromDate(now)
    });
    await db.collection('news').doc(item.id).collection('logs').add({
      action: 'marked as sent (manual)', actorName: args.by || 'Offline script', actorEmail: '', timestamp: now
    });
  }
  changed++;
}

process.stdout.write(`\n${args.dryRun ? 'Dry run: nothing was written. ' : ''}${changed} announcement${changed === 1 ? '' : 's'} ${args.dryRun ? 'would be ' : ''}${args.unmark ? 'unmarked' : 'marked as sent'}.\n`);