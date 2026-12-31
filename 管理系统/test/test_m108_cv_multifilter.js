/* ============================================================
 * test_m108_cv_multifilter.js — M1-108 清单转换「调整产线」筛选改造
 * 覆盖：表头🔎整体筛选（枚举数量+搜索+多选+全选/清空）、对标分拣打包的多条件区
 *       （字段+9运算符+值、全部满足/任一满足、收起、防抖不丢焦点）、
 *       与顶部快捷筛选共存、统计与导出口径不变、切页清理。
 * 运行：node test/test_m108_cv_multifilter.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

const CSV = [
  '单元柜名称,模块名称,板件名称,长度,宽度,厚度,数量,颜色,材质,纹理,订单号,板件条码,成品长度,成品宽度,前封边,后封边,左封边,右封边',
  '柜A,模块1,板件A,800,600,18,1,VECO705,免漆多层板,竖纹,M108-1,M108-001,780,580,1,1,1,1',
  '柜A,模块1,板件B,2500,600,18,1,麦烫系列,免漆欧松板,横纹,M108-1,M108-002,2480,580,1,1,1,1',
  '柜B,模块2,板件C,1200,400,22,2,VECO705,混油实木芯,无纹理,M108-1,M108-003,1180,380,1,1,1,1',
  '柜B,模块2,板件D,300,300,18,1,,免漆多层板,竖纹,M108-1,M108-004,280,280,1,1,1,1',
].join('\n');

(async () => {
  console.log('=== M1-108 清单转换多条件筛选 + 表头整体筛选 ===');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 184, '前端版本 ' + ver + ' 防缓存');
  ok(css.includes('.cv-th-filter') && css.includes('.pk-filter')
    && css.includes('#cv-distov .cv-dist-item input[type=checkbox] { width:auto'),
    '表头筛选按钮、多条件栏与弹窗复选框宽度修复样式就位');

  const errors = [];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push(e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  global.window.XLSX = global.XLSX;
  const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  global.window.ConvertEngine = CE;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(dom.window);
  global.fetch = async p => {
    if (p === '/api/convert/settings') return { ok: true, json: async () => ({ rules: null }) };
    return { ok: true, json: async () => ({}) };
  };
  const CP = require(path.join(ROOT, 'public/js/convert-page.js'));
  const mainEl = document.getElementById('main');
  await CP.open(mainEl, { role: 'admin', username: 'admin' });
  const base = CE.run({ text: CSV });
  const N = base.recs.length;
  const file = new dom.window.File([CSV], 'm108.csv', { type: 'text/csv' });
  const ev = new dom.window.Event('drop', { bubbles: true });
  ev.dataTransfer = { files: [file] };
  mainEl.dispatchEvent(ev);
  for (let i = 0; i < 60 && mainEl.querySelectorAll('#cv-tbody tr[data-ri]').length < N; i++) await sleep(30);
  const rows = () => mainEl.querySelectorAll('#cv-tbody tr[data-ri]').length;
  const setVal = (inp, v) => { inp.value = v; inp.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
  const setSel = (sel, v) => { sel.value = v; sel.dispatchEvent(new dom.window.Event('change', { bubbles: true })); };
  const addCond = (field, op, val) => {
    const box = mainEl.querySelector('#cv-filterbox');
    const idx0 = box.querySelectorAll('.pk-frow').length;
    box.querySelector('[data-cadd]').click();
    const row = () => mainEl.querySelectorAll('#cv-filterbox .pk-frow')[idx0];
    setSel(row().querySelector('select[data-ck="field"]'), field);
    setSel(row().querySelector('select[data-ck="op"]'), op);
    const vi = row().querySelector('input[data-ck="val"]');
    if (val != null && vi) setVal(vi, val);
  };

  ok(N === 4 && rows() === 4, '自造 CSV 载入 ' + N + ' 块板件');
  ok(!mainEl.querySelector('select[data-cfop]') && !mainEl.querySelector('input[data-cfval]'),
    '旧首行逐列筛选框已移除');
  const fBtn = mainEl.querySelector('#cv-thead button[data-cvfilter]');
  ok(mainEl.querySelectorAll('#cv-thead button[data-cvfilter]').length === mainEl.querySelectorAll('#cv-thead th[data-col]').length
    && !!fBtn.querySelector('svg') && !fBtn.textContent.includes('🔎'),
    '每列表头旁均有漏斗图标整体筛选按钮（非放大镜）');
  ok(!!mainEl.querySelector('#cv-morefilter') && mainEl.querySelector('#cv-filterbox').style.display === 'none',
    '多条件筛选区默认收起，可点「🔽 更多筛选」展开');

  /* 1. 展开多条件区，运算符齐全 */
  mainEl.querySelector('#cv-morefilter').click();
  ok(mainEl.querySelector('#cv-filterbox').style.display !== 'none' && mainEl.querySelector('#cv-morefilter').textContent.includes('收起筛选'),
    '点「更多筛选」展开，按钮变「▲ 收起筛选」');
  mainEl.querySelector('#cv-filterbox [data-cadd]').click();
  const ops = [...mainEl.querySelectorAll('#cv-filterbox select[data-ck="op"] option')].map(o => o.value);
  ok(ops.join(',') === '>=,>,<=,<,==,contains,notcontains,empty,notempty',
    '运算符含图4 全集：≥ > ≤ < = 包含 不含 为空 非空');
  const fields = [...mainEl.querySelectorAll('#cv-filterbox select[data-ck="field"] option')].map(o => o.value);
  ok(fields.includes('材质') && fields.includes('长度') && fields.includes('颜色') && fields.includes('开料去向'),
    '字段下拉含结果表全部可见列（含开料去向）');
  mainEl.querySelector('#cv-filterbox [data-clear]').click();

  /* 2. 多条件 AND / OR */
  addCond('材质', 'contains', '免漆');
  addCond('长度', '>', '1000');
  await sleep(360);
  const andExpect = base.recs.filter(x => String(x.std['材质'] || '').includes('免漆') && (x.cutL + x.offL) > 1000).length;
  ok(rows() === andExpect && andExpect === 1, '全部满足（材质含免漆 且 开料长度>1000）命中 ' + andExpect + ' 块');
  mainEl.querySelector('#cv-filterbox [data-clogic="or"]').click();
  await sleep(20);
  const orExpect = base.recs.filter(x => String(x.std['材质'] || '').includes('免漆') || (x.cutL + x.offL) > 1000).length;
  ok(rows() === orExpect && orExpect > andExpect, '任一满足切到并集 ' + orExpect + ' 块');
  ok(mainEl.querySelector('#cv-filtercount').textContent.includes('/ ' + N + ' 块'),
    '筛选只改显示行，总数仍为 ' + N + ' 块（统计/导出口径不变）');
  mainEl.querySelector('#cv-filterbox [data-clear]').click();
  ok(rows() === N && mainEl.querySelectorAll('#cv-filterbox .pk-frow').length === 0, '「重置」清掉全部条件恢复全量');

  /* 3. 输入防抖 + 不丢焦点 + 为空/非空 */
  addCond('颜色', 'contains', '');
  const valInp = mainEl.querySelector('#cv-filterbox input[data-ck="val"]');
  valInp.focus();
  for (const v of ['V', 'VE', 'VEC', 'VECO', 'VECO7']) { setVal(valInp, v); await sleep(20); }
  ok(rows() === N && document.activeElement === valInp, '连续打字 300ms 防抖期间不重绘、焦点不丢');
  setVal(valInp, 'VECO705');
  await sleep(360);
  const veExpect = base.recs.filter(x => String(x.std['颜色'] || '').includes('VECO705')).length;
  ok(rows() === veExpect && document.activeElement === valInp, '停顿后筛选生效且焦点仍在输入框');
  mainEl.querySelector('#cv-filterbox [data-clear]').click();
  addCond('颜色', 'empty', null);
  await sleep(20);
  ok(rows() === base.recs.filter(x => !String(x.std['颜色'] || '').trim()).length && !mainEl.querySelector('#cv-filterbox input[data-ck="val"]'),
    '「为空」条件不显示值输入框并正确筛出空值行');
  mainEl.querySelector('#cv-filterbox [data-clear]').click();

  /* 4. 收起筛选（条件仍生效） */
  addCond('材质', 'contains', '混油');
  await sleep(360);
  const mixN = rows();
  mainEl.querySelector('#cv-morefilter').click();
  ok(mainEl.querySelector('#cv-filterbox').style.display === 'none' && rows() === mixN,
    '收起筛选区后条件仍生效（' + mixN + ' 块），按钮显示条件数');
  ok(mainEl.querySelector('#cv-morefilter').textContent.includes('(1)'), '收起时按钮提示仍有 1 条条件');
  mainEl.querySelector('#cv-morefilter').click();
  mainEl.querySelector('#cv-filterbox [data-clear]').click();

  /* 5. 表头🔎整体筛选：枚举数量 + 搜索 + 全选/清空 + 多选 */
  mainEl.querySelector('#cv-thead button[data-cvfilter="颜色"]').click();
  const ov = document.getElementById('cv-distov');
  const colors = new Set(base.recs.map(x => String(x.std['颜色'] || '').trim() || '(空)'));
  ok(!!ov && ov.textContent.includes('共 ' + colors.size + ' 种') && ov.textContent.includes('板件筛选'),
    '「板件筛选」弹窗列出颜色 ' + colors.size + ' 种取值');
  const texts = [...ov.querySelectorAll('.cv-dv-text')].map(el => el.textContent.trim());
  ok(ov.querySelectorAll('.cv-dist-item').length === colors.size && texts.length === colors.size
    && texts.every(Boolean) && new Set(texts).size === colors.size,
    '每种取值的文本正常显示（不被复选框撑没），且与列内实际取值一一对应：' + texts.join(' / '));
  /* M1-112 全选只作用于当前搜索结果：搜「VECO」→ 全选 → 只勾 1 种 → 确认只显示该种 */
  ov.querySelector('#cv-dist-kw').value = 'VECO';
  ov.querySelector('#cv-dist-kw').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const allck = ov.querySelector('#cv-dist-allck');
  allck.checked = true;
  allck.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  ok(ov.querySelectorAll('input[data-dv]:checked').length === 1
    && [...ov.querySelectorAll('.cv-dist-item')].filter(el => el.style.display !== 'none').length === 1,
    '搜索过滤后点「全选」只勾选可见取值（不再把隐藏项一起勾上导致变成不筛）');
  ov.querySelector('#cv-dist-ok').click();
  await sleep(20);
  const veExpect2 = base.recs.filter(x => String(x.std['颜色'] || '').trim() === 'VECO705').length;
  ok(rows() === veExpect2, '搜「VECO」→ 全选 → 确认 = 只显示 VECO705 的板件（' + veExpect2 + ' 块）');

  /* M1-112b 用户实际路径：弹窗默认全勾 → 搜索「麦烫」→ 不匹配项自动取消勾选 → 直接确认 = 只显示匹配板件 */
  mainEl.querySelector('#cv-thead button[data-cvfilter="颜色"]').click();
  document.getElementById('cv-distov').querySelector('#cv-dist-reset').click();   /* 先清掉上一步的 VECO705 条件，回到未筛选 */
  await sleep(20);
  mainEl.querySelector('#cv-thead button[data-cvfilter="颜色"]').click();
  const ovA = document.getElementById('cv-distov');
  ok(ovA.querySelectorAll('input[data-dv]:checked').length === colors.size, '弹窗默认全勾（未筛选状态）');
  ovA.querySelector('#cv-dist-kw').value = '麦烫';
  ovA.querySelector('#cv-dist-kw').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await sleep(20);
  const checkedAfter = [...ovA.querySelectorAll('input[data-dv]:checked')].map(c => c.getAttribute('data-dv'));
  ok(checkedAfter.join(',') === '麦烫系列',
    '搜索「麦烫」后不匹配的取值自动取消勾选，只剩：' + checkedAfter.join('/'));
  ovA.querySelector('#cv-dist-ok').click();
  await sleep(20);
  const mtExpect = base.recs.filter(x => String(x.std['颜色'] || '').trim() === '麦烫系列').length;
  ok(rows() === mtExpect && mtExpect > 0, '搜索后直接确认 = 只显示「麦烫系列」板件（' + mtExpect + ' 块），不再变成不筛选');
  ok(!!ov.querySelector('#cv-dist-allck') && !!ov.querySelector('#cv-dist-reset'),
    '弹窗含全选复选框与「↺ 取消筛选」按钮');
  setSel(ov.querySelector('#cv-dist-kw'), '');
  ov.querySelector('#cv-dist-kw').value = 'VECO';
  ov.querySelector('#cv-dist-kw').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  ok([...ov.querySelectorAll('.cv-dist-item')].filter(el => el.style.display !== 'none').length === 1,
    '弹窗内搜索取值即时过滤');
  ov.querySelector('#cv-dist-kw').value = '';
  ov.querySelector('#cv-dist-kw').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  ov.querySelector('#cv-dist-none').click();
  const items = [...ov.querySelectorAll('.cv-dist-item input[data-dv]')];
  items[0].checked = true; items[1].checked = true;
  ov.querySelector('#cv-dist-ok').click();
  await sleep(20);
  const v0 = items[0].getAttribute('data-dv'), v1 = items[1].getAttribute('data-dv');
  const pickExpect = base.recs.filter(x => [v0, v1].includes(String(x.std['颜色'] || '').trim() || '(空)')).length;
  ok(rows() === pickExpect && mainEl.querySelectorAll('#cv-filterbox .pk-frow').length === 1,
    '勾选 2 种颜色确认后精确筛选 ' + pickExpect + ' 块，并自动生成一条「＝」条件');
  /* 重新打开弹窗：已勾选状态正确；全选=清除该列条件 */
  mainEl.querySelector('#cv-thead button[data-cvfilter="颜色"]').click();
  const ov2 = document.getElementById('cv-distov');
  ok(ov2.querySelectorAll('input[data-dv]:checked').length === 2, '再次打开弹窗回显已勾选的 2 种取值');
  const allck2 = ov2.querySelector('#cv-dist-allck');
  allck2.checked = true;
  allck2.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  ov2.querySelector('#cv-dist-ok').click();
  ok(rows() === N && mainEl.querySelectorAll('#cv-filterbox .pk-frow').length === 0,
    '全选全部取值后确认 = 自动清除该列筛选，恢复全量');

  /* 「↺ 取消筛选」按钮直接清掉该列条件 */
  mainEl.querySelector('#cv-thead button[data-cvfilter="颜色"]').click();
  const ov3 = document.getElementById('cv-distov');
  ov3.querySelector('#cv-dist-none').click();
  ov3.querySelectorAll('.cv-dist-item input[data-dv]')[0].checked = true;
  ov3.querySelector('#cv-dist-ok').click();
  await sleep(20);
  const beforeReset = rows();
  mainEl.querySelector('#cv-thead button[data-cvfilter="颜色"]').click();
  document.getElementById('cv-distov').querySelector('#cv-dist-reset').click();
  ok(beforeReset < N && rows() === N, '「↺ 取消筛选」一键清掉该列条件恢复全量');

  /* 6. 切页清理弹窗（M1-93 防护） */
  mainEl.querySelector('#cv-thead button[data-cvfilter="颜色"]').click();
  ok(!!document.getElementById('cv-distov'), '弹窗打开中');
  CP.leave();
  ok(!document.getElementById('cv-distov'), '切页 leave() 自动清理整体筛选弹窗');

  ok(errors.length === 0, '全过程零报错：' + (errors.join(' | ') || '无'));
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
