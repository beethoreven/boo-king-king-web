// js/wake.js：後端休眠時，等待畫面什麼時候出現、什麼時候收起來。

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {
  location: { hostname: 'shop.example', search: '', origin: 'https://shop.example' },
  __BOO_KING_KING_API_HOST__: 'https://backend.example',
  __BOO_KING_KING_VARIANT__: 'shop',
};
const { createWaker } = await import('../js/wake.js');

const settle = async () => { for (let i = 0; i < 10; i += 1) await null; };

function setup(t, probe) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const screen = { now: null, show(state, { overdue }) { screen.now = overdue ? `${state}!` : state; }, hide() { screen.now = null; } };
  return { screen, waker: createWaker(screen, { probe }), pass: async (ms) => { t.mock.timers.tick(ms); await settle(); } };
}

test('被擋：馬上顯示，自己一直問，醒了就收起來；同時失敗的共用一次等待', async (t) => {
  let awake = false;
  const { screen, waker, pass } = setup(t, async () => awake);
  const both = Promise.all([waker.wait(), waker.wait()]);
  await settle();
  assert.equal(screen.now, 'blocked');
  await pass(4000);
  awake = true;
  await pass(4000);
  assert.deepEqual(await both, [true, true]);
  assert.equal(screen.now, null);
});

test('切回這個分頁就馬上問，不等下一輪', async (t) => {
  let awake = false;
  const { screen, waker } = setup(t, async () => awake);
  const waiting = waker.wait();
  await settle();
  awake = true;
  screen.onReturn();
  assert.equal(await waiting, true);
});

test('網路斷一下就好的，不閃出畫面', async (t) => {
  const { screen, waker } = setup(t, async () => true);
  assert.equal(await waker.wait(), true);
  await settle();
  assert.equal(screen.now, null);
});

test('等太久會說明，可以不等，也不會永遠問下去；之後再等是新的一次', async (t) => {
  const { screen, waker, pass } = setup(t, async () => false);
  const first = waker.wait();
  await settle();
  for (let i = 0; i < 31; i += 1) await pass(4000);
  assert.equal(screen.now, 'blocked!');
  screen.onCancel();
  assert.equal(await first, false);
  assert.equal(screen.now, null);

  const second = waker.wait();
  await settle();
  assert.equal(screen.now, 'blocked');
  for (let i = 0; i < 80; i += 1) await pass(15000);
  assert.equal(await second, false);
});

test('請求等超過 5 秒才顯示，結束就收起來，失敗也一樣', async (t) => {
  const { screen, waker, pass } = setup(t, async () => true);
  let fail;
  const slow = waker.slow(new Promise((_, reject) => { fail = reject; }));
  await pass(4999);
  assert.equal(screen.now, null);
  await pass(1);
  assert.equal(screen.now, 'slow');
  fail(new Error('x'));
  await assert.rejects(slow);
  assert.equal(screen.now, null);
});
