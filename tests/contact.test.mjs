// js/contact.js：跟後端 auth_utils/contact.py 同一份規則（後端 tests/test_input_and_quota.py）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateContact } from '../js/contact.js';

const good = { name: '小明', line_id: 'ming.1-2_3', phone: '0912345678' };

test('正確的與留白的都不算錯', () => {
  assert.deepEqual(validateContact(good), {});
  assert.deepEqual(validateContact({ name: '', line_id: ' ', phone: '' }), {});
  assert.deepEqual(validateContact({ ...good, name: '👩‍👧 林小姐' }), {});
});

test('每一種錯都說得出是哪一格', () => {
  for (const [key, value] of [
    ['name', '長'.repeat(31)],
    ['line_id', 'x'.repeat(21)], ['line_id', '有中文'], ['line_id', 'a b'],
    ['phone', '0212345678'], ['phone', '091234567'], ['phone', '09123456789'], ['phone', '０９１２３４５６７８'],
  ]) {
    assert.deepEqual(Object.keys(validateContact({ ...good, [key]: value })), [key], value);
  }
});
