/* ============================================================
 * test_m43_packui.js — 分拣打包扫码页车间优化 jsdom 测试（M1-43）
 * 1) 固定列：扫码页表头勾选列 pk-fix-l / 操作列 pk-fix-r + 表体单元格同步
 * 2) 已扫行高亮：部分计入= pk-hl-part，全部计入= pk-hl-full，数量列显示 已计/总数
 * 3) 扫码记录/本捆标题行数量（pk-entcount / pk-draftcount）+ 扫码记录「-1」
 * 4) 大字提示条 setBanner（ok/err/warn）
 * 5) 语音播报模板 voiceTemplate（默认值/可配/占位符替换）
 * 运行：node test/test_m43_packui.js（需 npm i jsdom）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

/* ---------- jsdom 环境 + 加载 packing-page.js ---------- */
const dom = new JSDOM('<!doctype html><html><body><div id="main"></div></body></html>', {
  url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
});
const w = dom.window;
w.FMS_FE_VERSION = 'test';
const calls = [];   // 记录 fetch 调用（method+url+body）
w.fetch = async (url, init) => {
  init = init || {};
  const method = init.method || 'GET';
  calls.push({ method, url: String(url), body: init.body || '' });
  if (String(url).indexOf('/panels') >= 0) {
    return { ok: true, status: 200, json: async () => ({ panels: panelsData, bundles: bundleData, meta: { locked: 0, order_name_src: '测试单' } }) };
  }
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
};
w.eval(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'packing-page.js'), 'utf8'));
const PP = w.PackingPage;
const T = PP._test;

/* ---------- 测试数据 ---------- */
function P(id, over) {
  return Object.assign({
    id, pid: String(100 + id), panel_no: String(id), name: '板件' + id, cabinet: '柜A', module: '模块A',
    material: '多层板', color: '白', grain: '', note: '', L: 800, W: 400, T: '18',
    qty: 2, packed_qty: 0, status: '待打包', finish_l: 780, finish_w: 380,
    qrcode: String(3256500000 + id), barcode: '', src_json: '{}',
  }, over || {});
}
const panelsData = [
  P(1, { name: '竖隔板01' }),
  P(2, { name: '底板01', qty: 1 }),
  P(3, { name: '顶板01', qty: 3 }),
];
const bundleData = [
  { id: 11, bundle_no: 6, panels_json: JSON.stringify([{ panelId: 3, panelNo: '3', name: '顶板01', qtyIn: 1 }]) },
];
const mainEl = w.document.getElementById('main');

/* ===== 1. renderScan 结构：大字提示条/标题计数/固定列表头 ===== */
console.log('=== 1. 扫码页结构（提示条/标题计数/固定列） ===');
{
  T.setState({ panels: panelsData, bundles: bundleData, meta: { locked: 0, order_name_src: '测试单' }, order: { customer: '测试' }, draft: null, main: mainEl });
  T.renderScan(mainEl);
  ok(!!w.document.getElementById('pk-scanbanner'), '扫码结果大字提示条容器存在');
  ok(!!w.document.getElementById('pk-entcount'), '扫码记录标题行数量节点存在');
  ok(!!w.document.getElementById('pk-draftcount'), '本捆标题行数量节点存在');
  ok(!!w.document.getElementById('pk-packerlist'), '打包人 datalist（历史建议）存在');
  const thChk = w.document.querySelector('#pk-ptbl thead th[data-colw="__chk"]');
  const thR = w.document.querySelector('#pk-ptbl thead th[data-colw="__ops"]');
  ok(!thChk, '扫码页表头无勾选列（勾选框已移除）');
  ok(thR && thR.classList.contains('pk-fix-r'), '表头操作列整列固定右侧（pk-fix-r）');
}

/* ===== 2. 行高亮 + 数量列 已计/总数 + 表体固定列单元格 ===== */
console.log('=== 2. 已扫行高亮 + 数量列 已计/总数 ===');
{
  /* 草稿：板件1 计入 1/2（部分），板件2 计入 1/1（全部） */
  T.setState({ draft: { id: 99, bundle_no: 0, panels_json: JSON.stringify([{ panelId: 1, qtyIn: 1 }, { panelId: 2, qtyIn: 1 }]) } });
  T.renderPending();
  const rows = {};
  mainEl.querySelectorAll('#pk-ptbl tbody tr[data-id]').forEach(tr => { rows[tr.getAttribute('data-id')] = tr; });
  ok(!!rows['1'], '待打包列表渲染出板件1');
  ok(rows['1'].classList.contains('pk-hl-part'), '板件1 部分计入 → 浅黄行（pk-hl-part）');
  ok(rows['2'].classList.contains('pk-hl-full'), '板件2 全部计入 → 深橙行（pk-hl-full）');
  ok(!rows['3'].className, '板件3 未扫 → 无高亮');
  const qtyCell1 = rows['1'].children[8];   // 默认列第 9 个数据列前有勾选框；数量列在 qty 位置
  /* 直接按列定义位置找：勾选(0) + area(1) name(2) L(3) W(4) T(5) qty(6) qrcode(7) note(8) ops(9) */
  ok(rows['1'].children[5].textContent === '1/2', '板件1 数量列显示 已计/总数 = 1/2');
  ok(rows['2'].children[5].textContent === '1/1', '板件2 数量列显示 1/1');
  ok(rows['3'].children[5].textContent === '3', '板件3 未扫数量列显示总数 3');
  ok(!rows['1'].querySelector('input[type="checkbox"]'), '行内无勾选框');
  ok(rows['1'].lastElementChild.classList.contains('pk-fix-r') && rows['1'].lastElementChild.textContent.indexOf('计入') >= 0, '操作列单元格固定右侧且含「计入」链接');
  /* 草稿全部计入后变深橙 */
  T.setState({ draft: { id: 99, bundle_no: 0, panels_json: JSON.stringify([{ panelId: 1, qtyIn: 2 }]) } });
  T.renderPending();
  ok(mainEl.querySelector('#pk-ptbl tbody tr[data-id="1"]').classList.contains('pk-hl-full'), '板件1 计满 2/2 → 深橙行');
}

/* ===== 3. 扫码记录/本捆标题计数 + 「-1」 ===== */
console.log('=== 3. 扫码记录数量 + 本捆数量 + 单条 -1 ===');
(async () => {
  T.setState({
    draft: { id: 99, bundle_no: 0, panels_json: JSON.stringify([{ panelId: 1, qtyIn: 2 }, { panelId: 2, qtyIn: 1 }]) },
    scanEntries: [{ panelId: 1, code: '3256500001', name: '竖隔板01', count: 2 }, { panelId: 2, code: '3256500002', name: '底板01', count: 1 }],
  });
  T.renderEntries();
  T.renderDraft();
  const ent = w.document.getElementById('pk-entcount').textContent;
  ok(ent.indexOf('3') >= 0 && ent.indexOf('2') >= 0, '扫码记录标题显示 已扫 3 块 · 2 种（实际「' + ent.trim() + '」）');
  const dc = w.document.getElementById('pk-draftcount').textContent;
  ok(dc.indexOf('3') >= 0, '本捆标题显示 共 3 块（实际「' + dc.trim() + '」）');
  const dec = w.document.querySelector('#pk-entries a[data-dec="1"]');
  ok(!!dec, '扫码记录每条带「-1」按钮');
  calls.length = 0;
  await T.decEntry(1);
  const put = calls.find(c => c.method === 'PUT' && c.url.indexOf('/api/bundles/99') >= 0);
  ok(!!put && put.body.indexOf('"qtyIn":1') >= 0 && put.body.indexOf('"panelId":1') >= 0, '点「-1」→ PUT 草稿捆移除 1 件（panelId=1, qtyIn=1）');
  const ent2 = w.document.getElementById('pk-entcount').textContent;
  ok(ent2.indexOf('2') >= 0 && ent2.indexOf('2 种') >= 0, '减 1 后标题数量同步为 已扫 2 块 · 2 种');
})();

/* ===== 4. 大字提示条 ===== */
console.log('=== 4. 扫码结果大字提示条 ===');
{
  T.setBanner('ok', '✔ <b>竖隔板01</b> 已计入');
  const b = w.document.getElementById('pk-scanbanner');
  ok(b.style.display === 'block' && b.className.indexOf('pk-banner-ok') >= 0, '成功提示：绿底 pk-banner-ok 可见');
  T.setBanner('err', '✖ 没有匹配的板件');
  ok(b.className.indexOf('pk-banner-err') >= 0 && b.textContent.indexOf('没有匹配') >= 0, '失败提示：红底 pk-banner-err');
  T.setBanner('warn', '↩ 已撤销');
  ok(b.className.indexOf('pk-banner-warn') >= 0, '警示提示：黄底 pk-banner-warn');
  T.setBanner(null, '');
  ok(b.style.display === 'none', '清空提示后隐藏');
}

/* ===== 5. 语音播报模板 ===== */
console.log('=== 5. 语音播报模板（系统设置可配） ===');
{
  ok(T.voiceTemplate() === '{柜体}，{名称}', '默认模板 = {柜体}，{名称}');
  T.setState({ settings: { voice_template: '{柜体}，{名称}，{板件备注}，本捆已扫{本捆累计}块' } });
  ok(T.voiceTemplate().indexOf('{本捆累计}') >= 0, '设置可覆盖模板');
  /* 占位符替换（buildSpeakText 纯函数）：字段来源 = 清单行 */
  T.setState({
    draft: { id: 99, bundle_no: 0, panels_json: JSON.stringify([{ panelId: 1, qtyIn: 2 }, { panelId: 2, qtyIn: 1 }]) },
    settings: { voice_template: '{柜体}，{名称}，{板件备注}，{数量}，本捆已扫{本捆累计}块' },
  });
  const p1 = panelsData[0];
  ok(T.buildSpeakText(p1, 1) === '柜A，竖隔板01，，1，本捆已扫3块', '占位符替换：柜体/名称/数量/本捆累计正确，空板件备注留空段');
  const pNote = Object.assign({}, p1, { note: '对纹1', cabinet: '' });
  ok(T.buildSpeakText(pNote, 1) === '竖隔板01，对纹1，1，本捆已扫3块', '柜体为空自动跳过 + 板件备注「对纹1」念出');
  /* 占位符替换走 speakPanel（speechSynthesis 在 jsdom 不存在 → speak 静默跳过，只验证不抛错） */
  let threw = false;
  try { T.renderScan(mainEl); } catch (e) { threw = true; }
  ok(!threw, '语音关闭/不支持时扫码页渲染不报错（jsdom 无 speechSynthesis）');
  T.setState({ settings: { voice_template: '' } });
  ok(T.voiceTemplate() === '', '模板可留空（只响蜂鸣）');
}

/* ===== 6. 捆包标签改版：区域大数字 + 成品尺寸（M1-49） ===== */
console.log('=== 6. 捆包标签：区域大数字 + 成品尺寸 + Excel 区域汇总 ===');
{
  const mkB = (bn, items) => ({ id: bn, bundle_no: bn, panels_json: JSON.stringify(items) });
  const single = mkB(5, [{ panelId: 1, area: '003沙发背景', name: '收口条', L: 2468, W: 68, T: 18, qtyIn: 1 }]);
  const mixed = mkB(6, [
    { panelId: 2, area: '003沙发背景', name: 'a', L: 1, W: 1, T: 18, qtyIn: 1 },
    { panelId: 2, area: '005过道衣柜', name: 'b', L: 1, W: 1, T: 18, qtyIn: 2 },
    { panelId: 2, area: '008主卧衣柜', name: 'c', L: 1, W: 1, T: 18, qtyIn: 1 },
  ]);
  ok(T.bundleAreaDigits(single) === '3', '单区域：003沙发背景 → 大数字 3');
  ok(T.bundleAreaDigits(mixed) === '3|5|8', '混区域：003/005/008 → 3|5|8');
  ok(T.bundleAreaDigits(mkB(7, [{ area: '沙发背景', qtyIn: 1 }])) === '', '无数字前缀区域 → 不印大数字');
  ok(T.bundleAreaDigits(mkB(8, [{ area: '010门板', qtyIn: 1 }, { area: '2护墙', qtyIn: 1 }])) === '10|2', '前导零去掉（010→10）');
  /* 包数=捆号本身（业务真源），单捆打印/任意子集打印都正确（不能取打印列表下标） */
  T.setState({ panels: [], meta: { order_name_src: '测试单' }, order: { order_no: '261207-209' } });
  const oneOnly = T.bundleLabelPayloads([mkB(5, [{ area: '003沙发背景', qtyIn: 1 }])]);
  ok(oneOnly[0].packNo === 5, '单捆打印 B005 → 包数「第5包」（不再错误显示第1包）');
  const subset = T.bundleLabelPayloads([mkB(3, [{ area: 'a', qtyIn: 1 }]), mkB(7, [{ area: 'b', qtyIn: 1 }])]);
  ok(subset[0].packNo === 3 && subset[1].packNo === 7, '任意子集打印 → 包数=各自捆号（B003/B007）');
  /* 尺寸：优先最新板件行 finish_l/finish_w，回退快照 finishL/finishW，再回退开料 L×W */
  T.setState({
    panels: [
      P(1, { finish_l: 2440, finish_w: 40 }),
    ],
    draft: null,
  });
  const rows1 = T.bundleRowsOf(single);
  ok(rows1[0].size === '2440×40', '尺寸=成品长×宽（来自最新板件行 2440×40，不再是开料尺寸）');
  const rows2 = T.bundleRowsOf(mkB(9, [{ panelId: 999, finishL: 2400, finishW: 50, L: 2468, W: 68, T: 18, qtyIn: 1 }]));
  ok(rows2[0].size === '2400×50', '板件行缺失时回退快照 finishL/finishW');
  const rows3 = T.bundleRowsOf(mkB(10, [{ panelId: 999, L: 2468, W: 68, T: 18, qtyIn: 1 }]));
  ok(rows3[0].size === '2468×68', '连快照都没有时回退开料 L×W');
  /* Excel 区域汇总 sheet */
  let captured = null;
  const XLSXMock = {
    utils: {
      aoa_to_sheet: aoa => ({ aoa }),
      book_new: () => ({}),
      book_append_sheet: (wb, ws, name) => { captured = captured || {}; captured[name] = ws.aoa; },
    },
    writeFile: () => { },
  };
  w.XLSX = XLSXMock;
  T.setState({
    panels: [],
    bundles: [mkB(1, [{ area: '003沙发背景', qtyIn: 2 }, { area: '005过道衣柜', qtyIn: 1 }]), mkB(3, [{ area: '003沙发背景', qtyIn: 3 }])],
    order: { order_no: '261207-209' },
    meta: { order_name_src: '测试单' },
  });
  T.exportPackingList();
  ok(captured && captured['打包清单'], '原「打包清单」sheet 保留');
  const s2 = captured && captured['区域汇总'];
  ok(!!s2, 'Excel 新增「区域汇总」sheet');
  if (s2) {
    ok(s2[0].length === 1 && String(s2[0][0]).indexOf('测试单') >= 0, '区域汇总首行=订单名标题（26-12508 同款格式）');
    ok(s2[1].join(',') === '区域,包数,捆号（第几包）,板件件数', '表头：区域/包数/捆号（第几包）/板件件数');
    const r003 = s2.find(r => r[0] === '003沙发背景'), r005 = s2.find(r => r[0] === '005过道衣柜');
    ok(r003 && r003[1] === 2 && r003[2] === 'B001、B003' && r003[3] === 5, '003沙发背景：2 包（B001、B003）5 件');
    ok(r005 && r005[1] === 1 && r005[2] === 'B001' && r005[3] === 1, '005过道衣柜：1 包（混区域捆各计 1 包）');
  }
  delete w.XLSX;
}

/* ===== 7. 捆包标签打印模板守护（2026-12-22 定稿：正中央细线空心水印 + 明细每页显示） ===== */
console.log('=== 7. 捆包标签打印模板守护 ===');
{
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'js', 'packing-page.js'), 'utf8');
  ok(src.includes(".label{width:' + W + 'mm;height:' + H + 'mm;border:0.4mm solid #000;padding:' + pad + 'mm;display:flex;flex-direction:column;overflow:hidden;page-break-after:always;break-after:page;position:relative;}"),
    '.label 带 position:relative（页码锚定到标签）');
  ok(/\.wm\{position:absolute;left:50%;top:50%;transform:translate\(-50%,-50%\).*z-index:3/.test(src),
    '大数字=正中央绝对居中水印（left/top 50% + translate），z-index 3 压在文字上层');
  ok(src.indexOf('big-wrap') < 0 && src.indexOf('ar-r') < 0 && src.indexOf('class="wm"') >= 0,
    '旧右侧格/big-wrap 已移除，水印 SVG 在外层生成');
  ok(src.indexOf('(b.wm?b.wm.svg:"")') >= 0,
    '水印 SVG 真正插入 pages.push（修复旧版只生成不用、实际印实心字的隐患）');
  ok(src.indexOf('fill="none" stroke="#000"') >= 0 && src.indexOf('stroke-width="2"') >= 0 && src.indexOf('font-size="130"') >= 0,
    '水印=纯黑细线空心（字号130 单位、线宽2 单位≈1.5% 字号，板件标签同款）');
  ok(src.indexOf('maxW * 130 / vw') >= 0 && src.indexOf('Math.min(maxH, maxW * 130 / vw)') >= 0 && src.indexOf('Math.max(6,') < 0,
    '整串宽度硬约束等比缩、无缩放下限（再长也不会出框）');
  ok(src.indexOf("(4 * f).toFixed(1)") >= 0 && /id="mMulti"/.test(src) && /id="mSingle"/.test(src),
    '测量模板（单页+多页）都预留 4mm 行给「明细」页码');
  const pg = src.match(/\.pgno\{[^}]*\}/);
  ok(pg && pg[0].indexOf('background') < 0 && /color:#000/.test(pg[0]) && pg[0].indexOf('position:absolute') < 0,
    '明细页码无白底垫片、保持纯黑且非绝对定位（不会撑出标签）');
  ok(/th\{background:rgba\(240,240,240,0\.45\);\}/.test(src),
    '表头底色半透明');
  ok(pg && /height:' \+ \(4 \* f\)\.toFixed\(1\) \+ 'mm/.test(pg[0]) && /margin-top:auto/.test(pg[0]) && /justify-content:flex-end/.test(pg[0]),
    '明细页码=文档流内 4mm 右对齐行 + margin-top:auto 紧贴标签最底部（与测量预留同高，不压条码不出框）');
  ok(src.indexOf('var pgap=') < 0 && src.indexOf('+"</tbody></table>"+("<div class=') >= 0,
    '打印输出表格后直接跟页码行（无重复空行把内容顶出标签）');
  ok(src.indexOf('明细 "+(pi+1)+"/"+bPages+"</div>")') >= 0 && src.indexOf('bPages>1?"<div class=\\"pgno\\">明细') < 0,
    '明细 x/y 每页都显示（含单页 1/1），无条件渲染在右下角，包数行不带明细');
  ok(src.indexOf('var tLong=""') >= 0 && src.indexOf('document.getElementById("tMulti").textContent=tLong||"X"') >= 0 &&
    src.indexOf('document.getElementById("tSingle").textContent=tLong||"X"') >= 0 && src.indexOf('Math.ceil(1*96/25.4)') >= 0,
    '测量模板填最长真实标题（修旧版占位X少算一行标题高度致页码出框）+ 1mm 安全余量（一页尽量多放）');
  ok(src.indexOf('function packRows(hs,avail)') >= 0 && src.indexOf('b._hs=hs.slice') >= 0 &&
    src.indexOf('var sizes=s1.length===1?s1:packRows(hs,availMulti)') >= 0,
    '逐行量真实高度 + 逐捆贪心装箱填满每页（替代最长行高×行数粗算，不留多余空白）');
}

/* ===== 8. 水印缩放数值验证：绝不出标签（直接调用 bundleWatermark 纯函数） ===== */
console.log('=== 8. 水印缩放数值验证（宽度硬约束）===');
{
  const bm = T.bundleWatermark;
  const avail = (W) => W - 10 * (Math.min(W, 100) / 100);
  // 单区域 / 混区域 / 极端长串：宽度必须 ≤ 可用宽，高度必须 ≤ 上限，且整串等比
  [['9', 100, 100], ['5|11', 100, 100], ['1|2|3|4|5|6|7|8|9|10', 100, 100],
   ['9', 150, 100], ['5|11|3|7|9|2|8|4|6|10', 100, 100]].forEach(([num, W, H]) => {
    const r = bm(num, W, H);
    ok(r && r.wmm <= avail(W) + 0.01 && r.hmm <= 67 * (Math.min(W, H) / 100) + 0.01,
      '[' + num + '] ' + W + '×' + H + 'mm：宽 ' + r.wmm + 'mm ≤ 可用 ' + avail(W).toFixed(1) + 'mm、高 ' + r.hmm + 'mm ≤ 上限（不出框）');
    ok(Math.abs(r.wmm / r.hmm - r.vw / 130) < 0.02,
      '[' + num + '] 整串等比（宽高比=viewBox 比例，不拉伸变形）');
  });
  // 超长串：串越长高度越小（整串等比缩），但宽度始终锁在可用宽附近
  const s1 = bm('9', 100, 100), s5 = bm('5|11', 100, 100), s21 = bm('5|11|3|7|9|2|8|4|6|10', 100, 100);
  ok(s1.hmm >= s5.hmm && s5.hmm >= s21.hmm,
    '字符越多水印越扁（整串等比缩），符合预期');
  ok(s21.wmm <= avail(100) + 0.01 && s21.wmm > avail(100) - 1,
    '21 字符极端串宽度锁死在可用宽上限（' + s21.wmm + 'mm ≈ ' + avail(100).toFixed(1) + 'mm）');
  ok(!bm('', 100, 100) && s1.svg.indexOf('stroke-width="2"') >= 0,
    '空区域不水印；有区域时 SVG 为细线空心');
}

/* ---------- 汇总 ---------- */
setTimeout(() => {
  console.log('\n===== 结果：' + pass.length + ' 过 / ' + fail.length + ' 败 =====');
  if (fail.length) { console.log('失败项：\n - ' + fail.join('\n - ')); process.exit(1); }
  process.exit(0);
}, 50);
