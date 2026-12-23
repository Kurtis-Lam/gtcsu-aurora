import { FieldValue } from 'firebase-admin/firestore';
import { hasPanel, hasPerm, SCHOOL_DOMAIN } from './auth.js';
import { collectStatus } from './status.js';
import { RETENTION_MONTHS } from './retention.js';
import { EDIT_TOOLS, aiLogEntry } from './ai-edit.js';
import { PUBLISH_TOOLS } from './ai-publish.js';

const ROSTER_CACHE_MS = 10 * 60 * 1000;
const ROSTER_PANELS = ['students', 'downloads', 'forms', 'feedback'];
const HIDDEN_KEYS = /^(uid|ip|ipHash|networkHash|watermarkId|watermarkRef|actorUid)$/i;
let roster = null;

const text = (value, max = 200) => String(value ?? '').slice(0, max);

function plain(value) {
    if (value?.toDate) return value.toDate().toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong' }) + ' HKT';
    if (Array.isArray(value)) return value.map(plain);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).filter(([key]) => !HIDDEN_KEYS.test(key)).map(([key, item]) => [key, plain(item)]));
    }
    return typeof value === 'string' ? value.slice(0, 3000) : value;
}

const millis = (value) => value?.toMillis?.() || 0;
const docsOf = (snapshot) => snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
const newest = (rows, field) => rows.sort((a, b) => millis(b[field]) - millis(a[field]));

async function loadRoster(db) {
    if (roster && Date.now() - roster.at < ROSTER_CACHE_MS) return roster.list;
    const list = docsOf(await db.collection('studentRoster').get());
    roster = { at: Date.now(), list };
    return list;
}

async function findStudents({ db }, { query }) {
    const terms = text(query, 80).toLowerCase().split(/\s+/).filter(Boolean)
        .map((term) => term.split('@')[0].replace(/^s(?=\d{4,}$)/, ''));
    if (!terms.length) return { error: 'Give a name, nickname or student ID.' };
    const matches = (await loadRoster(db)).filter((student) => {
        const haystack = [student.studentId || student.id, student.nameEn, student.nameZh, student.nickname,
        `${student.classCode || ''} ${student.classNo || ''}`, student.classCode && `${student.classCode}${student.classNo || ''}`,
        student.teachers, student.classroom, student.email].join(' ').toLowerCase();
        return terms.every((term) => haystack.includes(term));
    });
    return {
        total: matches.length,
        students: matches.slice(0, 20).map(({ id, ...student }) => ({
            ...student,
            studentId: student.studentId || id,
            email: student.email || `s${student.studentId || id}@${SCHOOL_DOMAIN}`
        }))
    };
}

const emailOf = (value) => {
    const email = text(value, 254).trim().toLowerCase();
    if (email.includes('@')) return email;
    return `s${email.replace(/^s/, '')}@${SCHOOL_DOMAIN}`;
};

async function websiteVisits({ db }, args) {
    const email = emailOf(args.email);
    const rows = newest(docsOf(await db.collection('pageviews').where('userEmail', '==', email).limit(2000).get()), 'timestamp');
    const byPage = {};
    for (const row of rows) byPage[row.path] = (byPage[row.path] || 0) + 1;
    return plain({
        email,
        visits: rows.length,
        totalSeconds: rows.reduce((sum, row) => sum + (Number(row.durationSeconds) || 0), 0),
        firstVisit: rows.at(-1)?.timestamp || null,
        lastVisit: rows[0]?.timestamp || null,
        byPage,
        recent: rows.slice(0, 15).map(({ path, timestamp, durationSeconds }) => ({ path, timestamp, durationSeconds })),
        note: `Only visits made while signed in are linked to a person. Records older than ${RETENTION_MONTHS} months are deleted.`
    });
}

async function photoDownloads({ db }, args) {
    const email = emailOf(args.email);
    const rows = newest(docsOf(await db.collection('photoDownloadLogs').where('email', '==', email).limit(1000).get()), 'eventTime');
    return {
        email,
        totalDownloads: rows.length,
        differentPhotos: new Set(rows.map((row) => row.photoDocId)).size,
        downloads: rows.slice(0, 100).map((row) => ({
            photo: row.photoTitle, folder: row.folderPath, time: row.eventTimeHkt, device: row.device
        })),
        note: `Records older than ${RETENTION_MONTHS} months are deleted.`
    };
}

async function listForms({ db }, { status }) {
    const rows = newest(docsOf(await db.collection('forms').get()), 'updatedAt');
    return rows.filter((form) => !status || form.status === status).slice(0, 100).map((form) => plain({
        id: form.id, title: form.title, description: text(form.description, 160), status: form.status,
        responseCount: form.responseCount, deadline: form.deadline, publishedAt: form.publishedAt
    }));
}

async function getForm({ db }, { formId }) {
    const snapshot = await db.collection('forms').doc(text(formId, 40) || '-').get();
    if (!snapshot.exists) return { error: 'No form with that ID.' };
    return plain({ id: snapshot.id, ...snapshot.data(), link: `https://gtcsu-aurora.web.app/forms/${snapshot.id}` });
}

async function formResponses({ db }, { formId, email }) {
    const target = email ? emailOf(email) : '';
    const forms = formId
        ? [await db.collection('forms').doc(text(formId, 40)).get()].filter((doc) => doc.exists)
        : (await db.collection('forms').limit(100).get()).docs;
    if (!formId && !target) return { error: 'Give a formId, an email, or both.' };
    const results = await Promise.all(forms.map(async (form) => {
        const responses = form.ref.collection('responses');
        const snapshot = await (target ? responses.where('email', '==', target) : responses.limit(100)).get();
        if (snapshot.empty) return null;
        return {
            formId: form.id,
            title: form.data().title,
            questions: form.data().fields,
            responses: snapshot.docs.map((doc) => {
                const { name, email: from, submittedAt, answers } = doc.data();
                return { name, email: from, submittedAt, answers };
            })
        };
    }));
    return plain(results.filter(Boolean));
}

async function listNews({ db }) {
    const [published, drafts] = await Promise.all([db.collection('news').get(), db.collection('newsDrafts').get()]);
    const brief = (row) => ({
        id: row.id, status: row.status, deleted: row.deleted, titleEn: row.titleEn, titleZh: row.titleZh,
        bodyEn: text(row.bodyEn, 600), bodyZh: text(row.bodyZh, 600), updatedAt: row.updatedAt
    });
    return plain({
        published: newest(docsOf(published), 'updatedAt').slice(0, 15).map(brief),
        drafts: newest(docsOf(drafts), 'updatedAt').slice(0, 15).map(brief)
    });
}

async function createNewsDraft({ db, caller }, args) {
    const draft = {
        titleEn: text(args.titleEn, 200).trim(),
        bodyEn: text(args.bodyEn, 8000).trim(),
        titleZh: text(args.titleZh, 200).trim(),
        bodyZh: text(args.bodyZh, 8000).trim()
    };
    if (Object.values(draft).some((value) => !value)) return { error: 'Title and body are required in both languages.' };
    const formId = /^[a-z0-9]{12}$/.test(args.formId || '') ? args.formId : null;
    const ref = await db.collection('newsDrafts').add({
        ...draft,
        formId,
        newsId: null,
        createdAt: FieldValue.serverTimestamp(),
        createdBy: caller.email || '',
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: caller.email || ''
    });
    await ref.collection('logs').add(aiLogEntry(caller, 'draft created'));
    return {
        saved: true,
        draftId: ref.id,
        note: 'Saved as an unpublished draft in the News panel.',
        change: {
            label: 'News draft created',
            created: {
                en: { title: draft.titleEn, text: draft.bodyEn },
                zh: { title: draft.titleZh, text: draft.bodyZh }
            },
            note: 'Saved unpublished in News, Drafts'
        }
    };
}

async function listFeedback({ db }) {
    const snapshot = await db.collection('feedbacks').orderBy('createdAt', 'desc').limit(30).get();
    return plain(docsOf(snapshot));
}

async function galleryFolders({ db }) {
    const snapshot = await db.collection('galleryFolders').get();
    return plain(docsOf(snapshot).map(({ id, name, nameZh, path }) => ({ id, name, nameZh: nameZh || '', path })).slice(0, 200));
}

async function trafficSummary({ db }, args) {
    const days = Math.min(Math.max(Number(args.days) || 7, 1), 30);
    const since = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' })
        .format(new Date(Date.now() - (days - 1) * 86400000));
    const snapshot = await db.collection('pageviews').where('dateStr', '>=', since).select('path', 'dateStr').limit(5000).get();
    const byDay = {};
    const byPage = {};
    for (const doc of snapshot.docs) {
        const { path, dateStr } = doc.data();
        byDay[dateStr] = (byDay[dateStr] || 0) + 1;
        byPage[path] = (byPage[path] || 0) + 1;
    }
    return { since, views: snapshot.size, capped: snapshot.size === 5000, byDay, byPage };
}

const str = { type: 'string' };
const tool = (name, allowed, run, description, properties = {}, required = []) => ({
    name, allowed, run,
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
});
const panel = (key) => (caller) => hasPanel(caller, key);
const perm = (key) => (caller) => hasPerm(caller, key);

const TOOLS = [
    tool('find_students', (caller) => ROSTER_PANELS.some((key) => hasPanel(caller, key)), findStudents,
        'Search the student roster by student ID (s123456), English or Chinese name, nickname, class and number, or teacher.', { query: str }, ['query']),
    tool('get_website_visits', panel('analytics'), websiteVisits,
        'Signed-in website visits of one person, by school email or student ID.', { email: str }, ['email']),
    tool('get_traffic_summary', panel('analytics'), trafficSummary,
        'Site-wide page views per day and per page for the last N days (max 30).', { days: { type: 'integer' } }),
    tool('get_photo_downloads', panel('downloads'), photoDownloads,
        'Photos one person has downloaded, by school email or student ID.', { email: str }, ['email']),
    tool('list_forms', panel('forms'), listForms,
        'List all forms. Match the topic yourself from titles and descriptions.', { status: { type: 'string', enum: ['draft', 'published', 'closed'] } }),
    tool('get_form', panel('forms'), getForm, 'Full content of one form.', { formId: str }, ['formId']),
    tool('get_form_responses', perm('forms.responses'), formResponses,
        'Responses to a form, or every response from one person when email is given.', { formId: str, email: str }),
    tool('list_news', panel('news'), listNews, 'Recent published announcements and drafts.'),
    tool('create_news_draft', perm('news.write'), createNewsDraft,
        'Save one bilingual announcement as an unpublished draft. Body is plain text. Pass formId to attach a form.',
        { titleEn: str, bodyEn: str, titleZh: str, bodyZh: str, formId: str }, ['titleEn', 'bodyEn', 'titleZh', 'bodyZh']),
    tool('list_feedback', panel('feedback'), listFeedback, 'The latest 30 feedback messages.'),
    tool('list_gallery_folders', panel('photos'), galleryFolders, 'Photo gallery folders.'),
    tool('get_backend_status', panel('status'), () => collectStatus({ deep: true }), 'Live health check of the backend and its services.')
];

export const toolsFor = (caller) => [...TOOLS, ...EDIT_TOOLS, ...PUBLISH_TOOLS].filter((item) => item.allowed(caller));