/* ============================================================
 * test_m70_ui_freeze.js — 冻结详情列 + 地址截断 + 帮助浮层 + 设置 tab + 分拣打包优化
 * （纯前端显示层，零后端/零引擎改动；SAW 链不受影响）
 * 运行：node test/test_m70_ui_freeze.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

async function main() {
  /* ---------- 1. CSS 规则核验 ---------- */
  const css = read('public/css/style.css');
  ok(css.includes('#od-tbl td:nth-child(3) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 300px; }'),
    '订单表地址列（第3列）：单行省略号截断，不再溢出压住设计师列');
  ok(!css.includes('#od-tbl td:nth-child(1), #od-tbl td:nth-child(4), #ns-tbl td:nth-child(1), #ns-tbl td:nth-child(2)'),
    '旧的无截断 nowrap 规则已移除（地址列不再原样裸奔）');
  ok(css.includes('#od-tbl thead th:last-child, #od-tbl tbody td:not([colspan]):last-child { position: sticky; right: 0; }'),
    '订单表「详情」整列冻结：sticky right + colspan 行排除');
  ok(css.includes('#od-tbl thead th:last-child { z-index: 5'), '冻结列表头层级高于吸顶表头与行内容');
  ok(css.includes('#od-tbl tbody tr:nth-child(even) td:not([colspan]):last-child { background: #fbfcfe; }') &&
    css.includes('#od-tbl tbody tr:hover td:not([colspan]):last-child { background: #f0f6ff; }'),
    '冻结列背景与斑马纹/悬停行同步（不露白底）');
  ok(css.includes('#od-wrap { max-height: calc(100vh - 340px); min-height: 320px; overflow: auto; }'),
    '订单表滚动容器自适应视口高度（下滑时表头在容器内保持吸顶）');
  ok(css.includes('#ns-tbl thead th,') || css.includes('#ns-tbl thead th { position: sticky; top: 0; z-index: 3; box-shadow'),
    '开料排版选单表吸顶保留不变');
  ok(css.includes('#ns-wrap { max-height: calc(100vh - 320px); min-height: 320px; overflow: auto; }'),
    '开料排版选单页滚动容器随表头吸顶推广升级（用户确认应用到三模块）');
  ok(css.includes('#pk-list-wrap { max-height: calc(100vh - 340px); min-height: 300px; overflow: auto; }'),
    '分拣打包选单表新增滚动容器 + 表头吸顶前提');
  ok(css.includes('#pk-tbl thead th:last-child, #pk-tbl tbody td:not([colspan]):last-child { position: sticky; right: 0; }'),
    '分拣打包「进入打包」整列冻结');
  ok(css.includes('.pk-progbar i { display: block; height: 100%; background: var(--accent); border-radius: 2px; }'),
    '分拣打包细进度条样式就位');
  ok(css.includes('.st-tab.on { background: var(--accent); color: #fff; font-weight: 600; }'), '系统设置横向 tab 样式就位');
  ok(css.includes('.help-pop.open { display: block; }'), '侧栏帮助浮层样式就位');

  /* ---------- 2. jsdom：帮助浮层交互 ---------- */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; dom.window.confirm = () => true; global.confirm = () => true;
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'settings', 'about'],
      catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }],
    } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-64' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin', 'designer', 'sales', 'workshop', 'packing'] }) };
    if (p === '/api/overwrite-password' || p === '/api/settings/overwrite-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/settings/cnc-cut-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/settings/saw-done-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/aitools/settings') return { ok: true, json: async () => ({ double_kws: '', special_kws: '' }) };
    if (p === '/api/users') return { ok: true, json: async () => ({ users: [] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders: [], statuses: ['已导入'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const t0 = Date.now();
  while (!document.querySelector('.side') && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 50));

  const helpBtn = document.getElementById('help-btn'), helpPop = document.getElementById('help-pop');
  ok(!!helpBtn && !!helpPop, '侧栏底部新增「帮助」入口 + 弹出层');
  ok(helpPop.querySelectorAll('.help-item').length === 2, '帮助浮层含「常见问题 / 使用教程」两项');
  helpBtn.click();
  ok(helpPop.classList.contains('open'), '点帮助 → 浮层展开');
  helpPop.querySelector('.help-item[data-help="faq"]').click();
  const dlg = document.querySelector('.modal.help-dlg');
  ok(!!dlg, '点「常见问题」→ 弹出帮助内容弹窗');
  ok(!!dlg && dlg.textContent.includes('重新导出 SAW') && dlg.textContent.includes('覆盖密码'),
    '常见问题内容覆盖：SAW 重导规则 + 覆盖密码说明');
  if (dlg) dlg.querySelector('#help-ok').click();
  ok(!document.querySelector('.modal.help-dlg'), '「我知道了」可关闭帮助弹窗');

  /* ---------- 3. jsdom：系统设置 tab 化 ---------- */
  const stBtn = document.querySelector('.mi[data-page="settings"]');
  ok(!!stBtn, '侧栏「系统设置」菜单仍在');
  if (stBtn) stBtn.click();
  await new Promise(r => setTimeout(r, 120));
  const tabs = document.querySelectorAll('#st-tabs .st-tab');
  ok(tabs.length === 4, '系统设置出现 4 个横向 tab（密码/角色/关键字/账号）');
  ok(!!document.querySelector('#st-pane-pwd.on'), '默认停在「密码管理」pane');
  ok(document.querySelector('#st-pane-pwd').textContent.includes('电子锯指定完成密码') &&
    document.querySelector('#st-pane-pwd').textContent.includes('重复导入覆盖密码') &&
    document.querySelector('#st-pane-pwd').textContent.includes('雕刻机开料确认密码'),
    '三张密码卡都在「密码管理」pane 内（id 未变，逻辑零改动）');
  const usersTab = document.querySelector('#st-tabs .st-tab[data-pane="users"]');
  if (usersTab) usersTab.click();
  await new Promise(r => setTimeout(r, 30));
  ok(!!document.querySelector('#st-pane-users.on') && !document.querySelector('#st-pane-pwd.on'),
    '点「账号管理」tab → 只显示账号 pane，密码 pane 隐藏');
  ok(document.querySelector('#st-pane-users').textContent.includes('账号管理'), '账号管理卡正常渲染在 pane 内');

  /* ---------- 4. 源码结构核验：订单表 / 分拣打包 ---------- */
  const appSrc = read('public/js/app.js');
  ok(appSrc.includes("'<p class=\"page-sub\">按订单跟踪分流、排版、开料与打包状态"),
    '订单管理页新增灰色副说明（参考界面排版层级）');
  ok(appSrc.includes('<div class="info-bar">表头复选框可全选当前筛选结果'),
    '订单管理提示改为淡蓝信息条（含冻结列/地址悬停说明）');
  const pkSrc = read('public/js/packing-page.js');
  ok(pkSrc.includes("'<div id=\"pk-list-wrap\">' +"), '分拣打包表格包进滚动容器（表头吸顶生效前提）');
  ok(pkSrc.includes("'<select id=\"pk-status\"><option value=\"\">全部状态</option>' +"), '分拣打包新增订单状态下拉筛选');
  ok(pkSrc.includes('stSel.onchange = () => { page = 1; renderPage(); }'), '状态筛选切换回第一页并重绘');
  ok(pkSrc.includes("if (st && o.status !== st) return false;"), '筛选逻辑：状态命中判断');
  ok(pkSrc.includes("'<div class=\"pk-prog' + (v.packed >= v.total ? ' pk-prog-done' : '') + '\">"), '进度单元格=数字+进度条，100% 绿色');
  ok(pkSrc.includes("右侧「进入打包」列固定不动"), '分拣打包冻结列提示文案就位');
  ok(pkSrc.includes("'<p class=\"page-sub\">按订单进入打包工作台"), '分拣打包页新增副说明');

  /* ---------- 5. 版本与红线守卫 ---------- */
  const idx = read('public/index.html');
  ok(/window\.FMS_FE_VERSION = '200m\d+'/.test(idx) && !idx.includes('200m117') && !idx.includes('200m116'), '前端版本号已随迭代递增，旧版本引用清零');
  const libs = ['nesting.js', 'importer.js', 'convert-engine.js', 'verify.js', 'sawexport.js', 'printview.js', 'labeljpg.js', 'pdfgen.js'];
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1];
  ok(!!ver && libs.every(l => idx.includes('/js/lib/' + l + '?v=' + ver)), '全部引擎/导出 lib 引用随版本同步升级（文件本身零改动）');

  /* ---------- 6. M1-70b 修正：表头 sticky 不再被列宽拖拽覆盖 + 推广两模块 ---------- */
  const appSrc2 = read('public/js/app.js');
  const pkSrc2 = read('public/js/packing-page.js');
  const gripGuard = "if (th.ownerDocument.defaultView.getComputedStyle(th).position === 'static') th.style.position = 'relative';";
  ok((appSrc2.match(new RegExp(gripGuard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 3,
    'app.js 三处列宽拖拽：sticky 表头不再被行内 relative 覆盖（订单表「操作」表头/排版选单表头/下发台账表头）');
  ok((pkSrc2.match(new RegExp(gripGuard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 2,
    'packing-page.js 两处列宽拖拽：选单表/板件管理表头吸顶同样修复');
  ok(appSrc2.includes('class="ns-name-line" title="\' + esc(orderNameOf(o)) + \'">\'') && pkSrc2.includes('\'<td title="\' + esc(orderNameOf(o)) + \'">\''),
    '开料排版/分拣打包「订单名」列悬停看全文（title 已加）');
  ok(css.includes('#pk-tbl td:nth-child(2), #ns-tbl td:nth-child(2) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 280px; }'),
    '两模块订单名列单行省略号截断（不越界）');
  ok(css.includes('#ns-wrap { max-height: calc(100vh - 320px); min-height: 320px; overflow: auto; }'),
    '开料排版选单表滚动容器自适应视口（表头吸顶与订单表同款体验）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
