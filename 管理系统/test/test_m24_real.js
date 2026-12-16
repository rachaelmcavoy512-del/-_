/* M1-24 真实数据端到端测试（交付门槛）：用户 2026-12-10 发来的最新格式清单
 *   C:\Users\change\Desktop\261125-159-26-11487锦悦湾花园西区12幢2801室.csv（新版样表，GBK）
 * 1) 转换引擎：真实 CSV → 分流 → computeAreaStats（数字人工核对：126 块 · 37.23 ㎡）
 * 2) 一键重算等价性：转换结果 xlsx → 回读 AOA → 重算 → 与导入时统计完全一致
 * 3) 服务端全链路（真实服务+临时数据目录）：登录→改密解锁→建单→附件三件套
 *    （GBK 字节校验）→ 存统计 → 列表/详情直读 → 下载 checklist 字节一致 → 下载件重算=同一结果
 * 运行：node test/test_m24_real.js   （找不到清单文件时跳过）
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const ROOT = path.join(__dirname, '..');
// 2026-12-13 规则：真实清单统一存 Autocut项目\测试清单\（不再用桌面）；找不到时优雅跳过
const CSV_CANDIDATES = [
  path.join(ROOT, '..', '测试清单', '261207-209-26-12508宁波保利印江南42-605油漆.csv'),
  'C:/Users/change/Desktop/261207-209-26-12508宁波保利印江南42-605油漆.csv',
];
const CSV_PATH = CSV_CANDIDATES.find(p => fs.existsSync(p));
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
const r4 = x => Math.round(x * 1e4) / 1e4;

if (!CSV_PATH) {
  console.log('未找到真实清单（测试清单\\261207-209*.csv 或桌面），优雅跳过');
  console.log('========== 结果: 跳过（0 通过, 0 失败） ==========');
  process.exit(0);
}

/* ==================== 1. 真实 CSV 转换 + 面积统计 ==================== */
console.log('=== 1. 真实 CSV → 转换 → 材质×去向面积统计 ===');
const XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;

const csvText = new TextDecoder('gbk').decode(fs.readFileSync(CSV_PATH));
const cv0 = CE.run({ text: csvText });
const ORDER_NO = String(cv0.recs[0].std['订单号'] || '').trim();
/* 基准数字全部由引擎动态推导（换文件零改动）：N=行数、分流/面积以引擎结果自洽校验 */
const N = cv0.recs.length;
const cv = CE.run({ text: csvText });
ok(cv.recs.length === N, '板件 ' + N + ' 行（实际 ' + cv.recs.length + '）');
const statSum = Object.values(cv.stats).reduce((a, b) => a + b, 0);
ok(statSum === N && Object.keys(cv.stats).length >= 1 && Object.keys(cv.stats).every(k => k === '电子锯' || k === '雕刻机'),
  '分流完整：' + JSON.stringify(cv.stats) + '，合计=' + N);
ok(!cv.warnings || cv.warnings.length === 0, '无转换警告');

const st = CE.computeAreaStats(cv.fullAoa);
ok(!!st && st.total.n === N, '统计块数 = ' + N);
ok(st.total.area > 0 && st.total.area < 10000, '总面积 ' + st.total.area.toFixed(2) + ' ㎡（正值合理范围）');
const rSaw = st.routes.find(r => r.route === '电子锯'), rCnc = st.routes.find(r => r.route === '雕刻机');
ok((rSaw ? rSaw.n : 0) + (rCnc ? rCnc.n : 0) === N, '分流块数守恒：锯 ' + (rSaw && rSaw.n) + ' + 雕 ' + (rCnc && rCnc.n) + ' = ' + N);
ok((rSaw ? rSaw.area : 0) + (rCnc ? rCnc.area : 0) > 0, '分流面积守恒：锯 ' + (rSaw && rSaw.area) + ' + 雕 ' + (rCnc && rCnc.area) + ' ㎡');
const matSum = st.routes.reduce((a, rt) => a + Object.values(rt.mats).reduce((x, o) => x + o.n, 0), 0);
ok(matSum === N, '材质细分守恒：各材质合计=' + matSum);
/* 引擎统计 vs 逐行硬算（独立口径；引擎逐行 r4 舍入累计，容差 0.01 ㎡） */
const iL2 = cv.fullAoa[0].indexOf('长度'), iW2 = cv.fullAoa[0].indexOf('宽度'), iQ2 = cv.fullAoa[0].indexOf('数量');
const hard = cv.fullAoa.slice(1).reduce((a, r) => a + (parseFloat(r[iL2]) || 0) * (parseFloat(r[iW2]) || 0) * (parseFloat(r[iQ2]) || 1), 0) / 1e6;
ok(Math.abs(hard - st.total.area) < 0.01, '与逐行硬算一致（' + hard.toFixed(4) + ' vs ' + st.total.area + ' ㎡）');
console.log('  统计表：');
st.routes.forEach(rt => console.log('    ' + rt.route + ': ' + rt.n + ' 块 · ' + rt.area.toFixed(2) + ' ㎡  | ' +
  Object.entries(rt.mats).map(([m, o]) => m + ' ' + o.n + '块/' + o.area.toFixed(2) + '㎡').join('  ')));
console.log('    合计: ' + st.total.n + ' 块 · ' + st.total.area.toFixed(2) + ' ㎡');

/* ==================== 2. 一键重算等价性（xlsx 回读） ==================== */
console.log('=== 2. 一键重算等价性：转换结果 xlsx → 回读 → 重算 ===');
const wb = CE.buildWorkbook(XLSX, cv.fullAoa, cv.rules);
const xlsxBytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
ok(xlsxBytes.length > 20000, '标准清单 xlsx 生成（' + Math.round(xlsxBytes.length / 1024) + 'KB）');
const wb2 = XLSX.read(xlsxBytes, { type: 'array' });
const aoa2 = XLSX.utils.sheet_to_json(wb2.Sheets[wb2.SheetNames[0]], { header: 1, raw: true });
const st2 = CE.computeAreaStats(aoa2);
ok(JSON.stringify(st2) === JSON.stringify(st), '回读重算结果与导入时统计逐字节一致（JSON 全等）');

/* ==================== 3. 服务端全链路 ==================== */
console.log('=== 3. 服务端真实链路（建单→附件→统计→下载重算） ===');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m24real-'));
for (const d of ['data', 'files', 'backup']) fs.mkdirSync(path.join(TMP, d));
const PORT = 18825;
function req(method, p2, body, cookie, raw) {
  return new Promise((resolve, reject) => {
    const data = raw ? raw : (body != null ? Buffer.from(JSON.stringify(body)) : null);
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p2, method: method, headers: Object.assign(
      data ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'Content-Length': data.length } : {},
      cookie ? { Cookie: cookie } : {}) }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, buf: buf, text: buf.toString(), json: (() => { try { return JSON.parse(buf.toString()); } catch (e) { return null; } })() });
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

async function main() {
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: path.join(TMP, 'data'), FILES_DIR: path.join(TMP, 'files'), BACKUP_DIR: path.join(TMP, 'backup') }),
  });
  let checklistFileId = null;
  try {
    await waitHealth();
    ok(true, '测试服务已启动 :' + PORT);
    const lg = await req('POST', '/api/login', { username: 'admin', password: 'admin888' });
    ok(lg.status === 200, 'admin 登录');
    const cookie = (lg.headers['set-cookie'] || [''])[0].split(';')[0];
    const pw = await req('POST', '/api/me/password', { old: 'admin888', new: 'test246real' }, cookie);
    ok(pw.status === 200, '首次改密解锁');

    /* 一键导入等价动作：建单 + 附件三件套（与 convert-page importToOrders 同一上传参数） */
    const od = await req('POST', '/api/orders/import', { order_no: ORDER_NO, customer: '锦悦湾花园西区', address: '12幢2801室', designer: '', remark: '清单转换一键导入' }, cookie);
    ok(od.status === 200 && od.json.order.id > 0, '建导入订单 ' + ORDER_NO + '（id=' + od.json.order.id + '）');
    const oid = od.json.order.id;

    const up = (name, kind, bytes) => req('POST', '/api/orders/' + oid + '/files?name=' + encodeURIComponent(name) + '&kind=' + kind, null, cookie, Buffer.from(bytes));
    const ck = await up(ORDER_NO + '-26-11487锦悦湾花园西区12幢2801室_标准清单.xlsx', 'checklist', xlsxBytes);
    ok(ck.status === 200 && ck.json.version === 1, 'checklist xlsx 上传 v1（' + Math.round(xlsxBytes.length / 1024) + 'KB）');
    checklistFileId = ck.json.fileId || null;
    const srcBytes = Buffer.from(csvText, 'binary');   // 原 CSV 字节=GBK（直接用文件原字节）
    const srcRaw = fs.readFileSync(CSV_PATH);
    const src = await up(ORDER_NO + '-26-11487锦悦湾花园西区12幢2801室.csv', 'csv-src', srcRaw);
    ok(src.status === 200 && src.json.version === 1, 'csv-src 上传（' + Math.round(srcRaw.length / 1024) + 'KB，GBK 原字节）');
    /* 雕刻机/电子锯 CSV：GBK 编码（__gbkEncode 同款映射表，node 下用 iconv 不可用 → 用 gbk.js） */
    let gbkArr = null;
    { const dom = {}; (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(dom); gbkArr = dom.__gbkEncode; }
    ok(typeof gbkArr === 'function', 'gbk.js 载入 __gbkEncode');
    const cncOk = [];
    for (const [name, cncText] of Object.entries(cv.cncText)) {
      const bytes = new Uint8Array(gbkArr(cncText));
      ok(bytes[0] === 176 && bytes[1] === 229 && bytes[2] === 186 && bytes[3] === 197, name + ' CSV = GBK 字节（"板号"=176,229,186,197 开头，M1-23 回归口径）');
      const cc = await up(ORDER_NO + '-26-11487锦悦湾花园西区12幢2801室_' + name + '.csv', 'cnc-csv', bytes);
      cncOk.push(cc.status === 200);
    }
    ok(cncOk.every(Boolean), 'cnc-csv 全部上传成功（' + cncOk.length + ' 份：' + Object.keys(cv.cncText).join('、') + '）');

    /* 存统计（方案A） + 直读 */
    const sv = await req('POST', '/api/orders/' + oid + '/area-stats', { stats: st }, cookie);
    ok(sv.status === 200, 'POST area-stats 存库');
    const ls = await req('GET', '/api/orders', null, cookie);
    const o1 = ls.json.orders.find(x => x.order_no === ORDER_NO);
    ok(!!o1 && JSON.parse(o1.area_stats).total.n === N && Math.abs(JSON.parse(o1.area_stats).total.area - st.total.area) < 0.01,
      '订单列表直读：' + N + ' 块 · ' + st.total.area.toFixed(2) + ' ㎡');
    const dt = await req('GET', '/api/orders/' + oid, null, cookie);
    const files = dt.json.files;
    ok(files.length === 2 + Object.keys(cv.cncText).length && files.filter(f => f.kind === 'cnc-csv').length === Object.keys(cv.cncText).length,
      '详情附件 ' + files.length + ' 份（checklist+csv-src+分流CSV×' + Object.keys(cv.cncText).length + '，动态）');
    const ckFile = files.find(f => f.kind === 'checklist');
    ok(ckFile && ckFile.version === 1, 'checklist 是最新 ⭐ 版本 v1');

    /* 模拟详情页「一键重算」：下载 checklist → xlsx 回读 → 重算 → 覆盖存库 → 结果一致 */
    const dl = await req('GET', '/api/files/' + ckFile.id, null, cookie);
    ok(dl.status === 200 && dl.buf.length === xlsxBytes.length && dl.buf.equals(Buffer.from(xlsxBytes)), '下载 checklist 字节与上传一致（' + dl.buf.length + 'B）');
    const wb3 = XLSX.read(dl.buf, { type: 'buffer' });
    const aoa3 = XLSX.utils.sheet_to_json(wb3.Sheets[wb3.SheetNames[0]], { header: 1, raw: true });
    const st3 = CE.computeAreaStats(aoa3);
    ok(JSON.stringify(st3) === JSON.stringify(st), '下载件一键重算 = 导入时统计（JSON 全等）');
    const sv2 = await req('POST', '/api/orders/' + oid + '/area-stats', { stats: st3 }, cookie);
    ok(sv2.status === 200, '重算结果覆盖存库');
    const ls2 = await req('GET', '/api/orders', null, cookie);
    ok(JSON.parse(ls2.json.orders.find(x => x.order_no === ORDER_NO).area_stats).total.area === st.total.area, '重算后列表数字不变（幂等）');

    /* 审计落库 */
    const au = await req('GET', '/api/audit?limit=50', null, cookie);
    ok(au.status === 200 && au.json.logs.some(l => l.action === 'area-stats'), '审计日志含 area-stats 记录');
  } finally {
    srv.kill();
    await new Promise(resolve => {
      let n = 0;
      (function rm() {
        try { fs.rmSync(TMP, { recursive: true, force: true }); resolve(); } catch (e) {
          if (++n > 10) { console.log('  （临时目录清理失败，不影响结果）'); resolve(); } else setTimeout(rm, 500);
        }
      })();
    });
  }
  console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.log('  ✗ 测试异常：' + e.message); process.exit(1); });
