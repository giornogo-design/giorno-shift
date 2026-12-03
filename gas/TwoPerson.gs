/**
 * 刻の2人営業（給与の計算に使う印）— シフト管理 GAS に「新しいファイル」として足す。
 *
 * 保存先：このスプレッドシートのシート「2人営業」（無ければ自動で作る）
 *   列：店舗ID | 日付(YYYY-MM-DD) | 状態(ON/OFF) | 付けた人 | 付けた日時 | 外した人 | 外した日時
 *   1店舗・1日に1行。外しても行は消さず「OFF」にして、外した人・日時を残す。
 *
 * 既存のコード（コード.gs）に足すところは2か所だけ（gas/two-person-code.gs.diff）：
 *   1) doGet の setMeeting の後に  if (p.action === 'setTwoPerson') return res(setTwoPerson(p));
 *   2) getDayStatus（店ごと）の返り値に  twoPerson: twoPersonListForMonth_(storeId, year, month)
 * 既存の SHEET_ID・getStaffByLineId を使う。休業日シート・カレンダーには触らない。
 */

var TWO_PERSON_SHEET = '2人営業';
var TWO_PERSON_STORE_ID = 'S003';   // 刻
var TWO_PERSON_BACK_DAYS = 40;      // 過ぎた日は今日から40日前まで直せる
var TWO_PERSON_TZ = 'Asia/Tokyo';
var TWO_PERSON_HEADER = ['店舗ID', '日付', '状態', '付けた人', '付けた日時', '外した人', '外した日時'];

/**
 * 管理者の確かめ。setMeeting と同じ（スタッフマスターで在籍・権限「管理者」）。
 * 管理者なら { ok:true, staffId }、違えば { ok:false, error:'権限なし' }。
 */
function twoPersonRequireAdmin_(lineId) {
  var admin = getStaffByLineId(lineId);
  if (!admin || admin.role !== '管理者') return { ok: false, error: '権限なし' };
  return { ok: true, staffId: admin.id };
}

function twoPersonPad2_(n) { return ('0' + n).slice(-2); }
function twoPersonIso_(y, m, d) { return y + '-' + twoPersonPad2_(m) + '-' + twoPersonPad2_(d); }

function twoPersonSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName(TWO_PERSON_SHEET);
  if (!sh) {
    sh = ss.insertSheet(TWO_PERSON_SHEET);
    sh.getRange(1, 1, 1, TWO_PERSON_HEADER.length).setValues([TWO_PERSON_HEADER]);
    sh.setFrozenRows(1);
    sh.getRange('B:B').setNumberFormat('@');   // 日付を文字のまま保つ
  }
  return sh;
}

function twoPersonRows_() {
  var sh = twoPersonSheet_();
  var n = sh.getLastRow() - 1;
  if (n <= 0) return [];
  return sh.getRange(2, 1, n, TWO_PERSON_HEADER.length).getValues();
}

function twoPersonDateText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TWO_PERSON_TZ, 'yyyy-MM-dd');
  return String(v || '').trim();
}

/** getDayStatus 用：その月の2人営業の日を、meetings と同じ 'M/D' 形式で返す。 */
function twoPersonListForMonth_(storeId, year, month) {
  if (String(storeId) !== TWO_PERSON_STORE_ID) return [];
  var prefix = year + '-' + twoPersonPad2_(Number(month)) + '-';
  var out = [];
  twoPersonRows_().forEach(function (r) {
    var d = twoPersonDateText_(r[1]);
    if (String(r[0]) === TWO_PERSON_STORE_ID && String(r[2]) === 'ON' && d.indexOf(prefix) === 0) {
      out.push(Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)));
    }
  });
  return out;
}

/** 付けられる日か：今日から TWO_PERSON_BACK_DAYS 日前以降（未来は可）。 */
function twoPersonEditable_(iso, now) {
  var today = Utilities.formatDate(now || new Date(), TWO_PERSON_TZ, 'yyyy-MM-dd');
  var t = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) - TWO_PERSON_BACK_DAYS);
  var limit = twoPersonIso_(t.getFullYear(), t.getMonth() + 1, t.getDate());
  return iso >= limit;
}

/**
 * 付ける・外す。p = { lineId, storeId, year, month, day, on:'1'|'0' }
 * 返り値：{ ok:true, requestedOn:boolean, date:'YYYY-MM-DD', changed:boolean }
 */
function setTwoPerson(p, now) {
  var admin = twoPersonRequireAdmin_(p.lineId);
  if (!admin || !admin.ok) return { ok: false, error: (admin && admin.error) || '管理者のみ操作できます' };
  if (String(p.storeId) !== TWO_PERSON_STORE_ID) return { ok: false, error: '2人営業は刻だけで使えます' };
  var y = Number(p.year), m = Number(p.month), d = Number(p.day);
  var dt = new Date(y, m - 1, d);
  if (!y || !m || !d || dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return { ok: false, error: '日付が正しくありません' };
  var iso = twoPersonIso_(y, m, d);
  if (!twoPersonEditable_(iso, now)) return { ok: false, error: TWO_PERSON_BACK_DAYS + '日より前の日は直せません' };
  var on = String(p.on) === '1';
  var who = String(admin.staffId || '');
  var at = Utilities.formatDate(now || new Date(), TWO_PERSON_TZ, 'yyyy-MM-dd HH:mm:ss');

  var lock = LockService.getScriptLock();
  var locked = false;
  try { locked = lock.tryLock(30 * 1000); } catch (le) { locked = false; }
  if (!locked) return { ok: false, error: '他の処理が実行中です。数秒おいてもう一度お試しください。' };
  try {
    var sh = twoPersonSheet_();
    var rows = twoPersonRows_();
    var idx = -1;
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0]) === TWO_PERSON_STORE_ID && twoPersonDateText_(rows[i][1]) === iso) { idx = i; break; }
    }
    var cur = idx >= 0 && String(rows[idx][2]) === 'ON';
    if (cur === on) return { ok: true, requestedOn: on, date: iso, changed: false };
    if (on) {
      var row = [TWO_PERSON_STORE_ID, iso, 'ON', who, at, '', ''];
      if (idx >= 0) sh.getRange(idx + 2, 1, 1, row.length).setValues([row]);
      else sh.appendRow(row);
    } else {
      sh.getRange(idx + 2, 3).setValue('OFF');
      sh.getRange(idx + 2, 6, 1, 2).setValues([[who, at]]);
    }
    return { ok: true, requestedOn: on, date: iso, changed: true };
  } finally {
    try { SpreadsheetApp.flush(); } catch (fe) {}
    try { lock.releaseLock(); } catch (re) {}
  }
}
