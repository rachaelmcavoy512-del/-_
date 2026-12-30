/* ============================================================
 * test_m60_batch_perf.js — 清单转换大单批量改判性能压测（M1-60）
 * 真实数据：261216-242-26-12593长汀云庐6-1103.csv（919 块板）
 * 验证：全选 919 块 → 批量改为电子锯 → 只重算重绘一次，秒级完成且结果正确
 * 运行：node test/test_m60_batch_perf.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const CSV_PATH = 'C:/Users/change/Downloads/261216-242-26-12593长汀云庐6-1103.csv';
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

async function main() {
  if (!fs.existsSync(CSV_PATH)) { console.log('（跳过：压测 CSV 不存在 ' + CSV_PATH + '）'); console.log('\n=== 结果：0 过 / 0 挂（跳过） ==='); return; }
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  global.window.XLSX = global.XLSX;
  const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  global.window.ConvertEngine = CE;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(dom.window);
  global.fetch = async (p) => {
    if (p === '/api/convert/settings') return { ok: true, json: async () => ({ rules: null }) };
    return { ok: true, json: async () => ({}) };
  };
  const CP = require(path.join(ROOT, 'public/js/convert-page.js'));
  const mainEl = document.getElementById('main');
  await CP.open(mainEl, { role: 'admin', username: 'admin' });

  const rawBuf = fs.readFileSync(CSV_PATH);
  let csvText = new TextDecoder('utf-8').decode(rawBuf);
  if (csvText.includes('\uFFFD')) csvText = new TextDecoder('gbk').decode(rawBuf);
  const base = CE.run({ text: csvText });
  const N = base.recs.length;
  ok(N === 919, '真实大单 = 919 块板（实际 ' + N + '）');

  const file = new dom.window.File([csvText], '长汀云庐样表.csv', { type: 'text/csv' });
  const ev = new dom.window.Event('drop', { bubbles: true });
  ev.dataTransfer = { files: [file] };
  mainEl.dispatchEvent(ev);
  for (let i = 0; i < 80 && mainEl.querySelectorAll('#cv-tbody tr[data-ri]').length < N; i++) {
    await new Promise(r => setTimeout(r, 50));
  }
  const rows = () => mainEl.querySelectorAll('#cv-tbody tr[data-ri]');
  ok(rows().length === N, '拖入 CSV 渲染全部 ' + N + ' 行（实际 ' + rows().length + '）');

  const selAll = document.getElementById('cv-selall');
  selAll.checked = true;
  selAll.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  ok(mainEl.querySelectorAll('#cv-tbody input[data-sel]:checked').length === N, '全选 ' + N + ' 块');
  const sawOpt = [...document.getElementById('cv-batch-cat').options].find(o => o.textContent === '电子锯');
  document.getElementById('cv-batch-cat').value = sawOpt.value;

  /* ★ 核心：919 块一次性批量改判耗时 */
  const t0 = Date.now();
  document.getElementById('cv-batch-go').click();
  const ms = Date.now() - t0;
  ok(ms < 8000, '919 块批量改产线耗时 ' + ms + ' ms（< 8000 ms，不再死机）');
  ok(rows().length === N, '批量改判后仍显示 ' + N + ' 行');
  const allSaw = [...mainEl.querySelectorAll('#cv-tbody select[data-one]')].every(s => s.value === sawOpt.value);
  ok(allSaw, '全部 ' + N + ' 块去向已改为「电子锯」');
  const stat = mainEl.querySelector('#cv-statline').textContent;
  ok(stat.includes('电子锯 ' + N + ' 块'), '统计同步为电子锯 ' + N + ' 块（' + stat.trim().slice(0, 80) + '）');
  const expectedManual = base.stats['雕刻机'] || 0;
  ok(mainEl.querySelector('#cv-ovcount') && mainEl.querySelector('#cv-ovcount').textContent.includes('手动调整 ' + expectedManual + ' 块'),
    '手动调整数 = 原雕刻机 ' + expectedManual + ' 块（已在电子锯的自动取消标记）');

  /* ★ M1-108 多条件筛选输入防抖 + 重新进入清空筛选 */
  mainEl.querySelector('#cv-morefilter').click();
  mainEl.querySelector('#cv-filterbox [data-cadd]').click();
  const fsel = mainEl.querySelector('#cv-filterbox select[data-ck="field"]');
  fsel.value = '板件名称';
  fsel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  const filterInput = mainEl.querySelector('#cv-filterbox input[data-ck="val"]');
  ok(!!filterInput, '多条件筛选值输入框存在');
  for (let i = 1; i <= 5; i++) {
    filterInput.value = '柜'.repeat(i);
    filterInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
  }
  ok(rows().length === N, '连续打字期间不整表重绘（防抖 300ms 生效，仍显示 ' + N + ' 行）');
  filterInput.value = '柜门';
  filterInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 420));
  ok(rows().length < N && rows().length > 0, '停顿后筛选生效（显示 ' + rows().length + ' / ' + N + ' 行）');
  await CP.open(mainEl, { role: 'admin', username: 'admin' });
  await new Promise(r => setTimeout(r, 50));
  const leftover = [...mainEl.querySelectorAll('#cv-filterbox input[data-ck="val"]')].filter(x => x.value.trim() !== '').length;
  ok(leftover === 0 && mainEl.querySelectorAll('#cv-filterbox .pk-frow').length === 0,
    '重新进入清单转换页：所有筛选条件自动清空（不再残留上次输入）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
