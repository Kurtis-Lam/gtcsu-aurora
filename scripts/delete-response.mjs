// Deletes form responses from your own computer, together with the files that
// student uploaded in Firebase Storage. The student can then submit the form again.
//
// Usage:
//   node scripts/delete-response.mjs --forms                     list forms and their IDs
//   node scripts/delete-response.mjs --list <formId>             list responses and their IDs
//   node scripts/delete-response.mjs R-1A2B3C4D5E6F [R-...]      delete one or more responses
//   node scripts/delete-response.mjs --backfill                  give older responses an ID
//
// Options:
//   --dry-run      show what would be deleted without changing anything
//   --yes          do not ask for confirmation
//   --keep-files   leave the uploaded files in Firebase Storage
//
// Uses credentials/service-account.json.

import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { initializeFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import path from 'node:path';

const ID_RE = /^R-[0-9A-F]{12}$/;
const FLAGS = ['--forms', '--list', '--backfill', '--dry-run', '--yes', '--keep-files'];

function fail(message) {
    process.stderr.write(`${message}\n`);
    process.exit(2);
}

const argv = process.argv.slice(2);
const unknown = argv.find((arg) => arg.startsWith('--') && !FLAGS.includes(arg));
if (unknown) fail(`Unknown option ${unknown}`);
const has = (flag) => argv.includes(flag);
const values = argv.filter((arg) => !arg.startsWith('--'));

const serviceAccountPath = path.join(process.cwd(), 'credentials/service-account.json');
const account = JSON.parse(readFileSync(serviceAccountPath, 'utf8'));
const bucketName = process.env.FIREBASE_STORAGE_BUCKET || `${account.project_id}.firebasestorage.app`;
const app = getApps()[0] ?? initializeApp({ credential: cert(account), storageBucket: bucketName });
const db = initializeFirestore(app, { preferRest: true });
const bucket = getStorage(app).bucket(bucketName);

const when = (value) => value?.toDate?.().toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong' }) || '—';

async function listForms() {
    const forms = await db.collection('forms').get();
    for (const form of forms.docs) {
        console.log(`${form.id}  ${String(form.data().responseCount || 0).padStart(5)} responses  ${form.data().title || ''}`);
    }
}

async function listResponses(formId) {
    const responses = await db.collection('forms').doc(formId).collection('responses').orderBy('submittedAt').get();
    if (responses.empty) console.log('No responses found.');
    for (const response of responses.docs) {
        const data = response.data();
        console.log(`${data.responseId || '(no id, run --backfill)'}  ${when(data.submittedAt)}  ${data.name || ''} <${data.email || ''}>`);
    }
}

async function backfill() {
    const forms = await db.collection('forms').get();
    let added = 0;
    for (const form of forms.docs) {
        const responses = await form.ref.collection('responses').get();
        for (const response of responses.docs) {
            if (response.data().responseId) continue;
            if (!has('--dry-run')) await response.ref.update({ responseId: `R-${randomBytes(6).toString('hex').toUpperCase()}` });
            added += 1;
        }
    }
    console.log(`${has('--dry-run') ? 'Would add' : 'Added'} ${added} response ID${added === 1 ? '' : 's'}.`);
}

async function findResponses(ids) {
    const forms = await db.collection('forms').get();
    const found = [];
    for (const form of forms.docs) {
        for (let start = 0; start < ids.length; start += 30) {
            const matches = await form.ref.collection('responses').where('responseId', 'in', ids.slice(start, start + 30)).get();
            for (const response of matches.docs) found.push({ form, response });
        }
    }
    return found;
}

async function deleteUploads(formId, uid) {
    const prefix = `aurora/forms/${formId}/${uid}/`;
    for (const target of [prefix, `aurora/forms-variants/thumb/${prefix}`, `aurora/forms-variants/view/${prefix}`]) {
        await bucket.deleteFiles({ prefix: target, force: true });
    }
}

async function deleteResponse(form, response) {
    await db.runTransaction(async (transaction) => {
        const [formSnap, responseSnap] = await transaction.getAll(form.ref, response.ref);
        if (!responseSnap.exists) return;
        transaction.delete(response.ref);
        if (formSnap.exists) {
            transaction.update(form.ref, { responseCount: Math.max(0, (Number(formSnap.data().responseCount) || 0) - 1) });
        }
    });
}

async function remove(ids) {
    const invalid = ids.find((id) => !ID_RE.test(id));
    if (invalid) fail(`${invalid} is not a response ID (expected R- followed by 12 characters).`);
    const found = await findResponses(ids);
    const missing = ids.filter((id) => !found.some(({ response }) => response.data().responseId === id));
    if (missing.length) console.log(`Not found: ${missing.join(', ')}`);
    if (!found.length) return;

    for (const { form, response } of found) {
        const data = response.data();
        console.log(`${data.responseId}  ${data.name || ''} <${data.email || ''}>  "${form.data().title || form.id}"  ${when(data.submittedAt)}`);
    }
    if (has('--dry-run')) {
        console.log('Dry run: nothing was deleted.');
        return;
    }
    if (!has('--yes')) {
        const prompt = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await prompt.question(`Permanently delete ${found.length} response(s)? Type "delete" to confirm: `);
        prompt.close();
        if (answer.trim() !== 'delete') {
            console.log('Cancelled.');
            return;
        }
    }

    for (const { form, response } of found) {
        if (!has('--keep-files')) await deleteUploads(form.id, response.id);
        await deleteResponse(form, response);
        console.log(`Deleted ${response.data().responseId}`);
    }
}

if (has('--forms')) await listForms();
else if (has('--list')) await listResponses(values[0] || fail('Usage: --list <formId>'));
else if (has('--backfill')) await backfill();
else if (values.length) await remove([...new Set(values.map((value) => value.toUpperCase()))]);
else fail('Nothing to do. See the usage notes at the top of scripts/delete-response.mjs.');
