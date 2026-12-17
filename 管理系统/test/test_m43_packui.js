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

/* ---------- 汇总 ---------- */
setTimeout(() => {
  console.log('\n===== 结果：' + pass.length + ' 过 / ' + fail.length + ' 败 =====');
  if (fail.length) { console.log('失败项：\n - ' + fail.join('\n - ')); process.exit(1); }
  process.exit(0);
}, 50);
