import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { body } from '../http.js';
import { route } from '../route.js';
import { authenticateAiBetaUser, isAdministrator } from '../auth.js';
import { getServices } from '../firebase.js';
import { RATE_LIMITS, takeRateLimit } from '../ratelimit.js';
import { isQuotaError, sendQuotaUnavailable } from '../quota.js';
import { parseAiKeys, aiChatComplete, trimMessagesToTokenBudget, isAiUnavailableError, hasChineseText, buildTitleSystemPrompt, aiUnavailableMessage, extractReasoningText } from '../ai-model.js';
import { logWarn, logError } from '../logger.js';
import { recordSystemEvent } from '../telemetry-store.js';
import { scopeRefusal, SITE_URL } from '../aurora-knowledge.js';
import { buildPassages, livePassage, answerDirectly, greetingReply } from '../ai-grounding.js';
import { AI_BETA_TERMS_VERSION, MAX_CHATS_PER_STUDENT, sanitizeChatTitle, sortUserChats, selectChatsToPrune, publicMessageView } from '../ai-beta-helpers.js';

export { AI_BETA_TERMS_VERSION, MAX_CHATS_PER_STUDENT, sanitizeChatTitle, sortUserChats, selectChatsToPrune, publicMessageView };

const CHATS = 'aiBetaChats';
const TERMS_COLLECTION = 'aiBetaTerms';
const MAX_TURNS = 12;
const MAX_TURNS_PER_CHAT = 100;
const MAX_CHATS_PER_USER = MAX_CHATS_PER_STUDENT;
const MAX_MESSAGE = 1000;
const LIVE_CACHE_MS = 60 * 1000;
const NEWS_BODY_MAX = 4000;
const FORM_DESC_MAX = 2000;
const FORM_FIELD_LABEL_MAX = 200;
const FORM_FIELD_DESC_MAX = 400;
const FORM_OPTION_MAX = 120;
const DEADLINE_MS = 90 * 1000;
const TITLE_TIMEOUT_MS = 12 * 1000;
const START_TITLE_TIMEOUT_MS = 8 * 1000;
const STOP_POLL_MS = 1500;
const PRELOAD_CHATS = 6;
const PRELOAD_MESSAGES = 40;
const FORM_ID = /^[a-z0-9]{12}$/;
const CHAT_ID = /^[A-Za-z0-9]{20}$/;
const MESSAGE_ID = /^[A-Za-z0-9]{20}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
let liveCache = { at: 0, news: [], forms: [] };

const hkt = (ms, zh = false) => new Date(ms).toLocaleString(zh ? 'zh-HK' : 'en-GB', { timeZone: 'Asia/Hong_Kong', dateStyle: zh ? 'long' : 'medium', timeStyle: 'short' }) + (zh ? '（香港時間）' : ' HKT');
const clip = (value, max) => String(value ?? '').replace(/\s+\n/g, '\n').trim().slice(0, max);
const millis = (value) => value?.toMillis?.() || 0;
const rows = (snapshot) => snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

class Reject extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// Only what any signed-in student can already see on the website: all published news
// and all published or closed forms (never form responses, activity logs, or admin data).
async function liveRecords(db) {
    if (Date.now() - liveCache.at < LIVE_CACHE_MS) return liveCache;

    const [newsSnap, formSnap] = await Promise.all([
        db.collection('news').where('status', '==', 'published').where('deleted', '==', false).get(),
        db.collection('forms').where('status', 'in', ['published', 'closed']).get()
    ]);
    liveCache = {
        at: Date.now(),
        news: rows(newsSnap).sort((a, b) => millis(b.publishedAt) - millis(a.publishedAt)),
        forms: rows(formSnap).filter((form) => FORM_ID.test(form.id))
            .sort((a, b) => millis(b.publishedAt || b.updatedAt) - millis(a.publishedAt || a.updatedAt))
    };
    return liveCache;
}

const shorten = (value, max) => {
    const text = clip(value, max + 1);
    return text.length > max ? `${text.slice(0, max)}…` : text;
};

function newsText(item, zh) {
    const title = (zh && item.titleZh) || item.titleEn;
    const bodyText = (zh && item.bodyZh) || item.bodyEn;
    const date = millis(item.publishedAt) ? hkt(millis(item.publishedAt), zh) : '';
    const link = FORM_ID.test(String(item.formId || '')) ? `\n\n${SITE_URL}/forms/${item.formId}` : '';
    return `**${shorten(title, 150)}**${date ? ` (${date})` : ''}\n${shorten(bodyText, NEWS_BODY_MAX)}${link}`;
}

function formatFormField(field, zh) {
    const label = clip(field.label, FORM_FIELD_LABEL_MAX);
    const desc = field.description ? ` — ${clip(field.description, FORM_FIELD_DESC_MAX)}` : '';
    if (field.type === 'section') return `[${label}${desc}]`;
    const req = field.required ? (zh ? '（必填）' : ' (required)') : '';
    const options = Array.isArray(field.options)
        ? field.options.map((opt) => clip(opt, FORM_OPTION_MAX)).filter(Boolean)
        : [];
    const opts = options.length ? ` [${zh ? '選項' : 'options'}: ${options.join(' / ')}]` : '';
    return `${label}${req}${desc}${opts}`;
}

function formText(form, zh, now) {
    const deadline = millis(form.deadline);
    const limit = Number(form.maxResponses) || 0;
    const count = Number(form.responseCount) || 0;
    const full = limit > 0 && count >= limit;
    const open = form.status === 'published' && !full && (!deadline || deadline > now);
    const questions = (Array.isArray(form.fields) ? form.fields : [])
        .filter((field) => field?.label)
        .map((field) => formatFormField(field, zh));
    const left = Math.max(0, limit - count);
    return [
        `**${shorten(form.title, 150)}**: ${open ? (zh ? '開放中' : 'OPEN') : (zh ? '已截止' : 'CLOSED')}`,
        `${zh ? '連結' : 'Link'}: ${SITE_URL}/forms/${form.id}`,
        form.description ? `${zh ? '簡介' : 'About'}: ${shorten(form.description, FORM_DESC_MAX)}` : '',
        deadline ? `${zh ? '截止時間' : 'Deadline'}: ${hkt(deadline, zh)}` : (zh ? '沒有截止時間' : 'No deadline'),
        limit ? (zh ? `餘下名額: ${left} / ${limit}` : `Spots left: ${left} of ${limit}`) : (zh ? '沒有回應上限' : 'No response limit'),
        questions.length ? `${zh ? '題目' : 'Questions'}: ${questions.join('; ')}` : ''
    ].filter(Boolean).join('\n');
}

async function liveData(db) {
    const { news, forms } = await liveRecords(db);
    const now = Date.now();
    return [
        ...news.map((item) => livePassage('news', newsText(item, false), newsText(item, true))),
        ...forms.map((form) => livePassage('forms', formText(form, false, now), formText(form, true, now)))
    ];
}

function extractReplyContent(message) {
    const content = message?.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
        return content.map((part) => {
            if (typeof part === 'string') return part;
            if (typeof part?.text === 'string') return part.text;
            return '';
        }).join('').trim();
    }
    return typeof message?.refusal === 'string' ? message.refusal.trim() : '';
}

const MAX_INPUT_TOKENS = 24000;

async function complete(keys, messages, signal) {
    const trimmed = trimMessagesToTokenBudget(messages, MAX_INPUT_TOKENS);
    let genMs = 0;
    let tokens = 0;
    let reasoning = '';
    for (let attempt = 0; attempt < 2; attempt++) {
        const startedAt = Date.now();
        const { data, message, model } = await aiChatComplete({
            keys,
            payload: {
                messages: trimmed,
                max_tokens: attempt ? 1600 : 1000,
                temperature: 0
            },
            signal,
            title: 'Aurora AI Beta',
            disableReasoning: true
        });
        genMs += Date.now() - startedAt;
        tokens += Number(data.usage?.completion_tokens) || 0;

        const maybeReasoning = extractReasoningText(message);
        if (maybeReasoning) reasoning = maybeReasoning;
        const reply = extractReplyContent(message);
        if (reply) return { reply, ms: genMs, tokens, reasoning };

        console.warn('ai-beta empty model reply:', JSON.stringify({
            model: data.model || model,
            finishReason: data.choices?.[0]?.finish_reason || null,
            completionTokens: data.usage?.completion_tokens ?? null,
            hasReasoning: Boolean(message.reasoning || message.reasoning_details)
        }));
    }
    return { reply: '', ms: genMs, tokens, reasoning };
}

async function summarizeTitle(keys, items, timeoutMs = TITLE_TIMEOUT_MS) {
    const transcript = items.slice(-8)
        .map((item) => `${item.role === 'user' ? 'User' : 'Assistant'}: ${String(item.content).slice(0, 400)}`).join('\n');
    const { message } = await aiChatComplete({
        keys,
        payload: {
            messages: [
                { role: 'system', content: buildTitleSystemPrompt(items) },
                { role: 'user', content: transcript }
            ],
            max_tokens: 64
        },
        signal: AbortSignal.timeout(timeoutMs),
        title: 'Aurora AI Beta',
        disableReasoning: true
    });
    const line = extractReplyContent(message).split('\n').find((part) => part.trim()) || '';
    return line.replace(/^[\s"'“”‘’*#]+|[\s"'“”‘’*#.。]+$/g, '').slice(0, 60);
}

async function readMessages(chat, since, limit) {
    const log = chat.collection('messages');
    const fresh = await log.where('createdAt', '>', since).orderBy('createdAt').limitToLast(limit).get();
    return rows(fresh).sort((a, b) => a.createdAt - b.createdAt);
}

async function writeTitle(db, chat, title) {
    await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(chat);
        if (snapshot.exists && snapshot.data().titled === false) transaction.update(chat, { title, titled: true });
    });
}

async function getTermsStatus(db, uid) {
    const snap = await db.collection(TERMS_COLLECTION).doc(String(uid)).get();
    const data = snap.exists ? snap.data() : null;
    const accepted = Boolean(data && data.version === AI_BETA_TERMS_VERSION && data.accepted === true);
    return {
        accepted,
        version: AI_BETA_TERMS_VERSION,
        acceptedAtMs: accepted ? (Number(data.acceptedAtMs) || millis(data.acceptedAt) || null) : null
    };
}

function ownsChat(data, caller) {
    if (!data || !caller) return false;
    if (data.ownerUid) return data.ownerUid === caller.uid;
    return String(data.createdByEmail || '').toLowerCase() === String(caller.email || '').toLowerCase();
}

function canReadChat(data, caller, isAdminView) {
    if (!data) return false;
    if (isAdminView) return true;
    return ownsChat(data, caller) && data.deletedByUser !== true;
}

function canMutateChat(data, caller, isAdminView) {
    if (!data) return false;
    if (isAdminView) return ownsChat(data, caller) || isAdministrator(caller);
    return ownsChat(data, caller) && data.deletedByUser !== true;
}

async function listUserChats(chats, caller) {
    const snapshot = await chats.where('ownerUid', '==', caller.uid).limit(200).get();
    const active = rows(snapshot).filter((chat) => chat.deletedByUser !== true);
    return sortUserChats(active).slice(0, MAX_CHATS_PER_USER);
}

async function beginChat({ db, chats, chat, existing, caller, payload, isAdminView }) {
    const message = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!message || message.length > MAX_MESSAGE) throw new Reject(400, 'Write a message of up to 1000 characters.');
    if (existing && (Number(existing.data()?.turns) || 0) >= MAX_TURNS_PER_CHAT) {
        throw new Reject(400, 'This chat has reached the maximum length. Please start a new chat.');
    }

    const burst = await takeRateLimit(db, RATE_LIMITS.aiBeta, String(caller.uid));
    if (!burst.allowed) throw new Reject(429, 'Too many messages. Wait a moment and try again.');
    if (!isAdminView) {
        const daily = await takeRateLimit(db, RATE_LIMITS.aiBetaDaily, String(caller.uid));
        if (!daily.allowed) throw new Reject(429, 'You have reached today\'s message limit for Aurora AI (Beta). Please try again tomorrow.');
    }

    const now = Date.now();
    let prunedChatIds = [];
    let prunedTitles = [];
    if (!existing && !isAdminView) {
        const snapshot = await chats.where('ownerUid', '==', caller.uid).limit(200).get();
        const activeChats = rows(snapshot).filter((item) => item.deletedByUser !== true);
        const toPrune = selectChatsToPrune(activeChats, MAX_CHATS_PER_USER);
        if (toPrune.length) {
            const batch = db.batch();
            for (const oldChat of toPrune) {
                batch.update(chats.doc(oldChat.id), {
                    deletedByUser: true,
                    deletedByUserAt: now,
                    prunedForLimit: true
                });
            }
            await batch.commit();
            prunedChatIds = toPrune.map((item) => item.id);
            prunedTitles = toPrune.map((item) => String(item.title || 'New chat').slice(0, 80));
        }
    }

    const name = caller.name || caller.email;
    const photo = typeof caller.picture === 'string' && caller.picture.startsWith('https://') ? caller.picture.slice(0, 500) : '';
    const initialTitle = 'New chat';
    await chat.set({
        updatedAt: now,
        turns: FieldValue.increment(1),
        ...(!existing && {
            ownerUid: caller.uid,
            title: initialTitle,
            titled: false,
            pinned: false,
            pinnedAt: null,
            deletedByUser: false,
            source: isAdminView ? 'admin' : 'web',
            createdAt: now,
            createdByName: name,
            createdByEmail: caller.email
        })
    }, { merge: true });
    const sent = await chat.collection('messages').add({
        role: 'user', text: message, byName: name, byEmail: caller.email, byUid: caller.uid, byPhoto: photo, createdAt: now
    });

    const title = existing ? existing.data().title : initialTitle;
    return {
        chatId: chat.id,
        messageId: sent.id,
        title,
        maxChats: isAdminView ? null : MAX_CHATS_PER_USER,
        ...(prunedChatIds.length ? { prunedChatIds, prunedCount: prunedChatIds.length, prunedTitles } : {})
    };
}

async function loadAnswerContext({ db, chat, caller, payload }) {
    const requestId = String(payload.requestId || '');
    const messageId = String(payload.messageId || '');
    const rawStartMs = Number(payload.startMs);
    const startMs = Number.isFinite(rawStartMs) && rawStartMs > 0 ? Math.min(Math.round(rawStartMs), 600000) : 0;
    if (!REQUEST_ID.test(requestId) || !MESSAGE_ID.test(messageId)) throw new Reject(400, 'Unknown message.');

    const log = chat.collection('messages');
    const sentRef = log.doc(messageId);
    const claimed = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(sentRef);
        if (!snapshot.exists) return { missing: true };
        const data = snapshot.data();
        if (data.role !== 'user' || data.byEmail !== caller.email || data.answerStarted === true) return { taken: true };
        transaction.update(sentRef, { answerStarted: true });
        return { data };
    });
    if (claimed.missing) throw new Reject(404, 'This message was deleted.');
    if (claimed.taken) throw new Reject(409, 'This message was already answered.');

    const past = rows(await log.orderBy('createdAt', 'desc').limit(MAX_TURNS).get()).reverse();
    const history = past
        .map((item) => ({
            role: item.role === 'assistant' ? 'assistant' : 'user',
            content: clip(item.text, item.role === 'assistant' ? 4000 : MAX_MESSAGE)
        }))
        .filter((item) => item.content);
    while (history.length && history[0].role !== 'user') history.shift();

    return { requestId, startMs, log, name: caller.name || caller.email, history };
}

async function answerMessage({ key, db, chat, caller, payload }) {
    const { requestId, startMs, log, name, history } = await loadAnswerContext({ db, chat, caller, payload });
    const latestUserText = history.filter((item) => item.role === 'user').slice(-1)[0]?.content || '';
    const began = Date.now();
    const instantRefusal = scopeRefusal(latestUserText);
    if (instantRefusal) {
        const latest = await chat.get();
        if (!latest.exists) return { chatId: chat.id, replied: false };
        const elapsed = Math.max(1, Date.now() - began);
        await log.add({
            role: 'assistant',
            byName: 'Aurora AI (Beta)',
            askedBy: name,
            askedByEmail: caller.email,
            createdAt: Date.now(),
            ...(startMs && { startMs }),
            text: instantRefusal,
            ms: elapsed,
            steps: [{ label: 'Checked scope', detail: 'outside SU / website scope', ms: elapsed }]
        });
        await chat.set({ updatedAt: Date.now() }, { merge: true });
        return { chatId: chat.id, replied: true };
    }

    const stopper = new AbortController();
    let stopped = false;
    let checking = false;
    let watcher = null;
    const signal = AbortSignal.any([AbortSignal.timeout(DEADLINE_MS), stopper.signal]);
    let titlePromise = null;

    const steps = [];
    let answer;
    try {
        watcher = setInterval(async () => {
            if (checking || stopped) return;
            checking = true;
            try {
                if ((await chat.get()).data()?.stopId === requestId) {
                    stopped = true;
                    stopper.abort();
                }
            } catch (err) {
                console.error('ai-beta stop check error:', err.message);
            } finally {
                checking = false;
            }
        }, STOP_POLL_MS);

        // Generate title in parallel with the main reply on the first turn so it adds zero wait time.
        const initialSnap = await chat.get();
        titlePromise = initialSnap.exists && initialSnap.data()?.titled === false
            ? summarizeTitle(key, history, START_TITLE_TIMEOUT_MS).catch((err) => {
                console.error('ai-beta title error:', err.message);
                return '';
            })
            : null;
        const zh = hasChineseText(latestUserText);
        const greeting = greetingReply(latestUserText, zh);
        let text = greeting;
        let result = { ms: 0, tokens: 0, reasoning: '' };
        if (!greeting) {
            let liveFailed = false;
            const liveStart = Date.now();
            const live = await liveData(db).catch((err) => {
                console.error('ai-beta live data error:', err.message);
                liveFailed = true;
                return [];
            });
            steps.push({ label: 'Looked up live news & forms', ...(liveFailed && { detail: 'failed' }), ms: Math.max(1, Date.now() - liveStart) });

            const reply = await answerDirectly({
                passages: buildPassages(live),
                history,
                zh,
                generate: (messages) => complete(key, messages, signal)
            });
            steps.push(...reply.steps);
            result = reply;
            text = reply.text;
            if (text && liveFailed) text += zh ? '\n\n（暫時無法讀取最新消息及表格資料。）' : '\n\nLive news and forms could not be read just now.';
        }
        if (stopped) throw new Error('Stopped.');
        if (!text) {
            answer = { text: aiUnavailableMessage({ beta: true, zh }), failed: true, steps };
        } else {
            answer = {
                text,
                ms: Date.now() - began,
                tokens: result.tokens,
                tps: result.ms > 0 ? Math.round((result.tokens / (result.ms / 1000)) * 10) / 10 : 0,
                steps,
                ...(result.reasoning && { reasoning: result.reasoning })
            };
        }
    } catch (err) {
        if (stopped) {
            answer = { text: 'Stopped.', stopped: true, ms: Date.now() - began, ...(steps.length && { steps }) };
        } else {
            logError('ai-beta.model_error', { error: err });
            recordSystemEvent({ level: 'error', event: 'ai-beta.model_error', path: '/api/ai-beta', message: err?.message || 'Model error' });
            answer = { text: aiUnavailableMessage({ beta: true, zh: hasChineseText(latestUserText) }), failed: true, ...(steps.length && { steps }) };
        }
    } finally {
        if (watcher) clearInterval(watcher);
    }

    if (stopped) await chat.update({ stopId: FieldValue.delete() }).catch(() => { });
    const latest = await chat.get();
    if (!latest.exists) return { chatId: chat.id, replied: false };

    if (!answer.failed && !answer.stopped && latest.data().titled === false) {
        const title = (titlePromise ? await titlePromise : '') || await summarizeTitle(key, [...history, { role: 'assistant', content: answer.text }]).catch((err) => {
            console.error('ai-beta title error:', err.message);
            return '';
        });
        if (title) await writeTitle(db, chat, title);
    }
    const { failed, ...stored } = answer;
    const saved = { role: 'assistant', byName: 'Aurora AI (Beta)', askedBy: name, askedByEmail: caller.email, createdAt: Date.now(), ...(startMs && { startMs }), ...stored };
    const savedRef = await log.add(saved);
    await chat.set({ updatedAt: saved.createdAt }, { merge: true });
    return { chatId: chat.id, replied: Boolean(answer.text), message: publicMessageView({ id: savedRef.id, ...saved }) };
}

export default route({
    methods: ['GET', 'POST'],
    appCheck: true,
    auth: { resolve: ({ token }) => authenticateAiBetaUser(token), error: 'Please sign in with your school account (@gtcollege.edu.hk) to use Aurora AI (Beta).' }
}, async function handler(req, res, { requireAuth }) {
    try {
        const identity = await requireAuth();
        if (!identity) return;
        const caller = identity.decoded;
        const { db } = getServices();
        const chats = db.collection(CHATS);

        const reqScope = req.method === 'GET' ? req.query?.scope : body(req).scope;
        const isAdminView = Boolean(identity.admin && reqScope === 'admin');
        if (reqScope === 'admin' && !identity.admin) {
            return res.status(403).json({ error: 'You do not have access to the admin conversation view.' });
        }

        if (req.method === 'GET') {
            const since = Math.max(0, Number(req.query?.since) || 0);
            const chatId = String(req.query?.chat || '');
            const terms = isAdminView ? { accepted: true, version: AI_BETA_TERMS_VERSION, acceptedAtMs: null } : await getTermsStatus(db, caller.uid);

            if (!isAdminView && !terms.accepted) {
                return res.status(200).json({
                    terms,
                    chats: [],
                    messages: chatId ? [] : {},
                    limit: PRELOAD_MESSAGES
                });
            }

            if (req.query?.preload) {
                const list = isAdminView
                    ? rows(await chats.orderBy('updatedAt', 'desc').limit(500).get())
                    : await listUserChats(chats, caller);
                const entries = await Promise.all(list.slice(0, PRELOAD_CHATS).map(async (chat) => {
                    const msgs = await readMessages(chats.doc(chat.id), 0, PRELOAD_MESSAGES);
                    return [chat.id, isAdminView ? msgs : msgs.map(publicMessageView)];
                }));
                return res.status(200).json({
                    terms,
                    chats: list,
                    messages: Object.fromEntries(entries),
                    limit: PRELOAD_MESSAGES,
                    maxChats: isAdminView ? null : MAX_CHATS_PER_USER
                });
            }

            if (!chatId) {
                if (isAdminView) {
                    const snapshot = await chats.where('updatedAt', '>', since).orderBy('updatedAt', 'desc').limit(500).get();
                    return res.status(200).json({ terms, chats: rows(snapshot), maxChats: null });
                }
                const list = await listUserChats(chats, caller);
                return res.status(200).json({ terms, chats: list, maxChats: MAX_CHATS_PER_USER });
            }

            if (!CHAT_ID.test(chatId)) return res.status(400).json({ error: 'Unknown chat.' });
            const chatSnap = await chats.doc(chatId).get();
            if (!chatSnap.exists || !canReadChat(chatSnap.data(), caller, isAdminView)) {
                return res.status(404).json({ error: 'Chat not found.' });
            }
            const msgs = await readMessages(chats.doc(chatId), since, 200);
            return res.status(200).json({ terms, messages: isAdminView ? msgs : msgs.map(publicMessageView) });
        }

        const payload = body(req);

        if (payload.action === 'accept-terms') {
            const manageQuota = await takeRateLimit(db, RATE_LIMITS.aiBetaManage, String(caller.uid));
            if (!manageQuota.allowed) return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
            if (payload.accepted !== true || payload.version !== AI_BETA_TERMS_VERSION) {
                return res.status(400).json({ error: 'Please read and accept the current Aurora AI (Beta) Terms of Use.' });
            }
            const now = Date.now();
            await db.collection(TERMS_COLLECTION).doc(String(caller.uid)).set({
                uid: caller.uid,
                email: caller.email,
                name: caller.name || caller.email,
                version: AI_BETA_TERMS_VERSION,
                accepted: true,
                acceptedAt: FieldValue.serverTimestamp(),
                acceptedAtMs: now
            }, { merge: true });
            return res.status(200).json({
                ok: true,
                terms: { accepted: true, version: AI_BETA_TERMS_VERSION, acceptedAtMs: now }
            });
        }

        if (!isAdminView) {
            const terms = await getTermsStatus(db, caller.uid);
            if (!terms.accepted) {
                return res.status(403).json({
                    error: 'Please accept the Aurora AI (Beta) Terms of Use before using Aurora AI.',
                    code: 'TERMS_REQUIRED',
                    termsVersion: AI_BETA_TERMS_VERSION
                });
            }
        }

        const chatId = String(payload.chatId || '');
        if (chatId && !CHAT_ID.test(chatId)) return res.status(400).json({ error: 'Unknown chat.' });
        const chat = chatId ? chats.doc(chatId) : chats.doc();
        const existing = chatId ? await chat.get() : null;
        if (existing && (!existing.exists || (!isAdminView && existing.data().deletedByUser === true))) {
            return res.status(404).json({ error: 'This chat was deleted.' });
        }
        if (existing && !canMutateChat(existing.data(), caller, isAdminView)) {
            return res.status(403).json({ error: 'You do not have permission to modify this chat.' });
        }

        if (payload.action === 'rename') {
            if (!existing) return res.status(400).json({ error: 'Unknown chat.' });
            const manageQuota = await takeRateLimit(db, RATE_LIMITS.aiBetaManage, String(caller.uid));
            if (!manageQuota.allowed) return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
            const title = sanitizeChatTitle(payload.title);
            if (!title) return res.status(400).json({ error: 'Enter a chat title of 1 to 80 characters.' });
            await chat.update({ title, titled: true });
            return res.status(200).json({ ok: true, chatId: chat.id, title });
        }

        if (payload.action === 'pin') {
            if (!existing) return res.status(400).json({ error: 'Unknown chat.' });
            const manageQuota = await takeRateLimit(db, RATE_LIMITS.aiBetaManage, String(caller.uid));
            if (!manageQuota.allowed) return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
            if (typeof payload.pinned !== 'boolean') return res.status(400).json({ error: 'Invalid pin state.' });
            const pinned = payload.pinned;
            const pinnedAt = pinned ? Date.now() : null;
            await chat.update({ pinned, pinnedAt });
            return res.status(200).json({ ok: true, chatId: chat.id, pinned, pinnedAt });
        }

        if (payload.action === 'delete') {
            if (!existing) return res.status(400).json({ error: 'Unknown chat.' });
            if (!isAdminView || !isAdministrator(caller)) {
                return res.status(403).json({ error: 'Chats cannot be deleted.' });
            }
            const manageQuota = await takeRateLimit(db, RATE_LIMITS.aiBetaManage, String(caller.uid));
            if (!manageQuota.allowed) return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
            await db.recursiveDelete(chat);
            return res.status(200).json({ ok: true, hardDeleted: true });
        }

        if (payload.action === 'stop') {
            const requestId = String(payload.requestId || '');
            if (!existing || !REQUEST_ID.test(requestId)) return res.status(400).json({ error: 'Unknown request.' });
            await chat.update({ stopId: requestId });
            return res.status(200).json({ ok: true });
        }

        const key = parseAiKeys();
        if (!key.length) {
            logWarn('ai-beta.missing_key', {});
            return res.status(503).json({ error: aiUnavailableMessage({ beta: true }) });
        }

        if (payload.action === 'reply') {
            if (!existing) return res.status(400).json({ error: 'Unknown chat.' });
            return res.status(200).json(await answerMessage({ key, db, chat, caller, payload }));
        }

        if (payload.action === 'title') {
            if (!existing) return res.status(400).json({ error: 'Unknown chat.' });
            if (existing.data().titled !== false) {
                return res.status(200).json({ ok: true, chatId: chat.id, title: existing.data().title || 'New chat', titled: true });
            }
            const text = typeof payload.text === 'string' ? clip(payload.text, MAX_MESSAGE) : '';
            const items = text
                ? [{ role: 'user', content: text }]
                : (await readMessages(chat, 0, 4)).map((m) => ({
                    role: m.role === 'assistant' ? 'assistant' : 'user',
                    content: clip(m.text, 400)
                })).filter((m) => m.content);
            if (!items.length) {
                return res.status(200).json({ ok: true, chatId: chat.id, title: existing.data().title || 'New chat', titled: false });
            }
            const title = await summarizeTitle(key, items, START_TITLE_TIMEOUT_MS).catch((err) => {
                console.error('ai-beta title error:', err.message);
                return '';
            });
            if (title) {
                await writeTitle(db, chat, title);
                return res.status(200).json({ ok: true, chatId: chat.id, title, titled: true });
            }
            return res.status(200).json({ ok: true, chatId: chat.id, title: existing.data().title || 'New chat', titled: false });
        }

        const begun = await beginChat({ db, chats, chat, existing, caller, payload, isAdminView });
        if (payload.action === 'start') return res.status(200).json(begun);
        return res.status(200).json(await answerMessage({
            key, db, chat: chats.doc(begun.chatId), caller,
            payload: { messageId: begun.messageId, requestId: crypto.randomUUID() }
        }));
    } catch (err) {
        if (err instanceof Reject) return res.status(err.status).json({ error: err.message });
        console.error('ai-beta error:', err?.code || '', err.message);
        if (isQuotaError(err) || err?.code === 'FIRESTORE_TIMEOUT') return sendQuotaUnavailable(res, 'Aurora AI (Beta) is unavailable.');
        return res.status(500).json({ error: 'Aurora AI (Beta) did not answer. Send your message again.' });
    }
});