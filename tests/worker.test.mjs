// worker/index.js：只收後端說是自己發的內容，並且只回收下過的東西。
//
//     node --test          （在 repo 根目錄；不必安裝任何套件）

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

const SITE = 'https://shop.example';
const TICKET = `1790000000.${'a'.repeat(64)}`;

let files, asked, answer, env;

beforeEach(() => {
  files = new Map();
  asked = [];
  answer = 204;
  env = {
    API_BASE: 'https://backend.example/v/shop',
    ASSETS: { fetch: async (request) => new Response('asset', { status: 404, headers: { 'X-From': new URL(request.url).pathname } }) },
    PUBLISHED: {
      get: async (name, type) => { assert.equal(type, 'arrayBuffer'); return files.get(name) ?? null; },
      put: async (name, body) => { files.set(name, body); },
      delete: async (name) => { files.delete(name); },
    },
  };
  globalThis.fetch = async (url, init) => {
    asked.push({ url: String(url), ...JSON.parse(init.body) });
    if (answer instanceof Error) throw answer;
    return new Response(null, { status: answer });
  };
});

const call = (method, path, { body, ticket = TICKET, headers = {} } = {}) => worker.fetch(new Request(SITE + path, {
  method, body, headers: { ...(ticket ? { 'X-Publish-Ticket': ticket } : {}), ...headers },
}), env);

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Buffer.from(digest).toString('hex');
}

test('後端說是，才收下；收下之後訪客就看得到', async () => {
  assert.equal((await call('GET', '/intro/3.json')).status, 404);
  assert.equal((await call('PUT', '/_publish/intro/3.json', { body: '{"name":"戲"}' })).status, 204);
  assert.deepEqual(asked, [{
    url: 'https://backend.example/v/shop/api/publish/verify',
    method: 'PUT', name: 'intro/3.json', digest: await sha256('{"name":"戲"}'), ticket: TICKET,
  }]);
  const res = await call('GET', '/intro/3.json');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { name: '戲' });
  assert.match(res.headers.get('Content-Type'), /^application\/json/);
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=60');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('Content-Security-Policy'), "default-src 'none'");
});

test('圖片可以快取一年，HEAD 不帶內容', async () => {
  await call('PUT', '/_publish/img/3/cover-2.webp', { body: 'webp' });
  const res = await call('GET', '/img/3/cover-2.webp');
  assert.equal(res.headers.get('Content-Type'), 'image/webp');
  assert.match(res.headers.get('Cache-Control'), /immutable/);
  const head = await call('HEAD', '/img/3/cover-2.webp');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('拿下來也要票券', async () => {
  await call('PUT', '/_publish/intro/3.json', { body: '{}' });
  assert.equal((await call('DELETE', '/_publish/intro/3.json', { ticket: null })).status, 403);
  assert.ok(files.has('intro/3.json'));
  assert.equal((await call('DELETE', '/_publish/intro/3.json')).status, 204);
  assert.equal((await call('GET', '/intro/3.json')).status, 404);
});

test('後端說不是、或沒辦法回答，都不收', async () => {
  for (const [status, expected] of [[403, 403], [404, 502], [200, 502], [503, 502]]) {
    answer = status;
    assert.equal((await call('PUT', '/_publish/intro/3.json', { body: '{}' })).status, expected);
  }
  assert.equal(files.size, 0);
});

test('票券不像樣、內容太大，連問都不用問', async () => {
  for (const ticket of [null, 'x', `${TICKET}0`]) {
    assert.equal((await call('PUT', '/_publish/intro/3.json', { body: '{}', ticket })).status, 403);
  }
  const big = 'x'.repeat(2 * 1024 * 1024 + 1);
  assert.equal((await call('PUT', '/_publish/intro/3.json', { body: big })).status, 413);
  assert.deepEqual(asked, []);
});

test('只認得那幾種名字，其他網址交還給靜態檔', async () => {
  for (const path of ['/', '/nope', '/mmg/1', '/intro/abc.json', '/intro/1.json/x', '/img/1/cover-1.png',
                      '/_publish/index.html', '/_publish/js/main.js', '/_publish/intro/../index.html', '/intro/%31.json']) {
    const res = await call('GET', path);
    assert.equal(res.headers.get('X-From') !== null, true, path);
  }
  const res = await call('PUT', '/_publish/js/main.js', { body: 'evil' });
  assert.equal(await res.text(), 'asset');
  assert.equal(files.size, 0);
  assert.deepEqual(asked, []);
});

test('方法不對回 405', async () => {
  assert.equal((await call('POST', '/intro/3.json', { body: 'x' })).status, 405);
  assert.equal((await call('GET', '/_publish/intro/3.json')).status, 405);
});

// ── 保活 ─────────────────────────────────────────────────────────

/** 照順序回這些狀態碼（用完就一直回最後一個），重試之間不真的等。回傳打過哪些網址。 */
async function wake(...statuses) {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return new Response('x', { status: statuses.length > 1 ? statuses.shift() : statuses[0] });
  };
  const wait = globalThis.setTimeout;
  globalThis.setTimeout = (done) => wait(done, 0);
  try {
    await worker.scheduled({}, env);
    return { urls };
  } catch (error) {
    return { urls, error };
  } finally {
    globalThis.setTimeout = wait;
  }
}

test('定時打後端的健康檢查，沒醒就再試一次', async () => {
  assert.deepEqual(await wake(200), { urls: ['https://backend.example/api/health'] });
  const { urls, error } = await wake(503, 200);
  assert.equal(urls.length, 2);
  assert.equal(error, undefined);
});

test('一直沒醒的話要拋出去，Cloudflare 才會記成失敗', async () => {
  const { urls, error } = await wake(503);
  assert.equal(urls.length, 3);
  assert.match(error.message, /HTTP 503/);
});
