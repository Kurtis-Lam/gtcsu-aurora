import { Timestamp } from 'firebase-admin/firestore';
import { getServices, withTimeout } from './firebase.js';
import { cloudinaryClient } from './cloudinary-gallery.js';

export const RETENTION_MONTHS = 12;

const BATCH_SIZE = 400;
const TIME_BUDGET_MS = 40 * 1000;
const STEP_TIMEOUT_MS = 15000;
const STATE_COLLECTION = 'retentionState';

const COLLECTIONS = [
    { name: 'pageviews', field: 'timestamp' },
    { name: 'feedbacks', field: 'createdAt' },
    { name: 'feedbackAdminLogs', field: 'createdAt' },
    { name: 'photoAdminLogs', field: 'createdAt' },
    { name: 'formAdminLogs', field: 'createdAt' },
    { name: 'adminAccessLogs', field: 'createdAt' },
    { name: 'photoDownloadLogs', field: 'downloadedAt' },
    { name: 'photoDownloadBatches', field: 'createdAt' },
    { name: 'photoDownloadUsers', field: 'lastDownloadedAt' },
    { name: 'newsReads', field: 'readAt' },
    { name: 'newsDeliveries', field: 'startedAt' }
];

export function retentionCutoff(now = new Date()) {
    const cutoff = new Date(now);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - RETENTION_MONTHS);
    return cutoff;
}

async function deleteOlderThan(query, outOfTime) {
    let deleted = 0;
    while (!outOfTime()) {
        const snapshot = await withTimeout(query.limit(BATCH_SIZE).get(), STEP_TIMEOUT_MS, 'retention query');
        if (snapshot.empty) return { deleted, done: true };
        const batch = query.firestore.batch();
        snapshot.docs.forEach((document) => batch.delete(document.ref));
        await withTimeout(batch.commit(), STEP_TIMEOUT_MS, 'retention delete');
        deleted += snapshot.size;
        if (snapshot.size < BATCH_SIZE) return { deleted, done: true };
    }
    return { deleted, done: false };
}

async function purgeCollections(db, cutoff, outOfTime, report) {
    const stamp = Timestamp.fromDate(cutoff);
    for (const { name, field } of COLLECTIONS) {
        if (outOfTime()) return;
        const result = await deleteOlderThan(db.collection(name).where(field, '<', stamp), outOfTime);
        report[name] = result.deleted;
    }
}

async function purgeNewsLogs(db, cutoff, outOfTime, report) {
    const stamp = Timestamp.fromDate(cutoff);
    const articles = await withTimeout(db.collection('news').select().get(), STEP_TIMEOUT_MS, 'news list');
    let deleted = 0;
    for (const article of articles.docs) {
        if (outOfTime()) break;
        const result = await deleteOlderThan(article.ref.collection('logs').where('timestamp', '<', stamp), outOfTime);
        deleted += result.deleted;
    }
    report['news/logs'] = deleted;
}

function formClosedAt(form, now) {
    const deadline = form.deadline?.toMillis?.();
    if (typeof deadline === 'number' && deadline <= now) return deadline;
    if (form.status === 'closed') return form.updatedAt?.toMillis?.() ?? null;
    return null;
}

async function deleteFormImages(formId) {
    const prefix = `aurora/forms/${formId}/`;
    for (const resourceType of ['image', 'video', 'raw']) {
        let done = false;
        for (let page = 0; page < 20 && !done; page += 1) {
            const result = await withTimeout(
                cloudinaryClient.api.delete_resources_by_prefix(prefix, { type: 'authenticated', resource_type: resourceType }),
                STEP_TIMEOUT_MS,
                'form upload delete'
            );
            done = !result?.partial;
        }
        if (!done) throw new Error(`Form uploads under ${prefix} are not fully deleted yet`);
    }
}

async function purgeForms(db, cutoff, outOfTime, report) {
    const now = Date.now();
    const forms = await withTimeout(
        db.collection('forms').select('deadline', 'status', 'updatedAt').get(),
        STEP_TIMEOUT_MS,
        'form list'
    );
    let responses = 0;
    let formsCleared = 0;
    for (const form of forms.docs) {
        if (outOfTime()) break;
        const closedAt = formClosedAt(form.data(), now);
        if (closedAt === null || closedAt >= cutoff.getTime()) continue;

        const stateRef = db.collection(STATE_COLLECTION).doc(`form_${form.id}`);
        const state = await withTimeout(stateRef.get(), STEP_TIMEOUT_MS, 'retention state');
        if (state.exists && state.data().closedAtMs === closedAt) continue;

        try {
            await deleteFormImages(form.id);
            const result = await deleteOlderThan(form.ref.collection('responses'), outOfTime);
            responses += result.deleted;
            if (!result.done) continue;
            await withTimeout(stateRef.set({ closedAtMs: closedAt, purgedAt: Timestamp.now() }), STEP_TIMEOUT_MS, 'retention state');
            formsCleared += 1;
        } catch (error) {
            console.error('form retention failed for', form.id, error?.message || error);
        }
    }
    report['forms/responses'] = responses;
    report['forms cleared'] = formsCleared;
}

export async function purgeExpiredData() {
    const { db } = getServices();
    const startedAt = Date.now();
    const outOfTime = () => Date.now() - startedAt > TIME_BUDGET_MS;
    const cutoff = retentionCutoff();
    const report = {};

    for (const step of [purgeCollections, purgeNewsLogs, purgeForms]) {
        try {
            await step(db, cutoff, outOfTime, report);
        } catch (error) {
            console.error('retention step failed:', error?.code || '', error?.message || error);
            report.errors = (report.errors || 0) + 1;
        }
    }

    return { cutoff: cutoff.toISOString(), complete: !outOfTime() && !report.errors, deleted: report };
}