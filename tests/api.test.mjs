// js/api.js：後端忙的時候自己重送、公開簡介從這個站拿。
//
// 模組在載入當下就讀網址與設定，所以先把假的瀏覽器準備好再 import。

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
const beacons = [];
let respond;

for (const [name, value] of Object.entries({
  window: {
    location: { hostname: 'shop.example', search: '', origin: 'https://shop.example' },
    __BOO_KING_KING_API_HOST__: 'https://backend.example',
    __BOO_KING_KING_VARIANT__: 'shop',
  },
  localStorage: { getItem: () => 'token', setItem() {}, removeItem() {} },
  navigator: { sendBeacon: (url) => { beacons.push(url); return true; } },
  fetch: async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {} });
    return respond(calls.length);
  },
  setTimeout: (fn) => { queueMicrotask(fn); return 0; },      // 測試裡不真的等
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

const { api, publicIntro, countIntroView, setWaker, WAKE_URL } = await import('../js/api.js');
const { refreshStatus } = await import('../js/auth.js');

const json = (status, body) => new Response(JSON.stringify(body), { status });
const busy = (code) => json(503, { error: '現在使用的人比較多，請稍候再試', code });

beforeEach(() => { calls.length = 0; beacons.length = 0; setWaker(null); });

test('後端忙的時候等一下再送，輪到了就照常', async () => {
  respond = (n) => (n < 3 ? busy('busy') : json(201, { id: 7 }));
  assert.deepEqual(await api.post('/api/bookings', { request_id: 'x' }), { id: 7 });
  assert.equal(calls.length, 3);
});

test('一直忙就把後端的話顯示出來，不會無止盡地送', async () => {
  respond = () => busy('busy');
  await assert.rejects(api.get('/api/mmg'), { status: 503, message: '現在使用的人比較多，請稍候再試' });
  assert.equal(calls.length, 7);
});

test('可能做到一半的那一種，只有讀取才重送', async () => {
  respond = () => busy('db_busy');
  await assert.rejects(api.put('/api/admin/mmg/1', {}), { status: 503 });
  assert.equal(calls.length, 1);
  calls.length = 0;
  respond = (n) => (n < 2 ? busy('db_busy') : json(200, []));
  assert.deepEqual(await api.get('/api/mmg'), []);
});

test('其他錯誤不重送', async () => {
  for (const status of [400, 409, 429, 500, 503]) {
    calls.length = 0;
    respond = () => json(status, { error: 'x' });
    await assert.rejects(api.get('/api/mmg'), { status });
    assert.equal(calls.length, 1, String(status));
  }
});

test('公開簡介從這個站拿，而且不帶登入憑證', async () => {
  respond = () => json(200, { name: '戲' });
  assert.deepEqual(await publicIntro(3), { name: '戲' });
  assert.deepEqual(calls, [{ url: '/intro/3.json', method: 'GET', headers: {} }]);
  respond = () => json(404, null);
  await assert.rejects(publicIntro(4), { status: 404 });
  countIntroView(3);
  assert.deepEqual(beacons, ['https://backend.example/v/shop/api/public/mmg/3/view']);
});

// ── 連不上後端 ──────────────────────────────────────────

const offline = () => { throw new TypeError('Failed to fetch'); };
/** 假的等待畫面：wait() 依序回傳 answers，記下被等了幾次。 */
const fakeWaker = (...answers) => {
  const waker = { waits: 0, slow: (promise) => promise, wait: async () => answers[waker.waits++] ?? true };
  setWaker(waker);
  return waker;
};

test('讀取與登入連不上時，等後端醒來自動重送', async () => {
  const waker = fakeWaker();
  respond = (n) => (n === 1 ? offline() : json(200, [1]));
  assert.deepEqual(await api.get('/api/mmg'), [1]);
  calls.length = 0;
  assert.deepEqual(await api.post('/auth/login', {}, { again: true }), [1]);
  assert.deepEqual([waker.waits, calls.length], [2, 2]);
});

test('使用者不等了、或後端醒著卻一直失敗：停下來，而且不是瀏覽器的原文', async () => {
  respond = offline;
  fakeWaker(false);
  await assert.rejects(api.get('/api/mmg'), { status: 0, message: '連不上系統，請稍後再試' });
  assert.equal(calls.length, 1);
  calls.length = 0;
  fakeWaker();
  await assert.rejects(api.get('/api/mmg'), { status: 0 });
  assert.equal(calls.length, 4);
});

test('寫入送出去才斷的，不自動重送，而且說不確定', async () => {
  respond = () => json(200, []);
  await api.get('/api/mmg');                 // 剛跟後端說過話
  calls.length = 0;
  const waker = fakeWaker();
  respond = offline;
  await assert.rejects(api.post('/api/bookings', {}), { status: 0, unsure: true });
  assert.deepEqual([waker.waits, calls.length], [0, 1]);
});

test('太久沒跟後端說話，寫入之前先確認它醒著；不等了就一定沒送出', async (t) => {
  const later = Date.now() + 60 * 60_000;
  t.mock.method(Date, 'now', () => later);
  respond = offline;
  fakeWaker(false);
  await assert.rejects(api.post('/api/bookings', {}), { status: 0, unsure: false });
  assert.deepEqual(calls.map((c) => c.url), [WAKE_URL]);

  calls.length = 0;
  respond = (n) => (n === 1 ? offline() : json(201, { id: 7 }));
  fakeWaker(true);
  assert.deepEqual(await api.post('/api/bookings', {}), { id: 7 });
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'POST']);
});

test('問不到「我是誰」不等於沒登入', async () => {
  respond = offline;
  await assert.rejects(refreshStatus({ quiet: true }), { status: 0 });
  respond = () => json(500, { error: 'x' });
  await assert.rejects(refreshStatus(), { status: 500 });
  respond = () => json(401, { error: 'x' });
  assert.equal(await refreshStatus(), null);
});
