import test from 'node:test';
import assert from 'node:assert/strict';
import photosHandler from '../api/photos.js';
import { body } from '../api/_lib/http.js';
import { countWords, isRepetitiveSpam, localSpamCheck } from '../api/_lib/handlers/feedback.js';
import { buildVitalsMergePayload } from '../api/_lib/telemetry-store.js';

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    payload: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.payload = data; return this; },
    end() { return this; }
  };
}

test('api/photos rejects prototype property names with 404 immediately', async () => {
  for (const name of ['__proto__', 'toString', 'constructor', 'hasOwnProperty', 'valueOf']) {
    const res = makeRes();
    await photosHandler({ method: 'GET', query: { handler: name }, headers: {} }, res);
    assert.equal(res.statusCode, 404, `expected 404 for ${name}`);
    assert.deepEqual(res.payload, { error: 'Unknown photo API route.' });
  }
});

test('http.body catches Vercel malformed-JSON getter errors cleanly', () => {
  const req = {
    headers: { 'content-type': 'application/json' },
    get body() {
      throw new SyntaxError('Invalid JSON');
    }
  };
  assert.deepEqual(body(req), {});
});

test('feedback validation supports Traditional Chinese, English, and mixed text while catching spam', () => {
  assert.equal(countWords('希望改善校園無線網絡連線'), 12);
  assert.equal(countWords('最近在課室和圖書館使用無線網絡時經常斷線，影響上課查資料和交功課，希望學生會可以向學校反映並改善問題。'), 48);
  assert.equal(countWords('。。。！！！'), 0);
  assert.equal(countWords('Improve school WiFi'), 3);
  assert.equal(countWords('希望學校改善 WiFi 連線問題'), 11);

  assert.equal(isRepetitiveSpam('希望改善校園無線網絡連線'), false);
  assert.equal(isRepetitiveSpam('哈哈哈哈哈哈哈哈'), true);
  assert.equal(isRepetitiveSpam('good food good'), false);
  assert.equal(isRepetitiveSpam('spam spam spam spam spam'), true);

  assert.equal(
    localSpamCheck('希望改善校園無線網絡連線', '最近在課室和圖書館使用無線網絡時經常斷線，影響上課查資料和交功課，希望學生會可以向學校反映並改善問題。'),
    null
  );
  assert.equal(
    localSpamCheck('asdfgh zxcvbn qwrtyp', 'bcdfgh jklmnp qrstvw xyzbcd fghjkl mnpqrs tvwxyz'),
    'looks like gibberish'
  );
});

test('telemetry buildVitalsMergePayload uses nested routes object instead of dotted keys', () => {
  const payload = buildVitalsMergePayload([['_news', { count: 2, lcp: 1400, lcpN: 2, cls: 0 }]], 999);
  assert.equal(payload.updatedAt, 999);
  assert.ok(payload.routes && payload.routes._news);
  assert.ok(payload.routes._news.count);
  assert.ok(payload.routes._news.lcp);
  assert.equal('cls' in payload.routes._news, false);
  assert.equal(Object.keys(payload).some((k) => k.includes('.')), false);
});
