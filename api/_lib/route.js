import { guard, bearerToken } from './http.js';
import { verifyRequestAppCheck } from './app-check.js';
import { logError, logInfo, logWarn, newRequestId } from './logger.js';
import { recordSystemEvent } from './telemetry-store.js';

/**
 * Wrap a Vercel API handler with the shared method/CORS, structured request logging,
 * and optional App Check gates. When auth is configured, handlers receive a lazy
 * requireAuth() callback. Keeping authentication inside the handler's try/catch
 * preserves each route's error policy.
 */
export function route({ methods = ['GET', 'POST'], appCheck = false, auth = null } = {}, handler) {
  if (typeof handler !== 'function') throw new TypeError('route() requires a handler function');

  return async function routedHandler(req, res) {
    const requestId = newRequestId();
    const startedAt = Date.now();
    const rawUrl = String(req.url || '');
    const path = rawUrl.split('?')[0] || '/';
    res.setHeader('X-Request-Id', requestId);

    const logFinish = () => {
      const status = res.statusCode || 200;
      const durationMs = Date.now() - startedAt;
      const fields = { requestId, method: req.method, path, status, durationMs };
      if (status >= 500) {
        logError('api.request', fields);
        recordSystemEvent({ level: 'error', event: 'api.request', ...fields, message: `${req.method} ${path} returned HTTP ${status}` });
      } else if (status >= 400) logWarn('api.request', fields);
      else logInfo('api.request', fields);
    };
    if (typeof res.once === 'function') res.once('finish', logFinish);

    if (!guard(req, res, methods)) return;
    if (appCheck && !(await verifyRequestAppCheck(req, res))) return;

    const token = bearerToken(req);
    const requireAuth = auth ? async () => {
      const identity = await auth.resolve({ req, token });
      if (!identity) {
        const status = Number.isInteger(auth.status) ? auth.status : 403;
        res.status(status).json({
          error: auth.error || 'You are not authorised to use this endpoint.',
          ...(auth.code ? { code: auth.code } : {})
        });
        return null;
      }
      return identity;
    } : null;

    try {
      return await handler(req, res, { token, requireAuth, requestId });
    } catch (err) {
      logError('api.unhandled', { requestId, method: req.method, path, error: err });
      recordSystemEvent({ level: 'error', event: 'api.unhandled', requestId, path, message: err?.message || 'Unhandled error' });
      if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error.', requestId });
      }
    }
  };
}
