/* 打包页 DOM 桩测试：用假 DOM 在 Node 里跑 packing-page.js 的真实代码路径
 * renderList → 点击「进入打包」→ enterOrder → renderWorkspace → 扫码 → 成捆
 * 目的：抓浏览器里"点了没反应"的静默异常
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 18692;

/* ---------- 微型 DOM 桩 ---------- */
function makeEl(id) {
  const el = {
    id: id || '(anon)', innerHTML: '', value: '', checked: false, textContent: '',
    style: {}, className: '', disabled: false,
    onclick: null, onkeydown: null, onchange: null, oninput: null,
    _children: {},
    querySelector(sel) {
      // '#id' → 子元素桩；'#id tbody' 等复合选择器 → 通用子桩
      const m = /^#([\w-]+)$/.exec(sel);
      if (m) { if (!el._children[m[1]]) el._children[m[1]] = makeEl(m[1]); return el._children[m[1]]; }
      if (!el._child) el._child = makeEl(id + '>' + sel);
      return el._child;
    },
    querySelectorAll(sel) {
      // 测试只关心：列表里的"进入打包"链接、待扫行的链接
      if (/a\[data-act=enter\]/.test(sel)) return [el._enterA || (el._enterA = makeEnterA())];
      if (/a\[data-act\]/.test(sel) && el._rowLinks) return el._rowLinks;
      return [];
    },
    closest(sel) { return el._closest || null; },
    getAttribute(n) { return el._attrs && el._attrs[n] || null; },
    setAttribute(n, v) { el._attrs = el._attrs || {}; el._attrs[n] = v; },
    focus() { }, appendChild(c) { }, select() { }, click() { if (el.onclick) el.onclick(); },
  };
  return el;
}
function makeEnterA() {
  const a = makeEl('enter-link');
  a._closest = { getAttribute(n) { return n === 'data-id' ? String(CURRENT_ORDER_ID) : null; } };
  // 点击 = 调用绑定时的 onclick
  setTimeout0.push(() => a.onclick && a.onclick());
  return a;
}
const setTimeout0 = [];
let CURRENT_ORDER_ID = 1;

const mainEl = makeEl('main');
mainEl.querySelectorAll = function (sel) {
  if (/\.pk-chk:checked/.test(sel)) return [];
  return [];
};

/* ---------- fetch 桩（走真实 HTTP 到测试服务） ---------- */
const BASE = 'http://127.0.0.1:' + PORT;
let COOKIE = '';
globalThis.fetch = async function (p, init) {
  init = init || {};
  const http = require('http');
  return new Promise((resolve, reject) => {
    const body = init.body ? Buffer.from(init.body) : null;
    const req = http.request(BASE + p, {
      method: init.method || 'GET',
      headers: Object.assign({ Cookie: COOKIE }, body ? { 'Content-Type': init.headers && init.headers['Content-Type'] || 'application/octet-stream', 'Content-Length': body.length } : {}),
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let data = null; try { data = JSON.parse(buf.toString('utf8')); } catch (e) { }
        resolve({ ok: res.statusCode < 400, status: res.statusCode, json: async () => data, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
};

/* ---------- 环境桩 ---------- */
globalThis.window = globalThis;
globalThis.document = {
  createElement: () => makeEl('created'),
  getElementById: () => null,
  body: { appendChild() { } },
};
globalThis.prompt = () => null;   // 导入对话框直接取消
globalThis.confirm = () => false;
globalThis.localStorage = { getItem: () => null, setItem() { } };

/* ---------- 加载真实代码 ---------- */
eval(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'packing-page.js'), 'utf8'));

async function main() {
  // 0. 自起服务（随机临时数据目录）
  const { spawn } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-dom-'));
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: path.join(tmp, 'data'), FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup'), NODE_NO_WARNINGS: '1' }),
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try { await fetch(BASE + '/api/health'); break; } catch (e) { await new Promise(r => setTimeout(r, 250)); }
  }
  // 1. 登录拿会话
  let r = await fetch('/api/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin888' }) });
  const ld = await r.json();
  COOKIE = (r.headers['set-cookie'] || [''])[0].split(';')[0];
  await fetch('/api/me/password', { method: 'POST', body: JSON.stringify({ old: 'admin888', new: 'packtest1' }) });
  console.log('[桩] 已登录');

  // 2. 确保有一个订单（复用或新建）
  r = await fetch('/api/orders', { method: 'POST', body: JSON.stringify({ customer: '桩测试' }) });
  const od = await r.json();
  CURRENT_ORDER_ID = od.order.id;
  console.log('[桩] 测试订单 id=' + CURRENT_ORDER_ID);

  // 3. 跑真实代码：enter（渲染列表）→ 模拟点击「进入打包」
  console.log('[桩] PackingPage.enter(main) ...');
  await PackingPage.enter(mainEl);
  console.log('[桩] 列表已渲染，标题含「分拣打包」=', mainEl.innerHTML.includes('分拣打包'));
  console.log('[桩] 列表含「进入打包」链接 =', mainEl.innerHTML.includes('进入打包'));

  console.log('[桩] 模拟点击「进入打包」...');
  const click = setTimeout0.pop();   // makeEnterA 里注册的点击动作
  await click();

  console.log('[桩] 工作台已渲染 =', mainEl.innerHTML.includes('待打包板件'));
  console.log('[桩] 含扫码框 =', mainEl.innerHTML.includes('扫码枪'));

  // 4. 注入板件（模拟清单导入），再走扫码 → 成捆全流程
  r = await fetch('/api/orders/' + CURRENT_ORDER_ID + '/panels/import', {
    method: 'POST',
    body: JSON.stringify({ items: [
      { name: '层板01', L: 800, W: 400, T: '18', qty: 2, material: '免漆', cabinet: '地柜A', barcode: '9001', qrcode: '9001', panelNo: '1' },
      { name: '门板01', L: 1200, W: 600, T: '22', qty: 1, material: '木皮', cabinet: '柜B', barcode: '9002', qrcode: '9002', panelNo: '2' },
    ] }),
  });
  console.log('[桩] 板件导入 =', r.status);
  // 重新进入工作台（模拟真实操作刷新）
  await PackingPage.enter(mainEl);
  await click();

  // 扫码：把扫码框填上条码，点「扫码计入」
  const scanEl = mainEl.querySelector('#pk-scan');
  scanEl.value = '9001';
  await mainEl.querySelector('#pk-scanbtn').onclick();
  console.log('[桩] 扫码 9001 后本捆含明细 =', mainEl.querySelector('#pk-draftbox').innerHTML.includes('层板01'));
  // 再扫一次（qty=2 计满）+ 扫 9002
  await mainEl.querySelector('#pk-scanbtn').onclick();
  scanEl.value = '9002';
  await mainEl.querySelector('#pk-scanbtn').onclick();
  console.log('[桩] 三次扫码全部成功（无异常抛出）');

  // 成捆
  await mainEl.querySelector('#pk-finish').onclick();
  console.log('[桩] 成捆后已打捆区含「第1捆」 =', mainEl.querySelector('#pk-bundlebox').innerHTML.includes('第1捆'));
  r = await fetch('/api/orders/' + CURRENT_ORDER_ID + '/panels');
  const pd = await r.json();
  const packedAll = pd.panels.filter(p => p.status === '已打包').length;
  console.log('[桩] 服务端已打包板件数 =', packedAll, '（应为 2）');
  if (packedAll !== 2) throw new Error('成捆后状态不对');
  // 进度与捆包标签内容
  console.log('[桩] 进度显示 =', mainEl.querySelector('#pk-progress').textContent);

  console.log('\n== 桩测试通过：进入打包 → 扫码 → 成捆 全链路无异常 ==');
  srv.kill();
  /* Windows：进程刚 kill 时 SQLite 文件句柄可能未释放，重试删除（修偶发 EBUSY） */
  for (let i = 0; ; i++) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); break; }
    catch (e) { if (i >= 10) throw e; await new Promise(r2 => setTimeout(r2, 200)); }
  }
  process.exit(0);
}
main().catch(e => { console.error('[桩测试捕获异常]', e && e.stack || e); process.exit(1); });
