/**
 * 稱呼、LINE ID、電話的格式。註冊（register.js）與修改資料（profile.js）共用。
 *
 * ★ 跟後端 auth_utils/contact.py 的規則一致。兩邊都要有：後端是把關（任何人都能直接打
 *   API），前端是為了在送出之前就說得出是哪一格。改任何一條時兩邊都要改，不然會出現
 *   「前端說可以、後端說不行」。
 */

export const FIELDS = [
  { key: 'name', label: '稱呼', max: 30 },
  { key: 'line_id', label: 'LINE ID', max: 20 },
  { key: 'phone', label: '電話', max: 10 },
];

const LINE_ID_RE = /^[A-Za-z0-9._-]+$/;
const PHONE_RE = /^09[0-9]{8}$/;

/** 回傳 {欄位: 錯誤訊息}。空字串不算格式錯誤——要不要必填由各自的畫面決定。 */
export function validateContact(draft) {
  const errors = {};
  const value = (key) => (draft[key] ?? '').trim();
  for (const { key, max } of FIELDS) {
    if (key !== 'phone' && [...value(key)].length > max) errors[key] = `最多 ${max} 個字`;
  }
  if (value('line_id') && !errors.line_id && !LINE_ID_RE.test(value('line_id'))) {
    errors.line_id = '只能使用英文、數字與 . - _';
  }
  if (value('phone') && !PHONE_RE.test(value('phone'))) {
    errors.phone = '請輸入 09 開頭的 10 碼手機號碼';
  }
  return errors;
}
