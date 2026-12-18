import crypto from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { hasPanel, hasPerm } from './auth.js';

const AI_NAME = 'Aurora AI';
const AI_UID = 'aurora-ai';
const HKT_OFFSET_MS = 8 * 3600 * 1000;
const BATCH_SIZE = 400;

export const aiLogEntry = (caller, action) => ({
    action,
    actorName: AI_NAME,
    actorEmail: '',
    requestedBy: caller?.email || '',
    timestamp: FieldValue.serverTimestamp()
});
const NEWS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const LIMITS = {
    title: 200, description: 2000, confirmation: 1000, fields: 60, label: 300, help: 1000,
    options: 50, option: 200, maxResponses: 100000, maxImages: 5, maxFiles: 5, parts: 10,
    partLabel: 80, entries: 30, entryName: 40, newsTitle: 200, newsBody: 10000
};
const QUESTION_TYPES = ['short', 'paragraph', 'radio', 'checkbox', 'dropdown', 'scale', 'date', 'file', 'group', 'section'];
const CHOICE_TYPES = ['radio', 'checkbox', 'dropdown'];
const TYPE_NAMES = {
    short: 'Short answer', paragraph: 'Paragraph', radio: 'Multiple choice', checkbox: 'Checkboxes', dropdown: 'Dropdown',
    scale: 'Linear scale', date: 'Date', image: 'File upload', file: 'File upload', group: 'Group entries', section: 'Title & text'
};

class EditError extends Error { }

const text = (value, max) => String(value ?? '').trim().slice(0, max);
const clamp = (value, low, high, fallback) => (Number.isFinite(Number(value)) ? Math.min(high, Math.max(low, Math.trunc(Number(value)))) : fallback);
const randomId = (prefix, length) => prefix + crypto.randomBytes(length).toString('hex').slice(0, length);
const short = (value, max = 80) => {
    const line = String(value ?? '').replace(/\s+/g, ' ').trim();
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const shown = (value) => {
    if (Array.isArray(value)) return value.map((item) => (item && typeof item === 'object' ? item.label : item)).join(', ') || 'none';
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
    if (value === null || value === undefined || value === '') return 'none';
    return short(value);
};

const hkt = (millis) => (millis ? new Date(millis + HKT_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') : '');

function parseDeadline(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(String(value).trim());
    if (!match) throw new EditError('The deadline must look like 2026-12-24T18:00 (Hong Kong time), or be empty to remove it.');
    const [, y, mo, d, h, mi] = match.map(Number);
    const date = new Date(Date.UTC(y, mo - 1, d, h, mi) - HKT_OFFSET_MS);
    if (Number.isNaN(date.getTime())) throw new EditError('The deadline is not a valid date.');
    return Timestamp.fromDate(date);
}

function cleanTypes(value) {
    const items = Array.isArray(value) ? value : String(value ?? '').split(/[\s,;、，]+/);
    const clean = items.map((item) => String(item).trim().replace(/^\*?\.+/, '').toLowerCase()).filter((item) => /^[a-z0-9]{1,10}$/.test(item));
    return [...new Set(clean)].slice(0, 60);
}

function cleanParts(raw, known) {
    const oldParts = known?.parts || [];
    const used = new Set();
    return (Array.isArray(raw.parts) ? raw.parts : []).map((part) => {
        const label = text(typeof part === 'string' ? part : part?.label, LIMITS.partLabel);
        const match = oldParts.find((item) => item.id === part?.id) || oldParts.find((item) => item.label === label && !used.has(item.id));
        const id = match?.id || randomId('p', 6);
        used.add(id);
        return { id, label };
    }).filter((part) => part.label).slice(0, LIMITS.parts);
}

function cleanField(raw, known) {
    if (!raw || typeof raw !== 'object') throw new EditError('Every question must be an object.');
    const type = QUESTION_TYPES.includes(raw.type) || (raw.type === 'image' && known?.type === 'image') ? raw.type : '';
    if (!type) throw new EditError(`Unknown question type "${raw.type}". Use one of: ${QUESTION_TYPES.join(', ')}.`);
    const out = {
        id: known?.id || randomId('q', 9),
        type,
        label: text(raw.label, LIMITS.label),
        help: text(raw.help, LIMITS.help),
        required: type === 'section' ? false : raw.required === true
    };
    if (CHOICE_TYPES.includes(type)) {
        out.options = (Array.isArray(raw.options) ? raw.options : []).map((option) => text(option, LIMITS.option)).filter(Boolean).slice(0, LIMITS.options);
    }
    if (type === 'image') out.maxImages = clamp(raw.maxImages, 1, LIMITS.maxImages, 1);
    if (type === 'file') out.maxFiles = clamp(raw.maxFiles, 1, LIMITS.maxFiles, 1);
    if (type === 'image' || type === 'file') {
        const types = cleanTypes(raw.allowedTypes);
        if (types.length) out.allowedTypes = types;
    }
    if (type === 'group') {
        const min = clamp(raw.minEntries, 1, LIMITS.entries, 1);
        out.entryName = text(raw.entryName, LIMITS.entryName);
        out.minEntries = min;
        out.maxEntries = clamp(raw.maxEntries, min, LIMITS.entries, Math.max(min, 4));
        out.parts = cleanParts(raw, known);
    }
    if (type === 'scale') {
        out.min = Number(raw.min) === 0 ? 0 : 1;
        out.max = clamp(raw.max, out.min + 1, 10, 5);
        out.minLabel = text(raw.minLabel, 60);
        out.maxLabel = text(raw.maxLabel, 60);
    }
    return out;
}

function problemsOf(form) {
    const problems = [];
    if (!form.title) problems.push('The form needs a title.');
    if (!form.fields.some((field) => field.type !== 'section')) problems.push('The form needs at least one question.');
    form.fields.forEach((field, index) => {
        const n = index + 1;
        if (!field.label) problems.push(`Item ${n} needs a ${field.type === 'section' ? 'heading' : 'question'}.`);
        if (CHOICE_TYPES.includes(field.type)) {
            if (!field.options.length) problems.push(`Question ${n} needs at least one option.`);
            else if (new Set(field.options).size !== field.options.length) problems.push(`Question ${n} has two options with the same text.`);
        }
        if (field.type === 'group') {
            if (!field.parts.length) problems.push(`Question ${n} needs at least one box to fill in.`);
            else if (new Set(field.parts.map((part) => part.label)).size !== field.parts.length) problems.push(`Question ${n} has two boxes with the same name.`);
        }
    });
    return problems;
}

function lines(entries, limit = 10) {
    const kept = entries.slice(0, limit);
    if (entries.length > limit) kept.push(`+${entries.length - limit} more`);
    return kept.join('\n');
}

function diffForm(before, after) {
    const was = [];
    const now = [];
    const scalar = (name, a, b) => {
        if (a === b) return;
        was.push(`${name}: ${shown(a)}`);
        now.push(`${name}: ${shown(b)}`);
    };
    scalar('Title', before.title, after.title);
    scalar('Description', before.description, after.description);
    scalar('Thank-you message', before.confirmation, after.confirmation);
    scalar('Response limit', before.maxResponses, after.maxResponses);
    scalar('Deadline', hkt(before.deadlineMs), hkt(after.deadlineMs));

    const oldMap = new Map(before.fields.map((field) => [field.id, field]));
    const newMap = new Map(after.fields.map((field) => [field.id, field]));
    const name = (field) => `"${short(field.label || TYPE_NAMES[field.type], 40)}"`;
    for (const field of before.fields) if (!newMap.has(field.id)) was.push(`${name(field)} (${TYPE_NAMES[field.type]})`);
    for (const field of after.fields) if (!oldMap.has(field.id)) now.push(`+ ${name(field)} (${TYPE_NAMES[field.type]})`);
    for (const field of after.fields) {
        const old = oldMap.get(field.id);
        if (!old) continue;
        for (const key of new Set([...Object.keys(old), ...Object.keys(field)])) {
            if (JSON.stringify(old[key]) === JSON.stringify(field[key])) continue;
            was.push(`${name(old)} ${key}: ${shown(old[key])}`);
            now.push(`${name(field)} ${key}: ${shown(field[key])}`);
        }
    }
    const order = (list, other) => list.filter((field) => other.has(field.id)).map((field) => field.id).join(',');
    if (order(before.fields, newMap) !== order(after.fields, oldMap)) now.push('Questions reordered');
    return { was, now };
}

const snapshotOf = (data) => ({
    title: data.title || '',
    description: data.description || '',
    confirmation: data.confirmation || '',
    maxResponses: data.maxResponses ?? null,
    deadlineMs: data.deadline?.toMillis?.() || null,
    fields: Array.isArray(data.fields) ? data.fields : []
});

async function updateForm({ db, caller }, args) {
    const ref = db.collection('forms').doc(text(args.formId, 40) || '-');
    const requestedBy = caller.email || '';
    try {
        return await db.runTransaction(async (transaction) => {
            const current = await transaction.get(ref);
            if (!current.exists) throw new EditError('No form with that ID.');
            const data = current.data();
            const before = snapshotOf(data);
            const wantsFields = Array.isArray(args.fields);
            if (wantsFields && Number(data.responseCount) > 0) {
                throw new EditError('This form already has responses, so its questions can only be changed in the Forms panel. Title, description, thank-you message, response limit and deadline can still be edited.');
            }

            const after = { ...before };
            if (args.title !== undefined) after.title = text(args.title, LIMITS.title);
            if (args.description !== undefined) after.description = text(args.description, LIMITS.description);
            if (args.confirmation !== undefined) after.confirmation = text(args.confirmation, LIMITS.confirmation);
            if (args.maxResponses !== undefined && args.maxResponses !== null) {
                const limit = Number(args.maxResponses);
                if (limit === 0) after.maxResponses = null;
                else if (Number.isInteger(limit) && limit >= 1 && limit <= LIMITS.maxResponses) after.maxResponses = limit;
                else throw new EditError(`The response limit must be a whole number from 1 to ${LIMITS.maxResponses}, or 0 to remove it.`);
            }
            let deadline = data.deadline || null;
            if (args.deadline !== undefined) {
                deadline = String(args.deadline).trim() ? parseDeadline(args.deadline) : null;
                after.deadlineMs = deadline ? deadline.toMillis() : null;
            }
            if (wantsFields) {
                if (args.fields.length > LIMITS.fields) throw new EditError(`A form can have at most ${LIMITS.fields} questions.`);
                const known = new Map(before.fields.map((field) => [field.id, field]));
                after.fields = args.fields.map((raw) => cleanField(raw, known.get(raw?.id)));
            }
            const problems = problemsOf(after);
            if (problems.length) throw new EditError(`Not saved. ${problems.slice(0, 6).join(' ')}`);

            const { was, now } = diffForm(before, after);
            if (!was.length && !now.length) throw new EditError('Nothing would change.');

            const revision = (Number(data.revision) || 0) + 1;
            transaction.update(ref, {
                title: after.title,
                description: after.description,
                confirmation: after.confirmation,
                maxResponses: after.maxResponses,
                deadline,
                fields: after.fields,
                revision,
                updatedAt: FieldValue.serverTimestamp(),
                updatedByName: AI_NAME
            });
            const summary = [...new Set([...now, ...was])].slice(0, 12);
            transaction.set(db.collection('formAdminLogs').doc(), {
                action: 'form.update',
                actorUid: AI_UID,
                actorEmail: AI_UID,
                actorName: AI_NAME,
                createdAt: FieldValue.serverTimestamp(),
                target: ref.id,
                details: { title: after.title, revision, status: data.status, changes: summary, requestedBy }
            });
            return {
                saved: true,
                formId: ref.id,
                revision,
                note: 'The form was updated. Its status was not changed.',
                change: {
                    label: 'Form updated',
                    before: { title: before.title, text: lines(was) },
                    after: { title: after.title, text: lines(now) },
                    note: `Saved to the form, status stays ${data.status}`
                }
            };
        });
    } catch (err) {
        if (err instanceof EditError) return { error: err.message };
        throw err;
    }
}

const NEWS_FIELDS = [
    ['titleEn', 'Title (EN)', LIMITS.newsTitle],
    ['bodyEn', 'Announcement (EN)', LIMITS.newsBody],
    ['titleZh', 'Title (ZH)', LIMITS.newsTitle],
    ['bodyZh', 'Announcement (ZH)', LIMITS.newsBody]
];

function newsValues(row, args) {
    const values = {};
    for (const [key, label, max] of NEWS_FIELDS) {
        const next = args[key] === undefined ? String(row[key] ?? '').trim() : text(args[key], max);
        if (!next) throw new EditError(`${label} cannot be empty.`);
        values[key] = next;
    }
    return values;
}

function newsChange(row, values, label, note) {
    const was = [];
    const now = [];
    for (const [key, name] of NEWS_FIELDS) {
        if ((row[key] ?? '') === values[key]) continue;
        was.push(`${name}: ${short(row[key], 220)}`);
        now.push(`${name}: ${short(values[key], 220)}`);
    }
    return { was, now, change: { label, before: { title: short(row.titleEn, 80), text: lines(was, 6) }, after: { title: short(values.titleEn, 80), text: lines(now, 6) }, note } };
}

async function formLink(db, formId) {
    if (formId === undefined) return undefined;
    if (!formId) return { formId: null, formTitle: null };
    if (!/^[a-z0-9]{12}$/.test(String(formId))) throw new EditError('That is not a valid form ID.');
    const form = await db.collection('forms').doc(formId).get();
    if (!form.exists) throw new EditError('No form with that ID to attach.');
    return { formId, formTitle: form.data().title || '' };
}

export async function newsCode(db) {
    const taken = new Set((await db.collection('news').select('newsCode').get()).docs.map((doc) => doc.data().newsCode));
    for (let attempt = 0; attempt < 50; attempt++) {
        const code = `N-${Array.from(crypto.randomBytes(6), (byte) => NEWS_CODE_ALPHABET[byte % NEWS_CODE_ALPHABET.length]).join('')}`;
        if (!taken.has(code)) return code;
    }
    throw new EditError('Could not create a unique announcement ID. Try again.');
}

async function replacePublished({ db, caller }, oldSnapshot, values, link) {
    const old = oldSnapshot.data();
    if (old.deleted === true) throw new EditError('This announcement is deleted. Restore it in the News panel before editing it.');
    const articleRef = db.collection('news').doc();
    const linked = await db.collection('newsDrafts').where('newsId', '==', oldSnapshot.id).get();
    const linkedLogs = (await Promise.all(linked.docs.map((doc) => doc.ref.collection('logs').get()))).flatMap((snapshot) => snapshot.docs);
    const oldLogs = [...(await oldSnapshot.ref.collection('logs').get()).docs, ...linkedLogs];
    const first = oldLogs.slice(0, BATCH_SIZE - 2);
    const batch = db.batch();
    batch.set(articleRef, {
        ...values,
        newsCode: await newsCode(db),
        formId: link ? link.formId : (old.formId || null),
        formTitle: link ? link.formTitle : (old.formTitle || null),
        status: 'published',
        deleted: false,
        revision: 1,
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
        publishedAt: FieldValue.serverTimestamp()
    });
    batch.set(articleRef.collection('logs').doc(), aiLogEntry(caller, 'edited'));
    first.forEach((item) => batch.set(articleRef.collection('logs').doc(), item.data()));
    await batch.commit();
    for (let start = first.length; start < oldLogs.length; start += BATCH_SIZE) {
        const more = db.batch();
        oldLogs.slice(start, start + BATCH_SIZE).forEach((item) => more.set(articleRef.collection('logs').doc(), item.data()));
        await more.commit();
    }
    await Promise.all(linked.docs.map((doc) => db.recursiveDelete(doc.ref)));
    await db.recursiveDelete(oldSnapshot.ref);
    return articleRef.id;
}

async function updateNews({ db, caller }, args) {
    const id = text(args.id, 128);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { error: 'Give the id of a draft or announcement from list_news.' };
    try {
        const link = await formLink(db, args.formId);
        const draft = await db.collection('newsDrafts').doc(id).get();
        if (draft.exists) {
            const row = draft.data();
            const values = newsValues(row, args);
            const { was, now, change } = newsChange(row, values, 'News draft updated', 'Saved to the draft in News, Drafts');
            if (link && link.formId !== (row.formId || null)) {
                was.push(`Form: ${shown(row.formId)}`);
                now.push(`Form: ${shown(link.formId)}`);
                change.before.text = lines(was, 6);
                change.after.text = lines(now, 6);
            }
            if (!was.length) throw new EditError('Nothing would change.');
            await draft.ref.update({
                ...values,
                ...(link && { formId: link.formId }),
                updatedAt: FieldValue.serverTimestamp(),
                updatedBy: AI_NAME
            });
            await draft.ref.collection('logs').add(aiLogEntry(caller, 'draft edited'));
            return { saved: true, draftId: id, note: 'The draft was updated. It is not published.', change };
        }
        const article = await db.collection('news').doc(id).get();
        if (!article.exists) return { error: 'No draft or announcement with that id.' };
        const row = article.data();
        const values = newsValues(row, args);
        const { was, now, change } = newsChange(row, values, 'Announcement edited', 'Replaced on the website. No email was sent');
        if (link && link.formId !== (row.formId || null)) {
            was.push(`Form: ${shown(row.formTitle || row.formId)}`);
            now.push(`Form: ${shown(link.formTitle || link.formId)}`);
            change.before.text = lines(was, 6);
            change.after.text = lines(now, 6);
        }
        if (!was.length) throw new EditError('Nothing would change.');
        const newId = await replacePublished({ db, caller }, article, values, link);
        return { saved: true, newsId: newId, note: 'The published announcement was replaced with the edited one under a new id. No email was sent.', change };
    } catch (err) {
        if (err instanceof EditError) return { error: err.message };
        throw err;
    }
}

async function getNews({ db }, { id }) {
    const key = text(id, 128) || '-';
    const draft = await db.collection('newsDrafts').doc(key).get();
    const snapshot = draft.exists ? draft : await db.collection('news').doc(key).get();
    if (!snapshot.exists) return { error: 'No draft or announcement with that id.' };
    const { titleEn, bodyEn, titleZh, bodyZh, status, deleted, formId, formTitle, newsId } = snapshot.data();
    return { id: snapshot.id, kind: draft.exists ? 'draft' : 'published', status, deleted, titleEn, bodyEn, titleZh, bodyZh, formId, formTitle, editsArticle: newsId || null };
}

const str = { type: 'string' };
const tool = (name, allowed, run, description, properties, required = []) => ({
    name, allowed, run,
    definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
});

export const EDIT_TOOLS = [
    tool('get_news', (caller) => hasPanel(caller, 'news'), getNews,
        'Full text of one news draft or published announcement, by the id from list_news. Read it before editing.', { id: str }, ['id']),
    tool('update_form', (caller) => hasPerm(caller, 'forms.write'), updateForm,
        `Edit a form. Read it with get_form first and send only what changes. Cannot publish, close or delete. If the form already has responses, only title, description, confirmation, maxResponses and deadline can change. When you send fields, send the complete list of questions in order: keep each existing question's id (and each group box's id) to keep it, leave id out for a new question, and leave a question out to remove it. Question types: ${QUESTION_TYPES.join(', ')}. radio, checkbox and dropdown need options. scale uses min (0 or 1), max (up to 10), minLabel, maxLabel. file uses maxFiles (1 to 5) and allowedTypes such as ["pdf","mp3"]. group uses entryName, minEntries, maxEntries and parts (box labels).`,
        {
            formId: str, title: str, description: str, confirmation: str,
            maxResponses: { type: 'integer', description: '1 to 100000, or 0 to remove the limit.' },
            deadline: { type: 'string', description: 'Hong Kong time as 2026-12-24T18:00, or an empty string to remove the deadline.' },
            fields: { type: 'array', description: 'The complete list of questions.', items: { type: 'object' } }
        }, ['formId']),
    tool('update_news', (caller) => hasPerm(caller, 'news.write'), updateNews,
        'Edit a news draft, or a published announcement, by the id from list_news. Read it with get_news first and send only the parts that change. Editing a published announcement replaces it on the website under a new id (the same way the News panel does) and never sends an email. Cannot publish a draft or delete anything. formId attaches a form; an empty string detaches it.',
        { id: str, titleEn: str, bodyEn: str, titleZh: str, bodyZh: str, formId: str }, ['id'])
];