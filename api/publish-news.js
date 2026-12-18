import { verifyRequestAppCheck } from './_lib/app-check.js';
import { bearerToken, body, guard } from './_lib/http.js';
import { makeEmail, unsubscribeUrl, mailSettings, sendNewsEmails } from './_lib/news-email.js';

export const config = { maxDuration: 60 };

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
      const { user: gmail, pass, ready } = mailSettings();
      if (!ready) {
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
    const result = await sendNewsEmails({
      db,
      admin,
      newsId,
      article,
      articleRef,
      nodemailer,
      logEntry: (action) => ({
        action,
        actorName: admin.name || admin.email || 'Admin',
        actorEmail: admin.email || '',
        timestamp: new Date()
      })
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('News email delivery failed:', error);
    return res.status(500).json({ error: 'Subscriber email delivery failed. Nothing was marked as sent, so you can try again.' });
  }
}