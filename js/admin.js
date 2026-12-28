/**
 * 管理員介面：劇本管理／場次管理／使用者管理／異常紀錄／操作紀錄。
 *
 * 共通模式：清單頁 + 點進去編輯。編輯是「改完一起按儲存」，不是改一格
 * 送一次——後端會逐欄比對，沒有實際變動時回 changed=false，據此決定
 * 要跳「已儲存」還是「無任何修改」。
 */

import { api } from './api.js';
import { el, clear, select, field, toast, confirmDialog, alertDialog, spinner, scriptName, asyncLink,
         dualPrice, dayTypeOf, depositDue, BOOKING_STATUS_LABEL, DAY_TYPE_LABEL } from './ui.js';
import { adminMaySave } from './conflicts.js';
import { cancelPlayerBookings, confirmUserBlock, confirmMmgDelist, confirmRevive, confirmReconfirm } from './impact.js';
import { showGms } from './gms-dialog.js';
import { setRouteTab, setRouteSub, slugs, assertSlugs, slugGap, slugGapNode,
         STATUS_SLUG, newInstance } from './route.js';

const SECTIONS = [
  { key: 'mmg', label: '劇本管理' },
  { key: 'bookings', label: '場次管理' },
  { key: 'users', label: '使用者管理' },
  { key: 'abuse', label: '異常紀錄' },
  { key: 'audit', label: '操作紀錄' },
];

// 每一節的網址名稱。key 是純前端的（loadSection 用 if/else 比對，沒有進
// API 路徑），所以本來就可以自由取名；表寫出來是為了讓「新增一節而忘了
// 給網址名稱」在載入時就爆掉。
const SECTION_SLUG = { mmg: 'mmg', bookings: 'bookings', users: 'users', abuse: 'abuse', audit: 'audit' };
assertSlugs('管理員介面', SECTION_SLUG, SECTIONS.map((s) => s.key));
const sectionRoute = slugs(SECTION_SLUG);

// 場次管理底下的子頁籤 = 五個 status，網址名稱與玩家的「我預訂的場次」
// 共用同一份——同一個狀態在兩個畫面上不該有兩個網址名字。
const subRoute = slugs(STATUS_SLUG);

// abuse_log.kind 的中文。後端存英文常數（那是程式在比對的東西），
// 顯示的字放前端——改文案不該動到判斷邏輯。
const ABUSE_KIND_LABEL = {
  bad_request: '不合理的參數',
  rate_limit: '請求過於頻繁',
};

// 角色選項由後端跟著使用者清單一起回（roles 表是唯一的來源）。
//
// ★ 這裡不留一份寫死的備份。有備份的話，後端沒回或回錯時畫面會安靜地
//   顯示舊的名稱——而清單上的名稱來自後端、下拉裡的來自這裡，同一個畫面
//   上同一個角色兩種寫法，那是最難查的一種不一致。沒拿到就讓下拉是空的，
//   那看得出來出事了。
let roleOptions = [];

// ★ 管理員只能在啟用／停用之間切換。「已刪除」不在這裡，因為後端的
//   SELECTABLE_STATUSES 只收這兩個——刪除帳號是本人才做得到的動作，
//   管理員代刪不被允許，這是刻意的設計。
//
//   但已刪除的帳號仍然要能被「改回來」：使用者看到的對話框寫著「只能
//   聯繫管理員恢復」，那條路必須真的存在。做法是 statusOptionsFor()
//   在對方目前就是 deleted 時，才把這個選項補上去當作可離開的起點。
//   直接把它列成常駐選項的話，管理員會在一個正常帳號上選到它，然後
//   收到一句「未知的狀態」——畫面提供了一個後端根本不接受的動作。
// ★ 三個標籤刻意把「誰決定的」寫進去。deactive 與 banned 在系統裡是兩件
//   事（前者是店家的決定、後者是異常行為），但光看「停用／停權」兩個詞
//   分不出來，管理員會挑錯。
//
// ★ banned 一定要在清單裡。少了它，一個已經被停權的帳號打開編輯畫面時
//   下拉沒有對應選項，會顯示成「啟用」（說謊），而存檔會被後端退回
//   「未知的狀態」——那個帳號連改個電話都做不到。
const USER_STATUS_OPTIONS = [
  { value: 'active', label: '啟用' },
  { value: 'deactive', label: '停用（店家關閉）' },
  { value: 'banned', label: '停權（異常行為）' },
];

const DELETED_OPTION = { value: 'deleted', label: '已刪除（本人刪除）' };

function statusOptionsFor(current) {
  return current === 'deleted'
    ? [DELETED_OPTION, ...USER_STATUS_OPTIONS]
    : USER_STATUS_OPTIONS;
}

const MMG_STATUS_OPTIONS = [
  // 尚未上架的劇本玩家連清單都看不到。開放預約時刻一到會自動轉成上架。
  //
  // ★ 「下架」只能手動設。預約終止時間到了不會自動下架——那個欄位管的是
  //   「還能不能預約」，不是「這齣戲還在不在架上」。
  { value: 'preparing', label: '尚未上架' },
  { value: 'active', label: '上架' },
  { value: 'inactive', label: '下架' },
];

const BOOKING_STATUS_OPTIONS = Object.entries(BOOKING_STATUS_LABEL)
  .map(([value, label]) => ({ value, label }));

// 新增時的空白資料。用函式而不是常數，因為裡面有陣列——共用同一個物件
// 會讓上一次沒存檔的編輯殘留到下一次新增。
const emptyMmg = () => ({
  id: null, name: '', url: '', period: null,
  price: null, price_holiday: null, booking_cost: null, booking_cost_holiday: null,
  ready_time_cost: 0.5, reset_time_cost: 0.5,
  players: '', extra_note: '', waitlist_limit: 3, status: 'active', room_id: 1,
  // 新劇本預設此刻上架。上架是一個明確的時刻，不只是日期。
  start_booking: nowISO(), end_booking: null,
  schedule: { weekly: [], exceptions: [] },
  gm_slots: [1, 2, 3, 4].map((slot) => ({ slot, name: '', user_ids: [] })),
});

// 0=週日，跟後端 mmg_weekly_slot.weekday 與 JS 的 Date.getDay() 一致。
const WEEKDAY_LABEL = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];

/** 現在（本機時區，實務上就是台北），datetime-local 吃的格式。
 *  不含秒——秒對「幾點上架」沒有意義，顯示出來只會讓人讀不出用意。 */
function nowISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
       + `T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const emptyUser = () => ({
  id: null, email: '', name: '', role: 3, status: 'active', line_id: '', phone: '',
});

const emptyBooking = () => ({
  id: null, mmg_id: null, player_id: null,
  // day_type 在選了日期之後才推得出來；在那之前是 null，送出去後端會依日期推。
  session_date: '', session_time: '', day_type: null, status: 'gm_confirm',
  deposit: 0, note: '',
  gm_user_ids: [null, null, null, null],
  gm_confirmed: [false, false, false, false],
});

const EMPTY_BOOKING_FILTERS = {
  mmg_name: '', player_name: '', session_date: '', session_time: '',
};

/**
 * initialSection 來自網址（?view=admin&tab=）。五封通知信裡有**三封**
 * 指向這裡的非預設節：場次管理、異常紀錄、使用者管理。
 */
export function createAdminView({ tab, sub } = {}) {
  const root = el('div', { class: 'view' });
  // 這個實例的號碼，寫網址時帶著（見 route.js 的 newInstance）。
  const instance = newInstance();

  // ★ sub 要在這裡先讀走。底下 setRouteTab() 會把網址上的 sub 清掉（換頁籤
  //   本來就該清），所以晚一步再讀就讀不到了。
  const initialSub = subRoute.toKey(sub);

  const state = {
    section: sectionRoute.toKey(tab) ?? 'mmg',
    // editing 是開著的編輯畫面，snapshot 是它剛打開時的樣子（見 openEditor）
    mmg: { items: [], gmCandidates: [], rooms: [], loading: true, editing: null, snapshot: null,
           search: '', failed: false },
    users: { items: [], loading: true, editing: null, snapshot: null, search: '', failed: false },
    abuse: { items: [], has_more: false, start: 1, loading: true, meta: {},
             failed: false },
    audit: { items: [], has_more: false, start: 1, loading: true, retention: null, failed: false },
    bookings: {
      tabs: {},           // 後端給的 {key: 中文標籤}
      tabOrder: [],
      tab: initialSub,    // 網址指定的子頁籤，載到清單之後才驗得了
      data: {},           // {key: {items, has_more, start, filters, loading}}
      gap: null,          // 網址名稱表沒蓋到某個子頁籤時要顯示的話
      failed: false,      // 這一次載入是不是失敗了（≠ 真的沒有場次）
      editing: null,
      snapshot: null,
      filterOpen: false,
      draft: { ...EMPTY_BOOKING_FILTERS },
    },
  };

  // ── 載入 ────────────────────────────────────────────────


  // 過期的回應不要蓋掉比較新的結果。★ 這一段是正本，其他畫面指過來。
  //
  // 同一包資料可能同時有兩個請求在飛（連按兩下「下一頁」、改完篩選又馬上再改），
  // 而**回來的順序不保證跟送出的順序一樣**。沒有這個保護的話，先送的那個後回來，
  // 就會把舊資料蓋在新資料上——畫面列出第 2 頁的內容，頁碼卻寫著第 3 頁。
  //
  // 號碼記在「要被寫入的那個物件」上，不是整個畫面共用一個：切頁籤不該讓另一個
  // 頁籤還在飛的請求作廢，那會讓已經抓過的那包白抓一次。
  // （最早的寫法與一個實測到的症狀見 calendar.js 的 seq。）
  const claim = (slot) => (slot.seq = (slot.seq ?? 0) + 1);
  const stale = (slot, mine) => mine !== slot.seq;

  async function loadMmg() {
    const mine = claim(state.mmg);
    state.mmg.loading = true;
    render();
    try {
      const d = await api.get('/api/admin/mmg');
      if (stale(state.mmg, mine)) return;
      state.mmg.items = d.items;
      state.mmg.gmCandidates = d.gm_candidates;
      state.mmg.rooms = d.rooms ?? [];
      state.mmg.failed = false;
    } catch (err) {
      if (stale(state.mmg, mine)) return;
      state.mmg.failed = true; toast(err.message, { error: true });
    }
    state.mmg.loading = false;
    render();
  }

  async function loadUsers() {
    const mine = claim(state.users);
    state.users.loading = true;
    render();
    try {
      const d = await api.get('/api/admin/users');
      if (stale(state.users, mine)) return;
      state.users.items = d.items;
      // 後端跟清單一起回，所以不用多一次請求，也不會有「清單的名稱」與
      // 「下拉的名稱」來自不同時間點的問題。
      if (Array.isArray(d.roles)) roleOptions = d.roles;
      state.users.failed = false;
    } catch (err) {
      if (stale(state.users, mine)) return;
      state.users.failed = true; toast(err.message, { error: true });
    }
    state.users.loading = false;
    render();
  }

  async function loadAbuse() {
    const s = state.abuse;
    const mine = claim(s);
    s.loading = true;
    render();
    try {
      const d = await api.get('/api/admin/abuse', { start: s.start });
      if (stale(s, mine)) return;
      s.items = d.items;
      s.has_more = d.has_more;
      s.meta = { auto: d.auto_deactivate, limit: d.rate_limit_per_minute };
      s.failed = false;
    } catch (err) {
      if (stale(s, mine)) return;
      // ★ 失敗要留下痕跡，不能只跳一個三秒就消失的 toast。原本沒有這個
      //   旗標，所以 /api/admin/abuse 壞掉的那段期間，畫面顯示的是
      //   「目前沒有異常紀錄」——跟「真的沒有人觸發過」長得一模一樣，
      //   於是那支 500 存活了好幾個 commit 沒有人發現。
      s.failed = true;
      toast(err.message, { error: true });
    }
    s.loading = false;
    render();
  }

  async function loadAudit() {
    const s = state.audit;
    const mine = claim(s);
    s.loading = true;
    render();
    try {
      const d = await api.get('/api/admin/audit', { start: s.start });
      if (stale(s, mine)) return;
      s.items = d.items;
      s.has_more = d.has_more;
      s.retention = d.retention_days;
      s.failed = false;
    } catch (err) {
      if (stale(s, mine)) return;
      // 失敗要留下痕跡，不能只靠 toast（理由見 loadAbuse）。
      s.failed = true;
      toast(err.message, { error: true });
    }
    s.loading = false;
    render();
  }

  async function loadBookings() {
    const b = state.bookings;
    const mine = claim(b);
    try {
      const d = await api.get('/api/admin/bookings');
      if (stale(b, mine)) return;
      b.tabs = d.tabs;
      b.tabOrder = Object.keys(d.tabs);
      // 子頁籤清單是後端給的，完整性只能在這裡檢查。
      // subset：頁籤是後端依這家店的功能表給的，表裡多出來的狀態
      // 是別家店在用的，不是缺陷（見 route.js 的 slugGap）。
      b.gap = slugGap('管理員／場次管理', STATUS_SLUG, b.tabOrder, { subset: true });
      // 網址指定的優先，指不到（舊連結、拼錯）就退回第一個。
      // ★ 一定要對 tabOrder 驗一次：b.tab 直接來自網址，指到一個不存在的
      //   子頁籤時底下 b.data[b.tab] 會是 undefined，畫面會整個炸掉。
      b.tab = b.tabOrder.includes(b.tab) ? b.tab : b.tabOrder[0];
      setRouteSub('admin', subRoute.toSlug(b.tab), instance);
      for (const key of b.tabOrder) {
        b.data[key] = {
          ...d.data[key], start: 1,
          filters: b.data[key]?.filters ?? { ...EMPTY_BOOKING_FILTERS },
          loading: false,
        };
      }
      b.failed = false;
    } catch (err) {
      if (stale(b, mine)) return;
      // ★ b.tab 可能是網址帶進來的值（?sub=），而這裡失敗代表 b.data 還是
      //   空的——不清掉的話 renderBookingsList() 的 b.data[b.tab] 會是
      //   undefined，讀 t.loading 直接 TypeError，整個管理員介面白畫面。
      //   （b.tab 原本初始是 null，是「從網址帶初始子頁籤」這個功能引進的。）
      b.tab = null;
      b.failed = true;
      toast(err.message, { error: true });
    }
    render();
  }

  async function reloadBookingTab(key) {
    const t = state.bookings.data[key];
    const mine = claim(t);
    t.loading = true;
    render();
    try {
      const got = await api.get(`/api/admin/bookings/tab/${key}`, {
        start: t.start, ...t.filters,
      });
      if (stale(t, mine)) return;
      Object.assign(t, got);
      t.failed = false;
    } catch (err) {
      if (stale(t, mine)) return;
      t.failed = true; toast(err.message, { error: true });
    }
    t.loading = false;
    render();
  }

  function loadSection(key) {
    state.section = key;
    setRouteTab('admin', sectionRoute.toSlug(key), instance);
    if (key === 'mmg') loadMmg();
    else if (key === 'users') loadUsers();
    else if (key === 'abuse') loadAbuse();
    else if (key === 'audit') loadAudit();
    else loadBookings();
  }

  // ── 儲存 ────────────────────────────────────────────────

  /**
   * 新增走 POST、編輯走 PUT。只有編輯才有「無任何修改」這個結果。
   *
   * onDone 會收到後端回傳的那一筆。呼叫端拿它換掉清單裡對應的那一列就好，
   * 不必整包重抓——除了這一筆之外，清單上其他資料一個字都沒變。
   */
  async function save(path, body, onDone, { create = false } = {}) {
    try {
      const r = create ? await api.post(path, body) : await api.put(path, body);
      toast(create ? '已新增' : (r.changed ? '已儲存' : '無任何修改'));
      onDone(create ? r : r.item);
    } catch (err) {
      await alertDialog({ title: create ? '新增失敗' : '儲存失敗', body: err.message });
    }
  }

  /**
   * 把儲存後的那一筆放回清單：既有的換掉，新的加到最後。
   *
   * 這是為了不要為了「改一列」而重抓整份清單。後端 PUT/POST 回傳的形狀
   * 跟清單用的是同一個 _row_to_dict，可以直接替換。
   * （場次不走這條——它的清單與單筆查詢形狀不同，而且改狀態會讓那一筆
   *   跳到別的子頁籤去，見下方。）
   */
  function upsert(items, saved) {
    const i = items.findIndex((x) => x.id === saved.id);
    if (i === -1) items.push(saved); else items[i] = saved;
  }

  // ── 編輯畫面的開與關 ──────────────────────────────────
  //
  // 三個頁籤各有自己的編輯畫面（劇本、使用者、場次），共用同一套規則：
  // 開的時候記下「剛打開的樣子」，要離開的時候拿現在的值跟那份快照比，
  // 不一樣就先問一次。
  //
  // ★ 用整包 JSON 比對，不是每個欄位各記一個「改過了嗎」的旗標。欄位一直
  //   在增加（這個月就多了四個金額欄位與場次類型），而漏掉一個的症狀是
  //   「明明改了卻沒被問就關掉」——使用者要到下次打開才發現白改了。

  function openEditor(section, item) {
    section.editing = item;
    section.snapshot = JSON.stringify(item);
    render();
  }

  function closeEditor(section) {
    section.editing = null;
    section.snapshot = null;
  }

  function editorDirty(section) {
    return Boolean(section.editing) && JSON.stringify(section.editing) !== section.snapshot;
  }

  /**
   * 關掉開著的編輯畫面。有沒存的修改就先問一次。
   *
   * 回傳 false 代表使用者選擇留下——呼叫端要**放棄自己原本要做的事**
   * （不要切頁籤、不要重載清單），否則畫面會換掉而他以為自己留在原地。
   */
  async function leaveEditors() {
    for (const section of [state.mmg, state.users, state.bookings]) {
      if (!section.editing) continue;
      if (editorDirty(section)) {
        const ok = await confirmDialog({
          title: '尚未儲存',
          body: '目前修改尚未儲存，是否確認退出？',
          confirmText: '退出不儲存',
          cancelText: '留在這裡',
          danger: true,
        });
        if (!ok) return false;
      }
      closeEditor(section);
    }
    return true;
  }

  /** 清單上方的「新增」列。三個頁籤共用。 */
  function addBar(label, onClick, extra = null) {
    return el('div', { class: 'section toolbar' }, [
      el('button', { class: 'btn btn--ghost btn--small', onClick }, label),
      extra,
    ].filter(Boolean));
  }

  /**
   * 清單的即時搜尋框。
   *
   * 場次那邊的篩選要按「篩選」才生效，是因為每次篩選都要打一支 API；
   * 劇本與使用者是整包載進來的，在前端篩沒有任何成本，所以打字就篩。
   *
   * ★ 打字時刻意不呼叫 render()：那會 clear(root) 把這個輸入框卸下來，
   *   焦點跟著消失、注音更是打不完一個字。改成直接換掉清單節點的內容，
   *   輸入框自己完全不動。
   */
  function searchBox(section, placeholder, listNode, refill) {
    return el('input', {
      type: 'text',
      class: 'search-inline',
      placeholder,
      value: section.search,
      'aria-label': placeholder,
      onInput: (e) => { section.search = e.target.value; refill(listNode); },
    });
  }

  // ── 劇本管理 ────────────────────────────────────────────

  function renderMmgList() {
    const s = state.mmg;
    if (s.loading) return spinner();

    const listNode = el('div', { class: 'list' });
    const fill = (node) => {
      clear(node);
      const term = s.search.trim().toLowerCase();
      const hits = term ? s.items.filter((m) => m.name.toLowerCase().includes(term)) : s.items;
      if (!hits.length) {
        node.append(el('div', { class: 'empty' }, s.failed
          ? '讀取失敗，請稍後再試'
          : (term ? '沒有符合的劇本' : '目前沒有劇本')));
        return;
      }
      for (const m of hits) node.append(mmgRow(m));
    };
    fill(listNode);

    return el('div', {}, [
      addBar('＋ 新增劇本', () => openEditor(s, openSchedule(emptyMmg())),
        searchBox(s, '搜尋劇本名稱', listNode, fill)),
      el('div', { class: 'section' }, [listNode]),
    ]);
  }

  function mmgRow(m) {
    const s = state.mmg;
    return el('div', { class: 'card list-item' }, [
      el('div', { class: 'list-item__main' }, [
        el('div', { class: 'list-item__title' }, scriptName(m.name, m.url)),
        // 三行固定分配。全部擠一行時會在「NT$」與金額之間斷開，看起來
        // 像資料壞了；把金額獨立成一行，斷點就永遠落在我們決定的位置。
        el('div', { class: 'list-item__meta' },
          `${m.period ?? '—'} 小時（佈置 ${m.ready_time_cost ?? 0}／還原 ${m.reset_time_cost ?? 0}）`
          // players 是自由文字，店家已經自己寫了「6人性別不詳」這種完整
          // 描述，後面再補一個「人」就變成「…不詳 人」。
          + ` · ${m.players ?? '—'}`),
        // 平日假日一樣時長得跟原本一模一樣（「NT$ 1580 · 訂金 1000」）。
        el('div', { class: 'list-item__meta' },
          `${dualPrice(m.price, m.price_holiday) ?? 'NT$ —'}`
          + ` · 訂金 ${dualPrice(m.booking_cost, m.booking_cost_holiday, { prefix: '' }) ?? '—'}`),
        el('div', { class: 'list-item__meta' },
          m.gm_slots.filter((g) => g.name).map((g) => `${g.name}（${g.user_ids.length} 人可帶）`).join('、') || '尚未設定角色'),
      ]),
      el('div', { class: 'list-item__side' }, [
        m.status !== 'active' && el('div', { class: 'status-chip' },
          MMG_STATUS_OPTIONS.find((o) => o.value === m.status)?.label ?? m.status),
        el('button', { class: 'btn btn--ghost btn--small', onClick: () => openEditor(s, openSchedule(deepCopy(m))) }, '編輯'),
      ]),
    ]);
  }

  function renderMmgEditor() {
    const s = state.mmg;
    const m = s.editing;
    const setField = (k) => (e) => { m[k] = e.target.value; };
    const setNum = (k) => (e) => { m[k] = e.target.value === '' ? null : Number(e.target.value); };
    const saveBtn = el('button', {
      class: 'btn btn--primary btn--small',
      // 格式不對就不送。紅字是提示，這裡才是真的擋下來——只有紅字的話
      // 使用者照樣按得下去，然後收到一句後端的錯誤，還要自己回頭找是
      // 哪一列。
      onClick: async () => {
        const errors = scheduleErrors(m);
        if (errors.length) {
          await alertDialog({
            title: '開放時段格式不正確',
            body: `請修正以下欄位再儲存：\n\n${errors.join('\n')}`,
          });
          return;
        }
        // 下架之前把這齣戲未來的場次列出來。
        const before = m.id ? s.items.find((x) => x.id === m.id) : null;
        if (before && before.status !== 'inactive' && m.status === 'inactive') {
          if (!await confirmMmgDelist(m.id, m.name)) return;
        }
        // 存檔前把排期的工作副本轉回要送出去的形狀。
        save(
          m.id ? `/api/admin/mmg/${m.id}` : '/api/admin/mmg', closeSchedule(m),
          (saved) => { upsert(s.items, saved); closeEditor(s); render(); },
          { create: !m.id },
        );
      },
    }, m.id ? '儲存' : '新增');
    const syncSave = () => { saveBtn.disabled = Boolean(listingProblem(m)); };

    return el('div', { class: 'section' }, [
      el('div', { class: 'section__label' }, m.id ? `編輯劇本 #${m.id}` : '新增劇本'),
      field({ label: '名稱', control: el('input', { type: 'text', value: m.name ?? '', onInput: setField('name') }) }),
      field({
        label: '簡介連結',
        control: el('input', {
          type: 'url', value: m.url ?? '', placeholder: 'https://…（留空＝沒有簡介）',
          onInput: setField('url'),
        }),
        hint: '填了之後，各個畫面上的劇本名稱就會變成可以點的連結，開新分頁。只接受 http／https。'
          + '要用本站的簡介頁，就把簡介頁的網址（/mmg/劇本編號）貼在這裡',
      }),
      // 本站的簡介頁（js/intro.js）。新增中的劇本還沒有編號，存檔之後才有。
      // ★ 開新分頁：這個表單可能有還沒存的修改，同一個分頁跳走就不見了。
      m.id
        ? el('a', {
          class: 'btn btn--ghost btn--small', href: `/mmg/${m.id}?edit=1`,
          target: '_blank', rel: 'noopener', style: 'align-self:flex-start',
        }, '編輯簡介頁')
        : null,
      el('div', { class: 'row' }, [
        field({ label: '時長（小時）', control: el('input', { type: 'number', step: '0.1', value: m.period ?? '', onInput: setNum('period') }) }),
        field({ label: '人數（顯示用）', control: el('input', { type: 'text', value: m.players ?? '', onInput: setField('players') }) }),
      ]),
      field({
        label: '額外註記',
        // maxlength 跟後端的 EXTRA_NOTE_MAX 一致：這裡擋住打字，後端擋住手打 API。
        control: el('input', { type: 'text', maxlength: '30', value: m.extra_note ?? '', placeholder: '例如：需自備服裝（留空＝不顯示）', onInput: setField('extra_note') }),
        hint: '會跟時長、人數、售價一起顯示成小標籤。最多 30 字',
      }),
      el('div', { class: 'row' }, [
        field({ label: '佈置時間（小時）',
          control: el('input', { type: 'number', step: '0.1', min: '0', value: m.ready_time_cost ?? 0.5, onInput: setNum('ready_time_cost') }) }),
        field({ label: '還原時間（小時）',
          control: el('input', { type: 'number', step: '0.1', min: '0', value: m.reset_time_cost ?? 0.5, onInput: setNum('reset_time_cost') }) }),
      ]),
      el('div', { class: 'field__hint' },
        '包廂被佔用的區間是「開始前的佈置」到「結束後的還原」，衝突判定看的是這一段'),
      // 左平日、右假日。只有一種價錢的劇本兩格填一樣（或只填其中一格）——
      // 兩個數字一樣時，其他畫面只會顯示一個。
      // 訂金空著的那一種日子不能開放：存檔時後端會檢查（0 是免訂金，不是空）。
      el('div', { class: 'row' }, [
        field({ label: '售價（平日）', control: el('input', { type: 'number', min: '0', value: m.price ?? '', onInput: setNum('price') }) }),
        field({ label: '售價（假日）', control: el('input', { type: 'number', min: '0', value: m.price_holiday ?? '', onInput: setNum('price_holiday') }) }),
      ]),
      el('div', { class: 'row' }, [
        field({ label: '訂金（平日）', control: el('input', { type: 'number', min: '0', value: m.booking_cost ?? '', onInput: setNum('booking_cost') }) }),
        field({ label: '訂金（假日）', control: el('input', { type: 'number', min: '0', value: m.booking_cost_holiday ?? '', onInput: setNum('booking_cost_holiday') }) }),
      ]),
      el('div', { class: 'field__hint' },
        '假日＝週六日。國定假日、補班日在場次管理把那一場的「場次類型」改掉。不收訂金請填 0，留空代表沒設定'),
      el('div', { class: 'row' }, [
        field({ label: '序位上限', control: el('input', { type: 'number', min: '1', value: m.waitlist_limit ?? 3, onInput: setNum('waitlist_limit') }),
          // ★ 至少 1。0 會讓每個時段都顯示「已額滿」（2026-10-24 正式版踩到，
          //   多半是把這格當成「候補幾組」）。後端同樣擋，見 mmg_admin._capacity。
          hint: '這個時段最多可以有幾組（含已成立的）。1＝只收一組、不排候補' }),
        field({
          label: '狀態',
          control: select({ options: MMG_STATUS_OPTIONS, value: m.status, onChange: (v) => { m.status = v; }, ariaLabel: '劇本狀態' }),
        }),
      ]),
      field({
        label: '包廂',
        control: select({
          options: state.mmg.rooms.map((r) => ({ value: r.id, label: r.name })),
          value: m.room_id ?? 1,
          onChange: (v) => { m.room_id = Number(v); },
          ariaLabel: '包廂',
        }),
        hint: '場次衝突是看包廂有沒有被佔用，不是看同一齣戲被排兩場',
      }),

      el('div', { class: 'section__label', style: 'margin-top:8px' }, '開放預約的日期與時段'),
      renderSchedule(m, syncSave),

      el('div', { class: 'section__label', style: 'margin-top:8px' }, '主持人角色'),
      ...m.gm_slots.map((slot) => renderGmSlot(slot)),

      el('div', { class: 'row', style: 'margin-top:8px' }, [
        el('button', { class: 'btn btn--ghost btn--small',
          onClick: async () => { if (await leaveEditors()) render(); } }, '取消'),
        saveBtn,
      ]),
    ]);
  }

  // ── 排期設定 ────────────────────────────────────────────
  //
  // 四層，由高到低（跟後端 db/schedule.py 是同一套，那邊是唯一的判斷來源）：
  //   0 上下架日期  絕對外框，區間外一律不開，特例也翻不過來
  //   1 特定日期    「這一週跟平常不同」——臨時公休、臨時加場
  //   2 每週常態    「每週都這樣」——平日／週末的差異放這裡
  //   3 都沒設       ＝ 全關，只靠特例日一天一天開
  //
  // ★ 編輯期間用 m._sched 這份工作副本，存檔時才轉回 m.schedule。
  //   理由是時段在畫面上是一個字串（「10:00, 14:00」），每打一個字就
  //   parse 成陣列再塞回去，會讓「10:」這種還沒打完的中間狀態被吃掉。

  /** 把後端來的 schedule 攤成畫面用的工作副本。 */
  function openSchedule(m) {
    const weekly = m.schedule?.weekly ?? [];
    m._sched = {
      days: WEEKDAY_LABEL.map((_label, wd) => {
        const hit = weekly.find((w) => w.weekday === wd);
        return { on: Boolean(hit), text: (hit?.times ?? []).join(', ') };
      }),
      exceptions: (m.schedule?.exceptions ?? []).map((e) => ({
        date: e.date, is_open: e.is_open, text: (e.times ?? []).join(', '),
      })),
    };
    return m;
  }

  /**
   * 解析時段字串。回傳 { times, error }，error 非空就是格式不對。
   *
   * 接受：半形逗號分隔，逗號前後可以有空白——「10:00, 14:00」是標準的
   * 英文寫法，把它判成錯誤只會讓人莫名其妙。
   * 不接受：頓號、全形逗號、以及任何不是 HH:MM 的東西。錯誤訊息會指出
   * 是哪一種，不要只說「格式錯誤」讓人自己猜。
   */
  function parseTimes(text) {
    const raw = (text ?? '').trim();
    if (!raw) return { times: [], error: '請至少填一個時段' };
    if (/[、，]/.test(raw)) return { times: [], error: '請用半形逗號分隔，例如 10:00,14:00' };

    const times = [];
    for (const part of raw.split(',')) {
      const t = part.trim();
      if (!t) return { times: [], error: '有多餘的逗號' };
      const m = /^(\d{1,2}):(\d{2})$/.exec(t);
      if (!m) return { times: [], error: `「${t}」不是 HH:MM 格式` };
      const h = Number(m[1]);
      const mi = Number(m[2]);
      if (h > 23 || mi > 59) return { times: [], error: `「${t}」超出範圍` };
      const value = `${String(h).padStart(2, '0')}:${m[2]}`;
      if (!times.includes(value)) times.push(value);
    }
    return { times: times.sort(), error: '' };
  }

  /** 整份排期的格式錯誤，回傳一個陣列（空的代表全部合法）。 */
  function scheduleErrors(m) {
    const out = [];
    m._sched.days.forEach((d, wd) => {
      if (!d.on) return;
      const { error } = parseTimes(d.text);
      if (error) out.push(`${WEEKDAY_LABEL[wd]}：${error}`);
    });
    m._sched.exceptions.forEach((e) => {
      if (!e.date) { out.push('特定日期有一列沒有填日期'); return; }
      if (!e.is_open) return;
      const { error } = parseTimes(e.text);
      if (error) out.push(`${e.date}：${error}`);
    });
    return out;
  }

  /** 工作副本轉回要送出去的形狀。 */
  function closeSchedule(m) {
    m.schedule = {
      weekly: m._sched.days
        .map((d, wd) => ({ weekday: wd, times: parseTimes(d.text).times }))
        // 沒勾的星期就是沒有那一列，不是留一列空的——「不開」的表達
        // 方式是不存在，見 db/schema.py 的 _ensure_schedule。
        .filter((d, wd) => m._sched.days[wd].on && d.times.length),
      exceptions: m._sched.exceptions
        .filter((e) => e.date)
        .map((e) => ({
          date: e.date, is_open: e.is_open,
          times: e.is_open ? parseTimes(e.text).times : [],
        })),
    };
    return m;
  }

  function renderSchedule(m, onListingChange) {
    const sc = m._sched;

    // 一天都沒勾的後果是「訂不到」，不是「不限制」，要講出來——不然管理員會以為自己已經
    // 設好了。
    const closedNotice = el('div', { class: 'notice' },
      '沒有勾選任何星期，代表常態全部關閉，只有上面列出的特定日期才開放');
    const checkWeek = () => { closedNotice.hidden = sc.days.some((d) => d.on); };
    checkWeek();

    // 開放與終止時間不對時的那一行紅字。
    //
    // ★ 只換這一行，不要整張重繪（render）：日期時間是一格一格打的，每打一個數字就算
    //   改過一次，重繪會把正在打的輸入框換掉，後面的數字就打不進去。
    const problem = el('div', { class: 'field__error' });
    const checkListing = () => {
      problem.textContent = listingProblem(m);
      problem.hidden = !problem.textContent;
      onListingChange();
    };
    checkListing();

    return el('div', { class: 'card card--flat', style: 'display:flex;flex-direction:column;gap:10px' }, [
      // 上下兩行，不並排：年月日加上時分，手機上半行放不下。
      field({ label: '開放預約時間（必填）',
        control: el('input', { type: 'datetime-local', value: m.start_booking ?? '', required: true,
          onChange: (e) => { m.start_booking = e.target.value || ''; checkListing(); } }) }),
      field({ label: '預約終止時間',
        control: el('input', { type: 'datetime-local', value: m.end_booking ?? '',
          onChange: (e) => { m.end_booking = e.target.value || null; checkListing(); } }) }),
      el('div', { class: 'field__hint' },
        '預約終止時間留空＝不打算終止。這是絕對外框，區間外就算設了特例日也不會開放'),
      el('div', { class: 'field__hint' },
        '狀態設為「尚未上架」時，一到開放預約時間會自動轉成上架'),
      // ★ 終止時間到了「不會」自動下架，這是刻意的：有的店家不打算把戲收
      //   起來，只是不再接這齣的預約。時間過了就訂不到，但狀態維持上架。
      el('div', { class: 'field__hint' },
        '終止時間到了不會自動下架，只是不能再預約；要下架請自行把狀態改成「下架」'),
      problem,

      el('div', { class: 'section__label', style: 'margin-top:4px' }, '每週開放時段'),
      ...sc.days.map((d, wd) => renderWeekday(d, wd, checkWeek)),
      el('div', { class: 'field__hint' },
        '時段用半形逗號分隔，例如「10:00,14:00,19:00」。'),

      el('div', { class: 'section__label', style: 'margin-top:4px' }, '特定日期'),
      ...sc.exceptions.map((e, i) => renderException(m, e, i)),
      el('button', {
        class: 'btn btn--ghost btn--small',
        style: 'align-self:flex-start',
        onClick: () => {
          sc.exceptions.push({ date: '', is_open: false, text: '' });
          render();
        },
      }, '＋ 新增特定日期'),
      el('div', { class: 'field__hint' },
        '優先序高於每週設定，用來處理臨時公休或臨時加場'),

      closedNotice,
    ]);
  }

  /**
   * 開放與終止時間有什麼不對，沒問題回空字串。有問題時不能儲存。
   *
   * 開放預約時間是必填的。一齣連開賣時間都掛不出來的戲，代表它還沒真的要賣，那它就
   * 不該出現在玩家訂得到的清單裡。
   */
  function listingProblem(m) {
    if (!m.start_booking) return '開放預約時間不能空白';
    return m.end_booking && m.end_booking <= m.start_booking
      ? '預約終止時間必須晚於開放預約時間' : '';
  }

  function renderWeekday(d, wd, onToggle) {
    const errNode = el('div', { class: 'field__error', hidden: true });
    const showError = () => {
      const msg = d.on ? parseTimes(d.text).error : '';
      errNode.textContent = msg;
      errNode.hidden = !msg;
    };
    const input = el('input', {
      type: 'text',
      value: d.text,
      placeholder: '10:00,14:00',
      disabled: !d.on,
      'aria-label': `${WEEKDAY_LABEL[wd]}的開放時段`,
      // 打字不重繪，理由同主持人角色名稱：重繪會把這個輸入框卸下來，
      // 焦點跟注音組字都會消失。錯誤紅字直接改文字節點。
      onInput: (e) => { d.text = e.target.value; showError(); },
    });
    const box = el('input', {
      type: 'checkbox',
      checked: d.on,
      'aria-label': `${WEEKDAY_LABEL[wd]}是否開放`,
      // 直接改這一列的節點，不呼叫 render()——旁邊可能有別的時段輸入框
      // 正在被編輯，整頁重繪會把那一格的焦點也一起弄掉。
      onChange: (e) => {
        d.on = e.target.checked;
        input.disabled = !d.on;
        row.classList.toggle('is-off', !d.on);
        showError();
        onToggle();
      },
    });
    const row = el('div', {
      class: `row${d.on ? '' : ' is-off'}`,
      style: 'align-items:center;gap:10px',
    }, [
      el('label', { style: 'display:flex;align-items:center;gap:6px;min-width:76px' },
        [box, WEEKDAY_LABEL[wd]]),
      input,
    ]);
    // 一開啟就把既有內容驗一次，不要等使用者去動它才發現有問題。
    showError();
    return el('div', {}, [row, errNode]);
  }

  function renderException(m, e, i) {
    const errNode = el('div', { class: 'field__error', hidden: true });
    const showError = () => {
      const msg = e.is_open ? parseTimes(e.text).error : '';
      errNode.textContent = msg;
      errNode.hidden = !msg;
    };
    const input = el('input', {
      type: 'text',
      value: e.text,
      placeholder: '10:00,14:00',
      disabled: !e.is_open,
      'aria-label': '這一天的開放時段',
      onInput: (ev) => { e.text = ev.target.value; showError(); },
    });
    // ★ 兩行，不是一行。四個控制項擠一行時，「開放／不開放」那個下拉會
    //   被壓到只剩一個箭頭——那一格正是這一列在講的事，看不見等於整列
    //   讀不懂。時段字串又可能很長（10:00,14:00,19:00），更擠不下。
    //   特例本來就不會有很多列，多一行換到看得懂，很划算。
    const topRow = el('div', { class: 'row', style: 'align-items:center;gap:8px' }, [
      el('input', {
        type: 'date', value: e.date, 'aria-label': '特定日期',
        onChange: (ev) => { e.date = ev.target.value; },
      }),
      el('div', { class: 'select-wrap exc__mode' }, select({
        options: [{ value: 'closed', label: '不開放' }, { value: 'open', label: '開放' }],
        value: e.is_open ? 'open' : 'closed',
        onChange: (v) => {
          e.is_open = v === 'open';
          input.disabled = !e.is_open;
          // 不開放的那一天沒有時段可言，把整行收起來而不是留一個
          // 停用的輸入框佔位——留著會讓人以為那裡還需要填點什麼。
          timeRow.hidden = !e.is_open;
          showError();
        },
        ariaLabel: '這一天開不開放',
      })),
      el('button', {
        class: 'btn btn--ghost btn--small exc__remove',
        onClick: () => { m._sched.exceptions.splice(i, 1); render(); },
      }, '移除'),
    ]);
    const timeRow = el('div', { class: 'exc__times', hidden: !e.is_open }, input);
    showError();
    return el('div', { class: 'exc' }, [topRow, timeRow, errNode]);
  }

  /** 一個主持人角色：名稱 + 已加入的人（標籤，可移除）+ 新增下拉。 */
  function renderGmSlot(slot) {
    const hint = el('div', { class: 'field__hint' });
    const people = el('div', { class: 'tag-row' });
    const adder = el('div', {});

    // 依附名稱的部分：提示文字、主持人標籤、新增下拉。
    //
    // ★ 打字的當下就更新，而且只重畫這幾塊：
    //   - 不能整張重繪（render）。正在編輯的欄位會被換成新節點，焦點跟著消失，打一個字
    //     就跳走；注音更嚴重，組字中的狀態在元素被銷毀後無法還原，等於打不了中文。
    //   - 不能等離開欄位才更新。填完名稱直接按「儲存」時，離開欄位跟按下按鈕是同一下，
    //     畫面這時候才變的話，按鈕在按下與放開之間被換掉或移位，那一下就沒有作用。
    const draw = () => {
      const hasName = Boolean((slot.name ?? '').trim());
      hint.textContent = hasName ? '' : '留空時不能指派主持人';
      clear(people);
      clear(adder);
      people.hidden = !hasName;
      adder.hidden = !hasName;
      if (!hasName) return;
      for (const uid of slot.user_ids) {
        const person = state.mmg.gmCandidates.find((c) => c.id === uid);
        people.append(el('div', { class: 'tag' }, [
          person ? person.name : `id=${uid}`,
          el('button', {
            class: 'tag__remove',
            'aria-label': '移除',
            onClick: () => { slot.user_ids = slot.user_ids.filter((x) => x !== uid); draw(); },
          }, '×'),
        ]));
      }
      if (!slot.user_ids.length) people.append(el('div', { class: 'field__hint' }, '尚未指派主持人'));
      const candidates = state.mmg.gmCandidates.filter((c) => !slot.user_ids.includes(c.id));
      if (!candidates.length) return;
      adder.append(select({
        options: [{ value: '', label: '新增主持人…' }, ...candidates.map((c) => ({ value: c.id, label: c.name }))],
        value: '',
        onChange: (v) => { if (v) { slot.user_ids.push(Number(v)); draw(); } },
        ariaLabel: `為角色 ${slot.slot} 新增主持人`,
      }));
    };
    draw();

    const name = field({
      label: `角色 ${slot.slot} 名稱`,
      control: el('input', {
        type: 'text',
        value: slot.name ?? '',
        placeholder: '留空＝這齣戲沒有這個角色',
        onInput: (e) => { slot.name = e.target.value; draw(); },
        // 名稱清空時，資料庫的 CHECK 約束要求名單也必須是空的。這裡直接連動清掉，不然
        // 使用者會在儲存時才被擋下，而且不知道為什麼。等離開欄位才清：先刪光再重打一個
        // 名稱的途中，指派好的人不該不見。
        onChange: (e) => { if (!e.target.value.trim()) slot.user_ids = []; },
      }),
    });
    name.append(hint);
    return el('div', { class: 'card card--flat', style: 'display:flex;flex-direction:column;gap:8px' },
      [name, people, adder]);
  }

  // ── 使用者管理 ──────────────────────────────────────────

  function renderUsersList() {
    const s = state.users;
    if (s.loading) return spinner();

    const listNode = el('div', { class: 'list' });
    const fill = (node) => {
      clear(node);
      const term = s.search.trim().toLowerCase();
      // 稱呼或 email 任一命中都算。管理員找人時記得的可能是哪一個都有。
      const hits = term
        ? s.items.filter((u) => `${u.name ?? ''} ${u.email}`.toLowerCase().includes(term))
        : s.items;
      if (!hits.length) {
        node.append(el('div', { class: 'empty' }, s.failed
          ? '讀取失敗，請稍後再試'
          : (term ? '沒有符合的使用者' : '目前沒有使用者')));
        return;
      }
      for (const u of hits) node.append(userRow(u));
    };
    fill(listNode);

    return el('div', {}, [
      addBar('＋ 新增使用者', () => openEditor(s, emptyUser()),
        searchBox(s, '搜尋稱呼或 Email', listNode, fill)),
      el('div', { class: 'section' }, [listNode]),
    ]);
  }

  /**
   * 「停權至 9 月 4 日 20:41」。
   *
   * ★ 不寫「因異常行為」也不加括弧。這段接在名字後面，而旁邊的
   *   「異常停權」晶片已經說了原因——重複一次只是把這一行撐長，
   *   長到日期會被拆成兩行（實際發生過）。這裡只負責回答「到什麼時候」。
   *
   * 只到分，同年不寫年份，理由同上。
   */
  function banNote(u) {
    if (!u.banned_until) return '無解除期限';
    const d = new Date(u.banned_until);
    if (Number.isNaN(d.getTime())) return '無解除期限';
    const pad = (n) => String(n).padStart(2, '0');
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const ymd = sameYear
      ? `${d.getMonth() + 1} 月 ${d.getDate()} 日`
      : `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
    return `停權至 ${ymd} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function userRow(u) {
    const s = state.users;
    return el('div', { class: 'card list-item' }, [
      el('div', { class: 'list-item__main' }, [
        el('div', { class: 'list-item__title' }, [
          u.name || '（未命名）',
          // 系統判定的停權要在名字旁邊講清楚「到什麼時候」——不知道還剩
          // 多久的話，管理員會不必要地去手動解一個五分鐘後自己就過期的停權。
          u.status === 'banned' && el('span', { class: 'ban-note' }, banNote(u)),
        ].filter(Boolean)),
        el('div', { class: 'list-item__meta' }, u.email),
        el('div', { class: 'list-item__meta' },
          [u.role_label, u.line_id && `LINE ${u.line_id}`, u.phone].filter(Boolean).join(' · ')),
      ]),
      el('div', { class: 'list-item__side' }, [
        u.status === 'banned'
          ? el('div', { class: 'status-chip status-chip--warn' }, '異常停權')
          : u.status !== 'active' && el('div', { class: 'status-chip' },
            u.status === 'deleted' ? '已刪除' : '停用'),
        el('button', { class: 'btn btn--ghost btn--small', onClick: () => openEditor(s, deepCopy(u)) }, '編輯'),
      ]),
    ]);
  }

  function renderUserEditor() {
    const s = state.users;
    const u = s.editing;
    const original = s.items.find((x) => x.id === u.id);
    const setField = (k) => (e) => { u[k] = e.target.value; };

    return el('div', { class: 'section' }, [
      el('div', { class: 'section__label' }, u.id ? `編輯使用者 #${u.id}` : '新增使用者'),
      field({
        label: 'Email（Google 登入帳號）',
        // 不重繪：這裡不需要。警語是常駐的，而「email 有沒有被改過」
        // 改成在按下儲存的當下才算（見下方），不必為了更新它而重建畫面。
        control: el('input', { type: 'email', value: u.email ?? '', onInput: setField('email') }),
        // 常駐紅字，不是只有改了才出現——這是不可逆的破壞性操作，
        // 使用者應該在動手之前就看到警告。
        // 只有既有帳號才警告。新增時還沒有人在用這個 email，沒有東西會壞。
        warn: u.id ? '改動後該帳號將無法用原本的 Google 帳號登入，且對方無法自行修復' : null,
      }),
      field({ label: '稱呼', control: el('input', { type: 'text', value: u.name ?? '', onInput: setField('name') }) }),
      el('div', { class: 'row' }, [
        field({
          label: '角色',
          control: select({ options: roleOptions, value: u.role, onChange: (v) => { u.role = Number(v); }, ariaLabel: '角色' }),
        }),
        field({
          label: '狀態',
          control: select({ options: statusOptionsFor(original?.status ?? u.status), value: u.status, onChange: (v) => { u.status = v; }, ariaLabel: '狀態' }),
          // 已經被停權的人，管理員在這裡要看到兩件事才做得了決定：還剩多久
          // （不然會去手動解一個五分鐘後自己就會過期的停權），以及改回啟用
          // 會連異常點數一起歸零（那是刻意的，但不說沒人知道）。
          hint: original?.status === 'banned'
            ? `${banNote(original)}　改回「啟用」會解除停權並把異常點數歸零`
            : undefined,
        }),
      ]),
      el('div', { class: 'row' }, [
        field({ label: 'LINE ID', control: el('input', { type: 'text', value: u.line_id ?? '', onInput: setField('line_id') }) }),
        field({ label: '電話', control: el('input', { type: 'text', value: u.phone ?? '', onInput: setField('phone') }) }),
      ]),
      u.id ? el('button', {
        class: 'btn btn--danger btn--small', type: 'button',
        onClick: () => cancelPlayerBookings(u.id, original?.name || original?.email),
      }, '取消他預訂的所有場次') : null,
      el('div', { class: 'row', style: 'margin-top:8px' }, [
        el('button', { class: 'btn btn--ghost btn--small',
          onClick: async () => { if (await leaveEditors()) render(); } }, '取消'),
        el('button', {
          class: 'btn btn--primary btn--small',
          onClick: async () => {
            // 改 email 要二次確認：常駐警語容易被略過，而這個操作
            // 改錯了對方就登不進來、自己也救不了。
            //
            // 在這裡才比對，不在 render 時算：算在 render 就得靠每次
            // 輸入都重繪才會更新，而那正是會把使用者踢出輸入框的原因。
            const emailChanged = Boolean(original) && u.email !== original.email;
            if (emailChanged) {
              const ok = await confirmDialog({
                title: '確認變更登入 Email',
                body: `將 ${original.email}\n改為 ${u.email}\n\n這個帳號之後必須用新的 Google 帳號登入，舊帳號將無法進入系統。`,
                confirmText: '確認變更',
              });
              if (!ok) return;
            }
            // 從啟用改成停用／停權之前，把這個人未來的場次列出來。
            // original.status 是當下生效的狀態（後端已換算過停權到期）。
            if (original && original.status === 'active'
                && (u.status === 'deactive' || u.status === 'banned')) {
              if (!await confirmUserBlock(u.id, original.name || original.email, u.status)) return;
            }
            save(
              u.id ? `/api/admin/users/${u.id}` : '/api/admin/users', u,
              (saved) => { upsert(s.items, saved); closeEditor(s); render(); },
              { create: !u.id },
            );
          },
        }, u.id ? '儲存' : '新增'),
      ]),
    ]);
  }

  // ── 場次管理 ────────────────────────────────────────────

  /**
   * 場次管理的子頁籤（五個狀態）。
   *
   * ★ 編輯單筆時也要畫出來。它原本住在清單裡面，所以一進編輯畫面整排就
   *   不見了——使用者只剩「取消」一條路回得去，而點頁籤是更直覺的做法。
   *   （主頁籤在更外層，本來就一直看得到。）
   */
  function renderBookingTabs() {
    const b = state.bookings;
    if (!b.tabOrder.length) return null;
    return el('div', { class: 'tabs' }, b.tabOrder.map((key) =>
      el('button', {
        class: `tab${key === b.tab ? ' tab--active' : ''}`,
        onClick: async () => {
          // 點子頁籤同樣算「離開編輯畫面」，有沒存的修改會先問一次。
          if (!await leaveEditors()) return;
          b.tab = key;
          setRouteSub('admin', subRoute.toSlug(key), instance);
          // 篩選面板的工作副本要換成**新**頁籤的條件。原本這裡複製的是
          // 切換前那個頁籤的（closure 裡的 t），所以面板上會出現上一個
          // 頁籤的篩選字串——跟 mybookings.js 的 switchTab 不一致。
          b.draft = { ...b.data[key].filters };
          render();
        },
      }, b.tabs[key]),
    ));
  }

  function renderBookingsList() {
    const b = state.bookings;
    if (b.failed) return el('div', { class: 'empty' }, '讀取失敗，請稍後再試');
    // ★ 用「資料在不在」判斷，不要用「b.tab 有沒有值」。
    //
    //   b.tab 可能是網址帶進來的（?sub=），那時候 b.data 還是空的——而
    //   createAdminView() 一開始就會呼叫 loadMmg()，它會立刻 render() 一次。
    //   那一次 render 就落在這個空窗裡：b.tab 有值、b.data[b.tab] 是
    //   undefined，讀 t.loading 直接 TypeError。
    //
    //   而且它**不只在載入失敗時發生**，正常載入也會炸一次，只是後面那次
    //   render 把畫面蓋回正確的樣子，所以看起來沒事。實測抓到的。
    const t = b.data[b.tab];
    if (!t) return spinner();

    const nodes = [
      renderBookingTabs(),
      el('div', { class: 'section toolbar' }, [
        el('button', {
          class: 'btn btn--ghost btn--small',
          // 收起 = 不篩了。★ 這一段是正本，其他畫面指過來。
          //
          // 「收起篩選器」在使用者眼中就是「不篩了」。原本只是把面板藏
          // 起來、條件照舊，而清除按鈕在面板裡——藏起來之後就沒有任何路
          // 可以回到完整清單，只能重新整理。那是死路，不是設計。
          //
          // 沒有生效中的條件就只是單純收合，不必為此打一支 API。
          onClick: () => {
            const closing = b.filterOpen;
            b.filterOpen = !b.filterOpen;
            const active = Object.values(t.filters).some((v) => v !== '');
            if (closing && active) {
              b.draft = { ...EMPTY_BOOKING_FILTERS };
              t.filters = { ...EMPTY_BOOKING_FILTERS };
              t.start = 1;
              reloadBookingTab(b.tab);
              return;
            }
            render();
          },
        }, b.filterOpen ? '收起篩選器' : '篩選器'),
        el('button', {
          class: 'btn btn--ghost btn--small',
          // 新增場次要選預訂者，而使用者清單是切到「使用者管理」才載的。
          // 這裡順手載一次，不然那個下拉會是空的。
          onClick: () => {
            openEditor(b, emptyBooking());
            // 新增場次要選預訂者，而使用者清單是切到「使用者管理」才載的。
            if (!state.users.items.length) loadUsers();
          },
        }, '＋ 新增場次'),
      ]),
    ];

    if (b.gap) nodes.push(slugGapNode(b.gap));

    if (b.filterOpen) {
      const set = (k) => (e) => { b.draft[k] = e.target.value; };
      nodes.push(el('div', { class: 'section' }, el('div', { class: 'list' }, [
        field({ label: '劇本名稱', control: el('input', { type: 'text', value: b.draft.mmg_name, onInput: set('mmg_name') }) }),
        field({ label: '預訂者名稱', control: el('input', { type: 'text', value: b.draft.player_name, onInput: set('player_name') }) }),
        el('div', { class: 'row' }, [
          field({ label: '日期', control: el('input', { type: 'date', value: b.draft.session_date, onChange: set('session_date') }) }),
          field({ label: '時間', control: el('input', { type: 'time', step: '1800', value: b.draft.session_time, onChange: set('session_time') }) }),
        ]),
        el('div', { class: 'row' }, [
          el('button', {
            class: 'btn btn--ghost btn--small',
            onClick: () => { b.draft = { ...EMPTY_BOOKING_FILTERS }; t.filters = { ...EMPTY_BOOKING_FILTERS }; t.start = 1; reloadBookingTab(b.tab); },
          }, '清除'),
          el('button', {
            class: 'btn btn--primary btn--small',
            onClick: () => { t.filters = { ...b.draft }; t.start = 1; reloadBookingTab(b.tab); },
          }, '篩選'),
        ]),
      ])));
    }

    if (t.loading) { nodes.push(spinner()); return el('div', {}, nodes); }
    if (!t.items.length) {
      nodes.push(el('div', { class: 'empty' },
        t.failed ? '讀取失敗，請稍後再試' : '這個狀態目前沒有場次'));
      return el('div', {}, nodes);
    }

    nodes.push(el('div', { class: 'section' }, el('div', { class: 'list' }, t.items.map((item) =>
      storeCard(item, { onEdit: () => openEditor(b, deepCopy(item)) }),
    ))));

    if (t.start > 1 || t.has_more) {
      nodes.push(el('div', { class: 'section' }, el('div', { class: 'pager' }, [
        el('button', { class: 'btn btn--ghost btn--small', disabled: t.start <= 1, onClick: () => { t.start = Math.max(1, t.start - 50); reloadBookingTab(b.tab); } }, '← 上一頁'),
        el('div', { class: 'pager__label' }, `${t.start} – ${t.start + t.items.length - 1}`),
        el('button', { class: 'btn btn--ghost btn--small', disabled: !t.has_more, onClick: () => { t.start += 50; reloadBookingTab(b.tab); } }, '下一頁 →'),
      ])));
    }
    return el('div', {}, nodes);
  }

  function renderBookingEditor() {
    const b = state.bookings;
    return bookingEditorNode({
      b,
      scripts: state.mmg.items,
      gmCandidates: state.mmg.gmCandidates,
      users: state.users.items,
      rerender: render,
      onCancel: async () => { if (await leaveEditors()) render(); },
      onSaved: ({ created, item }) => {
        if (!created) { closeEditor(b); loadBookings(); return; }
        // 只重載這筆會落在的那個子頁籤，不要整包重抓。
        // loadBookings() 打的 /api/admin/bookings 在後端會跑五次
        // list_tab（五個頁籤各一頁），而新增只可能影響其中一個。
        //
        // 順便切過去：剛建好的東西應該看得到，留在原本的頁籤上
        // 會像是什麼都沒發生。回第一頁同理。
        const landed = item.status ?? 'gm_confirm';
        closeEditor(b);
        // ★ 那個子頁籤不一定在畫面上：頁籤只列這家店「到得了」的狀態（見後端
        //   reachable_tabs）。落點不在清單裡時整包重抓——重抓之後，真的有那個
        //   狀態的列時頁籤就會出現。原本這裡直接寫 b.data[landed].start，
        //   對不上就是 TypeError：場次已經建好了，表單卻卡在畫面上、沒有任何
        //   訊息（2026-09-18 在 eli 的組態下實測抓到）。
        if (!b.data[landed]) { loadBookings(); return; }
        b.tab = landed;
        b.data[landed].start = 1;
        b.draft = { ...b.data[landed].filters };
        reloadBookingTab(landed);
      },
    });
  }

  // ── 主渲染 ──────────────────────────────────────────────

  // ── 異常紀錄 ────────────────────────────────────────────
  //
  // 這一頁是給人讀的線索，不是稽核軌跡：可以整批刪，也可以只刪一個人的。
  // 處理完一次誤判之後，留著只會讓下次查詢多一堆雜訊。

  async function clearAbuse(userId, who) {
    const ok = await confirmDialog({
      title: '清除異常紀錄',
      body: userId
        ? `確定要清除「${who}」的所有異常紀錄嗎？清除後就查不回來了。`
        : '確定要清除全部使用者的異常紀錄嗎？清除後就查不回來了。',
      confirmText: '清除',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api.del('/api/admin/abuse', { user_id: userId });
      toast(`已清除 ${r.removed} 筆`);
      state.abuse.start = 1;
      loadAbuse();
    } catch (err) {
      await alertDialog({ title: '清除失敗', body: err.message });
    }
  }

  function renderAbuseList() {
    const s = state.abuse;
    if (s.loading) return spinner();

    const header = el('div', { class: 'section toolbar' }, [
      el('button', {
        class: 'btn btn--ghost btn--small',
        disabled: !s.items.length,
        onClick: () => clearAbuse(null),
      }, '清除全部紀錄'),
      // 把目前的模式寫在畫面上。去翻程式碼才知道現在是哪一種，等於這一頁
      // 看到的數字沒辦法解讀。
      //
      // ★ 載入失敗時**不要畫這一行**。s.meta 是空的，它會退成
      //   「每分鐘上限 — 次；目前只記錄，不會自動停權」——一句用肯定語氣
      //   講出來的假話（實際上限 240，而且真的會自動停權）。這正是先前
      //   /api/admin/abuse 壞掉時螢幕上顯示的東西，也是它為什麼看起來
      //   很正常。沒有資料就什麼都不要說。
      s.failed ? null : el('div', { class: 'field__hint' },
        `每分鐘上限 ${s.meta.limit ?? '—'} 次${s.meta.auto ? '；超標會自動停權' : '；目前只記錄，不會自動停權'}`),
    ].filter(Boolean));

    if (s.failed) {
      return el('div', {}, [header,
        el('div', { class: 'empty' }, '讀取失敗，請稍後再試')]);
    }
    if (!s.items.length) {
      return el('div', {}, [header, el('div', { class: 'empty' }, '目前沒有異常紀錄')]);
    }

    return el('div', {}, [
      header,
      el('div', { class: 'section' },
        el('div', { class: 'list' }, s.items.map(abuseRow))),
      renderAbusePager(),
    ].filter(Boolean));
  }

  function abuseRow(a) {
    const who = a.name || a.email;
    return el('div', { class: 'card list-item' }, [
      el('div', { class: 'list-item__main' }, [
        el('div', { class: 'list-item__title' },
          `${who}／${ABUSE_KIND_LABEL[a.kind] ?? a.kind}`),
        el('div', { class: 'list-item__meta' }, a.email),
        el('div', { class: 'list-item__meta' }, `${a.path ?? '—'}　${a.detail ?? ''}`),
        // 起訖都給：只看最後一次，分不出「五分鐘內連打 200 次」跟
        // 「一整天零星錯 200 次」——前者是攻擊，後者比較像前端有 bug。
        el('div', { class: 'list-item__meta' },
          `${fmtTime(a.first_at)} → ${fmtTime(a.last_at)}`),
      ]),
      el('div', { class: 'list-item__side' }, [
        el('div', { class: 'status-chip' }, `${a.hits} 次`),
        el('button', {
          class: 'btn btn--ghost btn--small',
          onClick: () => clearAbuse(a.user_id, who),
        }, '清除此人'),
      ]),
    ]);
  }

  function renderAbusePager() {
    const s = state.abuse;
    const atFirst = s.start <= 1;
    if (atFirst && !s.has_more) return null;
    return el('div', { class: 'section' }, el('div', { class: 'pager' }, [
      el('button', {
        class: 'btn btn--ghost btn--small',
        disabled: atFirst,
        onClick: () => { s.start = Math.max(1, s.start - 50); loadAbuse(); },
      }, '← 上一頁'),
      el('div', { class: 'pager__label' }, `${s.start} – ${s.start + s.items.length - 1}`),
      el('button', {
        class: 'btn btn--ghost btn--small',
        disabled: !s.has_more,
        onClick: () => { s.start += 50; loadAbuse(); },
      }, '下一頁 →'),
    ]));
  }

  // ── 操作紀錄 ────────────────────────────────────────────
  //
  // 店家人員做過的管理操作，以及沒有權限卻嘗試的。跟異常紀錄不同，這一頁
  // **只能看**：沒有清除鈕，後端也沒有刪改的路（理由見後端
  // admin_utils/audit.py）。動作與對象的中文由後端跟著每一列一起給。

  function renderAuditList() {
    const s = state.audit;
    if (s.loading) return spinner();
    // 載入失敗時連說明都不畫：保留天數是後端給的，沒拿到就不要用肯定語氣講
    // 一個數字（同異常紀錄那一行的理由）。
    if (s.failed) return el('div', { class: 'empty' }, '讀取失敗，請稍後再試');

    const hint = el('div', { class: 'section' }, el('div', { class: 'field__hint' },
      `店家人員做過的管理操作，以及沒有權限卻嘗試的（標「被拒」）。`
      + `紀錄保留 ${s.retention} 天後自動刪除；這一頁只能看，不能刪改。`));
    if (!s.items.length) {
      return el('div', {}, [hint, el('div', { class: 'empty' }, '目前沒有操作紀錄')]);
    }
    return el('div', {}, [
      hint,
      el('div', { class: 'section' }, el('div', { class: 'list' }, s.items.map(auditRow))),
      renderAuditPager(),
    ].filter(Boolean));
  }

  function auditRow(a) {
    const denied = a.result === 'denied';
    return el('div', { class: 'card list-item' }, [
      el('div', { class: 'list-item__main' }, [
        el('div', { class: 'list-item__title' }, `${a.actor_name || a.actor_email}／${a.action_label}`),
        el('div', { class: 'list-item__meta' }, a.actor_email),
        el('div', { class: 'list-item__meta' }, `對象：${a.target_label ?? '—'}`),
        // 被拒的嘗試在後端會併成一列（同一個人、同一個動作，5 分鐘內），
        // 這時起訖都給，理由同異常紀錄那一行。
        el('div', { class: 'list-item__meta' },
          a.hits > 1 ? `${fmtStamp(a.first_at)} → ${fmtStamp(a.last_at)}` : fmtStamp(a.last_at)),
      ]),
      el('div', { class: 'list-item__side' }, [
        el('div', { class: `status-chip${denied ? ' status-chip--warn' : ''}` },
          denied ? (a.hits > 1 ? `被拒 ${a.hits} 次` : '被拒') : '成功'),
      ]),
    ]);
  }

  function renderAuditPager() {
    const s = state.audit;
    const atFirst = s.start <= 1;
    if (atFirst && !s.has_more) return null;
    return el('div', { class: 'section' }, el('div', { class: 'pager' }, [
      el('button', {
        class: 'btn btn--ghost btn--small',
        disabled: atFirst,
        onClick: () => { s.start = Math.max(1, s.start - 50); loadAudit(); },
      }, '← 上一頁'),
      el('div', { class: 'pager__label' }, `${s.start} – ${s.start + s.items.length - 1}`),
      el('button', {
        class: 'btn btn--ghost btn--small',
        disabled: !s.has_more,
        onClick: () => { s.start += 50; loadAudit(); },
      }, '下一頁 →'),
    ]));
  }

  /**
   * 手動跑一次場次整理。
   *
   * 每日排程只往回看兩天，漏跑幾天就會有場次卡在 booked 再也不會被處理。
   * 與其疊一層自動補償（那要記「上次跑到哪」，又是一組要維護的狀態），
   * 不如給人一個按鈕。
   *
   * 按鈕在整理期間停用：這支會改一批資料，按兩次不會出錯（重跑是安全
   * 的），但會讓人以為第一次沒生效。
   */
  async function tidyBookings(btn) {
    btn.disabled = true;
    btn.textContent = '整理中…';
    try {
      const r = await api.post('/api/admin/bookings/tidy', {});
      // 先把按鈕復原再開對話框：alertDialog 會等使用者關掉才往下走，
      // 不先復原的話，他讀結果的整段時間按鈕都還停在「整理中…」。
      btn.disabled = false;
      btn.textContent = '場次整理';
      await alertDialog({
        title: '場次整理完成',
        body: [
          `已結束：${r.ended ?? '—'} 筆`,
          `逾期未成立而取消：${r.cancelled ?? '—'} 筆`,
          `候補逾期失效：${r.waitlist_expired ?? '—'} 筆`,
          r.errors?.length ? `\n有錯誤：\n${r.errors.join('\n')}` : '',
        ].filter(Boolean).join('\n'),
      });
      // 整理會改狀態，場次那幾包一定變了，重抓。
      if (state.section === 'bookings') loadBookings(); else render();
    } catch (err) {
      await alertDialog({ title: '場次整理失敗', body: err.message });
      render();
    }
  }

  function render() {
    clear(root);
    const tidyBtn = el('button', { class: 'btn btn--ghost btn--small' }, '場次整理');
    tidyBtn.addEventListener('click', () => tidyBookings(tidyBtn));

    // 頁籤自己一層捲動，按鈕在外面不跟著捲（見 style.css 的 .tabs__scroll）。
    const strip = el('div', { class: 'tabs__scroll' }, SECTIONS.map((s) =>
      el('button', {
        class: `tab${s.key === state.section ? ' tab--active' : ''}`,
        // 點頁籤＝離開編輯畫面。點的是**目前這一個**頁籤時只關掉編輯
        // 畫面、不重抓清單——那是「我要回到列表」的意思，不是「重載」。
        onClick: async () => {
          if (!await leaveEditors()) return;
          if (s.key === state.section) render(); else loadSection(s.key);
        },
      }, s.label),
    ));
    root.append(
      el('div', { class: 'tabs tabs--with-action' }, [
        strip,
        el('div', { class: 'tabs__action' }, tidyBtn),
      ]),
    );
    showActiveTab(strip);

    if (state.section === 'mmg') {
      root.append(state.mmg.editing ? renderMmgEditor() : renderMmgList());
    } else if (state.section === 'users') {
      root.append(state.users.editing ? renderUserEditor() : renderUsersList());
    } else if (state.section === 'abuse') {
      root.append(renderAbuseList());
    } else if (state.section === 'audit') {
      root.append(renderAuditList());
    } else {
      root.append(...(state.bookings.editing
        ? [renderBookingTabs(), renderBookingEditor()].filter(Boolean)
        : [renderBookingsList()]));
    }
  }

  // 場次編輯要用到劇本的角色定義，所以一開始就把劇本也載進來。
  //
  // ★ 這一行跟「初始停在哪一節」無關，**兩種情況都要跑**。從網址直接進
  //   場次管理時它一樣是必要的：renderBookingEditor() 讀 state.mmg.items
  //   與 gmCandidates，沒載的話那些下拉會是空的、主持人欄位會整排消失，
  //   而且不會有任何錯誤——只是「編輯畫面少了一半」，沒有人會發現。
  loadMmg();
  // loadSection('mmg') 會再打一次 loadMmg()，所以預設那一節只寫網址、
  // 不重複呼叫。
  if (state.section === 'mmg') setRouteTab('admin', sectionRoute.toSlug('mmg'), instance);
  else loadSection(state.section);
  return root;
}

/**
 * 頁籤放不下時（手機寬度、或頁籤變多），把目前這一節捲到看得到的地方。
 *
 * ★ 每次重畫都要做：render() 會把整排頁籤重建，捲動位置回到最左邊——點了
 *   右邊那個被捲出去的頁籤之後，它馬上又被捲回看不到的地方。
 * ★ 只動這一排的水平捲動，不用 scrollIntoView：那個在使用者往下捲清單時
 *   也會把整頁拉回頁籤列。
 * ★ 第一次畫的時候 root 還沒放進頁面，量到的都是 0，什麼都不做；等資料
 *   回來重畫時才會真的調整。
 */
function showActiveTab(strip) {
  const active = strip.querySelector('.tab--active');
  if (!active) return;
  const a = active.getBoundingClientRect();
  const s = strip.getBoundingClientRect();
  if (a.right > s.right) strip.scrollLeft += a.right - s.right;
  else if (a.left < s.left) strip.scrollLeft -= s.left - a.left;
}

/** ISO 時間 → 本地的「月/日 時:分」。年份省掉，這一頁看的都是近期的事。 */
function fmtTime(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 同 fmtTime，但不是今年的就把年份補上。操作紀錄留半年，會跨年——
 * 只寫「12/30」的話，分不出是去年底還是今年底。
 */
function fmtStamp(iso) {
  const year = new Date(iso).getFullYear();
  return year === new Date().getFullYear() ? fmtTime(iso) : `${year}/${fmtTime(iso)}`;
}

/**
 * 全站視角的一張場次卡片。**場次管理的清單與場次行事曆共用這一張。**
 *
 * 各畫一份的話，只要有人改了其中一邊，同一場戲在兩個畫面上就會長得不一樣，
 * 而那種不一致不會有任何錯誤訊息。
 *
 * showStatus：行事曆的某一天混著各種狀態，所以每一項最下面補一行狀態；
 * 場次管理那邊狀態就是子頁籤本身，再寫一次是多的。
 *
 * onEdit 沒給就不出現編輯鈕——唯讀的地方用得上。
 */
export function storeCard(item, { onEdit, showStatus = false } = {}) {
  return el('div', { class: 'card list-item' }, [
    el('div', { class: 'list-item__main' }, [
      el('div', { class: 'list-item__title' }, scriptName(item.mmg_name, item.mmg_url)),
      el('div', { class: 'list-item__meta' }, [
        `${item.session_date} ${item.session_time} · ${item.player_name} · `,
        // 只寫「主持」而不列人名：一場最多四個角色，列出來會把這一行
        // 撐爆，而且真正要看的是「確認了沒」，那在對話框裡。
        asyncLink('主持', () => showGms(item.id)),
      ]),
      el('div', { class: 'list-item__meta' }, depositLine(item)),
      noteLine(item.note),
      showStatus && el('div', { class: 'list-item__meta list-item__status' },
        item.status_label ?? item.status),
    ]),
    el('div', { class: 'list-item__side' },
      onEdit ? el('button', { class: 'btn btn--ghost btn--small', onClick: onEdit }, '編輯') : null),
  ]);
}


// ── 忙碌日（場次管理的編輯畫面用）─────────────────────────────
//
// 兩種忙碌日的處置不同（見後端 db/busy.py）：
//   店家忙碌日   可以放行——管理員這條路本來就不問排期——但要先過一個對話框
//   主持人忙碌日 硬擋，管理員也不能放行
//
// 這兩句話是店家指定的文字，改字前先跟店家確認。

const BUSY_STORE_MSG = '當天已經被標記為店家忙碌日，請確定當天店家有開放服務再下定。';
const BUSY_GM_MSG = '主持人將當天設定為忙碌日，管理員不能在當日為其指派場次，'
  + '請與主持人確認後，主持人解除忙碌日再指派。';

/**
 * 某一天的忙碌狀況。**這是提醒不是把關**——後端存檔時會再擋一次，所以查不到
 * 就當作不忙，不要讓一次查詢失敗卡住整個編輯畫面。
 */
async function fetchBusy(date, gmIds) {
  if (!date) return { store_busy: false, busy_gms: [] };
  try {
    return await api.get('/api/admin/busy/check', {
      date, gm: (gmIds || []).filter(Boolean).join(','),
    });
  } catch (err) {
    toast(`忙碌日檢查失敗：${err.message}`, { error: true });
    return { store_busy: false, busy_gms: [] };
  }
}

/**
 * 這次存檔「動到指定」的主持人：新指定的，或整筆被搬到另一天時掛著的全部。
 *
 * ★ 主持人忙碌日只擋這些，跟後端 bookings_admin.update 同一條規則：一位主持人
 *   事後才把某天標成忙碌，不該讓管理員連那一場的備註都改不了——善後正是他
 *   這時候要做的事。
 */
function assignedThisTime(item, original) {
  const moved = !original || item.session_date !== original.session_date;
  const before = new Set((original?.gm_user_ids ?? []).filter(Boolean));
  return item.gm_user_ids.filter((u) => u && (moved || !before.has(u)));
}

/**
 * 送出一筆場次（新增走 POST、編輯走 PUT）。成功回 true。
 *
 * 跟管理員介面裡那支 save() 同一套說法（已新增／已儲存／無任何修改、失敗跳
 * 對話框），搬到模組層是因為編輯器現在不只住在管理員介面裡。
 */
async function submitBooking(path, body, { create = false } = {}) {
  try {
    const r = create ? await api.post(path, body) : await api.put(path, body);
    toast(create ? '已新增' : (r.changed ? '已儲存' : '無任何修改'));
    // 存好了，但有一件事要讓管理員知道（例如訂金收足了，卻因為撞期沒有自動成立）。
    if (r.notices?.length) await alertDialog({ title: '已經存好了，請留意', body: r.notices.join('\n\n') });
    return true;
  } catch (err) {
    await alertDialog({ title: create ? '新增失敗' : '儲存失敗', body: err.message });
    return false;
  }
}

/**
 * 場次的編輯畫面。**場次管理與場次行事曆共用這一張。**
 *
 * 原本是管理員介面裡的一段閉包，直接讀 state、呼叫 render()；抽出來之後，
 * 它需要的東西一律由呼叫端給（ctx）：
 *
 *   b             這張表單自己的狀態：editing（正在改的那一筆）、snapshot
 *                 （打開時的樣子，JSON 字串）、busyInfo（忙碌日查詢的結果）、
 *                 tab（沒有狀態時的預設值）
 *   scripts       劇本清單（含每個角色可選的主持人）
 *   gmCandidates  主持人名單
 *   users         新增時選預訂者用；只做編輯的地方給空陣列即可
 *   rerender()    重畫這張表單
 *   onCancel()    按了取消
 *   onSaved({created, item})  存成功之後。場次管理切到那個子頁籤重載，
 *                 行事曆重抓那一天——各自的事，所以交給呼叫端
 *
 * ★ 各寫一份的話，忙碌日、撞期、訂金那幾道檢查就會一邊有一邊沒有：同一個
 *   動作兩扇門、其中一扇守衛比較少，遲早有人走那一扇。
 */
/**
 * 這場還沒「有人確認」的角色，回傳可以直接顯示的說明字串。
 *
 * 沒指派到人也算數：一個角色掛著空位，跟掛著一個還沒點頭的人，對
 * 「這場到底成不成立」來說是同一件事——都還沒有人答應要帶。
 *
 * 讀的是畫面上當下的值（item.gm_user_ids / item.gm_confirmed），不是
 * 資料庫載入時的值。管理員可能在同一個表單裡先勾了確認再改狀態，
 * 那就該以他眼前看到的為準。
 */
function unconfirmedRoles(item, mmg) {
  const out = [];
  for (const [i, slot] of (mmg?.gm_slots ?? []).entries()) {
    if (!slot.name) continue;                       // 這齣戲沒有這個角色
    if (!item.gm_user_ids[i]) out.push(`${slot.name}：未指定主持人`);
    else if (!item.gm_confirmed[i]) out.push(`${slot.name}：尚未確認`);
  }
  return out;
}

export function bookingEditorNode(ctx) {
  const { b, scripts, gmCandidates, users } = ctx;
  const render = ctx.rerender;
  const item = b.editing;
  const mmg = scripts.find((m) => m.id === item.mmg_id);

  const isNew = !item.id;
  // 這一筆打開時的樣子。「狀態有沒有被改」「這次新指定了誰」「有沒有改期」
  // 都跟它比——見存檔那一段的說明。
  const original = isNew || !b.snapshot ? null : JSON.parse(b.snapshot);

  // 忙碌日的提醒。節點在這一次重畫裡建立，查詢結果回來時直接改它們的字，
  // **不重畫整張表單**：改日期的當下管理員可能還在打字（理由見下面日期那格）。
  const storeBusyNode = el('div', { class: 'field__warn' });
  const gmBusyNodes = [];
  const busyKey = () => `${item.session_date}|${item.gm_user_ids.join(',')}`;

  function paintBusy() {
    const info = b.busyInfo && b.busyInfo.key === busyKey() ? b.busyInfo : null;
    const moved = !original || item.session_date !== original.session_date;
    storeBusyNode.textContent = info?.store_busy && moved
      ? '這天是店家忙碌日，儲存前會再請你確認一次' : '';
    const blocked = new Set(assignedThisTime(item, original));
    gmBusyNodes.forEach((node, i) => {
      if (!node) return;
      const uid = item.gm_user_ids[i];
      const hit = info?.busy_gms.find((g) => g.id === uid);
      node.textContent = hit && blocked.has(uid)
        ? `${hit.name}這天是忙碌日，不能指派` : '';
    });
  }

  async function refreshBusy() {
    const key = busyKey();
    const got = await fetchBusy(item.session_date, item.gm_user_ids);
    // 期間又改了日期或主持人的話，這一份已經過期，不要蓋上去。
    if (key !== busyKey()) return;
    b.busyInfo = { ...got, key };
    paintBusy();
  }

  // ── 場次類型與訂金 ──
  //
  // 應收訂金看「劇本 × 場次類型」，所以訂金那一格的提示要跟著日期、類型
  // 一起變。
  //
  // ★ 換日期時只換掉這兩格，不重繪整張表單：管理員可能正在用鍵盤打日期，
  //   而 Chrome 在打年份的途中就會一直觸發 change（0002、0020、0202、2026
  //   每一個都是合法日期）。整張重繪會把他正在打的那個輸入框換掉。
  //
  // 劇本清單沒載到的時候（undefined）就不講應收、也不比對：清單上那一筆
  // 自己帶的應收是「改類型之前」那一種的金額，配上新的類型標籤會是一句
  // 錯話。不說比說錯好——清單那一行仍然有後端算好的數字。
  const due = () => (mmg ? depositDue(mmg, item.day_type) : undefined);
  // 應收與提醒（訂金不足額、超收訂金）跟著打的字更新，只換文字、不換輸入框。
  //
  // ★ 不能等離開欄位才更新：打完金額直接按「儲存」時，離開欄位跟按下按鈕是同一下，
  //   這時候才多出一行提醒的話，按鈕會在按下與放開之間往下移，那一下就沒有作用。
  const depositWarn = el('div', { class: 'field__warn' });
  const depositHint = el('div', { class: 'field__hint' });
  const refreshDeposit = () => {
    depositWarn.textContent = depositWarning(item.deposit, due());
    depositWarn.hidden = !depositWarn.textContent;
    depositHint.textContent = dueHint(item.day_type, due());
  };
  const depositBox = field({
    label: '訂金',
    control: el('input', {
      type: 'number', value: item.deposit ?? 0,
      onInput: (e) => { item.deposit = Number(e.target.value || 0); refreshDeposit(); },
    }),
  });
  depositBox.append(depositWarn, depositHint);
  refreshDeposit();
  const dayTypeControl = select({
    options: [
      // 新增場次、還沒選日期時沒有類型可言；選了日期就會自動帶上。
      ...(item.day_type ? [] : [{ value: '', label: '依日期自動判斷' }]),
      { value: 'weekday', label: DAY_TYPE_LABEL.weekday },
      { value: 'holiday', label: DAY_TYPE_LABEL.holiday },
    ],
    value: item.day_type ?? '',
    onChange: (v) => { item.day_type = v || null; refreshDeposit(); },
    ariaLabel: '場次類型',
  });

  const editorNode = el('div', { class: 'section' }, [
    el('div', { class: 'section__label' }, isNew ? '新增場次' : `編輯場次 #${item.id}`),
    // 既有場次的劇本與預訂者只顯示不編輯（改這兩者等於變成另一筆預約）；
    // 新增時當然要選。
    isNew
      ? el('div', { class: 'row' }, [
          field({
            label: '劇本',
            control: select({
              options: [{ value: '', label: '請選擇' },
                ...scripts.map((m) => ({ value: m.id, label: m.name }))],
              value: item.mmg_id ?? '',
              onChange: (v) => {
                item.mmg_id = v ? Number(v) : null;
                // 換劇本等於換一組角色，先前選的主持人不再適用
                item.gm_user_ids = [null, null, null, null];
                item.gm_confirmed = [false, false, false, false];
                render();
              },
              ariaLabel: '劇本',
            }),
          }),
          field({
            label: '預訂者',
            control: select({
              options: [{ value: '', label: '請選擇' },
                ...users.map((u) => ({ value: u.id, label: u.name || u.email }))],
              value: item.player_id ?? '',
              onChange: (v) => { item.player_id = v ? Number(v) : null; },
              ariaLabel: '預訂者',
            }),
          }),
        ])
      : el('div', { class: 'card card--flat' }, `${item.mmg_name} · ${item.player_name}`),
    el('div', { class: 'row' }, [
      field({
        label: '日期',
        control: el('input', {
          type: 'date', value: item.session_date,
          onChange: (e) => {
            item.session_date = e.target.value;
            // 換了日期，忙碌日的提醒要跟著重算（只改那幾行字，不重畫）。
            refreshBusy();
            // 換了日期就依新日期重推場次類型（週六日＝假日場）。手動改過的
            // 類型是針對原本那一天的，換一天就不再成立。
            const t = dayTypeOf(item.session_date);
            if (t && t !== item.day_type) {
              item.day_type = t;
              dayTypeControl.querySelector('select').value = t;
              refreshDeposit();
            }
          },
        }),
      }),
      field({ label: '時間', control: el('input', { type: 'time', step: '1800', value: item.session_time, onChange: (e) => { item.session_time = e.target.value; } }) }),
    ]),
    storeBusyNode,
    el('div', { class: 'row' }, [
      // 國定假日、補班日系統不知道，要在這裡手動改。已成立的場次改了類型
      // 不會退回待收訂金（後端也不會），差額看下面訂金那一格的提示。
      field({ label: '場次類型', control: dayTypeControl }),
      field({
        label: '狀態',
        // 這裡只記下選擇，所有檢查都留到按儲存時一起做（見下方）。
        control: select({
          options: BOOKING_STATUS_OPTIONS,
          value: item.status ?? b.tab,
          onChange: (v) => { item.status = v; },
          ariaLabel: '場次狀態',
        }),
      }),
    ]),
    depositBox,
    field({ label: '備註', control: el('textarea', { rows: '3', value: item.note ?? '', onInput: (e) => { item.note = e.target.value; } }) }),

    el('div', { class: 'section__label', style: 'margin-top:8px' }, '主持人'),
    ...(mmg?.gm_slots ?? []).map((slot, i) => {
      if (!slot.name) return null;
      const candidates = gmCandidates.filter((c) => slot.user_ids.includes(c.id));
      return el('div', { class: 'card card--flat', style: 'display:flex;flex-direction:column;gap:8px' }, [
        field({
          label: slot.name,
          control: select({
            options: [{ value: '', label: '未指定' }, ...candidates.map((c) => ({ value: c.id, label: c.name }))],
            value: item.gm_user_ids[i] ?? '',
            onChange: (v) => {
              item.gm_user_ids[i] = v ? Number(v) : null;
              // 沒有人就不可能已確認，連動清掉——後端也會做同樣的
              // 清理，這裡先做是為了畫面立刻反映規則。
              if (!v) item.gm_confirmed[i] = false;
              render();
            },
            ariaLabel: `${slot.name} 的主持人`,
          }),
        }),
        (gmBusyNodes[i] = el('div', { class: 'field__warn' })),
        el('label', { class: 'checkline' }, [
          el('input', {
            type: 'checkbox',
            checked: Boolean(item.gm_confirmed[i]),
            disabled: !item.gm_user_ids[i],
            // 只記錄，檢查在儲存時一起做——每勾一次查一次會把免費方案
            // 的額度花在使用者還沒決定送出的中途狀態上。
            onChange: (e) => { item.gm_confirmed[i] = e.target.checked; },
          }),
          '已確認',
        ]),
      ]);
    }).filter(Boolean),

    el('div', { class: 'row', style: 'margin-top:8px' }, [
      el('button', { class: 'btn btn--ghost btn--small',
        onClick: () => ctx.onCancel() }, '取消'),
      el('button', {
        class: 'btn btn--primary btn--small',
        onClick: async () => {
          // 忙碌日排在所有檢查前面：主持人忙碌日是硬擋，後面的撞期檢查
          // 問了也沒用；店家忙碌日要他先表態，否則後面那幾個對話框都白答。
          //
          // ★ 多個問題就在同一個對話框列多句。
          const moved = !original || item.session_date !== original.session_date;
          const busyInfo = await fetchBusy(item.session_date, item.gm_user_ids);
          const assigned = new Set(assignedThisTime(item, original));
          const busyGms = busyInfo.busy_gms.filter((g) => assigned.has(g.id));
          if (busyGms.length) {
            const lines = busyGms.map((g) => `${g.name}：${BUSY_GM_MSG}`);
            if (busyInfo.store_busy && moved) lines.push(BUSY_STORE_MSG);
            // 只有一顆「取消」：這裡沒有東西可以確認，寫「確認」會讓人以為
            // 按下去就存進去了（同 conflicts.js 的 blockDialog）。
            await confirmDialog({
              title: '主持人當天是忙碌日',
              body: lines.join('\n\n'),
              confirmText: '取消',
              cancelText: null,
            });
            return;
          }
          if (busyInfo.store_busy && moved) {
            const ok = await confirmDialog({
              title: '這天是店家忙碌日',
              body: BUSY_STORE_MSG,
              confirmText: '店家有開放，仍要儲存',
              cancelText: '取消',
              danger: true,
            });
            if (!ok) return;
          }

          if (isNew) {
            // 新增不做前端撞期檢查：create_booking() 在後端就會擋下
            // 劇本撞期與主持人撞期並回錯誤訊息。這裡再問一次只是多一支
            // 查詢，而且那筆預約還不存在，根本查不了。
            if (await submitBooking('/api/admin/bookings', item, { create: true })) {
              ctx.onSaved({ created: true, item });
            }
            return;
          }

          // ★ 跟這一筆「打開時的樣子」比，不跟當前子頁籤比（2026-09-18 改）。
          //   原本清單項目沒有 status，只能拿子頁籤當原本的狀態——那在場次
          //   管理剛好成立，但從別的地方打開編輯器時根本沒有子頁籤可比，每一次
          //   存檔都會被當成改了狀態：多打一次撞期檢查，還會問「還是要切換嗎」。
          const target = item.status;
          const statusChanged = !original || target !== original.status;
          const newlyConfirmed = Boolean(original) && item.gm_confirmed
            .some((v, i) => v && !original.gm_confirmed[i]);

          // 只有真的在「推進」這場的時候才檢查。改個備註、改個訂金
          // 不必打那支查詢——免費方案的額度要花在有意義的地方。
          if (target !== 'cancelled' && (statusChanged || newlyConfirmed)) {
            if (!await adminMaySave(item.id)) return;

            // 改回「待主持確認」時主持人的確認會被清掉，這一題問了沒有意義。
            const outstanding = target === 'gm_confirm' ? [] : unconfirmedRoles(item, mmg);
            if (outstanding.length) {
              const ok = await confirmDialog({
                title: '目前尚有主持人未確認',
                body: `${outstanding.join('\n')}\n\n還是要切換嗎？`,
                confirmText: '還是要',
                cancelText: '取消',
              });
              if (!ok) return;
            }
          }
          // 從別的狀態改回「待主持確認」：主持人的確認會全部取消、系統寄信請
          // 他們重新確認（後端也會清，這裡先清是為了讓畫面跟存進去的一致）。
          if (original && original.status !== 'gm_confirm' && target === 'gm_confirm') {
            const gms = (mmg?.gm_slots ?? []).flatMap((slot, i) => {
              const id = item.gm_user_ids[i];
              if (!slot.name || !id) return [];
              const who = gmCandidates.find((c) => c.id === id);
              return [{ name: who?.name ?? `id=${id}`, role: slot.name }];
            });
            if (!await confirmReconfirm(gms)) return;
            item.gm_confirmed = item.gm_confirmed.map(() => false);
          }
          // 把已取消的改回來：會排第幾、誰會往後移。
          if (original && original.status === 'cancelled' && target !== 'cancelled') {
            if (!await confirmRevive(item.id, target)) return;
          }
          if (await submitBooking(`/api/admin/bookings/${item.id}`, item)) {
            ctx.onSaved({ created: false, item });
          }
        },
      }, isNew ? '新增' : '儲存'),
    ]),
  ]);

  // 打開編輯畫面、或換了主持人（那兩種都會走到這裡重畫）時查一次忙碌日。
  // 結果回來之前先用手上那一份畫，免得紅字閃一下又出現。
  if (item.session_date && b.busyInfo?.key !== busyKey()) refreshBusy();
  else paintBusy();
  return editorNode;
}

function deepCopy(o) {
  return JSON.parse(JSON.stringify(o));
}

/**
 * 場次清單每一項的最後一行：備註。沒寫（或只有空白）就整行不出現，
 * 不要留一行「備註：」佔位置。
 */
function noteLine(note) {
  const text = (note ?? '').trim();
  return text ? el('div', { class: 'list-item__note' }, `備註：${text}`) : null;
}

/**
 * 訂金欄位下面那行：這一場該收多少。
 *
 * 類型還不知道（新增、沒選日期）或應收算不出來（undefined，劇本清單沒載到）
 * 就不講。null 才是「這齣戲沒設定」，那要講出來。
 */
function dueHint(dayType, due) {
  const type = DAY_TYPE_LABEL[dayType];
  if (!type || due === undefined) return '';
  return due == null
    ? `這齣戲沒有設定${dayType === 'holiday' ? '假日' : '平日'}訂金`
    : `應收 NT$ ${due}（${type}）`;
}

function depositWarning(deposit, cost) {
  if (cost == null || !deposit) return '';
  if (deposit > cost) return '超收訂金';
  if (deposit < cost) return '訂金不足額';
  return '';
}

function depositLine(item) {
  // booking_cost 是這一筆的應收（後端依場次類型取好的）。類型寫在前面：
  // 應收是看它決定的，看到 700 才知道為什麼不是劇本上寫的 500。
  const type = DAY_TYPE_LABEL[item.day_type];
  const warn = depositWarning(item.deposit, item.booking_cost);
  const base = `${type ? `${type} · ` : ''}訂金 ${item.deposit} / ${item.booking_cost ?? '—'}`;
  return warn ? `${base}（${warn}）` : base;
}
