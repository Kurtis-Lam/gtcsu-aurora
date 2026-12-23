import test from 'node:test';
import assert from 'node:assert/strict';
import { logInfo, logError, newRequestId, getRecentLogs } from '../api/_lib/logger.js';

test('newRequestId returns a 12-char id', () => {
  const id = newRequestId();
  assert.equal(typeof id, 'string');
  assert.equal(id.length, 12);
});

test('logger strips sensitive fields and serializes Error objects', () => {
  const originalLog = console.log;
  const originalErr = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    const info = logInfo('test.event', { path: '/api/test', apiKey: 'secret-value', token: 'abc' });
    assert.equal(info.event, 'test.event');
    assert.equal(info.path, '/api/test');
    assert.equal('apiKey' in info, false);
    assert.equal('token' in info, false);

    const errEntry = logError('test.fail', { error: Object.assign(new Error('boom'), { code: 'EFAIL' }) });
    assert.equal(errEntry.level, 'error');
    assert.equal(errEntry.error.message, 'boom');
    assert.equal(errEntry.error.code, 'EFAIL');

    const recent = getRecentLogs();
    assert.equal(recent[0].event, 'test.fail');
    assert.equal(recent[1].event, 'test.event');
  } finally {
    console.log = originalLog;
    console.error = originalErr;
  }
});
