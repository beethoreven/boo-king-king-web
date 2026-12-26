# 中文

## boo-king-king-web — 前端

劇本殺預約系統的前端：靜態站加上一支很小的 Cloudflare Worker，原生 ES modules，沒有框架、沒有 build step。這份文件分成兩個獨立的部分，請依需求閱讀:

- **[專案報告](#專案報告)**：前端的結構、每家店一條分支的理由、安全上的硬規則與已知限制
- **[架設 SOP](#架設-sop)**：本機跑起來、測試、部署到 Cloudflare Workers 的步驟

這兩部分刻意分開，不要交叉閱讀；報告是背景知識，SOP 是操作手冊。

---

## 專案報告

### 這是什麼

劇本殺店的預約網站。登入後依角色看到不同的畫面：預約（所有人）、主持人介面（主持人與管理員）、管理員介面（管理員）。另外有不用登入的劇本簡介頁（`/mmg/<id>`）、三份行事曆（玩家的預訂、主持人的指定、店家的場次）、註冊、個人資料與「我預訂的場次」。所有資料都來自後端 `boo-king-king-backend` 的 `/v/<店家識別>/api/...`。

### 系統架構

```
boo-king-king/                 ← meta repo（不部署）
├── boo-king-king-backend/     ← 後端 API，部署到 Render
└── boo-king-king-web/         ← 這個 repo：靜態站，部署到 Cloudflare Workers
```

頁面載入的順序：

1. `index.html` 裡有一段 `<script type="application/json" id="site-config">`，放這家店的設定（店名、後端網址、店家識別、Google 用戶端 ID）
2. `js/site-config.js`（一般的 `<script>`）把它讀出來放到 `window` 上
3. `js/main.js`（ES module）啟動畫面，依網址的 `?view=&tab=&sub=` 決定開哪個畫面
4. 所有 API 請求都經過 `js/api.js`，由它附上 session token、統一處理 401／403

★ `site-config.js` 刻意不是 module、而且排在 `main.js` 前面：module 一律延後到整頁解析完才執行，排在前面的一般 script 才能保證設定在任何 module 執行前就位。

網址記住目前的畫面與頁籤，理由不是網址好看，是通知信的按鈕要落得了地：主持人收到「你被指定了」，點進來要直接看到主持人介面，而不是預約畫面。

### 每家店一條分支，不用功能開關

`main` 是 demo；每家店各一條分支，從功能組態相同的分支分出來。前端的差異是「這個畫面不該存在」，例如某家店不用主持人介面，就把它整個刪掉。刪掉表達得了這件事，開關表達不了：開關關著，畫面的程式碼仍然在每個訪客的瀏覽器裡。後端則只有一條 `main`，店與店的差異放在各店資料庫的設定表。

每條分支各自不同的檔案：`index.html` 的設定、`wrangler.jsonc` 的 `name` 與 `vars.API_BASE`、品牌（`style.css` 的 `:root` 配色、`brand-mark.png`、`favicon.png`），以及刪掉的畫面。通用的修改做在 `main`，再合進每一條店家分支；遇到這幾個檔案的衝突時保留分支自己的值。`style.css` 的 `:root` 是一組設計 token，換配色是覆寫變數，不是改程式。

### 沒有 build step，一個檔案一件事

改完存檔、重新整理就生效，部署也只是把檔案原樣放上去，沒有建置產物要追。`js/` 底下一個檔案負責一件事，刻意不合併成單一 script；三份行事曆共用 `calendarpage.js` 的骨架，各自只回答「資料從哪來、一項怎麼畫、圖例寫什麼」，之後改點的行為只要改一個地方。

### 兩條硬規則

**DOM 一律用 `createElement` + `textContent` 建，不要 `innerHTML` + 字串樣板。** 劇本名稱、玩家姓名、備註都是使用者可控的內容，字串拼接等於開 XSS 的洞。共用的建構工具在 `js/ui.js`。

**輸入類元件要持久化，不能每次 render 都重建。** `clear(root)` 把節點移出文件的瞬間，瀏覽器就撤銷焦點；`<input type="date">` 的年／月／日是三段式，使用者還在打「日」的時候 change 就已經觸發過了，這時重建節點會讓他永遠打不完最後一段。細節在 `js/booking.js` 開頭的註解。

### 登入狀態撐過關掉再打開

Google 只在登入當下驗一次身分，換成後端簽發的 session token，存在 `localStorage`，之後每個請求都帶它。關掉分頁、重新整理之後仍然是登入狀態，不靠 Google 的自動登入決定有沒有登入。Google 的 ID token 效期約一小時，拿它當長效憑證會讓使用者每小時被打斷一次。流程在 `js/auth.js`。

問不到後端「我是誰」（連不上、後端出錯）不等於沒登入，只有後端明確回 401 才會回到登入畫面。

### 後端休眠時的等待畫面

後端一段時間沒有人用就會休眠。這時候請求不是等很久，就是被主機商入口的機器人驗證擋下；那個驗證只有直接用瀏覽器打開才過得去，所以被擋時畫面會請使用者按「叫醒系統」，在新分頁打開後端，醒來之後原本的頁面自動繼續（Google 登入也不必重按）。讀取會自動重送；寫入不會，改成閒置太久時先確認後端醒著再送出，避免同一件事做兩次。流程在 `js/api.js` 的 `request` 與 `js/wake.js`。

### 內容安全政策（`_headers`）

`_headers` 對所有頁面送 Content-Security-Policy，所有店家分支共用一份：

- `connect-src` 只列自家的兩個後端（正式店家共用的與 demo 的）和 Google 登入元件需要的位址。就算哪天頁面被塞進一段惡意程式，它也沒辦法把登入憑證送到別的主機。
- `script-src` 沒有 `'unsafe-inline'`，頁面裡不能有直接寫在 HTML 裡的程式。每家店的設定因此寫成 `index.html` 裡的 JSON，而不是一段 script。
- `style-src` 刻意保留 `'unsafe-inline'`：不少元素是在程式裡直接設 style 屬性的，拿掉的話版面會跑掉；樣式被注入的風險遠小於程式。
- `img-src` 只有這個站自己（簡介頁的圖也放在這裡）與 `blob:`（管理員上傳前在瀏覽器裡預覽的圖）。

`privacy.html`、`terms.html` 另外有自己的 meta CSP。`tests/site-config.test.mjs` 檢查 `index.html` 寫的後端主機有沒有列在 `_headers` 裡，`tests/doc-pages.test.mjs` 檢查兩份文件頁的 CSP。

### 簡介頁的內容放在這個站上

劇本簡介頁是公開的，網址會拿去打廣告。店家存檔時，後端把內容與圖片推一份到這個站（`worker/index.js`，存在 Workers KV），訪客看的都是這一份，不會打到後端，後端休眠時也看得到。後端那一側的做法在它的 README「公開的劇本簡介頁」。

- 只有對不到靜態檔的網址才會叫到 Worker。靜態檔不計次數；Worker 在免費方案每天有 10 萬次的上限，整個 Cloudflare 帳號共用。用完的話簡介的內容與圖片暫時看不到，登入與預約照常。
- Worker 不認得推上來的東西是不是真的，會把票券拿回去問 `wrangler.jsonc` 裡寫的那個後端，它說是才收。所以 `vars.API_BASE` 要跟 `index.html` 的後端網址、店家識別是同一個，測試會比對。
- 放內容的 KV 不用自己建：第一次部署時 Cloudflare 會照 `kv_namespaces` 建一個，之後沿用。

### 讓後端保持醒著

Render 免費方案的服務閒置 15 分鐘就休眠，之後的第一個人要等它醒來（這個後端量到約 20 秒，Render 的說明是約一分鐘）。要隨時點得開的站，由這個站的 Worker 定時打後端的 `/api/health`（`worker/index.js` 的 `scheduled`，那一支不碰資料庫）。時間表是 `wrangler.jsonc` 的 `triggers.crons`，推上去就生效，不用到 Cloudflare 設定。

- **時間是 UTC。** `*/10 0-17,22-23 * * *` 是台北 06:00～02:00 每 10 分鐘；全天候寫 `*/10 * * * *`。間隔要比 15 分鐘短。
- **為什麼不用外面的排程網站：** Render 的入口有時會直接回絕它們的請求（回 403、429 或 503，沒有進到後端），後端就跟著睡著；連續失敗太多次，排程網站還會把工作停掉，之後再也沒有人叫醒它。Worker 叫得醒睡著的後端；這一次失敗了，下一次照樣會打。
- **看它有沒有在跑：** Cloudflare 主控台 → Workers & Pages → 這個站 → Settings → Trigger Events → View events，最近 100 次的時間與成敗都在那裡。三次都叫不到後端才會記成失敗。
- **共用一個後端的店家分支寫 `[]`：** 那個服務不保活，寫成每隔幾分鐘打一次的話測試會擋。要關掉也是寫 `[]`，整段刪掉的話 Cloudflare 會留著原本的時間表。

### 根目錄就是網站

`wrangler.jsonc` 的 `assets.directory` 是 repo 根目錄，所以根目錄裡的每一個檔案預設都會變成公開網址。不該公開的（`.git`、`README.md`、`wrangler.jsonc`、`tests/`…）列在 `.assetsignore`；新增的檔案如果不是網站要用的，也要加進去。

找不到的網址回 404，不自動導回 `index.html`：畫面切換都在同一頁做完，導回首頁只會把「檔名打錯」偽裝成「頁面正常」。唯一的例外是簡介頁，`_redirects` 把 `/mmg/*` 導到 `index.html`，由 `main.js` 交給 `js/intro.js` 畫。

### 本機參數只在本機有效

`?apiBase=`（換後端）與 `?googleClientId=`（換 Google 用戶端）只在主機名稱是 `localhost`、`127.0.0.1` 或 `[::1]` 時有效。正式站不讀這兩個參數：網址參數是任何人都能寫進連結裡的，而這一頁會把登入憑證附在每個請求上。細節在 `js/api.js` 的 `devParam`，由 `tests/dev-params.test.mjs` 檢查。

### 檔案結構

| 檔案 | 負責 |
|---|---|
| `index.html` | 唯一的頁面，含這家店的設定 |
| `style.css` | 全部樣式；`:root` 是設計 token |
| `privacy.html`、`terms.html` | 隱私權政策、服務條款 |
| `_headers` | 回應標頭（CSP 等） |
| `_redirects` | `/mmg/*` 導到 `index.html` |
| `.assetsignore` | 部署時不上傳成網址的檔案 |
| `wrangler.jsonc` | Cloudflare 的部署設定，含這家店的後端網址（`vars.API_BASE`） |
| `worker/index.js` | 這個站的 Worker：收下後端推來的簡介內容，回給訪客；定時讓後端保持醒著 |
| `.nvmrc` | Node 版本：本機跑測試與 Cloudflare 建置都照它 |
| `js/site-config.js` | 讀 `index.html` 的設定 |
| `js/main.js` | 進入點：啟動、頂端列、畫面切換 |
| `js/route.js` | 網址路由（`?view=&tab=&sub=`）與網址名稱對照表 |
| `js/api.js` | 唯一的 fetch 出口，統一處理 token 與 401／403 |
| `js/wake.js` | 後端休眠時的等待畫面 |
| `js/auth.js` | Google 登入與登入狀態 |
| `js/register.js` | 註冊表單 |
| `js/profile.js` | 使用者自己的資料（預設唯讀，按「編輯」才解鎖） |
| `js/contact.js` | 稱呼、LINE ID、電話的格式，註冊與修改資料共用 |
| `js/ui.js` | 共用元件：`el` / `select` / `field` / `toast` / 對話框 |
| `js/booking.js` | 玩家的預約畫面 |
| `js/calendar.js` | 只給選開放日期的日曆 |
| `js/conflicts.js` | 場次撞期的檢查 |
| `js/mybookings.js` | 「我預訂的場次」（只能看） |
| `js/gm.js` | 主持人介面（待確認／已確認／已結束） |
| `js/gms-dialog.js` | 「本場主持人」對話框，三個畫面共用 |
| `js/admin.js` | 管理員介面（劇本／場次／使用者／異常紀錄／操作紀錄） |
| `js/impact.js` | 管理員改狀態前的確認對話框：會牽動哪些場次、哪些人 |
| `js/intro.js` | 公開的劇本簡介頁 |
| `js/calendarpage.js` | 三份行事曆共用的骨架 |
| `js/mycalendar.js`、`js/gmcalendar.js`、`js/storecalendar.js` | 玩家的預訂、主持人的指定、店家的場次行事曆 |
| `tests/` | `node --test` 的測試；`probe.mjs` 是 `dev-params.test.mjs` 用的輔助程式 |

### 已知限制

- **自訂網域要自備網域。** Cloudflare 端不收費也不限數量，網域本身要向註冊商購買。
- **用 `wrangler dev` 預覽時會套 `_headers` 的 CSP，**頁面打本機後端（`localhost:5001`）會被擋，因為它不在 `connect-src` 裡。本機開發用 `python3 -m http.server`，不套這些標頭。
- **沒有 `package.json`，測試要用 `.nvmrc` 的 Node 版本跑。** Node 是從語法判斷 `js/` 底下的檔案是 ES module；沒有這個判斷的舊版 Node 在載入那一步就會失敗。

---

# 架設 SOP / Setup Guide

前端要跟後端、Google OAuth 互相填網址，完整的上線步驟在 meta repo（`boo-king-king`）README 的「上線 SOP」（Cloudflare 在 Part E、要填的設定在 Part F）。這裡寫前端自己的部分。

## Part A. 本機開發

### 1. 需要的工具

- **Python 3**：只用它內建的靜態檔伺服器，不用裝任何套件
- **Node**：只有跑測試需要，版本照 repo 裡的 `.nvmrc`。用 nvm 的話，在這個資料夾執行 `nvm install`，會裝好並切到那個版本

### 2. 起站

在這個 repo 的根目錄執行：

```bash
python3 -m http.server 5173
```

然後開 `http://localhost:5173/?googleClientId=<本機測試用戶端的 Client ID>`。本機登入用的是另一個 Google 用戶端，不是正式店家的（建法見 meta repo README 的 Part C「本機測試用的用戶端」）；`?googleClientId=` 只在 localhost 有效，`index.html` 不用改。★ port 要用 5173：那個用戶端授權的是 `http://localhost:5173`（另外照 Google 的說明一起列了不帶 port 的 `http://localhost`），換 port 登入會失敗。

### 3. 接後端

在 localhost 開的頁面，API 預設打 `http://localhost:5001/v/<店家識別>`（店家識別是 `index.html` 的 `__BOO_KING_KING_VARIANT__`），後端照預設的 5001 起就不用帶任何參數。後端怎麼起見 `boo-king-king-backend` 的 README。

後端在別的位址時用 `?apiBase=` 覆寫，值要自己帶上 `/v/<店家識別>`：

```
http://localhost:5173/?apiBase=http://localhost:5002/v/<店家識別>
```

### 4. 跑測試

```bash
node --test
```

用 Node 內建的測試執行器，不必安裝任何套件。`tests/` 底下：

- `dev-params.test.mjs`：`?apiBase=`、`?googleClientId=` 只在本機有效
- `site-config.test.mjs`：`index.html`、`_headers`、`.assetsignore` 三份對得上。每條店家分支的 `index.html` 不一樣，所以每條分支都要跑
- `doc-pages.test.mjs`：`privacy.html`、`terms.html` 自己的 meta CSP 有該有的限制，也沒有擋到頁面自己要載入的東西

## Part B. 部署到 Cloudflare Workers

Worker 怎麼建（逐欄填什麼）在 meta repo README 的 Part E。前端自己要注意的：

- `wrangler.jsonc` 的 `name` 就是 Worker 名稱，也是網址的第一段（`<name>.<帳號子網域>.workers.dev`），要跟 Cloudflare 上的 Project name 一樣。改名會部署出一個新的 Worker，舊的不會自動消失，要到 **Workers & Pages** 手動刪；改名之後後端的 `ALLOWED_ORIGINS` 與 Google OAuth 的授權來源都要跟著改。
- 新增的檔案如果不是網站要用的，加進 `.assetsignore`。
- `.nvmrc` 也決定 Cloudflare 建置時用的 Node 版本；沒有這個檔案的話，用 Cloudflare 的預設版本。
- 換了後端主機的話，把它加進 `_headers` 的 `connect-src`。
- push 那家店的分支，Cloudflare 會自動重新部署。

部署後確認：

1. 打開前端網址，看得到登入按鈕
2. 不該公開的檔案真的沒上去，預期回 404：

   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" <前端網址>/README.md
   ```

3. 用 Google 帳號登入一次，確認看得到預約畫面

## Part C. 每家店的設定總覽

前端沒有環境變數；每家店的差異寫在那條分支的這幾個地方：

| 位置 | 鍵／欄位 | 說明 |
|---|---|---|
| `index.html` 的 `site-config` | `__BOO_KING_KING_SITE_NAME__` | 店名，顯示在頁面上 |
| | `__BOO_KING_KING_API_HOST__` | 後端網址，不含 `/v/...` |
| | `__BOO_KING_KING_VARIANT__` | 店家識別，跟後端的一字不差，對不上會收到 404「找不到這家店」 |
| | `__GOOGLE_CLIENT_ID__` | 這家店的 Google OAuth 用戶端 ID（不是機密） |
| `wrangler.jsonc` | `name` | Worker 名稱，決定網址 |
| `wrangler.jsonc` | `vars.API_BASE` | 後端網址加上 `/v/<店家識別>`，要跟 `index.html` 的那兩個值一致 |
| `wrangler.jsonc` | `triggers.crons` | 保活的時間表（UTC）。共用後端的店家是 `[]` |
| `_headers` | `connect-src` | 要包含 `__BOO_KING_KING_API_HOST__` 的主機（所有分支共用一份） |
| `style.css`、`brand-mark.png`、`favicon.png` | `:root` 的配色 | 品牌 |

---

# English

## boo-king-king-web — Frontend

The frontend of a booking system for script-murder game venues: a static site plus one very small Cloudflare Worker, native ES modules, no framework and no build step. This document has two independent parts; read whichever you need:

- **[Project Report](#project-report)**: how the frontend is structured, why each venue gets its own branch, the hard security rules and known limitations
- **[Setup Guide](#setup-guide)**: steps to run it locally, test it and deploy it to Cloudflare Workers

The two parts are deliberately separate; do not read them interleaved. The report is background knowledge, the guide is an operating manual.

---

## Project Report

### What This Is

A venue's booking website. After signing in, each role sees different screens: booking (everyone), the game-master screens (game masters and admins), and the admin screens (admins). There is also a script intro page that needs no sign-in (`/mmg/<id>`), three calendars (a player's bookings, a game master's assignments, the venue's sessions), registration, the user's profile and "my bookings". All data comes from the backend, `boo-king-king-backend`, under `/v/<venue id>/api/...`.

### Architecture

```
boo-king-king/                 ← meta repo (not deployed)
├── boo-king-king-backend/     ← backend API, deployed to Render
└── boo-king-king-web/         ← this repo: static site, deployed to Cloudflare Workers
```

How a page loads:

1. `index.html` contains a `<script type="application/json" id="site-config">` block holding the venue's settings (name, backend URL, venue id, Google client ID)
2. `js/site-config.js` (a classic `<script>`) reads it and puts the values on `window`
3. `js/main.js` (an ES module) starts the UI and picks the screen from the URL's `?view=&tab=&sub=`
4. Every API request goes through `js/api.js`, which attaches the session token and handles 401/403 in one place

★ `site-config.js` is deliberately not a module and comes before `main.js`: modules are always deferred until the whole page has been parsed, so only a classic script placed earlier guarantees the settings exist before any module runs.

The URL remembers the current screen and tab — not for pretty URLs, but so the buttons in notification emails land somewhere useful: a game master told "you have been assigned" should arrive at the game-master screen, not the booking screen.

### One Branch per Venue, No Feature Toggles

`main` is the demo; each venue has its own branch, cut from the branch with the same feature configuration. Frontend differences are screens that should not exist — a venue that does not use the game-master screens, for example, has them deleted outright. Deletion expresses that; a toggle does not: with the toggle off, the screen's code still ships to every visitor's browser. The backend, by contrast, has a single `main`, with per-venue differences in a settings table inside each venue's database.

Files that differ per branch: the settings in `index.html`, `name` and `vars.API_BASE` in `wrangler.jsonc`, the branding (the `:root` colours in `style.css`, `brand-mark.png`, `favicon.png`), and the deleted screens. Shared changes are made on `main` and then merged into every venue branch; when those files conflict, the branch keeps its own values. The `:root` block in `style.css` is a set of design tokens, so re-colouring means overriding variables, not editing code.

### No Build Step, One File per Concern

Save and reload, and the change is live; deploying just puts the files up as they are, with no build output to track. Each file under `js/` does one thing, and they are deliberately not merged into one script. The three calendars share the skeleton in `calendarpage.js` and each answers only "where the data comes from, how one item is drawn, what the legend says", so a change to how the dots behave is made in one place.

### Two Hard Rules

**Build the DOM with `createElement` + `textContent`, never `innerHTML` + template strings.** Script names, player names and notes are all user-controlled; string concatenation is an XSS hole. The shared builders are in `js/ui.js`.

**Input components must persist; never rebuild them on every render.** The moment `clear(root)` takes a node out of the document, the browser drops focus; `<input type="date">` has three segments (year/month/day), and its change event fires while the user is still typing the day, so rebuilding the node then means they can never finish the last segment. The details are in the comment at the top of `js/booking.js`.

### Sign-In Survives Closing and Reopening

Google verifies identity once, at sign-in, in exchange for a session token issued by the backend; the token is kept in `localStorage` and sent with every request. Closing the tab or reloading leaves the user signed in, without relying on Google's automatic sign-in to decide whether someone is signed in. A Google ID token lasts about an hour, so using it as a long-lived credential would interrupt the user every hour. The flow is in `js/auth.js`.

Failing to learn who the user is (backend unreachable, or an error on its side) is not the same as being signed out; only an explicit 401 from the backend leads back to the sign-in screen.

### The waiting screen while the backend is asleep

The backend goes to sleep after a period without traffic. A request then either takes a long time or is stopped by the hosting provider's bot check, which only passes when the address is opened directly in a browser. In that case the page asks the user to press a wake-up button that opens the backend in a new tab; once it is awake, the original page carries on by itself, including a Google sign-in already in progress. Reads are resent automatically. Writes are not: after a long idle period the page first confirms the backend is awake and only then sends them, so nothing is done twice. The flow is in `request` in `js/api.js` and in `js/wake.js`.

### Content Security Policy (`_headers`)

`_headers` sends a Content-Security-Policy with every page; all venue branches share one copy:

- `connect-src` lists only our two backends (the one shared by live venues and the demo's) and the addresses Google's sign-in widget needs. Even if a malicious script were ever injected into the page, it could not send the sign-in credential to any other host.
- `script-src` has no `'unsafe-inline'`, so the page cannot contain scripts written directly in the HTML. That is why each venue's settings are a JSON block in `index.html` rather than a script.
- `style-src` deliberately keeps `'unsafe-inline'`: many elements get their style attributes set in code, and removing it would break the layout; injected styles are a far smaller risk than injected scripts.
- `img-src` allows only this site itself (intro-page images live here too) and `blob:` (images an admin previews in the browser before uploading).

`privacy.html` and `terms.html` also carry their own meta CSP. `tests/site-config.test.mjs` checks that the backend host written in `index.html` is listed in `_headers`, and `tests/doc-pages.test.mjs` checks the two document pages' CSP.

### Intro-Page Content Lives on This Site

Script intro pages are public and their URLs are used in advertising. When a venue saves, the backend pushes a copy of the content and images to this site (`worker/index.js`, stored in Workers KV), and that copy is all visitors ever read: views never reach the backend, and pages work even while it is asleep. The backend's half is described in its README under "The Public Script Intro Page".

- Only URLs that match no static file invoke the Worker. Static files are not counted; Worker invocations are capped at 100,000 a day on the free plan, shared by the whole Cloudflare account. Past that, only intro content and images go missing for the day — sign-in and booking carry on.
- The Worker cannot tell whether pushed content is genuine, so it takes the ticket back to the backend named in `wrangler.jsonc` and only accepts the content if the answer is yes. `vars.API_BASE` must therefore match the backend URL and venue id in `index.html`; a test compares them.
- The KV namespace needs no setup: Cloudflare creates it from `kv_namespaces` on the first deploy and reuses it afterwards.

### Keeping the Backend Awake

A free Render service goes to sleep after 15 idle minutes, and the next visitor waits for it to wake (about 20 seconds measured on this backend; Render's docs say about a minute). For a site that must open at any time, this site's Worker calls the backend's `/api/health` on a schedule (`scheduled` in `worker/index.js`; that endpoint never touches the database). The schedule is `triggers.crons` in `wrangler.jsonc` and takes effect on push, with nothing to set in Cloudflare.

- **Times are UTC.** `*/10 0-17,22-23 * * *` means every 10 minutes from 06:00 to 02:00 in Taipei; round the clock is `*/10 * * * *`. The interval must be shorter than 15 minutes.
- **Why not an external scheduling site:** Render's edge sometimes rejects their requests outright (403, 429 or 503, without ever reaching the backend), so the backend falls asleep; after too many failures in a row the scheduling site disables the job, and from then on nothing wakes it. The Worker can wake a sleeping backend, and after a failure the next run still happens.
- **To check that it is running:** Cloudflare dashboard → Workers & Pages → this site → Settings → Trigger Events → View events lists the 100 most recent runs with their time and result. A run counts as failed only after three attempts get no answer from the backend.
- **Venue branches that share one backend use `[]`:** that service is not kept awake, and a test rejects a schedule that repeats every few minutes. `[]` is also how to turn it off; deleting the whole section makes Cloudflare keep the previous schedule.

### The Repo Root Is the Website

`assets.directory` in `wrangler.jsonc` is the repo root, so by default every file in it becomes a public URL. Files that must not be public (`.git`, `README.md`, `wrangler.jsonc`, `tests/`, …) are listed in `.assetsignore`; any new file that the website does not use must be added there too.

Unknown URLs return 404 instead of falling back to `index.html`: every screen change happens within the one page, so a fallback would only disguise a mistyped file name as a working page. The one exception is the intro page: `_redirects` sends `/mmg/*` to `index.html`, where `main.js` hands it to `js/intro.js`.

### Local Parameters Work Only Locally

`?apiBase=` (switch backend) and `?googleClientId=` (switch Google client) work only when the host name is `localhost`, `127.0.0.1` or `[::1]`. The live site ignores both: anyone can put URL parameters into a link, and this page attaches the sign-in credential to every request. The details are in `devParam` in `js/api.js`, checked by `tests/dev-params.test.mjs`.

### File Layout

| File | Responsibility |
|---|---|
| `index.html` | The only page, including the venue's settings |
| `style.css` | All styles; `:root` holds the design tokens |
| `privacy.html`, `terms.html` | Privacy policy, terms of service |
| `_headers` | Response headers (CSP and others) |
| `_redirects` | Sends `/mmg/*` to `index.html` |
| `.assetsignore` | Files not uploaded as URLs on deploy |
| `wrangler.jsonc` | Cloudflare deployment settings, including this venue's backend URL (`vars.API_BASE`) |
| `worker/index.js` | This site's Worker: takes in intro content pushed by the backend and serves it to visitors; keeps the backend awake on a schedule |
| `.nvmrc` | Node version, used both for local tests and by Cloudflare's build |
| `js/site-config.js` | Reads the settings in `index.html` |
| `js/main.js` | Entry point: startup, top bar, screen switching |
| `js/route.js` | URL routing (`?view=&tab=&sub=`) and the table of URL names |
| `js/api.js` | The only way out to `fetch`; handles the token and 401/403 in one place |
| `js/wake.js` | The waiting screen while the backend is asleep |
| `js/auth.js` | Google sign-in and sign-in state |
| `js/register.js` | Registration form |
| `js/profile.js` | The user's own details (read-only until "edit" is pressed) |
| `js/contact.js` | Format rules for name, LINE ID and phone, shared by registration and profile editing |
| `js/ui.js` | Shared components: `el` / `select` / `field` / `toast` / dialogs |
| `js/booking.js` | The player's booking screen |
| `js/calendar.js` | A calendar that only allows open dates |
| `js/conflicts.js` | Session clash checks |
| `js/mybookings.js` | "My bookings" (view only) |
| `js/gm.js` | Game-master screens (pending / confirmed / ended) |
| `js/gms-dialog.js` | The "game masters for this session" dialog, shared by three screens |
| `js/admin.js` | Admin screens (scripts / sessions / users / abuse log / audit log) |
| `js/impact.js` | The confirmation dialog before an admin changes a status: which sessions and people it affects |
| `js/intro.js` | The public script intro page |
| `js/calendarpage.js` | The skeleton shared by the three calendars |
| `js/mycalendar.js`, `js/gmcalendar.js`, `js/storecalendar.js` | Calendars of a player's bookings, a game master's assignments, the venue's sessions |
| `tests/` | Tests run by `node --test`; `probe.mjs` is a helper used by `dev-params.test.mjs` |

### Known Limitations

- **A custom domain requires owning a domain.** Cloudflare charges nothing and sets no limit on the number; the domain itself is bought from a registrar.
- **Previewing with `wrangler dev` applies the CSP in `_headers`,** so requests to a local backend (`localhost:5001`) are blocked, since it is not in `connect-src`. For local development use `python3 -m http.server`, which sends none of these headers.
- **There is no `package.json`, so run the tests on the Node version in `.nvmrc`.** Node decides from the syntax that the files under `js/` are ES modules; older Node versions without that detection fail while loading them.

---

# Setup Guide

The frontend and the backend and Google OAuth each need the others' URLs, so the full go-live procedure lives in the "Setup Guide" of the meta repo's (`boo-king-king`) README (Cloudflare in Part E, the settings to fill in under Part F). This guide covers the frontend's own part.

## Part A. Local development

### 1. Tools you need

- **Python 3**: only for its built-in static file server; no packages needed
- **Node**: only for the tests; use the version in the repo's `.nvmrc`. With nvm, run `nvm install` in this folder to install that version and switch to it

### 2. Serve the site

From this repo's root:

```bash
python3 -m http.server 5173
```

Then open `http://localhost:5173/?googleClientId=<the local test client's Client ID>`. Local sign-in goes through a separate Google client, not any live venue's (see "The local test client" in Part C of the meta repo README); `?googleClientId=` works only on localhost, so `index.html` stays unchanged. ★ Use port 5173: the client authorizes `http://localhost:5173` (plus `http://localhost` without a port, listed as Google's guide asks), so sign-in fails on any other port.

### 3. Connect to the backend

On a page opened from localhost, the API defaults to `http://localhost:5001/v/<venue id>` (the venue id is `__BOO_KING_KING_VARIANT__` in `index.html`), so a backend started on its default port 5001 needs no parameters. For starting the backend, see the `boo-king-king-backend` README.

If the backend runs somewhere else, override it with `?apiBase=`, including `/v/<venue id>` in the value yourself:

```
http://localhost:5173/?apiBase=http://localhost:5002/v/<venue id>
```

### 4. Run the tests

```bash
node --test
```

This uses Node's built-in test runner; nothing to install. Under `tests/`:

- `dev-params.test.mjs`: `?apiBase=` and `?googleClientId=` work only locally
- `site-config.test.mjs`: `index.html`, `_headers` and `.assetsignore` agree with each other. Every venue branch has a different `index.html`, so run it on every branch
- `doc-pages.test.mjs`: the meta CSP of `privacy.html` and `terms.html` has the restrictions it should, without blocking anything those pages load

## Part B. Deploying to Cloudflare Workers

How to create the Worker (every field) is in Part E of the meta repo's README. What the frontend itself needs:

- `name` in `wrangler.jsonc` is the Worker's name and the first part of its URL (`<name>.<account subdomain>.workers.dev`), and must match the Project name on Cloudflare. Renaming deploys a new Worker; the old one does not disappear on its own and must be deleted by hand under **Workers & Pages**. After a rename, the backend's `ALLOWED_ORIGINS` and Google OAuth's authorized origins must change too.
- Add any new file the website does not use to `.assetsignore`.
- `.nvmrc` also sets the Node version Cloudflare's build uses; without it, Cloudflare's default version applies.
- When the backend host changes, add the new host to `connect-src` in `_headers`.
- Pushing the venue's branch makes Cloudflare redeploy automatically.

After deploying, check:

1. The frontend URL opens and shows the sign-in button
2. Files that must not be public really were not uploaded — expect 404:

   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" <frontend URL>/README.md
   ```

3. Sign in once with a Google account and confirm the booking screen appears

## Part C. Per-venue settings

The frontend has no environment variables; each venue's differences live in these places on its branch:

| Where | Key / field | Notes |
|---|---|---|
| `site-config` in `index.html` | `__BOO_KING_KING_SITE_NAME__` | The venue's name, shown on the page |
| | `__BOO_KING_KING_API_HOST__` | Backend URL, without `/v/...` |
| | `__BOO_KING_KING_VARIANT__` | Venue id, exactly as on the backend; a mismatch gets 404 "venue not found" |
| | `__GOOGLE_CLIENT_ID__` | The venue's Google OAuth client ID (not a secret) |
| `wrangler.jsonc` | `name` | Worker name; decides the URL |
| `wrangler.jsonc` | `vars.API_BASE` | Backend URL plus `/v/<venue id>`; must agree with those two values in `index.html` |
| `wrangler.jsonc` | `triggers.crons` | Keep-awake schedule (UTC); `[]` for venues on the shared backend |
| `_headers` | `connect-src` | Must include the host of `__BOO_KING_KING_API_HOST__` (one copy shared by every branch) |
| `style.css`, `brand-mark.png`, `favicon.png` | the `:root` colours | Branding |
