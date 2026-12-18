import { guard, bearerToken } from './http.js';
import { verifyRequestAppCheck } from './app-check.js';

/**
 * Wrap a Vercel API handler with the shared method/CORS and optional App Check gates.
 * When auth is configured, handlers receive a lazy requireAuth() callback. Keeping
 * authentication inside the handler's try/catch preserves each route's error policy.
 */
export function route({ methods = ['GET', 'POST'], appCheck = false, auth = null } = {}, handler) {
  if (typeof handler !== 'function') throw new TypeError('route() requires a handler function');

  return async function routedHandler(req, res) {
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

    return handler(req, res, { token, requireAuth });
  };
}
