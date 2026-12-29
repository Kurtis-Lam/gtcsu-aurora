import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AI_MODEL,
  FALLBACK_OPENROUTER_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  detectAiProvider,
  aiModelFor,
  parseAiKeys,
  aiChatComplete,
  estimateTokens,
  trimMessagesToTokenBudget,
  isAiUnavailableError,
  hasChineseText,
  buildTitleSystemPrompt,
  aiUnavailableMessage,
  extractReasoningText
} from '../api/_lib/ai-model.js';

test('estimateTokens accounts for CJK and Latin text', () => {
  assert.equal(estimateTokens(''), 0);
  assert.ok(estimateTokens('hello world') >= 2);
  // CJK characters should cost more tokens per character than ASCII
  assert.ok(estimateTokens('學生會最新消息') > estimateTokens('abcdefg'));
});

test('trimMessagesToTokenBudget keeps system prompt and newest turns within budget', () => {
  const messages = [
    { role: 'system', content: 'System prompt.' },
    { role: 'user', content: 'A'.repeat(400) },
    { role: 'assistant', content: 'B'.repeat(400) },
    { role: 'user', content: 'Latest question?' }
  ];
  const trimmed = trimMessagesToTokenBudget(messages, 60);
  assert.equal(trimmed[0].role, 'system');
  assert.equal(trimmed[trimmed.length - 1].content, 'Latest question?');
  assert.ok(trimmed.length < messages.length);
});

test('trimMessagesToTokenBudget drops orphaned leading tool messages', () => {
  const messages = [
    { role: 'system', content: 'Sys' },
    { role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'a', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: '1', content: 'X'.repeat(40) },
    { role: 'user', content: 'Follow up' }
  ];
  const trimmed = trimMessagesToTokenBudget(messages, 45);
  assert.equal(trimmed[0].role, 'system');
  assert.notEqual(trimmed[1]?.role, 'tool');
  assert.equal(trimmed[trimmed.length - 1].content, 'Follow up');
});

test('isAiUnavailableError detects upstream outages and timeouts', () => {
  assert.equal(isAiUnavailableError(new Error('OpenRouter 503: Service Unavailable')), true);
  assert.equal(isAiUnavailableError(new Error('OpenRouter 429: Rate limit exceeded')), true);
  assert.equal(isAiUnavailableError(new Error('Gemini 429: Quota exceeded')), true);
  assert.equal(isAiUnavailableError(new Error('OpenAI 502: Bad Gateway')), true);
  assert.equal(isAiUnavailableError(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), true);
  assert.equal(isAiUnavailableError(new Error('OpenRouter 400: Invalid parameter')), false);
});

test('aiUnavailableMessage returns English and Traditional Chinese fallbacks', () => {
  assert.equal(hasChineseText('請問最新消息'), true);
  assert.equal(hasChineseText('latest news'), false);
  assert.equal(hasChineseText('What discount does 佐賀燒肉谷 offer?'), false);
  assert.equal(hasChineseText('How many people do you need for the 山見 extension offer?'), false);
  assert.equal(hasChineseText('有咩優惠 for Disneyland?'), true);
  assert.equal(hasChineseText('Water Fight 水彈預算係幾多？'), true);
  assert.equal(hasChineseText('Untouched United 的優惠碼和折扣是多少？'), true);
  assert.match(aiUnavailableMessage({ beta: true, zh: false }), /currently unavailable/i);
  assert.match(aiUnavailableMessage({ beta: true, zh: true }), /暫時無法使用/);
});

test('buildTitleSystemPrompt enforces chat language matching', () => {
  const enPrompt = buildTitleSystemPrompt([{ role: 'user', content: 'When is the winter fair?' }]);
  assert.match(enPrompt, /English only/i);
  assert.match(enPrompt, /do not use Chinese characters/i);

  const mixedEnPrompt = buildTitleSystemPrompt([{ role: 'user', content: 'What discount does 佐賀燒肉谷 offer?' }]);
  assert.match(mixedEnPrompt, /English only/i);

  const zhPrompt = buildTitleSystemPrompt([{ role: 'user', content: '請問冬季市集幾時舉行？' }]);
  assert.match(zhPrompt, /Traditional Chinese/i);
  assert.match(zhPrompt, /do not translate into English/i);

  const adminEnWithZhName = buildTitleSystemPrompt([{ role: 'user', content: '[陳大文] List open forms' }]);
  assert.match(adminEnWithZhName, /English only/i);

  const adminZhWithEnName = buildTitleSystemPrompt([{ role: 'user', content: '[Kurtis] 列出所有開放表格' }]);
  assert.match(adminZhWithEnName, /Traditional Chinese/i);

  const assistantIgnored = buildTitleSystemPrompt([
    { role: 'user', content: 'What welfare is available?' },
    { role: 'assistant', content: '以下是學生會提供的優惠和福利詳情，包括餐飲、文具、娛樂及補習社折扣。' }
  ]);
  assert.match(assistantIgnored, /English only/i);
});

test('extractReasoningText pulls string or detail arrays and clips long text', () => {
  assert.equal(extractReasoningText({ reasoning: 'Step 1: check forms.' }), 'Step 1: check forms.');
  assert.equal(
    extractReasoningText({ reasoning_details: [{ text: 'First step' }, { text: 'Second step' }] }),
    'First step\nSecond step'
  );
  assert.equal(extractReasoningText({ content: 'Only reply' }), '');
  const clipped = extractReasoningText({ reasoning: 'a'.repeat(100) }, 20);
  assert.equal(clipped.length, 21);
  assert.ok(clipped.endsWith('…'));
});

test('detectAiProvider and parseAiKeys handle multiline keys and prefixes', () => {
  assert.equal(detectAiProvider('sk-or-v1-abc'), 'openrouter');
  assert.equal(detectAiProvider('AIzaSyExampleKey'), 'gemini');
  assert.equal(detectAiProvider('sk-proj-abc123'), 'openai');

  const parsed = parseAiKeys('\n  sk-or-v1-first  \nAIzaSySecond\n\nopenai:sk-third\n# comment\n');
  assert.deepEqual(parsed, [
    { provider: 'openrouter', key: 'sk-or-v1-first', index: 0 },
    { provider: 'gemini', key: 'AIzaSySecond', index: 1 },
    { provider: 'openai', key: 'sk-third', index: 2 }
  ]);

  const escaped = parseAiKeys('sk-or-v1-one\\nAIzaSyTwo');
  assert.equal(escaped.length, 2);
  assert.equal(escaped[0].provider, 'openrouter');
  assert.equal(escaped[1].provider, 'gemini');
});

test('aiModelFor picks provider-appropriate defaults', () => {
  const previous = process.env.AI_MODEL;
  delete process.env.AI_MODEL;
  try {
    assert.equal(aiModelFor('openrouter'), DEFAULT_AI_MODEL);
    assert.equal(aiModelFor('gemini'), DEFAULT_GEMINI_MODEL);
    assert.equal(aiModelFor('openai'), DEFAULT_OPENAI_MODEL);
    process.env.AI_MODEL = 'openrouter/free';
    assert.equal(aiModelFor('openrouter'), 'openrouter/free');
    assert.equal(aiModelFor('gemini'), DEFAULT_GEMINI_MODEL);
    assert.equal(aiModelFor('openai'), DEFAULT_OPENAI_MODEL);
  } finally {
    if (previous === undefined) delete process.env.AI_MODEL;
    else process.env.AI_MODEL = previous;
  }
});

test('aiChatComplete falls back from first key to next key on failure', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    if (calls.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Hello from fallback' } }]
    }), { status: 200 });
  };
  try {
    const keys = parseAiKeys('sk-or-v1-first\nAIzaSySecond');
    const result = await aiChatComplete({
      keys,
      payload: { messages: [{ role: 'user', content: 'hi' }] },
      disableReasoning: true
    });
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /openrouter\.ai/);
    assert.match(calls[1].url, /generativelanguage\.googleapis\.com/);
    assert.equal(result.entry.provider, 'gemini');
    assert.equal(result.message.content, 'Hello from fallback');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('aiChatComplete falls back from OpenRouter primary model to openrouter/free on failure', async () => {
  const originalFetch = globalThis.fetch;
  const previousModel = process.env.AI_MODEL;
  delete process.env.AI_MODEL;
  const modelsTried = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    modelsTried.push(body.model);
    if (body.model === DEFAULT_AI_MODEL) {
      return new Response(JSON.stringify({ error: { message: 'insufficient credits' } }), { status: 402 });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Hello from free model' } }]
    }), { status: 200 });
  };
  try {
    const keys = parseAiKeys('sk-or-v1-only');
    const result = await aiChatComplete({
      keys,
      payload: { messages: [{ role: 'user', content: 'hi' }] },
      disableReasoning: true
    });
    assert.deepEqual(modelsTried, [DEFAULT_AI_MODEL, FALLBACK_OPENROUTER_MODEL]);
    assert.equal(result.model, FALLBACK_OPENROUTER_MODEL);
    assert.equal(result.message.content, 'Hello from free model');
  } finally {
    globalThis.fetch = originalFetch;
    if (previousModel === undefined) delete process.env.AI_MODEL;
    else process.env.AI_MODEL = previousModel;
  }
});
