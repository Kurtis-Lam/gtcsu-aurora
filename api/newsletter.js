import publishNews from './_lib/handlers/publish-news.js';
import unsubscribeNews from './_lib/handlers/unsubscribe-news.js';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  const selected = Array.isArray(req.query?.handler)
    ? req.query.handler[0]
    : req.query?.handler;

  if (selected === 'publish-news') return publishNews(req, res);
  if (selected === 'unsubscribe-news') return unsubscribeNews(req, res);

  return res.status(404).json({ error: 'Unknown newsletter API route.' });
}
