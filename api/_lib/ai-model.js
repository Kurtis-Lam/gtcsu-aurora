export const DEFAULT_AI_MODEL = 'openrouter/free';

export const aiModel = () => process.env.AI_MODEL?.trim() || DEFAULT_AI_MODEL;

const CJK_RE = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/g;

/**
 * Conservative token estimator: CJK characters average ~1.5 chars/token while
 * Latin/ASCII averages ~4 chars/token. Used to guard against context-window overflow.
 */
export function estimateTokens(text) {
  const value = String(text ?? '');
  if (!value) return 0;
  const cjk = (value.match(CJK_RE) || []).length;
  const other = value.length - cjk;
  return Math.ceil(cjk / 1.5 + other / 4);
}

export function estimateMessageTokens(message) {
  if (!message || typeof message !== 'object') return 0;
  let total = 6; // role + framing overhead
  if (typeof message.content === 'string') total += estimateTokens(message.content);
  else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      total += estimateTokens(typeof part === 'string' ? part : part?.text || '');
    }
  }
  if (Array.isArray(message.tool_calls)) {
    total += estimateTokens(JSON.stringify(message.tool_calls));
  }
  return total;
}

/**
 * Trim oldest non-system history turns so the message list fits within `maxInputTokens`.
 * Always preserves the leading system prompt (if present) and the newest message, and
 * removes any orphaned `tool` messages whose preceding `assistant` tool-call turn was dropped.
 */
export function trimMessagesToTokenBudget(messages, maxInputTokens = 24000) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const hasLeadingSystem = messages[0]?.role === 'system';
  const head = hasLeadingSystem ? [messages[0]] : [];
  const tail = hasLeadingSystem ? messages.slice(1) : messages.slice();

  let budget = maxInputTokens - head.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  if (budget <= 0) {
    // System prompt alone exceeds budget: keep system + latest message (clipped if needed).
    const last = tail[tail.length - 1];
    return last ? [...head, last] : head;
  }

  const kept = [];
  for (let i = tail.length - 1; i >= 0; i--) {
    const msg = tail[i];
    const cost = estimateMessageTokens(msg);
    if (kept.length > 0 && cost > budget) break;
    kept.unshift(msg);
    budget -= cost;
  }

  // Never start trimmed history with an orphaned tool response.
  while (kept.length > 1 && kept[0]?.role === 'tool') kept.shift();
  return [...head, ...kept];
}

export function isAiUnavailableError(err) {
  if (!err) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  const msg = String(err.message || '');
  return /OpenRouter (402|408|429|5\d\d)\b/i.test(msg)
    || /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|network|unavailable|overloaded|rate limit/i.test(msg);
}

export function hasChineseText(text) {
  return /[\u4e00-\u9fff]/.test(String(text || ''));
}

/**
 * Extract plain reasoning text from an OpenRouter assistant message when a model
 * provides `reasoning` or `reasoning_details`. Clipped for safe Firestore storage.
 */
export function extractReasoningText(message, maxChars = 2400) {
  if (!message || typeof message !== 'object') return '';
  let text = '';
  if (typeof message.reasoning === 'string') {
    text = message.reasoning.trim();
  } else if (Array.isArray(message.reasoning_details)) {
    text = message.reasoning_details
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  if (!text) return '';
  return text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text;
}

export function aiUnavailableMessage({ beta = false, zh = false } = {}) {
  if (beta) {
    return zh
      ? 'Aurora AI 目前暫時無法使用，請稍後再試。如有急切查詢，請瀏覽網站「最新消息」頁面、Instagram (@gtcsu_aurora) 或電郵至 aurora@gtcollege.edu.hk。'
      : 'Aurora AI is currently unavailable. Please try again in a few minutes. In the meantime, you can check the News page, Instagram (@gtcsu_aurora), or email aurora@gtcollege.edu.hk.';
  }
  return zh
    ? 'Aurora AI 服務目前暫時無法使用，請稍後再試。'
    : 'Aurora AI is currently unavailable. Please try again in a few minutes.';
}
