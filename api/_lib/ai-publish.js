import { FieldValue } from 'firebase-admin/firestore';
import { hasPerm } from './auth.js';
import { aiLogEntry, newsCode } from './ai-edit.js';
import { sendNewsEmails } from './news-email.js';
import { RATE_LIMITS, takeRateLimit } from './ratelimit.js';

const CONFIRM_WINDOW_MS = 30 * 60 * 1000;
const BATCH_SIZE = 400;
const NEWS_ID = /^[A-Za-z0-9_-]{1,128}$/;
const FORM_ID = /^[a-z0-9]{12}$/;

const text = (value, max = 128) => String(value ?? '').trim().slice(0, max);

// Publishing and emailing cannot be undone, so they take two steps. The first call
// only records what the admin is being asked to approve and returns a preview. The
// action runs only when a newer message from the same admin arrives and the tool is
// called again for the same item. The model cannot skip this by passing a flag,
// because the record lives on the chat and is checked here.
async function approved({ chat, caller, requestAt }, kind, id) {
    const snapshot = await chat.get();
    const pending = snapshot.data()?.pendingAction;
    const ok = Boolean(pending)
        && pending.kind === kind
        && pending.id === id
        && pending.by === caller.email
        && pending.at < requestAt
        && Date.now() - pending.at < CONFIRM_WINDOW_MS;
    if (ok) {
        await chat.update({ pendingAction: FieldValue.delete() });
        return true;
    }
    await chat.update({ pendingAction: { kind, id, by: caller.email || '', at: Date.now() } });
    return false;
}

const waiting = (what) => `Nothing was ${what} yet. Tell the admin exactly what will happen and ask them to confirm. After they confirm in their next message, call this tool again with the same id.`;

async function publishNews(context, args) {
    const { db, caller } = context;
    const id = text(args.id);
    if (!NEWS_ID.test(id)) return { error: 'Give the id of a draft from list_news.' };
    const draft = await db.collection('newsDrafts').doc(id).get();
    if (!draft.exists) return { error: 'No draft with that id. Only drafts can be published. Check list_news.' };
    const row = draft.data();
    const values = {
        titleEn: text(row.titleEn, 200), bodyEn: text(row.bodyEn, 10000),
        titleZh: text(row.titleZh, 200), bodyZh: text(row.bodyZh, 10000)
    };
    if (Object.values(values).some((value) => !value)) return { error: 'Both language titles and texts must be filled in before publishing.' };

    let formId = null;
    let formTitle = null;
    if (FORM_ID.test(row.formId || '')) {
        const form = await db.collection('forms').doc(row.formId).get();
        if (form.exists) {
            formId = form.id;
            formTitle = form.data().title || '';
        }
    }
    const shownNote = row.newsId
        ? 'Replaces the published announcement it edits. The old version is deleted and no email is sent'
        : 'Goes live on the website. No email is sent';
    const created = { en: { title: values.titleEn, text: values.bodyEn }, zh: { title: values.titleZh, text: values.bodyZh } };

    if (!(await approved(context, 'publish', id))) {
        return {
            needsConfirmation: true,
            note: waiting('published'),
            replacesPublished: Boolean(row.newsId),
            change: { label: 'Ready to publish, waiting for your OK', created, note: `Not published yet. ${shownNote}` }
        };
    }

    const oldRef = row.newsId && NEWS_ID.test(row.newsId) ? db.collection('news').doc(row.newsId) : null;
    const oldSnapshot = oldRef ? await oldRef.get() : null;
    if (oldSnapshot?.exists && oldSnapshot.data().deleted === true) {
        return { error: 'The announcement this draft edits is deleted. Restore it in the News panel first.' };
    }
    const linked = oldRef ? await db.collection('newsDrafts').where('newsId', '==', oldRef.id).get() : { docs: [] };
    const draftRefs = new Map([[draft.id, draft.ref], ...linked.docs.map((doc) => [doc.id, doc.ref])]);
    const logSources = [...(oldSnapshot?.exists ? [oldSnapshot.ref] : []), ...draftRefs.values()];
    const oldLogs = (await Promise.all(logSources.map((ref) => ref.collection('logs').get()))).flatMap((snapshot) => snapshot.docs);

    const articleRef = db.collection('news').doc();
    const first = oldLogs.slice(0, BATCH_SIZE - 2);
    const batch = db.batch();
    batch.set(articleRef, {
        ...values,
        newsCode: await newsCode(db),
        formId,
        formTitle,
        status: 'published',
        deleted: false,
        revision: 1,
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
        publishedAt: FieldValue.serverTimestamp()
    });
    batch.set(articleRef.collection('logs').doc(), aiLogEntry(caller, row.newsId ? 'edited' : 'announced'));
    first.forEach((item) => batch.set(articleRef.collection('logs').doc(), item.data()));
    await batch.commit();
    for (let start = first.length; start < oldLogs.length; start += BATCH_SIZE) {
        const more = db.batch();
        oldLogs.slice(start, start + BATCH_SIZE).forEach((item) => more.set(articleRef.collection('logs').doc(), item.data()));
        await more.commit();
    }
    await Promise.all([...draftRefs.values(), ...(oldSnapshot?.exists ? [oldSnapshot.ref] : [])].map((ref) => db.recursiveDelete(ref)));

    return {
        published: true,
        newsId: articleRef.id,
        note: 'Published on the website. No email was sent. Use send_news_email if the admin wants one.',
        change: { label: 'Announcement published', created, note: 'Live on the website. No email was sent' }
    };
}

async function sendNewsEmail(context, args) {
    const { db, caller } = context;
    const id = text(args.id);
    if (!NEWS_ID.test(id)) return { error: 'Give the id of a published announcement from list_news.' };
    const articleRef = db.collection('news').doc(id);
    const snapshot = await articleRef.get();
    if (!snapshot.exists) return { error: 'No published announcement with that id. Publish the draft first and use the new id.' };
    const article = snapshot.data();
    if (article.status !== 'published' || article.deleted === true) return { error: 'Only published announcements can be emailed.' };
    const status = await db.collection('newsEmailStatus').doc(id).get();
    if (status.data()?.status === 'sent') return { error: 'These emails were already sent and cannot be sent again.' };

    if (!(await approved(context, 'email', id))) {
        const count = (await db.collection('newsSubscriptions').where('subscribed', '==', true).count().get()).data().count;
        return {
            needsConfirmation: true,
            note: waiting('emailed'),
            subscribers: count,
            change: {
                label: 'Ready to email, waiting for your OK',
                after: { title: article.titleEn, text: `This will email ${count} subscriber${count === 1 ? '' : 's'}. An announcement can only be emailed once.` },
                note: 'No email has been sent yet'
            }
        };
    }

    const quota = await takeRateLimit(db, RATE_LIMITS.publishNews, String(caller.uid));
    if (!quota.allowed) return { error: 'The hourly email limit was reached. Try again later.' };
    const nodemailerModule = await import('nodemailer');
    const result = await sendNewsEmails({
        db, admin: caller, newsId: id, article, articleRef,
        nodemailer: nodemailerModule.default || nodemailerModule,
        logEntry: (action) => aiLogEntry(caller, action)
    });
    if (result.status !== 200) return { error: result.body?.error || 'The emails could not be sent.', status: result.body?.status };

    const { total, sent, failed, skipped, deferred, status: finalStatus } = result.body;
    const summary = `${sent} sent, ${failed} failed, ${skipped} skipped${deferred ? `, ${deferred} still to send` : ''}`;
    return {
        done: true,
        total, sent, failed, skipped, deferred, status: finalStatus || 'sent',
        note: deferred ? 'Part of the send is still open. Tell the admin to press Resend in the News panel to finish it.' : 'Finished.',
        change: { label: 'News email sent', after: { title: article.titleEn, text: summary }, note: `${total} subscriber${total === 1 ? '' : 's'}` }
    };
}

const str = { type: 'string' };
const tool = (name, allowed, run, description, properties, required) => ({
    name, allowed, run,
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
});

export const PUBLISH_TOOLS = [
    tool('publish_news', (caller) => hasPerm(caller, 'news.write'), publishNews,
        'Publish a news draft on the website, by the draft id from list_news. Does not send email. The first call only returns a preview and publishes nothing: show the admin what will go live, ask them to confirm, and after they confirm in a new message call this again with the same id.',
        { id: str }, ['id']),
    tool('send_news_email', (caller) => hasPerm(caller, 'news.send'), sendNewsEmail,
        'Email a published announcement to all subscribers, by the announcement id from list_news. An announcement can be emailed only once. The first call only returns the subscriber count and sends nothing: tell the admin who will be emailed, ask them to confirm, and after they confirm in a new message call this again with the same id.',
        { id: str }, ['id'])
];