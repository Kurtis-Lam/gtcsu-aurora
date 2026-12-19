import submitForm from './_lib/handlers/submit-form.js';
import feedback from './_lib/handlers/feedback.js';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  const selected = Array.isArray(req.query?.handler)
    ? req.query.handler[0]
    : req.query?.handler;

  if (selected === 'submit-form') return submitForm(req, res);
  if (selected === 'feedback') return feedback(req, res);

  return res.status(404).json({ error: 'Unknown forms API route.' });
}
