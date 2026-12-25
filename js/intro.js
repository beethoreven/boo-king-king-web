/**
 * 劇本簡介頁：https://<店家前端>/mmg/<id>
 *
 * 公開頁面，不用登入。Cloudflare 的 _redirects 把 /mmg/* 導到 index.html，
 * main.js 看到這個網址就交給這裡畫，不走登入流程。
 *
 * 內容與圖片都在這個站自己身上（店家存檔時後端推過來，見 worker/index.js），所以存檔
 * 之後訪客最多一分鐘才會看到新的。
 *
 * 內容（後端 db/intro.py 決定有什麼，這裡只照著畫，沒有值就不畫）：
 *   店家編輯的   封面圖、類型標籤、劇本簡介、角色（名稱＋介紹＋圖片）、老闆的話
 *   自動帶入的   時長、人數、售價、訂金、額外註記
 *
 * ## 編輯模式：/mmg/<id>?edit=1
 *
 * 只有管理員看得到「編輯簡介頁」那顆按鈕，也只有管理員進得了編輯模式
 * （不是管理員的人帶著 ?edit=1 進來，看到的就是一般的簡介頁）。真正的權限
 * 在後端：編輯用的 API 全部是管理員限定，這裡藏按鈕只是介面。
 *
 * 編輯欄位跟預覽在同一頁：上面改、下面立刻看到長怎樣，存檔才寫進去。
 *
 * ★ 簡介與角色簡介一律用 textContent 放，不用 innerHTML。內容是店家打的字，
 *   當成 HTML 解讀的話，打一段 <script> 就能在每個看簡介的人的瀏覽器裡跑。
 */

import { api, apiUrl, ApiError, countIntroView, publicIntro, setUnauthorizedHandler } from './api.js';
import { refreshStatus, hasRole } from './auth.js';
import { el, clear, toast, dualPrice } from './ui.js';

const SITE_NAME = window.__BOO_KING_KING_SITE_NAME__;

// 跟後端 db/intro.py 的上限一致：這裡擋住打字，後端擋住手打 API。
const SYNOPSIS_MAX = 3000;
const CHARACTERS_MAX = 12;
const CHARACTER_NAME_MAX = 30;
const CHARACTER_DESCRIPTION_MAX = 1000;
const OWNER_NOTE_MAX = 3000;
const TAGS_MAX = 8;
const TAG_MAX_CHARS = 12;
// 後端收的檔案大小上限（admin_utils/cover_image.MAX_UPLOAD_BYTES）與縮圖的框。
const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
const COVER_BOX = [1200, 1600];
const CHARACTER_BOX = [800, 1200];

// ── 後端還沒更新的店家 ─────────────────────────────────────────────
//
// 舊版的後端不會推簡介過來，內容與圖片要跟它要。這個站上沒有那一齣時改問後端：新版的
// 後端沒有這支 API，會回 404，畫面一樣是「找不到這個劇本」。
//
// ★ 拿掉的時機：正式店家共用的後端（boo-king-king-api）換成會推送的版本之後。到時候
//   loadPublic 只留第一個 return 那條路，imageUrl、adminImage 整支拿掉（圖片路徑直接用），
//   _headers 的 img-src 也不用再列後端主機。

async function loadPublic(mmgId) {
  try {
    const data = await publicIntro(mmgId);
    countIntroView(mmgId);
    return data;
  } catch (err) {
    if (err.status !== 404) throw err;
    return api.get(`/api/public/mmg/${mmgId}`);
  }
}

const imageUrl = (path) => (path?.startsWith('/api/') ? apiUrl(path) : path ?? null);
const adminImage = (path) => path.replace('/api/public/', '/api/admin/');

export async function startIntroPage(app, rawId) {
  // ★ 這一頁不需要登入。登入憑證過期（401）時，主站的做法是跳回登入畫面，
  //   在這裡會把一個公開頁面整個換成登入畫面——所以這一頁不做任何事。
  setUnauthorizedHandler(() => {});
  // 簡介頁自己的主色（style.css 的 .intro-page）。整頁重新載入才會離開這一頁，不用拿掉。
  app.classList.add('intro-page');

  clear(app);
  app.append(el('div', { class: 'loading' }, '載入中…'));

  // 網址上的編號不是正整數（/mmg/abc）：不用問後端就知道沒有這齣。
  const mmgId = /^\d+$/.test(rawId) ? Number(rawId) : null;
  if (mmgId === null) {
    renderMissing(app, new ApiError(404, '找不到這個劇本'), { isAdmin: false, mmgId: null });
    return;
  }

  // 有登入憑證的人才問一次身分（沒有的話這一步不會發任何請求）。
  const user = await refreshStatus();
  const isAdmin = Boolean(user) && hasRole(1);
  const editing = isAdmin && new URLSearchParams(window.location.search).get('edit') === '1';

  try {
    const data = editing
      ? await api.get(`/api/admin/mmg/${mmgId}/intro`)
      : await loadPublic(mmgId);
    if (editing) renderEditor(app, data);
    else renderPage(app, data, { isAdmin });
  } catch (err) {
    renderMissing(app, err, { isAdmin, mmgId });
  }
}

/**
 * 超過後端上限的照片，先在瀏覽器縮到後端本來就會縮到的大小再送。
 *
 * 後端反正會壓縮，但它得先把整個檔案收進記憶體才壓得了——Render 那台只有
 * 512MB，所以後端的上限不能拿掉。手機原圖常常超過 5MB，在這裡先縮，店家就
 * 不會碰到「圖片太大」。沒超過的照原檔送：畫布會丟掉照片的色彩描述檔，
 * 廣色域的照片顏色會變淡一點，能不經過畫布就不經過。
 */
async function fitForUpload(file, [maxW, maxH]) {
  if (file.size <= UPLOAD_MAX_BYTES) return file;
  let bitmap;
  try {
    // from-image：照 EXIF 的方向轉正（手機直拍的照片常常存成橫的）。
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file;   // 瀏覽器讀不出來：照原檔送，讓後端說清楚是什麼問題
  }
  const scale = Math.min(1, maxW / bitmap.width, maxH / bitmap.height);
  const canvas = el('canvas', {
    width: String(Math.round(bitmap.width * scale)), height: String(Math.round(bitmap.height * scale)),
  });
  const ctx = canvas.getContext('2d');
  // JPEG 沒有透明：透明的部分墊白底，不然會變成黑的。
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  return blob ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file;
}

function topbar(actions = []) {
  return el('div', { class: 'topbar' }, [
    // 品牌區塊連回店家首頁（預約畫面）。用一般連結：這一頁不在主站的畫面切換裡。
    el('a', { class: 'topbar__brand topbar__brand--home', href: '/' }, [
      el('img', { class: 'topbar__mark', src: '/brand-mark.png', alt: '', 'aria-hidden': 'true' }),
      SITE_NAME,
    ]),
    el('div', { class: 'topbar__actions' }, actions),
  ]);
}

function renderMissing(app, err, { isAdmin, mmgId }) {
  clear(app);
  const status = err instanceof ApiError ? err.status : 0;
  const message = status === 404 ? '找不到這個劇本'
    : status === 429 ? '請求過於頻繁，請稍候再試'
    // 每家店每天的讀取上限用完了（後端 intro_public 第 5 點），隔天就恢復。
    : status === 503 ? '今天的瀏覽人數太多，請明天再試'
    : '讀取失敗，請稍後再試';
  const actions = isAdmin
    ? [el('a', { class: 'btn btn--primary btn--small', href: `/mmg/${mmgId}?edit=1` }, '編輯簡介頁')]
    : [];
  app.append(topbar(actions), el('div', { class: 'empty' }, message));
  // 管理員看到 404 多半是「這齣下架了」：簡介頁只有下架的不公開（尚未上架的照樣公開，
  // 好讓店家先拿去打廣告）。
  if (isAdmin && status === 404) {
    app.append(el('div', { class: 'field__hint', style: 'text-align:center' },
      '下架的劇本不會公開。改回「上架」或「尚未上架」就看得到，下架期間也可以進編輯頁準備內容。'));
  }
}

/** 時長、人數、售價、訂金、額外註記——跟預約畫面那一排同一種寫法。 */
function facts(d) {
  const deposit = dualPrice(d.booking_cost, d.booking_cost_holiday);
  return [
    d.period != null && `${d.period} 小時`,
    // players 是自由文字（例如「4男4女可反串」），單位已經寫在裡面了。
    d.players,
    dualPrice(d.price, d.price_holiday),
    deposit && `訂金 ${deposit}`,
    d.extra_note,
  ].filter(Boolean);
}

function textBlock(label, text) {
  if (!text) return null;
  return el('div', { class: 'intro__block' }, [
    el('div', { class: 'section__label' }, label),
    // ★ textContent（el 的字串子節點就是 text node），不是 innerHTML。見檔案開頭。
    el('div', { class: 'intro__text' }, text),
  ]);
}

/**
 * 角色：一個角色一排。左邊名稱、下面介紹；有圖片的話圖片在右邊，點了放大。
 * 沒有圖片的角色，文字佔滿整排。
 *
 * srcOf(角色) 回傳圖片網址或 null——公開頁面用這個站上的圖，編輯預覽用本機的
 * blob（還沒存的圖、管理員才拿得到的圖）。
 */
function charactersBlock(list, srcOf) {
  const items = (Array.isArray(list) ? list : []).filter((c) => c && c.name);
  if (!items.length) return null;
  return el('div', { class: 'intro__block' }, [
    el('div', { class: 'section__label' }, '角色簡介'),
    ...items.map((c) => {
      const src = srcOf(c);
      return el('div', { class: `intro-char${src ? ' intro-char--with-image' : ''}` }, [
        el('div', { class: 'intro-char__text' }, [
          el('div', { class: 'intro-char__name' }, c.name),
          c.description ? el('div', { class: 'intro__text' }, c.description) : null,
        ]),
        src ? el('button', {
          class: 'intro-char__thumb', type: 'button', 'aria-label': `放大 ${c.name} 的圖片`,
          onClick: () => openLightbox(src, c.name),
        }, el('img', { src, alt: c.name })) : null,
      ]);
    }),
  ]);
}

/** 放大看角色圖。最大跟封面一樣（style.css 的 .lightbox__img），點任何地方或按 Esc 關掉。 */
function openLightbox(src, alt) {
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const overlay = el('div', {
    class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': alt,
    onClick: () => close(),
  }, el('img', { class: 'lightbox__img', src, alt }));
  function close() {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  }
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
}

/** 簡介本體。公開頁面與編輯模式的預覽都用這一份，看到的才會一樣。 */
function introBody(d, coverSrc, characterSrc) {
  const genre = (d.tags || []).filter(Boolean);
  const info = facts(d);
  return el('article', { class: 'intro' }, [
    el('h1', { class: 'intro__title' }, d.name || ''),
    coverSrc ? el('img', { class: 'intro__cover', src: coverSrc, alt: d.name || '' }) : null,
    genre.length ? el('div', { class: 'tag-row' }, genre.map((t) => el('span', { class: 'tag tag--genre' }, t))) : null,
    info.length ? el('div', { class: 'tag-row' }, info.map((t) => el('span', { class: 'tag' }, t))) : null,
    textBlock('劇本簡介', d.synopsis),
    charactersBlock(d.characters, characterSrc),
    textBlock('老闆的話', d.owner_note),
  ]);
}

function renderPage(app, d, { isAdmin }) {
  clear(app);
  const actions = isAdmin
    ? [el('a', { class: 'btn btn--primary btn--small', href: `/mmg/${d.id}?edit=1` }, '編輯簡介頁')]
    : [];
  app.append(topbar(actions), introBody(
    d,
    imageUrl(d.cover_path),
    (c) => imageUrl(c.image_path),
  ));
  document.title = d.name ? `${d.name} — ${SITE_NAME}` : SITE_NAME;
}

// ── 編輯模式 ─────────────────────────────────────────────────────

function renderEditor(app, initial) {
  // 表單的狀態。存檔前的修改只在這裡，預覽照它畫。
  const draft = {
    synopsis: initial.synopsis ?? '',
    owner_note: initial.owner_note ?? '',
    tags: [...(initial.tags || [])],
    characters: fromServer(initial.characters),
  };
  let data = initial;          // 後端最後一次給的完整資料（封面、價錢那些）
  let coverSrc = null;         // 封面的預覽網址（blob:）
  let coverGen = 0;            // 封面載入的世代（見 loadCover）
  let coverBusy = false;       // 封面上傳／移除中
  let saving = false;
  // ★ 圖片（封面、角色圖）選了就直接存，不用按儲存；儲存鈕只管
  //   文字、標籤、角色清單。所以 snapshot 不含圖片。
  //
  // 最後一次存進去的內容。草稿跟它一樣就是「沒改過」，儲存鈕停用（跟劇本管理一致：
  // 灰的才是不能按，能按的一律是主色）。
  let saved = snapshot();
  // 管理員那一支拿到的角色圖（blob: 網址），key 是圖片路徑。路徑帶版本號，換圖就是
  // 新的 key，所以舊的不會被誤用；載入中的記成 'loading'，免得重複抓。
  const adminImages = new Map();
  // 圖片正在縮小、上傳或移除的角色。這段期間不能存文字：存檔會用後端回來的資料
  // 重建角色清單，跟上傳的結果互相蓋掉。
  const busy = new Set();

  /** 角色條目：id 是 null 代表還沒存過。 */
  function fromServer(list) {
    return (Array.isArray(list) ? list : []).map((c) => ({
      id: c.id, name: c.name ?? '', description: c.description ?? '', imagePath: c.image_path,
    }));
  }

  function snapshot() {
    return JSON.stringify({
      ...draft,
      characters: draft.characters.map((c) => ({ id: c.id, name: c.name, description: c.description })),
    });
  }

  /** 已經存進去的角色圖網址。第一次用到時才去抓，抓到再重畫。 */
  function characterSrc(c) {
    if (!c.imagePath) return null;
    const hit = adminImages.get(c.imagePath);
    if (hit === undefined) {
      adminImages.set(c.imagePath, 'loading');
      api.blob(adminImage(c.imagePath))
        .then((blob) => { adminImages.set(c.imagePath, URL.createObjectURL(blob)); })
        .catch(() => { adminImages.delete(c.imagePath); toast(`「${c.name}」的圖片讀取失敗`, { error: true }); })
        .finally(() => { renderCharacters(); refreshPreview(); });
      return null;
    }
    return hit === 'loading' ? null : hit;
  }

  const preview = el('div', { class: 'intro-edit__preview' });
  const tagList = el('div', { class: 'tag-row' });
  const tagInput = el('input', {
    // ★ 不接 Enter：注音、倉頡選字時按的 Enter 也會觸發，字還沒選完就被加進去了。
    //   一律按「加入」。
    type: 'text', maxlength: String(TAG_MAX_CHARS), placeholder: '例如：懸疑',
  });
  const coverHolder = el('div', { class: 'intro-edit__cover' });
  const charList = el('div', { class: 'intro-edit__chars' });
  const addCharBtn = el('button', {
    class: 'btn btn--primary btn--small', type: 'button',
    onClick: () => {
      draft.characters.push({ id: null, name: '', description: '', imagePath: null });
      renderCharacters();
      refreshPreview();
      charList.lastElementChild?.querySelector('input')?.focus();
    },
  }, '新增角色');
  const saveBtn = el('button', { class: 'btn btn--primary', type: 'button', onClick: save }, '儲存');
  const coverUploadBtn = el('button', {
    class: 'btn btn--primary btn--small', type: 'button', onClick: () => fileInput.click(),
  }, '上傳圖片');
  const removeBtn = el('button', { class: 'btn btn--primary btn--small', type: 'button', onClick: removeCover }, '移除圖片');

  let form = null;             // 編輯區（下面 app.append 時才建出來）

  /** 存好了。公開頁面這次沒更新到的話一起說——修改沒有丟，後端之後會自己再試。 */
  function saidSaved(message) {
    if (data.published === false) {
      toast(`${message}，但公開頁面還沒更新，系統稍後會自動再試`, { error: true, duration: 6000 });
    } else {
      toast(message);
    }
  }

  function refreshSave() {
    saveBtn.disabled = saving || busy.size > 0 || snapshot() === saved;
    // ★ 存檔中整個編輯區不能動：存完會用後端回來的資料重建角色清單（新角色才有 id），
    //   存檔途中打的字會被那一次重建蓋掉，而且不會有任何提示。
    if (form) form.inert = saving;
  }

  function refreshPreview() {
    refreshSave();
    clear(preview);
    preview.append(introBody({ ...data, ...draft }, coverSrc, characterSrc));
  }

  /** 角色條目。新增、刪除、調順序、換圖時整份重畫；打字只改 draft，不重畫（會掉游標）。 */
  function renderCharacters() {
    clear(charList);
    draft.characters.forEach((c, i) => charList.append(characterCard(c, i)));
    addCharBtn.disabled = draft.characters.length >= CHARACTERS_MAX;
    addCharBtn.textContent = addCharBtn.disabled ? `最多 ${CHARACTERS_MAX} 個角色` : '新增角色';
  }

  function move(i, delta) {
    const list = draft.characters;
    [list[i], list[i + delta]] = [list[i + delta], list[i]];
    renderCharacters();
    refreshPreview();
  }

  /**
   * 選了圖就直接存。還沒存過的角色先單獨建出來（要有 id 才能放圖），所以名稱
   * 一定要先填——沒有名稱就不能有圖片。
   */
  async function uploadCharacterImage(c, picked) {
    if (!c.name.trim()) {
      toast(`先填第 ${draft.characters.indexOf(c) + 1} 個角色的名稱，再放圖片`, { error: true });
      return;
    }
    busy.add(c);
    renderCharacters();
    refreshSave();
    try {
      const file = await fitForUpload(picked, CHARACTER_BOX);
      if (!draft.characters.includes(c)) return;     // 縮圖期間這個角色被刪掉了
      if (c.id == null) {
        const r = await api.post(`/api/admin/mmg/${data.id}/characters`, {
          name: c.name, description: c.description, position: draft.characters.indexOf(c) + 1,
        });
        const sc = r.intro.characters.find((x) => x.id === r.id);
        c.id = sc.id;
        c.name = sc.name;
        c.description = sc.description ?? '';
        // 這個角色已經存進去了（排在最後面）：「最後一次存進去的內容」也要加上它，
        // 否則儲存鈕會一直以為這個角色還沒存。
        const s = JSON.parse(saved);
        s.characters.push({ id: c.id, name: c.name, description: c.description });
        saved = JSON.stringify(s);
      }
      data = await api.upload(`/api/admin/mmg/${data.id}/characters/${c.id}/image`, file);
      c.imagePath = data.characters.find((x) => x.id === c.id)?.image_path ?? null;
      // 剛傳上去的就是這張，不用再跟後端要一次。
      if (c.imagePath) adminImages.set(c.imagePath, URL.createObjectURL(file));
      saidSaved('圖片已儲存');
    } catch (err) {
      toast(err.message || '上傳失敗', { error: true });
    } finally {
      busy.delete(c);
      renderCharacters();
      refreshPreview();
    }
  }

  async function removeCharacterImage(c) {
    busy.add(c);
    renderCharacters();
    refreshSave();
    try {
      data = await api.del(`/api/admin/mmg/${data.id}/characters/${c.id}/image`);
      c.imagePath = null;
      saidSaved('圖片已移除');
    } catch (err) {
      toast(err.message || '移除失敗', { error: true });
    } finally {
      busy.delete(c);
      renderCharacters();
      refreshPreview();
    }
  }

  function characterCard(c, i) {
    const src = characterSrc(c);
    const working = busy.has(c);
    const file = el('input', {
      type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif', hidden: true,
      onChange: () => {
        const picked = file.files?.[0];
        file.value = '';
        if (picked) uploadCharacterImage(c, picked);
      },
    });
    const last = draft.characters.length - 1;
    return el('div', { class: 'card card--flat intro-edit__char' }, [
      el('div', { class: 'intro-edit__char-head' }, [
        el('div', { class: 'field__label' }, `角色 ${i + 1}`),
        el('div', { class: 'intro-edit__char-actions' }, [
          el('button', { class: 'btn btn--primary btn--small', type: 'button', disabled: i === 0,
            'aria-label': '往上移', onClick: () => move(i, -1) }, '↑'),
          el('button', { class: 'btn btn--primary btn--small', type: 'button', disabled: i === last,
            'aria-label': '往下移', onClick: () => move(i, 1) }, '↓'),
          el('button', { class: 'btn btn--primary btn--small', type: 'button', disabled: working, onClick: () => {
            draft.characters.splice(i, 1);
            renderCharacters();
            refreshPreview();
          } }, '刪除角色'),
        ]),
      ]),
      el('input', {
        type: 'text', maxlength: String(CHARACTER_NAME_MAX), value: c.name,
        placeholder: `角色名稱（必填，${CHARACTER_NAME_MAX} 字以內）`, 'aria-label': `角色 ${i + 1} 名稱`,
        onInput: (e) => { c.name = e.target.value; refreshPreview(); },
      }),
      el('textarea', {
        rows: '4', maxlength: String(CHARACTER_DESCRIPTION_MAX),
        placeholder: `角色介紹（可以不填，${CHARACTER_DESCRIPTION_MAX} 字以內）`, 'aria-label': `角色 ${i + 1} 介紹`,
        onInput: (e) => { c.description = e.target.value; refreshPreview(); },
      }, c.description),
      el('div', { class: 'intro-edit__char-image' }, [
        working ? el('div', { class: 'loading intro-edit__busy' }, [
          el('div', { class: 'spinner', 'aria-hidden': 'true' }), '圖片上傳中…',
        ])
          : src ? el('img', { class: 'intro-edit__char-thumb', src, alt: '' })
            : el('div', { class: 'field__hint' }, c.imagePath ? '圖片載入中…' : '沒有圖片'),
        el('div', { class: 'row' }, [
          el('button', { class: 'btn btn--primary btn--small', type: 'button', disabled: working,
            onClick: () => file.click() }, c.imagePath ? '換圖片' : '上傳圖片'),
          el('button', { class: 'btn btn--primary btn--small', type: 'button',
            disabled: working || !c.imagePath, onClick: () => removeCharacterImage(c) }, '移除圖片'),
        ]),
      ]),
      file,
    ]);
  }

  function refreshTags() {
    clear(tagList);
    for (const t of draft.tags) {
      tagList.append(el('span', { class: 'tag tag--genre' }, [
        t,
        el('button', {
          class: 'tag__remove', type: 'button', 'aria-label': `移除標籤 ${t}`,
          onClick: () => { draft.tags = draft.tags.filter((x) => x !== t); refreshTags(); refreshPreview(); },
        }, '×'),
      ]));
    }
    tagInput.disabled = draft.tags.length >= TAGS_MAX;
    tagInput.placeholder = tagInput.disabled ? `最多 ${TAGS_MAX} 個` : '例如：懸疑';
  }

  function addTag() {
    const t = tagInput.value.split(/\s+/).filter(Boolean).join(' ');
    if (!t) return;
    if (draft.tags.includes(t)) { tagInput.value = ''; return; }
    if (draft.tags.length >= TAGS_MAX) { toast(`類型標籤最多 ${TAGS_MAX} 個`, { error: true }); return; }
    draft.tags.push(t);
    tagInput.value = '';
    refreshTags();
    refreshPreview();
  }

  /** 封面那一塊：上傳中顯示轉圈，否則顯示圖或「還沒有」。 */
  function renderCover() {
    coverUploadBtn.disabled = coverBusy;
    removeBtn.disabled = coverBusy || !data.cover_path;
    clear(coverHolder);
    coverHolder.append(
      coverBusy ? el('div', { class: 'loading intro-edit__busy' }, [
        el('div', { class: 'spinner', 'aria-hidden': 'true' }), '圖片上傳中…',
      ])
        : coverSrc ? el('img', { class: 'intro__cover intro__cover--thumb', src: coverSrc, alt: '' })
          : el('div', { class: 'field__hint' }, '還沒有封面圖'),
    );
  }

  async function loadCover() {
    // ★ 世代檢查（過期的非同步回應不能覆蓋較新的狀態）：連續換兩次圖，第一次的圖可能比
    //   第二次晚載完，沒擋的話預覽會停在舊的那張。
    const mine = ++coverGen;
    let src = null;
    if (data.cover_path) {
      // 管理員那一支不管上不上架都給，但要帶登入憑證，所以用 fetch 拿成 Blob。
      try {
        const blob = await api.blob(adminImage(data.cover_path));
        src = URL.createObjectURL(blob);
      } catch {
        if (mine === coverGen) toast('封面圖讀取失敗', { error: true });
      }
    }
    if (mine !== coverGen) {
      if (src) URL.revokeObjectURL(src);
      return;
    }
    if (coverSrc) URL.revokeObjectURL(coverSrc);
    coverSrc = src;
    renderCover();
    refreshPreview();
  }

  /** 封面的上傳與移除：做的期間顯示轉圈，做完才算存進去。 */
  async function coverAction(run, done) {
    coverBusy = true;
    renderCover();
    try {
      data = await run();
      saidSaved(done);
    } catch (err) {
      toast(err.message || '失敗了，請再試一次', { error: true });
    } finally {
      coverBusy = false;
    }
    await loadCover();
  }

  const fileInput = el('input', {
    type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif', hidden: true,
    onChange: () => {
      const picked = fileInput.files?.[0];
      fileInput.value = '';
      if (!picked) return;
      coverAction(async () => {
        const file = await fitForUpload(picked, COVER_BOX);
        return api.upload(`/api/admin/mmg/${data.id}/cover`, file);
      }, '封面已儲存');
    },
  });

  function removeCover() {
    coverAction(() => api.del(`/api/admin/mmg/${data.id}/cover`), '封面已移除');
  }

  async function save() {
    if (saving) return;
    // 整個空白的條目（沒名稱、沒介紹、沒圖）直接丟掉；其餘的一定要有名稱——
    // 沒有名稱就不能有介紹或圖片（後端也擋，這裡先講清楚是第幾個）。
    const list = draft.characters.filter((c) => c.name.trim() || c.description.trim() || c.imagePath);
    const missing = list.findIndex((c) => !c.name.trim());
    if (missing >= 0) {
      toast(`第 ${draft.characters.indexOf(list[missing]) + 1} 個角色沒有填角色名稱`, { error: true });
      return;
    }
    saving = true;
    refreshSave();
    try {
      data = await api.put(`/api/admin/mmg/${data.id}/intro`, {
        synopsis: draft.synopsis,
        owner_note: draft.owner_note,
        tags: draft.tags,
        characters: list.map((c) => ({ id: c.id, name: c.name, description: c.description })),
      });
      draft.characters = fromServer(data.characters);
      saved = snapshot();
      saidSaved('已儲存');
    } catch (err) {
      toast(err.message || '儲存失敗', { error: true });
    } finally {
      saving = false;
      renderCharacters();
      refreshPreview();
    }
  }

  const textarea = (key, max, placeholder) => el('textarea', {
    rows: '8', maxlength: String(max), placeholder,
    onInput: (e) => { draft[key] = e.target.value; refreshPreview(); },
  }, draft[key]);

  clear(app);
  app.append(
    topbar([
      el('a', { class: 'btn btn--primary btn--small', href: `/mmg/${data.id}` }, '看公開頁面'),
      el('a', { class: 'btn btn--primary btn--small', href: '/?view=admin&tab=mmg' }, '回劇本管理'),
    ]),
    form = el('div', { class: 'section' }, [
      el('div', { class: 'section__label' }, `編輯簡介頁：${data.name}`),
      data.public
        ? el('div', { class: 'field__hint' }, `公開網址：${window.location.origin}/mmg/${data.id}（存檔後最多一分鐘更新）`)
        : el('div', { class: 'field__warn' }, '這齣目前是下架狀態，公開網址會顯示「找不到這個劇本」。改回「上架」或「尚未上架」就會公開。'),

      el('div', { class: 'field' }, [
        el('label', { class: 'field__label' }, '封面圖'),
        coverHolder,
        el('div', { class: 'row' }, [
          coverUploadBtn,
          removeBtn,
        ]),
        el('div', { class: 'field__hint' }, 'JPG、PNG、WebP、GIF。選了就直接存，不用按儲存。會照原比例縮到最寬 1200、最高 1600，並清掉照片的拍攝位置等資訊'),
        fileInput,
      ]),

      el('div', { class: 'field' }, [
        el('label', { class: 'field__label' }, `類型標籤（最多 ${TAGS_MAX} 個，每個 ${TAG_MAX_CHARS} 字以內）`),
        tagList,
        el('div', { class: 'row' }, [
          tagInput,
          el('button', { class: 'btn btn--primary btn--small', type: 'button', onClick: addTag }, '加入'),
        ]),
      ]),

      el('div', { class: 'field' }, [
        el('label', { class: 'field__label' }, `劇本簡介（${SYNOPSIS_MAX} 字以內）`),
        textarea('synopsis', SYNOPSIS_MAX, '這個劇本是什麼樣的故事'),
      ]),
      el('div', { class: 'field' }, [
        el('label', { class: 'field__label' }, `角色（最多 ${CHARACTERS_MAX} 個）`),
        charList,
        addCharBtn,
        el('div', { class: 'field__hint' }, '沒有名稱的角色不能有介紹或圖片。角色圖選了就直接存，不用按儲存；名稱與介紹要按儲存。圖片可以不放，沒放的角色文字會佔滿整排'),
      ]),
      el('div', { class: 'field' }, [
        el('label', { class: 'field__label' }, `老闆的話（${OWNER_NOTE_MAX} 字以內）`),
        textarea('owner_note', OWNER_NOTE_MAX, '想對玩家說的話'),
      ]),

      saveBtn,
      el('div', { class: 'field__hint' },
        '時長、人數、售價、訂金、額外註記會自動從劇本管理帶進來，在那邊改。沒有填的就不會顯示。'),

      el('div', { class: 'section__label', style: 'margin-top:16px' }, '預覽'),
    ]),
    preview,
  );
  refreshTags();
  renderCharacters();
  loadCover();
}
