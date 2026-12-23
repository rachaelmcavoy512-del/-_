/* ============================================================
 * test_m56_supplement_guard.js — 补单关联正单 + 清单转换覆盖保护
 * 1) 服务端真实服务回环（临时库）：影响面含已开大板数、无确认覆盖被 409 拦截、
 *    补单关联正单自动带出信息、批量导入板件、生成 32 列 GBK csv-src、
 *    AI 工具真实调用「导出报价」与「生成生产加工单」端到端跑通
 * 2) 清单转换页 jsdom：影响面弹窗展示已开大板数、取消不覆盖、确认后上传带 confirm=1
 * 运行：node test/test_m56_supplement_guard.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const SAMPLE = path.join(ROOT, '..', '测试清单', '261120-146-26-11471和栖云境401.csv');
const PORT = 18856;
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

function req(method, p2, body, cookie, raw, extraHeaders) {
  return new Promise((resolve, reject) => {
    const data = raw ? raw : (body != null ? Buffer.from(JSON.stringify(body)) : null);
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p2, method: method,
      headers: Object.assign(
        data ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'Content-Length': data.length } : {},
        cookie ? { Cookie: cookie } : {},
        extraHeaders || {}
      ),
    }, res => {
      const buf = [];
      res.on('data', c => buf.push(c));
      res.on('end', () => {
        const text = Buffer.concat(buf).toString();
        let json = null; try { json = JSON.parse(text); } catch (e) { }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const waitHealth = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  (function ping() {
    req('GET', '/api/health').then(r => r.status === 200 ? resolve(r) : setTimeout(ping, 300)).catch(() => {
      if (Date.now() - t0 > 15000) reject(new Error('服务启动超时')); else setTimeout(ping, 300);
    });
  })();
});

/* 简易 CSV 解析（与前端 parseCsvAoa 同口径） */
function parseCsv(text) {
  const rows = []; let row = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') inQ = false;
      else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r') { }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim() !== ''));
}
function csvFromAoa(aoa) {
  return aoa.map(r => r.map(v => {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(',')).join('\r\n') + '\r\n';
}
function gbkEncode(text) {
  // 用服务端同款 Python 池不可靠，测试直接借 TextDecoder 无法编码 GBK；
  // 走 Node 的 iconv 不存在 → 用现成 __gbkEncode（浏览器 vendor/gbk.js）
  const sandbox = {};
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(sandbox);
  return new Uint8Array(sandbox.__gbkEncode(text));
}

async function serverPart() {
  console.log('=== 1. 服务端真实服务回环 ===');
  if (!fs.existsSync(SAMPLE)) { console.log('（跳过：测试清单样表不存在 ' + SAMPLE + '）'); return; }
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m56-'));
  for (const d of ['data', 'files', 'backup']) fs.mkdirSync(path.join(TMP, d));
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(PORT), DATA_DIR: path.join(TMP, 'data'),
      FILES_DIR: path.join(TMP, 'files'), BACKUP_DIR: path.join(TMP, 'backup'),
    }),
  });
  try {
    await waitHealth();
    ok(true, '测试服务已启动 :' + PORT);
    const lg = await req('POST', '/api/login', { username: 'admin', password: 'admin888' });
    const cookie = (lg.headers['set-cookie'] || [''])[0].split(';')[0];
    ok(lg.status === 200 && cookie.includes('fms_token='), 'admin 登录');
    const pw = await req('POST', '/api/me/password', { old: 'admin888', new: 'test246888' }, cookie);
    ok(pw.status === 200, '强制改密解锁');

    const rawBuf = fs.readFileSync(SAMPLE);
    const rawText = new TextDecoder('gbk').decode(rawBuf);
    const aoa = parseCsv(rawText);
    const hdr = aoa[0], dataRows = aoa.slice(1);
    const idx = {}; hdr.forEach((h, i) => { idx[h] = i; });
    const g = (r, k) => String(r[idx[k]] == null ? '' : r[idx[k]]).trim();
    const ORDER_NO = 'ZD-TEST-M56';
    const customer = g(dataRows[0], '客户'), address = g(dataRows[0], '项目地址');

    /* 建导入订单（正单）+ 上传 csv-src */
    const od = await req('POST', '/api/orders/import', { order_no: ORDER_NO, customer, address, designer: '测试设计师', remark: '' }, cookie);
    ok(od.status === 200 && od.json.order.id > 0, '建导入订单（正单）' + ORDER_NO);
    const oid = od.json.order.id;
    const up = await req('POST', '/api/orders/' + oid + '/files?name=' + encodeURIComponent('正单样表.csv') + '&kind=csv-src', null, cookie, rawBuf);
    ok(up.status === 200, '正单上传 32 列 GBK csv-src 附件');

    /* 保存排版项目，勾 3/5 张大板已开料 → cut_stats */
    const proj = { groups: [{ key: '18|混油', sheets: [{ cut: true }, { cut: true }, { cut: true }, { cut: false }, { cut: false }] }] };
    const sp = await req('PUT', '/api/orders/' + oid + '/project', { json: JSON.stringify(proj) }, cookie);
    ok(sp.status === 200 && sp.json.cut_stats && sp.json.cut_stats.cut === 3 && sp.json.cut_stats.total === 5, '保存排版项目 → 已开 3/5 张大板');

    /* 影响面接口 */
    const im = await req('GET', '/api/orders/impact?order_no=' + encodeURIComponent(ORDER_NO), null, cookie);
    ok(im.status === 200 && im.json.impact && im.json.impact.cut_sheets === 3 && im.json.impact.total_sheets === 5,
      '影响面含「已开大板 3 张 / 共 5 张」');
    ok(im.json.impact.projects === 1 && im.json.impact.files === 1 && im.json.impact.risky === true,
      '影响面含排版项目 1 个、附件 1 份、risky=true');
    const im0 = await req('GET', '/api/orders/impact?order_no=NO-SUCH-ORDER', null, cookie);
    ok(im0.status === 200 && im0.json.impact === null, '不存在的订单号 → impact=null');

    ok(im.json.impact.status === '生产中', '保存排版项目后订单状态联动为「生产中」');

    /* 覆盖保护第一层（M1-56）：无 confirm=1 的 checklist 覆盖被 409 拦住 */
    const blk = await req('POST', '/api/orders/' + oid + '/files?name=bad.xlsx&kind=checklist&from=convert', null, cookie, Buffer.from('fake-xlsx'));
    ok(blk.status === 409 && blk.json.impact && blk.json.impact.cut_sheets === 3, '清单转换未确认覆盖 → 409 拦截，并回传已开大板数');

    /* 覆盖保护第二层（M1-57）：按状态分级的共享密码锁 */
    const PWD = 'cover888';
    const np = await req('POST', '/api/orders/' + oid + '/files?name=np.xlsx&kind=checklist&from=convert&confirm=1', null, cookie, Buffer.from('fake-xlsx'));
    ok(np.status === 403 && np.json.code === 'PWD_NOT_SET', '状态「生产中」+ 未设覆盖密码 → 403 PWD_NOT_SET');
    const cfg0 = await req('GET', '/api/settings/overwrite-password', null, cookie);
    ok(cfg0.status === 200 && cfg0.json.configured === false, 'GET 覆盖密码配置：未设置');
    const setP = await req('PUT', '/api/settings/overwrite-password', { password: PWD }, cookie);
    ok(setP.status === 200 && setP.json.configured === true, '管理员设置共享覆盖密码 → 200');
    const cfg1 = await req('GET', '/api/settings/overwrite-password', null, cookie);
    ok(cfg1.status === 200 && cfg1.json.configured === true && !JSON.stringify(cfg1.json).includes(PWD), 'GET 只回 configured，不泄露密码/哈希');
    const { DatabaseSync } = require('node:sqlite');
    const dbCheck = new DatabaseSync(path.join(TMP, 'data', 'factory.db'));
    const pwdRow = dbCheck.prepare("SELECT value FROM settings WHERE key='cv_overwrite_pwd'").get();
    dbCheck.close();
    ok(pwdRow && pwdRow.value.includes(':') && !pwdRow.value.includes(PWD), '密码在 settings 表存 scrypt 哈希（不明文）');
    const tooShort = await req('PUT', '/api/settings/overwrite-password', { password: '123' }, cookie);
    ok(tooShort.status === 400, '密码少于 6 位 → 400 拒绝');
    const wrong = await req('POST', '/api/orders/' + oid + '/files?name=bad.xlsx&kind=checklist&from=convert&confirm=1', null, cookie, Buffer.from('fake-xlsx'), { 'X-Overwrite-Password': 'wrongpwd' });
    ok(wrong.status === 403 && wrong.json.code === 'PWD_WRONG', '状态「生产中」+ 密码错误 → 403 PWD_WRONG');
    const okUp = await req('POST', '/api/orders/' + oid + '/files?name=ok.xlsx&kind=checklist&from=convert&confirm=1', null, cookie, Buffer.from('fake-xlsx'), { 'X-Overwrite-Password': PWD });
    ok(okUp.status === 200, '状态「生产中」+ 正确密码 → 200 覆盖为新版本');
    /* 状态「已导入」则不需要密码 */
    const imported = await req('POST', '/api/orders/import', { order_no: 'ZD-TEST-IMPORTED', customer, address, designer: '', remark: '' }, cookie);
    const iid = imported.json.order.id;
    const impUp = await req('POST', '/api/orders/' + iid + '/files?name=imp.xlsx&kind=checklist&from=convert&confirm=1', null, cookie, Buffer.from('fake-xlsx'));
    ok(impUp.status === 200, '状态「已导入」无密码也可 confirm=1 覆盖为新版本');
    /* 其它上传路径不受影响（详情页上传不带 from=convert） */
    const other = await req('POST', '/api/orders/' + oid + '/files?name=detail.xlsx&kind=checklist', null, cookie, Buffer.from('fake-xlsx'));
    ok(other.status === 200, '其它上传路径行为不变（零波及各模块）');

    /* 建补单：关联正单 → 自动带出客户/地址/设计师 */
    const bd = await req('POST', '/api/orders', { parent_order_id: oid, customer: '', address: '', designer: '', remark: '补单测试' }, cookie);
    ok(bd.status === 200 && bd.json.order.source === 'manual' && /^BD-\d{8}-\d{2}$/.test(bd.json.order.order_no),
      '创建补单 ' + (bd.json && bd.json.order && bd.json.order.order_no) + '（独立订单号）');
    const bid = bd.json.order.id;
    ok(bd.json.order.parent_order_id === oid && bd.json.order.customer === customer && bd.json.order.address === address && bd.json.order.designer === '测试设计师',
      '关联正单并自动带出 客户/地址/设计师');
    const bdGet = await req('GET', '/api/orders/' + bid, null, cookie);
    ok(bdGet.status === 200 && bdGet.json.parent && bdGet.json.parent.order_no === ORDER_NO, '补单详情返回关联正单信息');

    /* 从正单勾选 2 块板，改第 2 块长度后批量导入 order_items */
    const chosen = dataRows.slice(0, 2).map((r, i) => ({
      name: g(r, '板件名称'), L: String(parseInt(g(r, '成品长度'), 10) + (i === 1 ? 100 : 0)),
      W: g(r, '成品宽度'), T: g(r, '厚度'), qty: g(r, '数量') || '1',
      material: g(r, '材质'), grain: g(r, '纹理'), edge: '前1后1左1右1', note: g(r, '板件备注'), grain_group: g(r, '对纹组'),
    }));
    const bi = await req('POST', '/api/orders/' + bid + '/items/import', { items: chosen }, cookie);
    ok(bi.status === 200 && bi.json.count === 2 && bi.json.pids.join(',') === '001,002', '批量导入 2 块板件，板号 001/002');
    const bdGet2 = await req('GET', '/api/orders/' + bid, null, cookie);
    ok(bdGet2.json.items.length === 2 && Number(bdGet2.json.items[1].L) === Number(chosen[1].L), '改动后的尺寸已落库');

    /* 生成 32 列 GBK csv-src（与前端同格式）并挂到补单 → AI 工具可用 */
    const outRows = chosen.map((it, i) => {
      const nr = dataRows[i].slice();
      nr[idx['成品长度']] = it.L;
      return nr;
    });
    const supplementCsv = csvFromAoa([hdr].concat(outRows));
    const gbk = gbkEncode(supplementCsv);
    const supUp = await req('POST', '/api/orders/' + bid + '/files?name=' + encodeURIComponent(ORDER_NO + '_补单.csv') + '&kind=csv-src', null, cookie, gbk);
    ok(supUp.status === 200, '补单上传 32 列 GBK csv-src（AI 工具数据源）');
    const atOrders = await req('GET', '/api/aitools/orders', null, cookie);
    const atRow = (atOrders.json.orders || []).find(o => o.id === bid);
    ok(!!atRow && atRow.csv_n === 1, 'AI 工具订单列表识别补单原始清单（csv_n=1，按钮可用）');

    /* ★ 真实调用 AI 工具：导出报价 + 生成生产加工单 */
    const q = await req('POST', '/api/aitools/convert', { order_id: bid, tool: 'quote' }, cookie);
    ok(q.status === 200 && q.json.rows === 2, 'AI 工具「导出报价」真实转换通过（' + (q.json && q.json.file_name || q.text.slice(0, 120)) + '）');
    const p = await req('POST', '/api/aitools/convert', { order_id: bid, tool: 'prod' }, cookie);
    ok(p.status === 200 && p.json.rows === 2, 'AI 工具「生成生产加工单」真实转换通过（' + (p.json && p.json.file_name || p.text.slice(0, 120)) + '）');
  } finally {
    try { srv.kill(); } catch (e) { }
    await new Promise(r => setTimeout(r, 300));
    for (let i = 0; i < 10; i++) {
      try { fs.rmSync(TMP, { recursive: true, force: true }); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
  }
}

async function pagePart() {
  console.log('=== 2. 清单转换页 jsdom：覆盖影响面弹窗 ===');
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  global.window.XLSX = global.XLSX;
  const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  global.window.ConvertEngine = CE;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(dom.window);

  const csvText = new TextDecoder('gbk').decode(fs.readFileSync(SAMPLE));
  const ORDER_NO_CSV = String(CE.run({ text: csvText }).recs[0].std['订单号'] || '').trim();
  const impactStub = {
    order_no: ORDER_NO_CSV, status: '生产中', customer: '傅总', created_at: '2026-12-23 10:00:00',
    cut_sheets: 3, total_sheets: 5, projects: 1, files: 4, quote_files: 1,
    pack_qty: 12, packed_qty: 7, bundles: 2, risky: true,
  };
  const calls = [];
  let pwdConfigured = true;
  global.fetch = async (p, init) => {
    const u = String(p);
    if (u === '/api/convert/settings') return { ok: true, json: async () => ({ rules: null }) };
    if (u === '/api/settings/overwrite-password') return { ok: true, json: async () => ({ configured: pwdConfigured }) };
    if (u.indexOf('/api/orders/impact') === 0) { calls.push(['impact', u]); return { ok: true, json: async () => ({ impact: impactStub }) }; }
    if (u === '/api/orders') return { ok: true, json: async () => ({ orders: [{ id: 7, order_no: ORDER_NO_CSV }] }) };
    if (u === '/api/orders/import') { calls.push(['import', String(init.body)]); return { ok: true, json: async () => ({ order: { id: 99, order_no: 'ZD-TEST-M56' } }) }; }
    if (u.indexOf('/files?') > 0) { calls.push(['upload', u, init ? init.body : null, init ? init.headers : null]); return { ok: true, json: async () => ({}) }; }
    if (u.indexOf('/area-stats') > 0) return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ({}) };
  };
  const CP = require(path.join(ROOT, 'public/js/convert-page.js'));
  const mainEl = document.getElementById('main');
  await CP.open(mainEl, { role: 'admin', username: 'admin' });

  /* 拖入真实样表 CSV */
  const file = new dom.window.File([csvText], '样表.csv', { type: 'text/csv' });
  const ev = new dom.window.Event('drop', { bubbles: true });
  ev.dataTransfer = { files: [file] };
  mainEl.dispatchEvent(ev);
  await new Promise(r => setTimeout(r, 60));
  ok(mainEl.querySelectorAll('#cv-tbody tr[data-ri]').length > 0, '真实样表 CSV 拖入并渲染结果');

  /* 覆盖确认弹窗：展示已开大板数 + 打包信息 + 非「已导入」要密码 */
  const pCancel = CP._confirmOverwrite(ORDER_NO_CSV);
  await new Promise(r => setTimeout(r, 30));
  const ov = document.querySelector('#cv-ow-no');
  const ovTxt = ov ? ov.closest('.modal').textContent : '';
  ok(ovTxt.includes('已经开了 3 张大板') && ovTxt.includes('排版共 5 张'), '覆盖弹窗醒目展示「已开 3 张大板 / 共 5 张」');
  ok(ovTxt.includes('已打包 7') && ovTxt.includes('2 捆') && ovTxt.includes('报价/加工单 1 份'), '覆盖弹窗含打包/捆数/附件影响面');
  ok(!!document.querySelector('#cv-ow-pwd'), '状态「生产中」弹窗含覆盖密码输入框');
  ov.click();
  ok((await pCancel) === null && !document.querySelector('#cv-ow-no'), '点取消 → 返回 null，弹窗关闭');

  /* 非「已导入」：不输密码点确认 → 报错不关闭；输对密码 → 返回密码 */
  const pEmpty = CP._confirmOverwrite(ORDER_NO_CSV);
  await new Promise(r => setTimeout(r, 20));
  document.querySelector('#cv-ow-yes').click();
  ok(!!document.querySelector('#cv-ow-pwd') && document.querySelector('#cv-ow-err').textContent.includes('请输入覆盖保护密码'),
    '未输密码点确认 → 提示错误且弹窗不关');
  document.querySelector('#cv-ow-pwd').value = 'cover888';
  document.querySelector('#cv-ow-yes').click();
  const auth = await pEmpty;
  ok(!!auth && auth.password === 'cover888', '输入密码点确认 → 返回 {ok:true,password}');

  /* 未设置密码时：确认按钮禁用并给出提示 */
  pwdConfigured = false;
  const pNoCfg = CP._confirmOverwrite(ORDER_NO_CSV);
  await new Promise(r => setTimeout(r, 20));
  ok(document.querySelector('#cv-ow-yes').disabled && document.querySelector('#cv-ow-yes').closest('.modal').textContent.includes('管理员尚未设置覆盖密码'),
    '未设覆盖密码 → 确认按钮禁用且提示管理员设置');
  document.querySelector('#cv-ow-no').click();
  await pNoCfg;
  pwdConfigured = true;

  /* 状态「已导入」：无密码框，直接确认 */
  impactStub.status = '已导入';
  const pImported = CP._confirmOverwrite(ORDER_NO_CSV);
  await new Promise(r => setTimeout(r, 20));
  ok(!document.querySelector('#cv-ow-pwd'), '状态「已导入」弹窗无密码框');
  document.querySelector('#cv-ow-yes').click();
  const authImp = await pImported;
  ok(!!authImp && authImp.password === '', '状态「已导入」确认后 password 为空');
  impactStub.status = '生产中';

  /* 一键导入：有同号订单 → 不确认则不上传；确认后上传带 from=convert&confirm=1 + 密码头 */
  calls.length = 0;
  mainEl.querySelector('#cv-import-order').click();
  await new Promise(r => setTimeout(r, 80));
  ok(calls.some(c => c[0] === 'impact') && !calls.some(c => c[0] === 'upload'), '一键导入遇同号订单：先查影响面，未确认不上传');
  const noBtn = document.querySelector('#cv-ow-no');
  if (noBtn) noBtn.click();
  await new Promise(r => setTimeout(r, 30));
  ok(!calls.some(c => c[0] === 'upload'), '点取消 → 覆盖中止，无任何附件上传');

  mainEl.querySelector('#cv-import-order').click();
  await new Promise(r => setTimeout(r, 80));
  document.querySelector('#cv-ow-pwd').value = 'cover888';
  document.querySelector('#cv-ow-yes').click();
  await new Promise(r => setTimeout(r, 120));
  const ups = calls.filter(c => c[0] === 'upload');
  ok(ups.length >= 3 && ups.every(c => c[1].includes('from=convert') && c[1].includes('confirm=1')),
    '确认后全部附件上传带 from=convert&confirm=1（共 ' + ups.length + ' 份）');
  ok(ups.length >= 3 && ups.every(c => c[3] && c[3]['X-Overwrite-Password'] === 'cover888'),
    '非「已导入」覆盖：全部上传带 X-Overwrite-Password 密码头');
  ok(ups.every(c => c[2] instanceof global.Uint8Array), '覆盖上传 body 仍是 Uint8Array（M1-23 二进制红线不破）');
}

async function main() {
  await serverPart();
  await pagePart();
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
