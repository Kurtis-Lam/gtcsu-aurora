import { CONTACT_EMAIL, INSTAGRAM, INSTAGRAM_URL } from './aurora-knowledge.js';

export const DEFAULT_AI_MODEL = 'deepseek/deepseek-v4.1-flash-1214';
export const FALLBACK_OPENROUTER_MODEL = 'openrouter/free';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

const PROVIDER_LABELS = {
  openrouter: 'OpenRouter',
  gemini: 'Gemini',
  openai: 'OpenAI'
};

const PROVIDER_ENDPOINTS = {
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions'
};

export const aiModel = () => process.env.AI_MODEL?.trim() || DEFAULT_AI_MODEL;

export function detectAiProvider(key) {
  const value = String(key || '').trim();
  if (/^sk-or-/i.test(value)) return 'openrouter';
  if (/^AIza/.test(value)) return 'gemini';
  if (/^sk-/i.test(value)) return 'openai';
  return 'openrouter';
}

export function aiProviderLabel(provider) {
  return PROVIDER_LABELS[provider] || 'AI';
}

export function aiEndpointFor(provider) {
  return PROVIDER_ENDPOINTS[provider] || PROVIDER_ENDPOINTS.openrouter;
}

export function aiModelFor(provider) {
  const configured = process.env.AI_MODEL?.trim();
  if (provider === 'gemini') {
    return configured && /^gemini-/i.test(configured) ? configured : DEFAULT_GEMINI_MODEL;
  }
  if (provider === 'openai') {
    return configured && /^(gpt-|o1|o3|o4)/i.test(configured) ? configured : DEFAULT_OPENAI_MODEL;
  }
  return configured || DEFAULT_AI_MODEL;
}

/**
 * Parse newline-separated API keys from AI_KEY.
 * Supports raw keys (auto-detected by prefix) or optional `provider:key` lines.
 */
export function parseAiKeys(raw = process.env.AI_KEY) {
  if (!raw || typeof raw !== 'string') return [];
  const normalized = raw
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\r\\n|\\n|\\r/g, '\n');

  const entries = [];
  for (const rawLine of normalized.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^["']|["']$/g, '').trim();
    if (!line || line.startsWith('#')) continue;
    const prefixMatch = line.match(/^(openrouter|gemini|openai):(.+)$/i);
    const provider = prefixMatch ? prefixMatch[1].toLowerCase() : detectAiProvider(line);
    const key = (prefixMatch ? prefixMatch[2] : line).trim();
    if (!key) continue;
    entries.push({ provider, key, index: entries.length });
  }
  return entries;
}

function buildHeaders(entry, title) {
  const headers = {
    Authorization: `Bearer ${entry.key}`,
    'Content-Type': 'application/json'
  };
  if (entry.provider === 'openrouter' && title) {
    headers['X-Title'] = title;
  }
  return headers;
}

async function sendCompletionRequest(entry, payload, signal, title, disableReasoning) {
  const request = async (bodyPayload) => {
    const response = await fetch(aiEndpointFor(entry.provider), {
      method: 'POST',
      headers: buildHeaders(entry, title),
      body: JSON.stringify(bodyPayload),
      signal
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  };

  if (disableReasoning && entry.provider === 'openrouter') {
    const result = await request({ ...payload, reasoning: { enabled: false } });
    if (result.response.status === 400 && /reasoning|effort|thinking/i.test(String(result.data?.error?.message || ''))) {
      return request(payload);
    }
    return result;
  }
  return request(payload);
}

/**
 * Call the chat completions endpoint using the first key in `keys`, falling back
 * to subsequent keys on HTTP errors, network errors, or empty responses.
 * If every key fails and any OpenRouter key was using a non-free model, retry
 * with `FALLBACK_OPENROUTER_MODEL` (`openrouter/free`).
 */
export async function aiChatComplete({
  keys,
  payload,
  signal,
  title = '',
  disableReasoning = false
}) {
  const list = Array.isArray(keys) ? keys : parseAiKeys();
  if (!list.length) {
    throw new Error('AI_KEY is not configured.');
  }

  const attempts = list.map((entry) => ({
    entry,
    model: payload.model || aiModelFor(entry.provider)
  }));
  for (const entry of list) {
    const primary = payload.model || aiModelFor(entry.provider);
    if (entry.provider === 'openrouter' && primary !== FALLBACK_OPENROUTER_MODEL) {
      attempts.push({ entry, model: FALLBACK_OPENROUTER_MODEL });
    }
  }

  let lastError = null;
  for (let i = 0; i < attempts.length; i++) {
    if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
    const { entry, model } = attempts[i];
    const providerLabel = aiProviderLabel(entry.provider);
    const bodyPayload = { ...payload, model };

    try {
      const { response, data } = await sendCompletionRequest(entry, bodyPayload, signal, title, disableReasoning);
      const message = data.choices?.[0]?.message;
      if (!response.ok || data.error || !message) {
        const errMsg = data.error?.message || (response.ok ? 'empty reply' : `HTTP ${response.status}`);
        throw new Error(`${providerLabel} ${response.status}: ${errMsg}`);
      }
      return { response, data, message, entry, model };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
      if (i < attempts.length - 1) {
        console.warn(`ai attempt #${i + 1} (${entry.provider} / ${model}) failed, falling back:`, err.message);
      }
    }
  }

  throw lastError || new Error('All configured AI keys failed.');
}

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
  return /(?:OpenRouter|Gemini|OpenAI|AI) (402|408|429|5\d\d)\b/i.test(msg)
    || /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|network|unavailable|overloaded|rate limit/i.test(msg);
}

export function hasChineseText(text) {
  const cleaned = String(text || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, ' ')
    .replace(/@[A-Za-z0-9._]+/g, ' ');
  const cjkCount = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
  if (!cjkCount) return false;
  const latinWords = (cleaned.match(/[A-Za-z]{2,}/g) || []).length;
  if (!latinWords) return true;
  // Treat mixed queries as Chinese only when CJK is substantial (~2 CJK chars per English word)
  // so English questions mentioning a Chinese shop or person name stay in English.
  return cjkCount >= latinWords * 2;
}

/**
 * Build the system prompt for auto-naming a chat so the generated title matches
 * the language of the user's messages (explicitly preventing English chats from
 * being titled in Chinese and keeping Chinese chats in Traditional Chinese).
 */
export function buildTitleSystemPrompt(items = []) {
  const userText = items
    .filter((item) => item?.role === 'user')
    .map((item) => String(item.content || '').replace(/^\[[^\]]{1,80}\]\s*/, ''))
    .join('\n')
    .trim();
  const sample = userText || items.map((item) => String(item?.content || '')).join('\n').trim();
  if (hasChineseText(sample)) {
    return 'Name this chat. Reply with only a short title in Traditional Chinese (Hong Kong) that says what the chat is about (about 4 to 12 characters). Match the language of the chat and do not translate into English. No quotes, no markdown, no trailing punctuation.';
  }
  return 'Name this chat. Reply with only a short title in the exact same language as the user\'s messages (at most 6 words) that says what the chat is about. If the user wrote in English, the title must be in English only; do not use Chinese characters or translate into Chinese. No quotes, no markdown, no trailing punctuation.';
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
      ? `Aurora AI 目前暫時無法使用，請稍後再試。如有急切查詢，請瀏覽網站「最新消息」頁面、Instagram [${INSTAGRAM}](${INSTAGRAM_URL}) 或電郵至 ${CONTACT_EMAIL}。`
      : `Aurora AI is currently unavailable. Please try again in a few minutes. In the meantime, you can check the News page, Instagram [${INSTAGRAM}](${INSTAGRAM_URL}), or email ${CONTACT_EMAIL}.`;
  }
  return zh
    ? 'Aurora AI 服務目前暫時無法使用，請稍後再試。'
    : 'Aurora AI is currently unavailable. Please try again in a few minutes.';
}