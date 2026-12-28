import aiMain from './_lib/handlers/ai-main.js';
import aiBeta from './_lib/handlers/ai-beta.js';
import aiProvider from './_lib/handlers/ai-provider.js';

export const config = { maxDuration: 120 };

export default async function handler(req, res) {
  const selected = Array.isArray(req.query?.handler)
    ? req.query.handler[0]
    : req.query?.handler;

  if (selected === 'ai-beta') return aiBeta(req, res);
  if (selected === 'ai-provider') return aiProvider(req, res);
  return aiMain(req, res);
}
