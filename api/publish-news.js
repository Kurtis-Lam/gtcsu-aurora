import { verifyRequestAppCheck } from './_lib/app-check.js';
import crypto from 'node:crypto';
import { richTextEmailHtml, richTextPlain } from './_lib/rich-text.js';
import { bearerToken, body, guard } from './_lib/http.js';

export const config = { maxDuration: 60 };

// Stop starting new deliveries after this long so the function returns a normal
// JSON response (with CORS headers) instead of being killed at maxDuration.
// Remaining subscribers are reported as `deferred`; the admin can resume the
// same send because already-delivered recipients are skipped.
const TIME_BUDGET_MS = 45 * 1000;
const SENDING_LOCK_MS = 10 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 1200;
const MAX_FAILURES_LISTED = 50;
const SEND_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [1500, 4000];
const FORM_ID = /^[a-z0-9]{12}$/;
const SITE = 'https://gtcsu-aurora.web.app';

// Heavy / fragile modules are loaded lazily inside the handler. If one of them
// fails to load (missing dependency, bad env, broken import), the function still
// answers the preflight and returns a JSON error with CORS headers, instead of
// crashing at import time, which the browser reports as a CORS failure.
let deps;
async function loadDeps() {
  if (!deps) {
    const [nodemailerModule, firebase, auth, rateLimit] = await Promise.all([
      import('nodemailer'),
      import('./_lib/firebase.js'),
      import('./_lib/auth.js'),
      import('./_lib/ratelimit.js')
    ]);
    deps = {
      nodemailer: nodemailerModule.default || nodemailerModule,
      getServices: firebase.getServices,
      verifiedAdmin: auth.verifiedAdmin,
      hasPerm: auth.hasPerm,
      takeRateLimit: rateLimit.takeRateLimit,
      RATE_LIMITS: rateLimit.RATE_LIMITS
    };
  }
  return deps;
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));

function isSchoolRecipient(value) {
  return typeof value === 'string'
    && value.length <= 254
    && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@gtcollege[.]edu[.]hk$/i.test(value);
}

function unsubscribeUrl(uid) {
  const secret = process.env.NEWS_UNSUBSCRIBE_SECRET;
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('NEWS_UNSUBSCRIBE_SECRET must contain at least 32 bytes');
  }
  const payload = Buffer.from(uid).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `https://gtcsu-aurora.vercel.app/api/unsubscribe-news?token=${payload}.${signature}`;
}

function makeEmail(article, unsubscribeLink) {
  const titleEn = escapeHtml(article.titleEn);
  const bodyEn = richTextEmailHtml(article.bodyEn);
  const titleZh = escapeHtml(article.titleZh);
  const bodyZh = richTextEmailHtml(article.bodyZh);
  const date = article.publishedAt?.toDate?.();
  const dateText = date
    ? new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'long', timeZone: 'Asia/Hong_Kong'
    }).format(date) + ' (HKT)'
    : '';
  const formId = typeof article.formId === 'string' && FORM_ID.test(article.formId) ? article.formId : null;
  const formUrl = formId ? `${SITE}/forms/${formId}` : '';
  const formTitle = escapeHtml(article.formTitle || '');
  const formBlock = formId ? `
        <div style="margin:28px 0 0;padding:18px 20px;border:1px solid #28505a;border-radius:14px;background:#0d242b">
          <p style="margin:0 0 4px;color:#7fe9f0;font-size:12px;letter-spacing:2px;text-transform:uppercase">Form · 表格</p>
          ${formTitle ? `<p style="margin:0 0 12px;color:#fff;font-size:16px;font-weight:bold">${formTitle}</p>` : ''}
          <p style="margin:0 0 14px;color:#b9d2d0;font-size:13px;line-height:1.6">Sign in with your school email (@gtcollege.edu.hk) to fill it in. 請使用學校電郵登入填寫。</p>
          <a href="${escapeHtml(formUrl)}" style="display:inline-block;padding:11px 18px;border-radius:999px;background:#7fe9f0;color:#04121c;text-decoration:none;font-weight:bold">Open the form · 開啟表格</a>
        </div>` : '';
  const subject = `[Aurora] ${article.titleEn || article.titleZh || 'Latest news'}`.slice(0, 250);
  const html = `<!doctype html><html><body style="margin:0;background:#050b12;color:#dff6f2;font-family:Arial,sans-serif;padding:28px 12px">
    <div style="max-width:620px;margin:0 auto;background:#0a1a20;border:1px solid #28505a;border-radius:18px;overflow:hidden">
      <div style="padding:24px 28px;background:linear-gradient(120deg,#103840,#102520)">
        <p style="margin:0 0 8px;color:#7fe9f0;font-size:12px;letter-spacing:3px;text-transform:uppercase">Aurora · Latest News</p>
        <h1 style="margin:0;color:#fff;font-size:24px">Student Union Announcement</h1>
        ${dateText ? `<p style="margin:10px 0 0;color:#b9d2d0;font-size:13px">${escapeHtml(dateText)}</p>` : ''}
      </div>
      <div style="padding:28px">
        <h2 style="margin:0 0 10px;color:#2fe6b8;font-size:22px">${titleEn}</h2>
        <div style="margin:0;line-height:1.75">${bodyEn}</div>
        <hr style="border:0;border-top:1px solid #28505a;margin:26px 0">
        <h2 lang="zh-Hant" style="margin:0 0 10px;color:#7fe9f0;font-size:22px">${titleZh}</h2>
        <div lang="zh-Hant" style="margin:0;line-height:1.85">${bodyZh}</div>${formBlock}
        <p style="margin:28px 0 0"><a href="https://gtcsu-aurora.web.app/news.html" style="display:inline-block;padding:11px 18px;border-radius:999px;background:#2fe6b8;color:#04121c;text-decoration:none;font-weight:bold">View Latest News</a></p>
      </div>
      <div style="padding:18px 28px;border-top:1px solid #28505a;color:#91aaa8;font-size:12px;line-height:1.6">
        You received this because you signed in to Aurora. <a href="${escapeHtml(unsubscribeLink)}" style="color:#7fe9f0">Unsubscribe from news emails</a>.
      </div>
    </div>
  </body></html>`;
  const text = [
    'Aurora · Latest News',
    dateText,
    '',
    article.titleEn,
    richTextPlain(article.bodyEn),
    '',
    article.titleZh,
    richTextPlain(article.bodyZh),
    '',
    ...(formId ? [`Form${article.formTitle ? ` (${article.formTitle})` : ''}: ${formUrl}`, ''] : []),
    'View: https://gtcsu-aurora.web.app/news.html',
    `Unsubscribe: ${unsubscribeLink}`
  ].join('\n');
  return { subject, html, text };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A 5xx SMTP reply (bad address, rejected message) will fail again, so it is not
// retried. Network errors, timeouts and 4xx replies are usually temporary.
function isPermanentMailError(error) {
  const code = Number(error?.responseCode);
  return Number.isFinite(code) && code >= 500 && code < 600;
}

async function claimDelivery(db, deliveryRef, details) {
  return db.runTransaction(async (transaction) => {
    const existing = await transaction.get(deliveryRef);
    const data = existing.data();
    if (data?.status === 'sent') return false;
    if (data?.status === 'pending' && Date.now() - (data.startedAt?.toMillis?.() || 0) < 10 * 60 * 1000) {
      return false;
    }
    transaction.set(deliveryRef, {
      ...details,
      status: 'pending',
      startedAt: new Date()
    });
    return true;
  });
}

function publicStatus(data) {
  const ms = (value) => value?.toMillis?.() || (value instanceof Date ? value.getTime() : null);
  return {
    status: data.status,
    sentByName: data.startedByName || data.startedByEmail || 'An admin',
    sentByEmail: data.startedByEmail || '',
    sentAt: ms(data.startedAt),
    completedAt: ms(data.completedAt),
    delivered: Number.isFinite(data.delivered) ? data.delivered : null,
    failed: Number.isFinite(data.failed) ? data.failed : null,
    remaining: Number.isFinite(data.remaining) ? data.remaining : null,
    total: Number.isFinite(data.total) ? data.total : null,
    sent: Number.isFinite(data.sent) ? data.sent : null,
    skipped: Number.isFinite(data.skipped) ? data.skipped : null,
    processed: Number.isFinite(data.processed) ? data.processed : null,
    durationMs: Number.isFinite(data.durationMs) ? data.durationMs : null,
    manual: data.manual === true,
    failedList: Array.isArray(data.failedList) ? data.failedList.slice(0, MAX_FAILURES_LISTED) : []
  };
}

// Only one admin can start (or resume) a send at a time, and a finished send
// can never be started again. The transaction is what makes that safe when two
// admins press the button together.
async function claimSend(db, statusRef, admin, newsId, revision) {
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(statusRef);
    const data = snapshot.exists ? snapshot.data() : null;
    if (data?.status === 'sent') return { ok: false, code: 'ALREADY_SENT', status: publicStatus(data) };
    if (data?.status === 'sending' && Date.now() - (data.claimedAt?.toMillis?.() || 0) < SENDING_LOCK_MS) {
      return { ok: false, code: 'IN_PROGRESS', status: publicStatus(data) };
    }
    const now = new Date();
    const resume = data && (data.status === 'partial' || data.status === 'sending');
    const start = {
      startedAt: resume ? data.startedAt : now,
      startedByUid: resume ? data.startedByUid : admin.uid,
      startedByEmail: resume ? data.startedByEmail : (admin.email || ''),
      startedByName: resume ? data.startedByName : (admin.name || admin.email || 'Admin')
    };
    transaction.set(statusRef, {
      newsId,
      revision,
      status: 'sending',
      claimedAt: now,
      claimedByUid: admin.uid,
      completedAt: null,
      total: null,
      processed: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
      failedList: [],
      ...start
    });
    return { ok: true, start };
  });
}

export default async function handler(req, res) {
  // Handles the CORS preflight and sets CORS headers before anything can fail.
  if (!guard(req, res, 'POST')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  let services;
  try {
    services = await loadDeps();
  } catch (error) {
    console.error('publish-news could not load its dependencies:', error);
    return res.status(500).json({ error: 'Server failed to start. Check the Vercel function logs.' });
  }
  const { nodemailer, getServices, verifiedAdmin, hasPerm, takeRateLimit, RATE_LIMITS } = services;

  let claimed = false;
  let finalised = false;
  let statusRef = null;

  try {
    const admin = await verifiedAdmin(bearerToken(req));
    if (!admin) {
      return res.status(403).json({ error: 'Admin access is required.' });
    }

    const { db } = getServices();
    const { newsId, test, draft } = body(req);
    const isTest = test === true;
    if (!(isTest ? (hasPerm(admin, 'news.write') || hasPerm(admin, 'news.send')) : hasPerm(admin, 'news.send'))) {
      return res.status(403).json({ error: isTest ? 'You do not have permission to edit news.' : 'You do not have permission to send news emails.' });
    }
    const quota = await takeRateLimit(db, isTest ? RATE_LIMITS.testNews : RATE_LIMITS.publishNews, String(admin.uid));
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: 'Newsletter delivery limit reached. Try again later.' });
    }

    if (typeof newsId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(newsId)) {
      return res.status(400).json({ error: 'Provide a valid news ID.' });
    }

    const articleRef = db.collection(isTest && draft === true ? 'newsDrafts' : 'news').doc(newsId);
    const articleSnapshot = await articleRef.get();
    if (!articleSnapshot.exists) return res.status(404).json({ error: 'Announcement not found.' });
    const article = articleSnapshot.data();
    if (isTest) {
      const gmail = process.env.GMAIL_USER?.trim();
      const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, '');
      if (!gmail || !pass || Buffer.byteLength(process.env.NEWS_UNSUBSCRIBE_SECRET || '', 'utf8') < 32) {
        return res.status(503).json({ error: 'Gmail delivery is not configured. Set GMAIL_USER, GMAIL_APP_PASSWORD, and NEWS_UNSUBSCRIBE_SECRET.' });
      }
      if (!admin.email) return res.status(400).json({ error: 'Your account has no email address.' });
      const message = makeEmail(article, unsubscribeUrl(admin.uid));
      await nodemailer.createTransport({
        service: 'gmail',
        auth: { user: gmail, pass },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 20000
      }).sendMail({
        from: { name: 'Aurora', address: gmail },
        to: admin.email,
        subject: `[TEST] ${message.subject}`.slice(0, 250),
        html: message.html,
        text: message.text
      });
      try {
        await articleRef.collection('logs').add({
          action: 'test email sent',
          actorName: admin.name || admin.email || 'Admin',
          actorEmail: admin.email || '',
          timestamp: new Date()
        });
      } catch (logError) {
        console.error('Could not write the news test log:', logError);
      }
      return res.status(200).json({ test: true, to: admin.email });
    }
    if (article.status !== 'published' || article.deleted === true) {
      return res.status(409).json({ error: 'Only published announcements can be emailed.' });
    }

    const subscribers = await db.collection('newsSubscriptions')
      .where('subscribed', '==', true)
      .get();
    if (subscribers.empty) {
      return res.status(200).json({ total: 0, sent: 0, failed: 0, skipped: 0, deferred: 0 });
    }

    const gmailUser = process.env.GMAIL_USER?.trim();
    const appPassword = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, '');
    if (!gmailUser || !appPassword || Buffer.byteLength(process.env.NEWS_UNSUBSCRIBE_SECRET || '', 'utf8') < 32) {
      return res.status(503).json({ error: 'Gmail delivery is not configured. Set GMAIL_USER, GMAIL_APP_PASSWORD, and NEWS_UNSUBSCRIBE_SECRET.' });
    }

    statusRef = db.collection('newsEmailStatus').doc(newsId);
    const claim = await claimSend(db, statusRef, admin, newsId, Number(article.revision) || 1);
    if (!claim.ok) {
      return res.status(409).json({
        error: claim.code === 'ALREADY_SENT'
          ? 'These emails were already sent and cannot be sent again.'
          : 'Another admin is sending these emails right now.',
        code: claim.code,
        status: claim.status
      });
    }
    claimed = true;

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: gmailUser, pass: appPassword },
      pool: true,
      maxConnections: 5,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000
    });

    const startedAt = Date.now();
    const revision = Number(article.revision) || 1;
    const counters = { total: subscribers.size, sent: 0, failed: 0, skipped: 0, deferred: 0, retryable: 0 };
    const isValidRecipient = (subscriber) => (
      /^[A-Za-z0-9:_-]{1,128}$/.test(subscriber.id)
      && subscriber.data().uid === subscriber.id
      && isSchoolRecipient(subscriber.data().email)
    );
    const pending = subscribers.docs.filter(isValidRecipient);
    const failures = [];
    const noteFailure = (email, reason) => {
      if (failures.length < MAX_FAILURES_LISTED) {
        failures.push({ email: String(email || 'unknown').slice(0, 254), reason: String(reason || 'Unknown error').slice(0, 160) });
      }
    };
    subscribers.docs.filter((subscriber) => !isValidRecipient(subscriber)).forEach((subscriber) => {
      noteFailure(subscriber.data().email, 'Invalid or non-school address');
    });
    counters.failed += subscribers.size - pending.length;

    // Live progress: the admin page listens to this status document, so the
    // counters are written (throttled) while the emails are going out.
    let lastReport = 0;
    let reportInFlight = Promise.resolve();
    let reporting = false;
    const progressFields = () => ({
      total: counters.total,
      processed: counters.sent + counters.failed + counters.skipped,
      sent: counters.sent,
      skipped: counters.skipped,
      failed: counters.failed,
      failedList: failures,
      progressAt: new Date()
    });
    const report = (force = false) => {
      if (reporting || (!force && Date.now() - lastReport < PROGRESS_INTERVAL_MS)) return reportInFlight;
      reporting = true;
      lastReport = Date.now();
      reportInFlight = statusRef.update(progressFields())
        .catch((progressError) => console.error('Could not write send progress:', progressError))
        .finally(() => { reporting = false; });
      return reportInFlight;
    };
    await report(true);

    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < pending.length) {
        if (Date.now() - startedAt > TIME_BUDGET_MS) break; // leave the rest for a retry
        const subscriber = pending[nextIndex++];
        const uid = subscriber.id;
        const email = subscriber.data().email;
        const deliveryRef = db.collection('newsDeliveries').doc(`${newsId}_${revision}_${uid}`);
        let claimed = false;
        try {
          claimed = await claimDelivery(db, deliveryRef, { newsId, revision, uid, email });
          if (!claimed) {
            counters.skipped++;
            report();
            continue;
          }
          const link = unsubscribeUrl(uid);
          const message = makeEmail(article, link);
          for (let attempt = 1; ; attempt += 1) {
            try {
              await transporter.sendMail({
                from: `"Aurora Student Union" <${gmailUser}>`,
                to: email,
                subject: message.subject,
                text: message.text,
                html: message.html,
                headers: {
                  'List-Unsubscribe': `<${link}>`,
                  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
                }
              });
              break;
            } catch (sendError) {
              const outOfTime = Date.now() - startedAt > TIME_BUDGET_MS;
              if (attempt >= SEND_ATTEMPTS || isPermanentMailError(sendError) || outOfTime) {
                sendError.transient = !isPermanentMailError(sendError);
                throw sendError;
              }
              console.warn(`Attempt ${attempt} failed for subscriber ${uid}, retrying:`, sendError?.message || sendError);
              await sleep(RETRY_DELAYS_MS[attempt - 1] || 4000);
            }
          }
          await deliveryRef.update({ status: 'sent', sentAt: new Date() });
          counters.sent++;
          report();
        } catch (error) {
          console.error(`Could not deliver news ${newsId} to subscriber ${uid}:`, error);
          if (claimed) {
            try {
              await deliveryRef.set({ newsId, revision, uid, email, status: 'failed', failedAt: new Date() });
            } catch (writeError) {
              console.error(`Could not record failed delivery for ${uid}:`, writeError);
            }
          }
          counters.failed++;
          if (error?.transient === true) counters.retryable++;
          noteFailure(email, error?.response || error?.message);
          report();
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(5, pending.length) }, worker));
    } finally {
      counters.deferred = Math.max(0, pending.length - nextIndex);
      try { transporter.close(); } catch { /* ignore */ }
    }

    const delivered = counters.sent + counters.skipped;
    let finalStatus = 'sent';
    // Emails that failed for a temporary reason keep the send open, so the admin
    // can resume it and only those recipients are tried again.
    if (counters.deferred > 0 || counters.retryable > 0) finalStatus = 'partial';
    else if (delivered === 0 && counters.failed > 0) finalStatus = 'failed';

    const completedAt = finalStatus === 'sent' ? new Date() : null;
    const durationMs = Date.now() - startedAt;
    await reportInFlight; // a late progress write must not overwrite the final numbers
    await statusRef.set({
      status: finalStatus,
      completedAt,
      delivered,
      failed: counters.failed,
      remaining: counters.deferred + counters.retryable,
      total: counters.total,
      processed: counters.sent + counters.failed + counters.skipped,
      sent: counters.sent,
      skipped: counters.skipped,
      failedList: failures,
      durationMs,
      updatedAt: new Date()
    }, { merge: true });
    finalised = true;

    try {
      await articleRef.collection('logs').add({
        action: finalStatus === 'sent' ? 'emailed' : (finalStatus === 'partial' ? 'email partly sent' : 'email failed'),
        actorName: admin.name || admin.email || 'Admin',
        actorEmail: admin.email || '',
        timestamp: new Date()
      });
    } catch (logError) {
      console.error('Could not write the news email log:', logError);
    }

    const { retryable, ...publicCounters } = counters;
    return res.status(200).json({
      ...publicCounters,
      deferred: counters.deferred + retryable,
      status: finalStatus,
      info: publicStatus({
        status: finalStatus,
        startedAt: claim.start.startedAt,
        startedByName: claim.start.startedByName,
        startedByEmail: claim.start.startedByEmail,
        completedAt,
        delivered,
        failed: counters.failed,
        remaining: counters.deferred + counters.retryable,
        total: counters.total,
        sent: counters.sent,
        skipped: counters.skipped,
        processed: counters.sent + counters.failed + counters.skipped,
        durationMs,
        failedList: failures
      })
    });
  } catch (error) {
    console.error('News email delivery failed:', error);
    if (claimed && !finalised && statusRef) {
      try {
        await statusRef.set({ status: 'failed', completedAt: null, updatedAt: new Date(), error: String(error?.message || '').slice(0, 300) }, { merge: true });
      } catch (releaseError) {
        console.error('Could not release the news email lock:', releaseError);
      }
    }
    return res.status(500).json({ error: 'Subscriber email delivery failed. Nothing was marked as sent, so you can try again.' });
  }
}