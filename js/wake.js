/**
 * 後端休眠時的等待畫面。
 *
 * 後端放在免費方案上，一段時間沒有人用就會休眠。這時候送出去的請求有兩種結局：
 *
 *   慢     請求停在那裡，等後端醒來（約 20 秒到 1 分鐘）才回應
 *   被擋   主機商的入口馬上回一頁「確認你不是機器人」。那一頁只有直接用瀏覽器打開才過得去，
 *          背景送出的請求過不去，也就叫不醒後端
 *
 * 所以被擋的時候要請使用者按一下，在新分頁把後端打開；醒來之後這裡會自己發現，剛才被
 * 擋下的請求接著送（見 api.js 的 request）。兩種情況網頁分不出來，都當成被擋處理：請求
 * 失敗就馬上給按鈕，同時自己也一直試，叫得醒的話不必按。
 *
 * createWaker 只管「什麼時候顯示、什麼時候算好了」，不碰畫面，才測得到；畫面在
 * createWakeScreen。
 */

import { backendAwake, WAKE_URL } from './api.js';
import { el, spinner } from './ui.js';

const SLOW_MS = 5000;           // 等超過這麼久才說話，平常的請求不會閃出這個畫面
const FLASH_MS = 600;           // 網路斷一下馬上就好的，也不要閃一下
const CHECK_MS = 4000;
const LONG_WAIT_MS = 120_000;   // 正常一分鐘就醒了。超過就老實說，也不用問得那麼勤
const LONG_CHECK_MS = 15_000;
const GIVE_UP_MS = 600_000;     // 分頁開著沒人理，不要一直問下去

export function createWaker(screen, { probe = backendAwake, now = Date.now } = {}) {
  let slowOnes = 0;
  let waiting = null;           // 同時失敗的請求共用同一次等待
  let blocked = false;          // 等待中，而且已經確定不是閃一下而已
  let overdue = false;

  function refresh() {
    if (blocked) screen.show('blocked', { overdue });
    else if (slowOnes > 0) screen.show('slow', {});
    else screen.hide();
  }

  /** 原樣回傳 promise 的結果；等太久的話，這段時間顯示「正在醒來」。 */
  async function slow(promise) {
    let counted = false;
    const timer = setTimeout(() => { counted = true; slowOnes += 1; refresh(); }, SLOW_MS);
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      if (counted) { slowOnes -= 1; refresh(); }
    }
  }

  /** 等到後端醒來。true = 醒了；false = 使用者不等了，或等太久。 */
  function wait() {
    waiting ??= new Promise((resolve) => {
      const startedAt = now();
      let done = false;
      let timer;
      const reveal = () => { if (!done) { blocked = true; refresh(); } };
      const flash = setTimeout(reveal, FLASH_MS);

      const finish = (awake) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(flash);
        waiting = null;
        blocked = false;
        overdue = false;
        screen.onCancel = null;
        screen.onReturn = null;
        refresh();
        resolve(awake);
      };

      const check = async () => {
        clearTimeout(timer);
        if (await probe()) { finish(true); return; }
        if (done) return;
        const waited = now() - startedAt;
        if (waited >= GIVE_UP_MS) { finish(false); return; }
        overdue = waited >= LONG_WAIT_MS;
        reveal();
        clearTimeout(timer);   // 使用者切回來時會多問一次，兩邊只留一個計時器
        timer = setTimeout(check, overdue ? LONG_CHECK_MS : CHECK_MS);
      };

      screen.onCancel = () => finish(false);
      screen.onReturn = check;
      check();
    });
    return waiting;
  }

  return { slow, wait };
}

export function createWakeScreen() {
  let layer = null;
  let shown = '';
  const screen = { onCancel: null, onReturn: null, show, hide };

  // 從叫醒用的分頁切回來、或網路恢復：馬上問一次，不等下一輪。
  const back = () => { if (!document.hidden) screen.onReturn?.(); };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('online', back);

  function hide() {
    layer?.remove();
    layer = null;
    shown = '';
  }

  function show(state, { overdue = false }) {
    const kind = navigator.onLine === false ? 'offline' : state;
    // 內容沒變就不重畫，不然按鈕會在使用者正要按的時候被換掉。
    const key = `${kind}/${overdue}`;
    if (key === shown) return;
    hide();
    shown = key;

    const text = {
      slow: ['系統正在醒來', '一段時間沒有人用，系統會休眠。約需 1 分鐘，好了會自動繼續，請不要關掉這一頁。'],
      blocked: ['系統休眠中', '一段時間沒有人用，系統會休眠。請按「叫醒系統」，它會開一個新分頁；'
        + '等那一頁出現 ok 字樣（約 1 分鐘）就可以關掉，回到這裡會自動繼續。'],
      offline: ['沒有網路連線', '連上網路之後會自動繼續。'],
    }[kind];

    const wakeLink = kind === 'blocked' && el('a', {
      class: 'btn btn--primary btn--small', href: WAKE_URL, target: '_blank', rel: 'noopener noreferrer',
    }, '叫醒系統');
    const cancel = state === 'blocked' && el('button', {
      class: 'btn btn--ghost btn--small', type: 'button', onClick: () => screen.onCancel?.(),
    }, '先不等');

    layer = el('div', { class: 'modal-layer modal-layer--wake', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': text[0] },
      el('div', { class: 'modal' }, [
        el('div', { class: 'modal__title' }, text[0]),
        el('div', { class: 'modal__body' }, text[1]),
        overdue && el('div', { class: 'modal__body' },
          '已經等得比平常久，系統可能出了問題。可以先不等，晚點再試或聯絡店家。'),
        spinner('等待中…'),
        (cancel || wakeLink) && el('div', { class: 'modal__actions' }, [cancel, wakeLink]),
      ]));
    document.body.append(layer);
    (wakeLink || cancel || null)?.focus();
  }

  return screen;
}
