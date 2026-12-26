/**
 * 後端 API 的唯一入口。所有 fetch 都走這裡，不要在別的模組直接 fetch——
 * session token 的附加、401 的處理、錯誤訊息的取出都集中在這一支，
 * 分散出去就會有地方漏掉。
 */

// 前端跑在 localhost 上就是本機開發，沒有第二種可能——正式站掛在
// Cloudflare 的網域下。
const HOST = window.location.hostname;
const IS_LOCAL = HOST === 'localhost' || HOST === '127.0.0.1' || HOST === '[::1]';

/**
 * 開發用的網址參數（?apiBase=、?googleClientId=）。**只在本機有效**，正式站
 * 一律當作沒帶。
 *
 * ★ 網址參數是任何人都能寫進連結裡的東西。這一頁會把登入憑證附在每一個請求上
 *   （見 request()），所以正式站要是照著 ?apiBase= 走，別人寄來一個「網域是真的」
 *   的連結，頁面一載入就把憑證送到連結指定的主機——不必點任何東西，也不需要
 *   在頁面裡注入程式。沒登入的人在那一頁按 Google 登入，換到的 Google 憑證
 *   同樣會送過去。
 *
 *   實測（2026-11-19，修正前）：帶 ?apiBase= 開頁面，參數指定的主機收到
 *   GET /auth/status，標頭帶著 Authorization: Bearer <憑證>。
 *
 *   ?googleClientId= 同理：它決定 Google 登入換到的憑證是發給哪一個應用程式的。
 *
 * ★ 判斷看的是**這一頁自己掛在哪個主機**（IS_LOCAL），不是看參數的值像不像
 *   本機——寫連結的人控制得了參數，控制不了這一頁的網域。
 *
 * ★ 這類參數一律從這一支讀，不要自己 new URLSearchParams：分散出去的那一個，
 *   就是少了這道檢查的那一個（tests/dev-params.test.mjs 會擋）。
 *   ?debug=api 不經過這裡：它只開主控台的計數，不改變請求送去哪裡。
 */
export function devParam(name) {
  if (!IS_LOCAL) return null;
  return new URLSearchParams(window.location.search).get(name);
}

// 後端位址，依序取第一個有值的。
//
// ★ 本機那一段不能省。index.html 裡寫死的是**正式站**的後端網址，而本機開發
//   用的是同一份 index.html——少了這一段，在 localhost 開頁面而忘記帶
//   ?apiBase= 的話，這一頁會對正式後端說話。
//
//   正式資料不會因此被寫壞：正式站的 ALLOWED_ORIGINS 不含 localhost，
//   帶 Authorization 的請求都要先過預檢，而預檢回應不含
//   access-control-allow-origin，瀏覽器就不會送出真正的請求（2026-09-01 實測）。
//   真正的代價是**症狀會騙人**——畫面顯示 `Failed to fetch`，看起來像「本機後端
//   沒開」，實際上是「這一頁在跟正式站說話，而正式站不認識它」。查錯方向會歪很久。
//   附帶一提，預檢那個 OPTIONS 還是會送到正式站，把它叫醒。
//
//   所以這裡直接給本機一個合理的預設值，讓那個紀律變成不必要。5001 是後端的
//   預設 port（app.py 的 PORT 預設值）。要在本機打別的後端（例如正式站）仍然
//   可以，帶 ?apiBase= 就好——在本機，查詢參數優先。正式站不讀這個參數
//   （見上面的 devParam）。
//
// 部署形狀只有「靜態託管前端 + Render 後端」一種，不必處理同源或其他託管方式，
// 所以只分本機與正式站兩種。
// 部署識別。後端的網址形狀是 /v/<variant>/api/...，前綴放在所有路徑最前面
// ——因為呼叫端有 /api/... 與 /auth/... 兩種，前綴放最前面才涵蓋得到兩者，
// 而且四十幾個呼叫點完全不用改，只要這裡把它接在 base 後面。
//
// ★ 後端那一段是**斷言**：對不上會回 404「打錯服務了」，防的是這一行填錯。
//   它不是後端用來決定連哪個資料庫的依據——那是後端自己的環境變數。
const VARIANT = window.__BOO_KING_KING_VARIANT__ ?? '';
const PREFIX = VARIANT ? `/v/${VARIANT}` : '';

// ★ 本機那一段也要帶前綴：後端只有 /api/health 不用前綴，其他路徑沒帶前綴
//   一律回 404（缺少店家識別前綴）。?apiBase= 不會自動接前綴，值要自己帶上
//   /v/<店家識別>。
const API_BASE =
  devParam('apiBase') ??
  (IS_LOCAL ? `http://localhost:5001${PREFIX}` : null) ??
  (window.__BOO_KING_KING_API_HOST__ ? window.__BOO_KING_KING_API_HOST__ + PREFIX : null) ??
  '';

const TOKEN_KEY = 'boo_king_king_session';

// 網址加 ?debug=api 打開呼叫計數，正式使用時不會執行到。
//
// 放在這裡是因為這支是全站唯一的 fetch 出口——每一個模組都走 request()，
// 沒有任何地方自己 fetch。在這一點計數就抓得到全部，不會漏。
//
// 注意這裡數的是「應用程式送出幾次呼叫」。瀏覽器實際送出的 HTTP 請求
// 可能更多：跨來源加上 Authorization 標頭會觸發 OPTIONS 預檢，那是
// 瀏覽器自己發的，這一層看不到。要看實際的請求數要開 DevTools 的
// Network 分頁。
const DEBUG_API = new URLSearchParams(window.location.search).get('debug') === 'api';

const apiStats = { total: 0, byPath: new Map(), startedAt: Date.now() };

/** ?debug=api 時可在 console 呼叫 __apiStats() 看累計結果。 */
function statsSnapshot() {
  const seconds = ((Date.now() - apiStats.startedAt) / 1000).toFixed(1);
  const rows = [...apiStats.byPath.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => ({ 呼叫: key, 次數: count }));
  console.table(rows);
  console.log(`總計 ${apiStats.total} 次 / ${seconds} 秒`);
  return { total: apiStats.total, seconds: Number(seconds) };
}

if (DEBUG_API) {
  window.__apiStats = statsSnapshot;
  window.__apiReset = () => {
    apiStats.total = 0;
    apiStats.byPath.clear();
    apiStats.startedAt = Date.now();
    console.log('API 計數已歸零');
  };
  console.log('API 計數已開啟：__apiStats() 看統計，__apiReset() 歸零');
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || null;
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

/** 401 時要做什麼。main.js 啟動時註冊，避免這一層直接相依於畫面。 */
let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

export class ApiError extends Error {
  constructor(status, message, payload) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

// ── 連不上後端 ───────────────────────────────────────────────────
//
// fetch 直接失敗時，瀏覽器只給一句「Failed to fetch」，看不出原因。最常見的是後端休眠了
// （見 wake.js），所以不把那一句丟給使用者，改成等後端醒來再繼續：
//
//   讀取（與登入）   可以安心重送，等到後端醒了就自動重送，呼叫的人感覺不到
//   寫入             送出之後才斷的話，可能已經寫進去了，不能自動重送。改成太久沒跟後端說過
//                    話時，先確認它醒著再送出，失敗就幾乎不會發生在寫入上
const ASLEEP_AFTER_MS = 10 * 60_000;   // 後端閒置 15 分鐘會休眠，抓短一點
const WAKE_ROUNDS = 3;                 // 後端明明醒著、這個請求卻一直失敗：不要無止盡地等
const PROBE_TIMEOUT_MS = 90_000;

export class UnreachableError extends ApiError {
  /** unsure：請求已經送出去了，不知道後端有沒有做。 */
  constructor(message, { unsure = false } = {}) {
    super(0, message, null);
    this.unsure = unsure;
  }
}

/** 叫醒後端用的網址，不碰資料庫。帶店家前綴，後端才會允許這個站讀它的回應。 */
export const WAKE_URL = apiUrl('/api/health');

let lastContactAt = 0;

/** 後端現在有沒有回應。 */
export async function backendAwake() {
  try {
    const res = await fetch(WAKE_URL, { cache: 'no-store', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (res.ok) lastContactAt = Date.now();
    return res.ok;
  } catch {
    return false;
  }
}

/** 連不上時怎麼等。main.js 啟動時註冊（wake.js），避免這一層直接相依於畫面。 */
let waker = null;
export function setWaker(value) {
  waker = value;
}

// ── 後端說「現在比較多人，請稍候再試」時，自己等一下再送 ─────────────
//
// 後端對每家店同時處理的請求數有上限，超過就馬上回 503，不讓它們排隊（後端 app.py 的
// _MAX_IN_FLIGHT）。開賣那一刻大家一起按，幾個請求被退回是正常的，過一兩秒就輪得到。
//
//   busy     還沒開始做任何事就退回來的，什麼方法都可以重送
//   db_busy  可能已經做了一半，只有讀取可以重送
const BUSY_RETRIES = 6;
const BUSY_BASE_MS = 400;
const BUSY_MAX_MS = 4000;

async function shouldRetry(res, method, attempt) {
  if (res.status !== 503 || attempt >= BUSY_RETRIES) return false;
  const { code } = await res.clone().json().catch(() => ({}));
  return code === 'busy' || (code === 'db_busy' && method === 'GET');
}

/** 每次多等一倍（最多 4 秒，全部加起來十幾秒），再加一點隨機，免得大家又同時送出去。 */
const busyDelay = (attempt) => Math.min(BUSY_BASE_MS * 2 ** attempt, BUSY_MAX_MS) * (0.75 + Math.random() / 2);

/**
 * again  可以重送而不會多做一次。讀取一律可以；寫入要自己確定才寫。
 * quiet  連不上就直接失敗，不顯示等待畫面。
 */
async function request(method, path, {
  body, query, file, asBlob, again = method === 'GET', quiet = false,
} = {}) {
  const wake = quiet ? null : waker;
  const url = new URL(API_BASE + path, window.location.origin);
  if (query) {
    // 空字串一律不送——後端把「有這個參數但是空的」跟「沒有這個參數」
    // 都當成不篩選，但少送幾個參數比較好讀，debug 時也看得出使用者
    // 實際篩了什麼。
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
    }
  }

  const headers = {};
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  // 上傳檔案（封面圖）：檔案本身就是請求本體，不包成 JSON 也不用 multipart。
  if (file !== undefined) headers['Content-Type'] = file.type || 'application/octet-stream';

  const startedAt = DEBUG_API ? performance.now() : 0;
  if (!again && wake && Date.now() - lastContactAt > ASLEEP_AFTER_MS
      && !await wake.slow(backendAwake()) && !await wake.wait()) {
    throw new UnreachableError('連不上系統，剛才的操作沒有送出，請稍後再試');
  }

  let res;
  let rounds = 0;
  for (let attempt = 0; ; attempt += 1) {
    const sent = fetch(url, {
      method,
      headers,
      body: file !== undefined ? file : (body !== undefined ? JSON.stringify(body) : undefined),
    });
    try {
      res = await (again && wake ? wake.slow(sent) : sent);
    } catch {
      if (!again) {
        throw new UnreachableError(
          '連線中斷，不確定剛才的操作有沒有完成。請先重新整理確認，再決定要不要重做。', { unsure: true });
      }
      rounds += 1;
      if (!wake || rounds > WAKE_ROUNDS || !await wake.wait()) {
        throw new UnreachableError('連不上系統，請稍後再試');
      }
      attempt -= 1;   // 等後端醒來不算在「後端忙」的重送次數裡
      continue;
    }
    lastContactAt = Date.now();
    if (!await shouldRetry(res, method, attempt)) break;
    await new Promise((done) => setTimeout(done, busyDelay(attempt)));
  }

  if (DEBUG_API) {
    // 統計用 path 不含查詢字串——同一支 API 換不同日期查詢，關心的是
    // 「這支被打了幾次」，把每組參數各算一列只會看不出重點。
    const key = `${method} ${path}`;
    apiStats.total += 1;
    apiStats.byPath.set(key, (apiStats.byPath.get(key) ?? 0) + 1);
    const ms = (performance.now() - startedAt).toFixed(0);
    console.log(`[api #${apiStats.total}] ${key} → ${res.status}  ${ms}ms`);
  }

  // 401 = 憑證無效或過期，要重新登入。
  // 403 = 憑證有效但這個帳號沒有權限（被停用、或權限不足）——
  // 這兩種刻意分開處理：403 去重新登入是沒有用的，只會繞一圈之後
  // 得到同樣的結果，該做的是把訊息顯示給使用者看。
  if (res.status === 401) {
    setToken(null);
    onUnauthorized();
  }

  // 要的是檔案本身（管理員預覽封面圖）：成功就回 Blob，失敗照下面的規則取錯誤訊息。
  if (asBlob && res.ok) return res.blob();

  let payload = null;
  try {
    payload = await res.json();
  } catch {
    // 不是 JSON（例如 502 之類的閘道錯誤頁），維持 null
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      payload?.error || `請求失敗（${res.status}）`,
      payload,
    );
  }
  return payload;
}

export const api = {
  get: (path, query, options) => request('GET', path, { ...options, query }),
  post: (path, body, options) => request('POST', path, { ...options, body }),
  put: (path, body) => request('PUT', path, { body }),
  patch: (path, body) => request('PATCH', path, { body }),
  // DELETE 用查詢字串帶參數而不是 body：帶 body 的 DELETE 在各層
  // proxy 的處理不一致，有些會直接丟掉。
  del: (path, query) => request('DELETE', path, { query }),
  // 檔案當請求本體送出（封面圖上傳）。
  upload: (path, file) => request('PUT', path, { file }),
  // 帶登入憑證拿一個二進位檔，回傳 Blob。<img src> 沒辦法帶憑證，管理員預覽
  // 還沒上架的劇本的封面時用這個。
  blob: (path) => request('GET', path, { asBlob: true }),
};

/** 後端的完整網址（含店家前綴）。 */
function apiUrl(path) {
  return new URL(API_BASE + path, window.location.origin).href;
}

/**
 * 公開的劇本簡介。店家存檔時後端就推一份到這個站上（見 worker/index.js），所以訪客看
 * 簡介頁不會打到後端，後端休眠時也看得到。不帶登入憑證。
 */
export async function publicIntro(mmgId) {
  const res = await fetch(`/intro/${mmgId}.json`);
  if (!res.ok) throw new ApiError(res.status, `讀取失敗（${res.status}）`, null);
  return res.json();
}

/**
 * 告訴後端這一齣被看了一次（出事時追查用的紀錄，後端 intro_public.py）。
 *
 * 用 sendBeacon：不等回應、不會因為離開頁面而中斷，也不需要預檢。送不出去就算了，不影響
 * 看簡介的人。
 */
export function countIntroView(mmgId) {
  try {
    navigator.sendBeacon?.(apiUrl(`/api/public/mmg/${mmgId}/view`));
  } catch {
    // 見上面
  }
}
