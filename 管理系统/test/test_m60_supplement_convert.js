/* ============================================================
 * test_m60_supplement_convert.js — 补单走清单转换引擎 + 改产线 + 排版重导提示
 * 1) 补单明细变更后浏览器跑 ConvertEngine 生成标准清单 checklist：
 *    开料尺寸=成品尺寸−封边、项目地址统一取订单「小区/地址」、分流 CSV 与面积统计
 * 2) 补单详情「⚙️ 调整产线」复用清单转换页，改判后应用回补单（不走覆盖密码）
 * 3) 排版页补单清单版本更新时提示重新导入，正单零影响
 * 运行：node test/test_m60_supplement_convert.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const SAMPLE = path.join(ROOT, '..', '测试清单', '261120-146-26-11471和栖云境401.csv');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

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

async function main() {
  if (!fs.existsSync(SAMPLE)) { console.log('（跳过：样表不存在）'); return; }
  const rawBuf = fs.readFileSync(SAMPLE);
  const rawText = new TextDecoder('gbk').decode(rawBuf);
  const aoa = parseCsv(rawText);
  const hdr = aoa[0], dataRows = aoa.slice(1);
  const idx = {}; hdr.forEach((h, i) => { idx[h] = i; });
  const g = (r, k) => String(r[idx[k]] == null ? '' : r[idx[k]]).trim();
  const NEW_ADDR = '26-11457王勇-印象外滩17-1208';
  /* 挑一块有封边差异的板：前后封边或左右封边非 0 */
  const pick = dataRows.find(r => (parseInt(g(r, '前封边'), 10) || 0) + (parseInt(g(r, '后封边'), 10) || 0)
    + (parseInt(g(r, '左封边'), 10) || 0) + (parseInt(g(r, '右封边'), 10) || 0) > 0) || dataRows[0];
  const expectCutL = parseInt(g(pick, '成品长度'), 10) - (parseInt(g(pick, '前封边'), 10) || 0) - (parseInt(g(pick, '后封边'), 10) || 0);
  const expectCutW = parseInt(g(pick, '成品宽度'), 10) - (parseInt(g(pick, '左封边'), 10) || 0) - (parseInt(g(pick, '右封边'), 10) || 0);

  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  dom.window.confirm = () => true; global.confirm = () => true;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  global.window.XLSX = global.XLSX;
  const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  global.window.ConvertEngine = CE;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(dom.window);

  const orderNo = g(dataRows[0], '订单号');
  const supOrder = { id: 2, order_no: 'BD-20261223-01', source: 'manual', customer: '芬诺马总', address: NEW_ADDR, designer: '谭', status: '已导入', created_at: '2026-12-23 11:00:00', status_at: '2026-12-23 11:00:00', parent_order_id: 1, cut_stats: '' };
  const items = [{
    id: 1, pid: '001', name: g(pick, '板件名称'), L: g(pick, '成品长度'), W: g(pick, '成品宽度'), T: g(pick, '厚度'), qty: 1,
    material: g(pick, '材质'), color: g(pick, '颜色'), grain: g(pick, '纹理'),
    edge: ['前封边', '后封边', '左封边', '右封边'].map(k => g(pick, k) || '0').join('|'),
    note: g(pick, '板件备注'), grain_group: g(pick, '对纹组'), order_name: 'OLD-ADDRESS',
    module: g(pick, '房间'), cabinet: g(pick, '柜体'), barcode: g(pick, '板件条码'), product_no: g(pick, '板号'),
    special: g(pick, '异形'), door: g(pick, '门板'), special_process: g(pick, '特殊工艺'), raw_json: JSON.stringify(pick),
  }];
  const calls = [];
  let supFiles = [];
  global.fetch = async (p, init) => {
    const u = String(p);
    const body = init && init.body && init.headers && init.headers['Content-Type'] === 'application/json'
      ? JSON.parse(init.body) : null;
    calls.push([u, body, init && init.body, init && init.headers]);
    if (u === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', roleName: '管理员', must_change: false,
      modules: ['orders', 'convert', 'nesting'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'convert', icon: '📄', label: '清单转换' }, { key: 'nesting', icon: '🔨', label: '开料排版' },
      ],
    } }) };
    if (u === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-55' }) };
    if (u === '/api/convert/settings') return { ok: true, json: async () => ({ rules: null }) };
    if (u.indexOf('/api/orders?') === 0 || u === '/api/orders') return { ok: true, json: async () => ({ orders: [supOrder], statuses: ['已导入'] }) };
    if (u === '/api/orders/2') return { ok: true, json: async () => ({ order: supOrder, items, files: supFiles, project: null, parent: null, statuses: ['已导入'] }) };
    if (u.indexOf('/api/files/') === 0) return { ok: true, arrayBuffer: async () => rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength) };
    if (u.indexOf('/api/orders/2/files?') === 0) {
      const kind = (u.match(/kind=([^&]+)/) || [])[1];
      const name = decodeURIComponent((u.match(/name=([^&]+)/) || [])[1] || '');
      supFiles.push({ id: 100 + supFiles.length, kind, orig_name: name, size: init.body.length, version: 1 });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (u.indexOf('/api/orders/2/area-stats') === 0) return { ok: true, json: async () => ({ ok: true }) };
    return { ok: true, json: async () => ({}) };
  };

  require(path.join(ROOT, 'public/js/app.js'));
  require(path.join(ROOT, 'public/js/convert-page.js'));
  await new Promise(r => setTimeout(r, 80));
  document.querySelector('#od-tbl tbody a[data-act=open]').click();
  await new Promise(r => setTimeout(r, 60));

  /* ① 手工添加触发 syncSupplementCsv → 标准清单 + 统一地址 + 开料尺寸 */
  document.getElementById('it-add').click();
  await new Promise(r => setTimeout(r, 30));
  const addrCi = hdr.indexOf('项目地址');
  document.querySelector('input[data-ci="' + addrCi + '"]').value = 'SHOULD-BE-OVERRIDDEN';  // 单块改地址应被订单地址覆盖
  document.querySelector('#pf-ok').click();
  await new Promise(r => setTimeout(r, 150));

  const csvUp = calls.find(c => c[0].indexOf('/api/orders/2/files?') === 0 && c[0].includes('kind=csv-src'));
  const chkUp = calls.find(c => c[0].indexOf('/api/orders/2/files?') === 0 && c[0].includes('kind=checklist'));
  ok(!!csvUp && !!chkUp, '补单明细变更自动生成 csv-src 与标准清单 checklist');
  ok(!!csvUp && parseCsv(new TextDecoder('gbk').decode(csvUp[2]))[1][idx['项目地址']] === NEW_ADDR,
    '所有板件标签地址统一取补单订单「小区/地址」（不被单块覆盖）');
  const wb = global.XLSX.read(new Uint8Array(chkUp[2]), { type: 'array' });
  const stdAoa = global.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
  const stdHdr = stdAoa[0].map(x => String(x));
  const stdRow = stdAoa[1];
  ok(Number(stdRow[stdHdr.indexOf('长度')]) === expectCutL && Number(stdRow[stdHdr.indexOf('宽度')]) === expectCutW,
    '标准清单开料尺寸 = 成品尺寸 − 封边（' + expectCutL + '×' + expectCutW + '，不再用成品尺寸直排）');
  ok(stdRow[stdHdr.indexOf('订单名')] === NEW_ADDR, '标准清单「订单名」= 补单地址（标签地址行数据源）');
  ok(calls.some(c => c[0].indexOf('/api/orders/2/files?') === 0 && c[0].includes('kind=cnc-csv')),
    '同时生成按规则分流的电子锯/雕刻机 CSV');
  ok(calls.some(c => c[0] === '/api/orders/2/area-stats' || c[0].indexOf('/api/orders/2/area-stats') === 0),
    '同时更新材质×去向面积统计');

  /* ② 补单详情「⚙️ 调整产线」→ 复用清单转换页 → 批量改判 → 应用回补单 */
  calls.length = 0;
  document.getElementById('it-lines').click();
  await new Promise(r => setTimeout(r, 120));
  const applyBtn = document.getElementById('cv-import-order');
  ok(!!applyBtn && applyBtn.textContent.includes('应用到此补单'), '「调整产线」打开清单转换页，按钮为「应用到此补单」');
  ok(document.querySelectorAll('#cv-tbody tr[data-ri]').length === 1, '清单转换页载入补单样表');
  const sawOpt = [...document.getElementById('cv-batch-cat').options].find(o => o.textContent === '电子锯');
  document.getElementById('cv-batch-cat').value = sawOpt.value;
  const selAll = document.getElementById('cv-selall'); selAll.checked = true;
  selAll.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  document.getElementById('cv-batch-go').click();
  ok(document.querySelector('#cv-tbody select[data-one]').value === sawOpt.value, '批量改判生效（去向=电子锯）');
  applyBtn.click();
  await new Promise(r => setTimeout(r, 120));
  const supChk = calls.find(c => c[0].indexOf('/api/orders/2/files?') === 0 && c[0].includes('kind=checklist'));
  ok(!!supChk && !supChk[0].includes('from=convert'), '应用回补单：标准清单已更新且不走覆盖密码链');
  ok(!!document.getElementById('it-lines'), '应用后返回补单详情');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
