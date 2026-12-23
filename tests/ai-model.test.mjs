import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateTokens,
  trimMessagesToTokenBudget,
  isAiUnavailableError,
  hasChineseText,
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
  assert.equal(isAiUnavailableError(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), true);
  assert.equal(isAiUnavailableError(new Error('OpenRouter 400: Invalid parameter')), false);
});

test('aiUnavailableMessage returns English and Traditional Chinese fallbacks', () => {
  assert.equal(hasChineseText('請問最新消息'), true);
  assert.equal(hasChineseText('latest news'), false);
  assert.match(aiUnavailableMessage({ beta: true, zh: false }), /currently unavailable/i);
  assert.match(aiUnavailableMessage({ beta: true, zh: true }), /暫時無法使用/);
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
