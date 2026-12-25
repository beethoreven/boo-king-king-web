/**
 * 這個站唯一的伺服器程式：收下後端推來的劇本簡介（內容與圖片），再回給訪客。
 *
 * 其他檔案都是靜態檔，由 Cloudflare 直接回，不經過這裡——只有「對不到靜態檔的網址」才會
 * 叫到這支。靜態檔不計次數；叫到這支的有每日次數上限（整個 Cloudflare 帳號共用），用完
 * 的話只有簡介的內容與圖片暫時看不到，登入與預約照常。
 *
 *     GET  /intro/3.json、/img/3/cover-2.webp …   訪客看簡介頁
 *     PUT、DELETE  /_publish/<同樣的名字>          後端推上來、拿下來（後端的 publish.py）
 *
 * ## 誰可以推
 *
 * 推的請求帶著一張票券。這裡不認得票券，也沒有任何金鑰：把動作、名字、內容的雜湊與票券
 * 一起拿回去問 wrangler.jsonc 裡寫的那個後端（API_BASE），它說是自己發的才收下。票券只
 * 對那一個動作、那一份內容有效，所以內容在路上被換掉、或拿別的名字來用都不會過。
 *
 * ★ 名字的形狀跟後端 publish.py 的 NAME 要一致。不是這個形狀的一律當成一般網址處理。
 * ★ _headers 只套用在靜態檔，這支的回應要自己帶安全標頭。
 */

const NAME = /^(?:intro\/[0-9]{1,9}\.json|img\/[0-9]{1,9}\/(?:cover|character-[0-9]{1,9})-[0-9]{1,9}\.webp)$/;
const TICKET = /^[0-9]{10}\.[0-9a-f]{64}$/;
const PUBLISH = '/_publish/';
// 封面縮過之後通常一兩百 KB，一齣簡介的文字最多幾十 KB。
const MAX_BYTES = 2 * 1024 * 1024;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const publishing = pathname.startsWith(PUBLISH);
    const name = pathname.slice(publishing ? PUBLISH.length : 1);
    if (!NAME.test(name)) return env.ASSETS.fetch(request);
    return publishing ? receive(request, env, name) : serve(request, env, name);
  },
};

function reply(status, body = null, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

async function serve(request, env, name) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return reply(405, null, { Allow: 'GET, HEAD' });
  const body = await env.PUBLISHED.get(name, 'arrayBuffer');
  if (body === null) return reply(404);
  const isPage = name.endsWith('.json');
  return reply(200, request.method === 'HEAD' ? null : body, {
    'Content-Type': isPage ? 'application/json; charset=utf-8' : 'image/webp',
    // 圖片的檔名帶版本號，換圖就是新網址，可以放心留一年。
    'Cache-Control': isPage ? 'public, max-age=60' : 'public, max-age=31536000, immutable',
  });
}

async function receive(request, env, name) {
  const { method } = request;
  if (method !== 'PUT' && method !== 'DELETE') return reply(405, null, { Allow: 'PUT, DELETE' });
  const ticket = request.headers.get('X-Publish-Ticket') ?? '';
  if (!TICKET.test(ticket)) return reply(403);
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BYTES) return reply(413);
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BYTES) return reply(413);

  const digest = hex(await crypto.subtle.digest('SHA-256', body));
  const answer = await fetch(`${env.API_BASE}/api/publish/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, name, digest, ticket }),
  });
  // 只有後端明確說「是」（204）才收。說不是、或後端沒辦法回答，都不動。
  if (answer.status !== 204) return reply(answer.status === 403 ? 403 : 502);

  if (method === 'PUT') await env.PUBLISHED.put(name, body);
  else await env.PUBLISHED.delete(name);
  return reply(204);
}

function hex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
