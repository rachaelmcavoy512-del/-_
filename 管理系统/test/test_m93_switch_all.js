/* ============================================================
 * test_m93_switch_all.js — 全模块快速切换防护（清单转换/开料排版/订单详情/系统设置）
 * 验证：① 四模块均有渲染序号与 showPage leave() 作废通知
 *       ② 清单转换/系统设置/订单详情慢接口下快速切页不报错、不覆盖当前页
 * 运行：node test/test_m93_switch_all.js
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

(async () => {
  console.log('=== M1-93 全模块快速切换防护 ===');
  const read = f => fs.readFileSync(path.join(ROOT, 'public/js', f), 'utf8');
  const appSrc = read('app.js'), cvSrc = read('convert-page.js'), nsSrc = read('nesting-page.js');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 159, '前端版本 ' + ver + ' 防缓存');
  ok(cvSrc.includes('let cvRenderSeq = 0;') && /leave\(\)\s*\{\s*cvRenderSeq\+\+;/.test(cvSrc)
    && cvSrc.includes('state._dragCleanup'), '清单转换序号 + leave() + 拖放监听清理');
  ok(nsSrc.includes('let nsOpenSeq = 0;') && nsSrc.includes('nsOpenSeq++;')
    && nsSrc.includes('if (seq !== nsOpenSeq || !active) return;'), '开料排版 open() 序号与 active 校验');
  ok(appSrc.includes('++odRenderSeq; ++pageRenderSeq;')
    && appSrc.includes('const seq = pageRenderSeq;')
    && appSrc.includes('if (seq !== pageRenderSeq) return;'),
    'showPage 切页自增统一序号，订单详情/系统设置据此作废过期响应');
  ok(appSrc.includes('if (window.ConvertPage) window.ConvertPage.leave();')
    && appSrc.includes('if (window.PackingPage) window.PackingPage.leave();'),
    'showPage 切页统一通知各模块作废在途渲染');

  const errors = [];
  process.on('unhandledRejection', e => errors.push('unhandledRejection: ' + (e && e.stack || e)));
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push('window.error: ' + e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = require('../public/js/lib/convert-engine.js').ConvertEngine;
  const orders = [{ id: 1, order_no: 'SW-1', source: 'import', customer: '甲', address: '小区A', designer: '',
    status: '已出料单', due_date: '', remark: '', mat_ready: '', lock_trace: '', saw_done: 0, cnc_cut: 0,
    cut_stats: '', area_stats: '' }];
  const slow = async (p, fn) => { await sleep(200); return { ok: true, json: async () => fn(p) }; };
  global.fetch = async (u, init) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'convert', 'nesting', 'settings'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'convert', icon: '📄', label: '清单转换' },
        { key: 'nesting', icon: '🔨', label: '开料排版' }, { key: 'settings', icon: '⚙️', label: '系统设置' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-81' }) };
    if (p === '/api/settings/designer-roles') return slow(p, () => ({ roles: ['admin'], all: ['admin'] }));
    if (p === '/api/settings/due-unlock-password') return slow(p, () => ({ configured: false }));
    if (p === '/api/convert/settings') return slow(p, () => ({ rules: { categories: [], groups: [], keywords: [] } }));
    if (p === '/api/orders/1') return slow(p, () => ({ order: orders[0], files: [], items: [], statuses: ['已出料单'] }));
    if (p.indexOf('/api/settings/') === 0 || p === '/api/aitools/settings' || p === '/api/users')
      return slow(p, () => ({ configured: false, double_kws: '', special_kws: '', users: [] }));
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已出料单'], route_confirmed: [] }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  require('../public/js/convert-page.js');
  const wait = async sel => {
    const t0 = Date.now();
    while (!document.querySelector(sel) && Date.now() - t0 < 4000) await sleep(20);
  };
  await wait('#od-tbl tbody tr[data-id="1"]');
  await sleep(40);
  const go = p => document.querySelector('.mi[data-page="' + p + '"]').click();

  /* 清单转换 ↔ 订单管理 ↔ 系统设置 快速切换（慢接口 200ms） */
  go('convert'); await sleep(30);
  go('orders'); await sleep(30);
  go('settings'); await sleep(30);
  go('convert'); await sleep(30);
  go('settings'); await sleep(30);
  go('convert');
  await sleep(450);
  ok(errors.length === 0, '多模块快速切换 + 慢接口无报错' + (errors.length ? '：' + errors.join('; ') : ''));
  ok(!!document.getElementById('cv-pick') && !document.getElementById('st-tabs'),
    '最终停在清单转换页，未被过期的系统设置/订单页覆盖');

  /* 订单详情慢接口：点进详情后立刻切走 */
  go('orders'); await sleep(60);
  document.querySelector('#od-tbl a[data-act=open]').click();
  await sleep(30);
  go('convert');
  await sleep(450);
  ok(errors.length === 0 && !!document.getElementById('cv-pick'),
    '订单详情慢接口回来后未覆盖当前清单转换页');

  /* 再切系统设置，确认按钮绑定正常 */
  go('settings');
  await sleep(450);
  ok(errors.length === 0 && !!document.getElementById('st-cc-save') && !!document.getElementById('st-due-save'),
    '系统设置正常加载且按钮绑定完整');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
