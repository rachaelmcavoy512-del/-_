/* ============================================================
 * test_m76_panelperm.js — 板件管理页改板权限收口（2026-12-26 用户确认）
 * 1) 前端：编辑 / 手工加板 / 删板 仅管理员可见；🔖 打印板件标签始终保留
 * 2) 后端：POST /api/orders/:id/panels、PUT/DELETE /api/pack-panels/:id 仅 admin
 *    （导入接口 /panels/import 不限，打包员仍可正常导入/刷新清单）
 * 运行：node test/test_m76_panelperm.js
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const root = path.join(__dirname, '..');
const pgSrc = fs.readFileSync(path.join(root, 'public', 'js', 'packing-page.js'), 'utf8');
const apiSrc = fs.readFileSync(path.join(root, 'src', 'api.js'), 'utf8');

console.log('=== 1. 源码权限声明守护 ===');
ok(/route\('POST', '\/api\/orders\/:id\/panels', \{ roles: \['admin'\] \}/.test(apiSrc),
  '手工加板接口仅 admin');
ok(/route\('PUT', '\/api\/pack-panels\/:id', \{ roles: \['admin'\] \}/.test(apiSrc),
  '改板接口仅 admin');
ok(/route\('DELETE', '\/api\/pack-panels\/:id', \{ roles: \['admin'\] \}/.test(apiSrc),
  '删板接口仅 admin');
ok(/route\('POST', '\/api\/orders\/:id\/panels\/import', \{ bodyLimit: 64 \* 1024 \* 1024 \}, async/.test(apiSrc),
  '导入打包板件接口未加 admin 限制（打包员仍可导入/刷新清单），仅 M1-97 放宽 bodyLimit');
ok(pgSrc.indexOf("(myRole === 'admin' ? '<a class=\"lnk\" data-act=\"edit\">编辑</a> ' : '')") >= 0
  && pgSrc.indexOf("(myRole === 'admin' && p.packed_qty === 0 ? ' <a class=\"lnk\" data-act=\"del\"") >= 0,
  '前端行末「编辑」「删」按 myRole 判断');
ok(pgSrc.indexOf("(myRole === 'admin' ? '<button class=\"np-btn pri\" id=\"pkp-add\">➕ 手工加板</button>' : '')") >= 0
  && pgSrc.indexOf('if (addBtn) addBtn.onclick') >= 0,
  '前端「手工加板」按 myRole 判断且绑定判空');
ok(/<a class="lnk" data-act="label">🔖<\/a>/.test(pgSrc) && pgSrc.indexOf("(myRole === 'admin' ? '<a class=\"lnk\" data-act=\"label\"") < 0,
  '打印板件标签按钮无条件渲染，不受角色限制');

console.log('=== 2. 前端渲染：非管理员 vs 管理员 ===');
const dom = new JSDOM('<!doctype html><html><body><div id="main"></div></body></html>', {
  url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
});
const w = dom.window;
w.FMS_FE_VERSION = 'test';
w.confirm = () => true;
w.open = () => ({ document: { write() { }, close() { } }, focus() { }, print() { }, close() { } });
w.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
w.eval(fs.readFileSync(path.join(root, 'public', 'js', 'packing-page.js'), 'utf8'));
const T = w.PackingPage._test;
const main = w.document.getElementById('main');
const samplePanels = [
  { id: 1, panel_no: '001', name: '单面板01', cabinet: '柜A', module: '区域1', material: '多层板', color: '木皮1-1',
    L: 1118, W: 1440, T: '22', qty: 1, packed_qty: 1, status: '已打包', finish_l: 1118, finish_w: 145,
    barcode: '6082258153367', qrcode: '6082258153367' },
  { id: 2, panel_no: '002', name: '单面板02', cabinet: '柜A', module: '区域1', material: '多层板', color: '木皮1-1',
    L: 2127, W: 1440, T: '18', qty: 1, packed_qty: 0, status: '待打包', finish_l: 2127, finish_w: 144,
    barcode: '6082258134199', qrcode: '6082258134199' },
];
T.setState({ main, panels: samplePanels });

T.setState({ myRole: 'packing' });
T.renderPanelsTab(main);
T.renderPanelsRows();
ok(!main.querySelector('#pkp-add'), '打包员：看不到「➕ 手工加板」');
ok(!main.querySelector('a[data-act="edit"]'), '打包员：看不到行末「编辑」');
ok(!main.querySelector('a[data-act="del"]'), '打包员：看不到行末「删」');
ok(!!main.querySelector('#pkp-printsel'), '打包员：保留「🔖 打印勾选板件标签」');
ok(main.querySelectorAll('a[data-act="label"]').length === 2, '打包员：每行「🔖」打印板件标签都在');
let labelErr = '';
try { main.querySelector('a[data-act="label"]').onclick(); } catch (e) { labelErr = e.message; }
ok(!labelErr, '打包员：点击「🔖」不打标签权限错（' + (labelErr || '正常') + '）');

T.setState({ myRole: 'admin' });
T.renderPanelsTab(main);
T.renderPanelsRows();
ok(!!main.querySelector('#pkp-add'), '管理员：能看到「➕ 手工加板」');
ok(main.querySelectorAll('a[data-act="edit"]').length === 2, '管理员：每行都能看到「编辑」');
ok(main.querySelectorAll('a[data-act="del"]').length === 1, '管理员：仅未打包板显示「删」');
ok(main.querySelectorAll('a[data-act="label"]').length === 2, '管理员：每行「🔖」也在');

console.log('=== 3. 真实服务进程接口权限端到端（独立数据目录） ===');
(async () => {
  const { spawn } = require('child_process');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m76-'));
  const PORT = 18792;
  let cookie = '';
  const srv = spawn(process.execPath, [path.join(root, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DATA_DIR: path.join(tmp, 'data'), FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup'),
      NODE_NO_WARNINGS: '1',
    }),
    stdio: 'ignore',
  });
  async function req(method, url, body, useCookie) {
    return new Promise((resolve, reject) => {
      const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const headers = Object.assign({}, useCookie || cookie ? { Cookie: useCookie || cookie } : {},
        payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {});
      const r = require('http').request({ hostname: '127.0.0.1', port: PORT, path: url, method, headers }, res => {
        let buf = '';
        res.on('data', d => { buf += d; });
        res.on('end', () => {
          let data = buf;
          try { data = JSON.parse(buf); } catch (e) { }
          resolve({ status: res.statusCode, headers: res.headers, data });
        });
      });
      r.on('error', reject);
      if (payload) r.write(payload);
      r.end();
    });
  }
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      try { const h = await req('GET', '/api/health'); up = h.status === 200; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
    ok(up, '独立服务启动成功');
    if (up) {
      const lg = await req('POST', '/api/login', { username: 'admin', password: 'admin888' });
      cookie = (lg.headers['set-cookie'][0] || '').split(';')[0];
      await req('POST', '/api/me/password', { old: 'admin888', new: 'admin666888' });
      const cr = await req('POST', '/api/users', { username: 'packer1', password: 'pack123', role: 'packing', display_name: '打包员' });
      ok(cr.status === 200, '创建打包员账号 packer1');

      const od = await req('POST', '/api/orders', { customer: 'M1-76自测' });
      const oid = od.data && od.data.order && od.data.order.id;
      ok(!!oid, '创建测试订单');
      const items = [{ pid: 'P1', panelNo: 'P1', name: '测试板01', cabinet: '柜A', module: '模块A',
        L: 800, W: 400, T: '18', qty: 1, barcode: '88801', qrcode: '88801' }];
      const im = await req('POST', '/api/orders/' + oid + '/panels/import', { items, meta: {} });
      ok(im.status === 200 && im.data.added === 1, '管理员导入板件成功');
      const gp = await req('GET', '/api/orders/' + oid + '/panels');
      const pid = gp.data.panels[0].id;

      const pl = await req('POST', '/api/login', { username: 'packer1', password: 'pack123' });
      ok(pl.status === 200, '打包员登录');
      const pcookie = (pl.headers['set-cookie'][0] || '').split(';')[0];
      await req('POST', '/api/me/password', { old: 'pack123', new: 'pack666888' }, pcookie);

      const a1 = await req('POST', '/api/orders/' + oid + '/panels', { name: '私加板', L: 500, W: 300 }, pcookie);
      ok(a1.status === 403, '打包员手工加板被拒 403');
      const a2 = await req('PUT', '/api/pack-panels/' + pid, { name: '私改板' }, pcookie);
      ok(a2.status === 403, '打包员改板被拒 403');
      const a3 = await req('DELETE', '/api/pack-panels/' + pid, null, pcookie);
      ok(a3.status === 403, '打包员删板被拒 403');
      const a4 = await req('POST', '/api/orders/' + oid + '/panels/import', { items, meta: {} }, pcookie);
      ok(a4.status === 200, '打包员仍可正常导入打包板件（不受权限收口影响）');

      const b1 = await req('POST', '/api/orders/' + oid + '/panels', { name: '管理员加板', L: 500, W: 300 });
      ok(b1.status === 200, '管理员手工加板成功');
      const b2 = await req('PUT', '/api/pack-panels/' + pid, { name: '管理员改名' });
      ok(b2.status === 200, '管理员改板成功');
      const b3 = await req('DELETE', '/api/pack-panels/' + pid);
      ok(b3.status === 200, '管理员删板成功');
    }
  } finally {
    srv.kill();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }
  console.log('\n合计: ' + pass.length + ' 过 / ' + fail.length + ' 败');
  if (fail.length) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
