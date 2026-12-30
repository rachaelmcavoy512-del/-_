/* ============================================================
 * test_m99_polish.js — 详情留痕默认收起 + 定线附件名恢复带地址 + 总表批量区两行排布
 * 运行：node test/test_m99_polish.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const cv = fs.readFileSync(path.join(ROOT, 'public/js/convert-page.js'), 'utf8');
const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

console.log('=== 1. 订单详情留痕默认收起 ===');
ok(app.includes("id=\"dt-trace-card\"") && app.includes("id=\"dt-trace-fold\">展开 ▸")
  && app.includes("id=\"dt-trace-body\" class=\"od-fold-hidden\""),
  '留痕卡片默认收起（od-fold-hidden + 「展开 ▸」按钮）');
ok(app.includes("id=\"dt-trace-fold\"") && app.includes("document.getElementById('dt-trace-body').classList.toggle('od-fold-hidden')")
  && app.includes("trFold.textContent = hidden ? '展开 ▸' : '收起 ▾'"),
  '留痕折叠按钮绑定完整，点击可展开/收起');

console.log('=== 2. 定产线附件名与一键导入统一（保留地址） ===');
ok(cv.includes("const base = state.csvName ? baseName() : sup.order_no;")
  && cv.includes("{ name: base + '_标准清单.xlsx', kind: 'checklist'")
  && cv.includes("{ name: base + '_' + name + '.csv', kind: 'cnc-csv'"),
  '定产线三件套用 baseName()（订单号-地址），补单仍沿用旧短名');
ok(cv.includes("function baseName() { return state.csvName.replace(/\\.csv$/i, ''); }")
  && /await loadCsvText\(state\.supplementOrder\.csvText,\s*state\.supplementOrder\.csvName/.test(cv),
  '定线入口已载入原始 csvName，baseName() 能还原带地址文件名');

console.log('=== 3. 材质到位总表批量应用两行排布 ===');
const mtBatch = app.slice(app.indexOf('📊 材质到位总表（齐套一屏改）'), app.indexOf('max-height:52vh;overflow:auto'));
const condRow = mtBatch.slice(mtBatch.indexOf('批量应用：'), mtBatch.indexOf('id="od-mt-at"') + 'id="od-mt-at"'.length);
const actionRow = mtBatch.slice(mtBatch.indexOf('id="od-mt-apply-sel"'));
ok(condRow.includes("id=\"od-mt-mat\"") && condRow.includes("id=\"od-mt-ready\"")
  && condRow.includes("id=\"od-mt-at\"") && !condRow.includes('apply-sel'),
  '第一行只放三个条件（材质 / 状态 / 到货日期）');
ok(actionRow.includes("id=\"od-mt-apply-sel\"") && actionRow.includes("id=\"od-mt-apply-all\"")
  && actionRow.includes('日期留空则不动原到货日期') && !actionRow.includes("id=\"od-mt-at\""),
  '第二行只放两个动作按钮与提示，不再和日期框挤在一起');

const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
ok(parseInt(ver.slice(4), 10) >= 171, '前端版本 ' + ver + ' 已递增防缓存');

console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
