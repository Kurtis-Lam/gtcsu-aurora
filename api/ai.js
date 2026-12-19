import aiMain from './_lib/handlers/ai-main.js';
import aiBeta from './_lib/handlers/ai-beta.js';

export const config = { maxDuration: 120 };

export default async function handler(req, res) {
  const selected = Array.isArray(req.query?.handler)
    ? req.query.handler[0]
    : req.query?.handler;

  return (selected === 'ai-beta' ? aiBeta : aiMain)(req, res);
}
