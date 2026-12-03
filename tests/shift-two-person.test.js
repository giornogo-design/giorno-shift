'use strict';
// 刻の2人営業：画面の判定・給与に渡す1行・GAS の付け外しを確かめる。
// 人の名前は使わない（試験用の架空の値だけ）。
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const gas = fs.readFileSync(path.join(__dirname, '..', 'gas', 'TwoPerson.gs'), 'utf8');
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; process.stdout.write('ok ' + passed + ' - ' + name + '\n'); }
  catch (e) { process.stderr.write('not ok - ' + name + '\n' + e.stack + '\n'); process.exitCode = 1; }
}
function between(a, b, from) {
  const s = html.indexOf(a, from || 0), e = html.indexOf(b, s + 1);
  assert.ok(s >= 0 && e > s, 'マーカーが見つかりません: ' + a);
  return html.slice(s, e);
}

// ---------------------------------------------------------------- 画面の純粋な関数
const ui = {};
vm.runInNewContext(between('// TWO_PERSON_START', '// TWO_PERSON_END') +
  '\nObject.assign(out,{isTwoPersonStore,isTwoPersonEditableDate,payrollPeriod,payrollMonthOf,twoPersonKeysToIso,formatTwoPersonLine,TWO_PERSON_BACK_DAYS});',
  { out: ui });

// ---------------------------------------------------------------- 画面の切り替え（擬似DOM）
function fakeDom() {
  const els = {};
  const el = id => els[id] || (els[id] = {
    id, disabled: false, style: {}, children: [], options: [],
    classList: { set: new Set(), toggle(c, on) { on ? this.set.add(c) : this.set.delete(c); }, contains(c) { return this.set.has(c); }, add(c) { this.set.add(c); } }
  });
  return { els, document: { getElementById: el } };
}
function daysUi(storeId) {
  const dom = fakeDom();
  const ctx = { document: dom.document, Date, daysMode: 'normal', daysStore: { id: storeId }, daysYear: 2026, daysMonth: 12,
    renderDaysCal() {}, loadDaysData() {}, initTwoPersonExport() {} };
  vm.createContext(ctx);
  vm.runInContext(between('// TWO_PERSON_START', '// TWO_PERSON_END') +
    between('function applyDaysStoreMode()', '// ── 刻の2人営業'), ctx);
  return { ctx, els: dom.els };
}

(async () => {
  await test('刻以外の店では「2人営業」を押せず、説明を出す', () => {
    for (const id of ['S001', 'S002', 'ALL']) {
      const { ctx, els } = daysUi(id);
      vm.runInContext('applyDaysStoreMode(); setDaysMode("twoPerson");', ctx);
      assert.strictEqual(els['dmode-twoperson'].disabled, true, id);
      assert.strictEqual(els['days-twoperson-note'].style.display, '', id);
      assert.notStrictEqual(ctx.daysMode, 'twoPerson', id);
    }
  });

  await test('刻では「2人営業」を選べる', () => {
    const { ctx, els } = daysUi('S003');
    vm.runInContext('applyDaysStoreMode(); setDaysMode("twoPerson");', ctx);
    assert.strictEqual(els['dmode-twoperson'].disabled, false);
    assert.strictEqual(els['days-twoperson-note'].style.display, 'none');
    assert.strictEqual(ctx.daysMode, 'twoPerson');
    assert.ok(els['dmode-twoperson'].classList.contains('active'));
  });

  await test('2人営業で刻から他の店へ移ると、通常に戻る', () => {
    const { ctx } = daysUi('S003');
    vm.runInContext('applyDaysStoreMode(); setDaysMode("twoPerson"); daysStore={id:"S001"}; applyDaysStoreMode();', ctx);
    assert.strictEqual(ctx.daysMode, 'normal');
  });

  await test('ミーティング・通常の動きは変わらない（全体はミーティング固定）', () => {
    const { ctx, els } = daysUi('ALL');
    vm.runInContext('applyDaysStoreMode();', ctx);
    assert.strictEqual(ctx.daysMode, 'meeting');
    assert.strictEqual(els['dmode-normal'].disabled, true);
    assert.ok(html.includes("action:'setMeeting', lineId, storeId:daysStore.id"));
    assert.ok(html.includes("action:'setDayType', lineId, storeId:daysStore.id"));
  });

  await test('過ぎた日も40日前までは直せる、それより前は直せない', () => {
    const today = new Date(2026, 11, 3);
    assert.strictEqual(ui.TWO_PERSON_BACK_DAYS, 40);
    assert.ok(ui.isTwoPersonEditableDate(new Date(2026, 11, 3), today));
    assert.ok(ui.isTwoPersonEditableDate(new Date(2027, 0, 10), today));
    assert.ok(ui.isTwoPersonEditableDate(new Date(2026, 10, 25), today));
    assert.ok(ui.isTwoPersonEditableDate(new Date(2026, 9, 24), today));    // ちょうど40日前
    assert.ok(!ui.isTwoPersonEditableDate(new Date(2026, 9, 23), today));   // 41日前
  });

  await test('2人営業モードの時だけ、過ぎた日を押せるようにしている', () => {
    assert.ok(html.includes("const tapOk = daysMode === 'twoPerson' ? isTwoPersonEditableDate(dt, today) : !isPast;"));
  });

  await test('付け外しは setTwoPerson を呼び、確かめの一言と結果の確認がある', () => {
    const block = between('// ── 2人営業モード（刻のみ）──', '// ── ミーティングモード ──');
    assert.ok(block.includes("action:'setTwoPerson', lineId, storeId:daysStore.id, year:daysYear, month:daysMonth, day, on:expectedOn ? '1' : '0'"));
    assert.ok(block.includes('if (!confirm(msg)) return;'));
    assert.ok(block.includes('daysTwoPerson.has(key) !== expectedOn'));
    assert.ok(!/人数|理由/.test(block));
  });

  await test('印は通常・ミーティングの表示でもカレンダーに出る', () => {
    assert.ok(html.includes("if (daysTwoPerson.has(key)) { const b=document.createElement('div'); b.className='day-status two'; b.textContent='2人';"));
    assert.ok(html.includes('daysTwoPerson = new Set(data.twoPerson || []);'));
  });

  await test('給与月は前の月の21日〜その月の20日', () => {
    const p = ui.payrollPeriod(2026, 12);
    assert.strictEqual(p.from, '2026-11-21'); assert.strictEqual(p.to, '2026-12-20');
    const j = ui.payrollPeriod(2027, 1);
    assert.strictEqual(j.from, '2026-12-21'); assert.strictEqual(j.to, '2027-01-20');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ui.payrollMonthOf(new Date(2026, 11, 20)))), { year: 2026, month: 12 });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ui.payrollMonthOf(new Date(2026, 11, 21)))), { year: 2027, month: 1 });
  });

  await test('「給与に渡す」の1行が決まった形になり、範囲外の日は入らない', () => {
    const dates = ui.twoPersonKeysToIso(2026, ['11/20', '11/21', '11/25']).concat(ui.twoPersonKeysToIso(2026, ['12/19', '12/5', '12/20', '12/21']));
    assert.strictEqual(ui.formatTwoPersonLine(2026, 12, dates), '刻2人営業 2026/12：2026-11-21,2026-11-25,2026-12-05,2026-12-19,2026-12-20');
    assert.strictEqual(ui.formatTwoPersonLine(2026, 12, ['2026-11-25', '2026-12-05', '2026-12-19']), '刻2人営業 2026/12：2026-11-25,2026-12-05,2026-12-19');
    assert.strictEqual(ui.formatTwoPersonLine(2026, 12, ['2026-11-20', '2026-12-21']), '刻2人営業 2026/12：なし');
    assert.strictEqual(ui.formatTwoPersonLine(2026, 12, []), '刻2人営業 2026/12：なし');
    assert.strictEqual(ui.formatTwoPersonLine(2027, 1, ['2026-12-21', '2027-01-20', '2027-01-21']), '刻2人営業 2027/01：2026-12-21,2027-01-20');
  });

  await test('「給与に渡す」の月は0付きの2けた（yyyy/MM）', () => {
    assert.strictEqual(ui.formatTwoPersonLine(2027, 1, ['2026-12-21', '2027-01-05']), '刻2人営業 2027/01：2026-12-21,2027-01-05');
    assert.strictEqual(ui.formatTwoPersonLine(2027, 9, []), '刻2人営業 2027/09：なし');
    for (let m = 1; m <= 12; m++) assert.match(ui.formatTwoPersonLine(2027, m, []), /^刻2人営業 \d{4}\/\d{2}：/);
  });

  await test('「給与に渡す」は前の月とその月の2か月分を読む', () => {
    const block = between('async function runTwoPersonExport()', 'async function copyTwoPersonExport()');
    assert.ok(block.includes('[per.prev, per.cur]'));
    assert.ok(block.includes("storeId:TWO_PERSON_STORE_ID"));
  });

  // ---------------------------------------------------------------- GAS
  function gasCtx(adminOk) {
    const rows = [];
    const sheet = {
      getLastRow: () => rows.length,
      getRange(r, c, nr, nc) {
        nr = nr || 1; nc = nc || 1;
        return {
          setValues(v) { for (let i = 0; i < nr; i++) { rows[r - 1 + i] = rows[r - 1 + i] || []; for (let j = 0; j < nc; j++) rows[r - 1 + i][c - 1 + j] = v[i][j]; } },
          setValue(v) { rows[r - 1][c - 1] = v; },
          getValues() { return rows.slice(r - 1, r - 1 + nr).map(x => Array.from({ length: nc }, (_, j) => x[c - 1 + j] === undefined ? '' : x[c - 1 + j])); },
          setNumberFormat() {}
        };
      },
      appendRow(v) { rows.push(v.slice()); },
      setFrozenRows() {}
    };
    let made = false;
    const ctx = {
      rows,
      SHEET_ID: 'TEST-SHEET',
      getStaffByLineId: (id) => id === 'Uadmin' ? { id: 'TEST-ADMIN-01', role: '管理者' } : (id === 'Ustaff' ? { id: 'TEST-STAFF-01', role: 'アルバイト' } : null),
      SpreadsheetApp: { flush() {}, openById: () => ({ getSheetByName: () => made ? sheet : null, insertSheet: () => { made = true; return sheet; } }) },
      Utilities: { formatDate: (d, tz, f) => {
        const p = n => String(n).padStart(2, '0');
        const s = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
        return f === 'yyyy-MM-dd' ? s : s + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
      } },
      LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) }
    };
    vm.createContext(ctx);
    vm.runInContext(gas, ctx);
    return ctx;
  }
  const NOW = new Date(2026, 11, 3, 10, 0, 0);
  const req = (o) => Object.assign({ lineId: 'Uadmin', storeId: 'S003', year: 2026, month: 12, day: 5, on: '1' }, o);

  await test('GAS：管理者でないと使えない（setMeeting と同じ確かめ）', () => {
    const g = gasCtx();
    assert.strictEqual(g.setTwoPerson(req({ lineId: 'Ustaff' }), NOW).error, '権限なし');
    assert.strictEqual(g.setTwoPerson(req({ lineId: 'Unknown' }), NOW).error, '権限なし');
    assert.strictEqual(g.setTwoPerson(req({ lineId: '' }), NOW).ok, false);
    assert.strictEqual(g.rows.length, 0);
  });

  await test('GAS：他の処理が実行中なら、何も変えずに断る', () => {
    const g = gasCtx();
    g.LockService.getScriptLock = () => ({ tryLock: () => false, releaseLock() {} });
    assert.strictEqual(g.setTwoPerson(req({}), NOW).ok, false);
    assert.strictEqual(g.rows.length, 0);
  });

  await test('GAS：刻以外の店では付けられない', () => {
    const g = gasCtx(true);
    for (const s of ['S001', 'S002', 'ALL']) assert.strictEqual(g.setTwoPerson(req({ storeId: s }), NOW).ok, false);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(g.twoPersonListForMonth_('S001', 2026, 12))), []);
  });

  await test('GAS：付ける・外すができ、付けた人・日時、外した人・日時が残る', () => {
    const g = gasCtx(true);
    let r = g.setTwoPerson(req({}), NOW);
    assert.ok(r.ok && r.requestedOn === true && r.changed === true && r.date === '2026-12-05');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(g.twoPersonListForMonth_('S003', 2026, 12))), ['12/5']);
    assert.deepStrictEqual(Array.from(g.rows[1].slice(0, 5)), ['S003', '2026-12-05', 'ON', 'TEST-ADMIN-01', '2026-12-03 10:00:00']);
    r = g.setTwoPerson(req({ on: '1' }), NOW);
    assert.ok(r.ok && r.changed === false);
    assert.strictEqual(g.rows.length, 2);
    r = g.setTwoPerson(req({ on: '0' }), NOW);
    assert.ok(r.ok && r.requestedOn === false && r.changed === true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(g.twoPersonListForMonth_('S003', 2026, 12))), []);
    assert.deepStrictEqual(Array.from(g.rows[1].slice(2, 7)), ['OFF', 'TEST-ADMIN-01', '2026-12-03 10:00:00', 'TEST-ADMIN-01', '2026-12-03 10:00:00']);
    r = g.setTwoPerson(req({ on: '1' }), NOW);
    assert.ok(r.ok && g.rows.length === 2 && g.rows[1][2] === 'ON' && g.rows[1][5] === '');
  });

  await test('GAS：過ぎた日も40日前までは直せる。41日前は直せない', () => {
    const g = gasCtx(true);
    assert.ok(g.setTwoPerson(req({ year: 2026, month: 10, day: 24 }), NOW).ok);
    assert.strictEqual(g.setTwoPerson(req({ year: 2026, month: 10, day: 23 }), NOW).ok, false);
    assert.ok(g.setTwoPerson(req({ year: 2026, month: 11, day: 25 }), NOW).ok);
  });

  await test('GAS：ありえない日付は断る', () => {
    const g = gasCtx(true);
    assert.strictEqual(g.setTwoPerson(req({ month: 2, day: 30 }), NOW).ok, false);
    assert.strictEqual(g.setTwoPerson(req({ day: 'x' }), NOW).ok, false);
  });

  await test('GAS：月ごとの一覧は、その月の印だけを M/D で返す', () => {
    const g = gasCtx(true);
    g.setTwoPerson(req({ month: 11, day: 25 }), NOW);
    g.setTwoPerson(req({ month: 12, day: 19 }), NOW);
    g.setTwoPerson(req({ month: 12, day: 5 }), NOW);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(g.twoPersonListForMonth_('S003', 2026, 11))), ['11/25']);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(g.twoPersonListForMonth_('S003', 2026, 12))).sort(), ['12/19', '12/5']);
  });

  if (!process.exitCode) process.stdout.write('PASS ' + passed + ' tests\n');
})();
