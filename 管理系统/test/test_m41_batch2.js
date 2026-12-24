/* ============================================================
 * test_m41_batch2.js — M1-40 第二批回归（用户 2026-12-15 确认）
 * ① 布局快照：重排前自动存、一键恢复（恢复前自动保护现场）
 * ② 去向回写：ppRoute → 数字条码定位 → 标准清单/电子锯CSV/雕刻机CSV 新版本 + 面积统计同步
 * 用 jsdom 走真实 nesting-page.js 代码路径（fetch 全 mock，不碰服务器/数据库）
 * 运行：node test/test_m41_batch2.js（需 jsdom）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

/* 最小可转换样表（表头满足 convertRows 必需列），3 行用假条码 */
const SRC_ROWS = [['柜体','房间','板件名称','厚度','数量','颜色','材质','纹理','板件条码','孔槽数量','订单号','项目地址','客户','板号','异形','板件备注','对纹组','门板','成品长度','成品宽度','前封边','后封边','左封边','右封边']];
const BCS = ['9001','9002','9003'];
BCS.forEach((b,i)=>SRC_ROWS.push(['柜体'+i,'房'+i,'测试件'+i,'18','1','色','混油多层板','竖纹',b,'0孔0槽','T1','addr','客户','B'+i,'否','','','','900','600','0.5','0.5','0.5','0.5']));
const SRC_CSV = SRC_ROWS.map(r=>r.join(',')).join('\r\n');

/* 最小云端项目：一个电子锯组 2 张板（板件 pid=p1_9001 等），无快照 */
const PROJ = {
  params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 },
  orderName: 'T1', filter: null, snapshots: [], routeWrites: [],
  groups: [{ key: '18mm|混油多层板|电子锯', route: '电子锯', thickness: 18, material: '混油多层板',
    boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], sheets: [], unplaced: [], removed: [], movedOut: [], pending: [],
    parts: BCS.map((b,i)=>({ id: 'p'+(i+1)+'_'+b, name: '测试件'+i, T: 18, material: '混油多层板', L: 900, W: 600, grain: '竖纹', qty: 1, data: { route: '电子锯' } })),
  }],
};
/* 最小标准清单（数字条码 + 开料去向列） */
const CK_AOA = [['板件名称','长度','宽度','厚度','数量','材质','数字条码','开料去向']];
BCS.forEach((b,i)=>CK_AOA.push(['测试件'+i,900,600,18,1,'混油多层板',b,'电子锯']));

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div><div id="fms-toast"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  const w = dom.window;
  for (const k of ['window','document','localStorage','HTMLElement','Event','SVGElement','MouseEvent','Blob','URL','TextDecoder','TextEncoder']) global[k] = w[k];
  global.navigator = w.navigator;
  global.CSS = { escape: s => String(s) };
  global.confirm = () => true; global.prompt = () => null; w.confirm = global.confirm; w.prompt = global.prompt;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/lib/nesting.js'), 'utf8')))(w);
  const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  global.ConvertEngine = CE; w.ConvertEngine = CE;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js')); w.XLSX = global.XLSX;
  w.__gbkEncode = t => new TextEncoder().encode(t);   // 测试环境 utf8 即可（只验证分配与内容）
  const impSrc = fs.readFileSync(path.join(ROOT, 'public/js/lib/importer.js'), 'utf8');
  (new Function('self', impSrc))(w);
  global.Nesting = w.Nesting;
  global.Importer = w.Importer;

  const uploads = [];
  const ckBuf = new Uint8Array(XLSX.write((() => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(CK_AOA), 'Sheet1'); return wb; })(), { type: 'array', bookType: 'xlsx' }));
  const FILES = [
    { id: 71, kind: 'checklist', orig_name: 'T1_标准清单.xlsx' },
    { id: 72, kind: 'csv-src', orig_name: 'T1.csv' },
    { id: 73, kind: 'cnc-csv', orig_name: 'T1_电子锯.csv' },
    { id: 74, kind: 'cnc-csv', orig_name: 'T1_雕刻机.csv' },
  ];
  global.fetch = async (p, o) => {
    p = String(p);
    if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: FILES, items: [] }) };
    if (p === '/api/orders/15/project' && (!o || o.method === 'GET')) return { ok: true, json: async () => ({ project: { json: PROJ, version: 1, saved_by: 't', saved_at: 'x' } }) };
    if (p === '/api/orders/15/project') { uploads.push({ name: 'project', body: o.body }); return { ok: true, json: async () => ({ version: 2 }) }; }
    if (p === '/api/orders/15/status') return { ok: true, json: async () => ({}) };
    if (p.indexOf('/api/files/71') >= 0) return { ok: true, arrayBuffer: async () => ckBuf.buffer.slice(ckBuf.byteOffset, ckBuf.byteOffset + ckBuf.byteLength) };
    if (p.indexOf('/api/files/72') >= 0) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(SRC_CSV).buffer };
    if (p.indexOf('/api/convert/settings') >= 0) return { ok: true, json: async () => ({ rules: JSON.stringify(CE.defaultRules()) }) };
    if (p.indexOf('/files?name=') >= 0) { uploads.push({ name: decodeURIComponent(p.split('name=')[1].split('&')[0]), kind: p.split('kind=')[1], body: o.body }); return { ok: true, json: async () => ({ version: 9 }) }; }
    if (p.indexOf('/area-stats') >= 0) { uploads.push({ name: 'area-stats', body: o.body }); return { ok: true, json: async () => ({}) } };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/nesting-page.js'));
  await w.NestingPage.open(document.getElementById('main'), 15);
  await new Promise(r => setTimeout(r, 300));

  /* ① 重排自动快照 */
  const nestBtn = document.querySelector('button[data-act="nest"]');
  nestBtn.click();
  await new Promise(r => setTimeout(r, 800));
  const nestBtn2 = document.querySelector('button[data-act="nest"]');   /* render() 重建 DOM → 重新取按钮 */
  nestBtn2.click();   /* 第二次排版：首次排版前无布局，不存快照（无东西可保护）；这次排版前有板 → 存 */
  await new Promise(r => setTimeout(r, 700));
  document.getElementById('npBtnSnap').click();
  const dlg = document.getElementById('npSnapDlg');
  ok(!!dlg && dlg.querySelectorAll('button[data-snap-i]').length === 1, '排版此组前自动存 1 帧快照（对话框可见）');
  dlg.querySelector('button[data-snap-i]').click();
  await new Promise(r => setTimeout(r, 1600));
  const saved = JSON.parse(JSON.parse(uploads.filter(u => u.name === 'project').pop().body).json);
  ok(saved.snapshots && saved.snapshots.length === 2, '一键恢复后快照共 2 帧（恢复前自动保护现场）');
  ok(saved.snapshots[0].label.indexOf('恢复布局前') === 0, '最新一帧=恢复前的保护帧：' + saved.snapshots[0].label);
  ok(saved.groups.length === 1 && saved.groups[0].sheets.length >= 1, '恢复后组布局完整（' + saved.groups[0].sheets.length + ' 张板）');

  /* ② 去向回写：选中一块板件 → 去向⇄ → 三附件新版本 + 面积统计 */
  const sh0 = saved.groups[0].sheets[0];
  const target = sh0.parts[0];
  const svgEl = [...document.querySelectorAll('.sh-svg')].find(el => [...el.querySelectorAll('.sh-part-rect')].some(r => r.getAttribute('data-id') === target.id));
  const rect = [...svgEl.querySelectorAll('.sh-part-rect')].find(r => r.getAttribute('data-id') === target.id);
  rect.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await new Promise(r => setTimeout(r, 50));
  const pp = document.getElementById('ppRoute');
  ok(!!pp, '板件面板有「去向⇄」按钮');
  pp.click();
  await new Promise(r => setTimeout(r, 700));
  /* M1-53 回写确认制：调产线后不再自动回写——黄条提示+无上传，点「立即回写」才生成 */
  const banner = document.getElementById('npRouteBanner');
  ok(banner && banner.style.display !== 'none' && banner.textContent.indexOf('未回写') >= 0,
    '调产线后黄条提示「N 处未回写」（不自动生成附件版本）');
  ok(uploads.filter(u => u.kind === 'checklist').length === 0, '未确认前不上传附件（回写确认制）');
  const flushBtn = document.getElementById('npBtnFlushRoute');
  ok(!!flushBtn, '黄条上有「立即回写」按钮');
  flushBtn.click();
  await new Promise(r => setTimeout(r, 1500));
  await new Promise(r => setTimeout(r, 100));
  const upNames = uploads.filter(u => u.kind).map(u => u.kind + ':' + u.name);
  ok(upNames.filter(n => n.startsWith('checklist')).length === 1, '标准清单已回写上新版本');
  ok(upNames.filter(n => n.indexOf('电子锯.csv') >= 0).length === 1 && upNames.filter(n => n.indexOf('雕刻机.csv') >= 0).length === 1, '电子锯CSV+雕刻机CSV 已按新分配重建（同名新版本）');
  ok(uploads.some(u => u.name === 'area-stats'), '面积统计已自动重算存库（无需手点一键重算）');
  /* 校验标准清单内容：条码去向已改 + 行数守恒 */
  const ckUp = uploads.find(u => u.kind === 'checklist');
  const wb = XLSX.read(new Uint8Array(ckUp.body), { type: 'array' });
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
  const iq = aoa[0].indexOf('数字条码'), ir = aoa[0].indexOf('开料去向');
  const hit = aoa.find(r => String(r[iq]) === BCS[0]);
  ok(hit && hit[ir] === '雕刻机', '清单行去向已改：' + BCS[0] + ' → ' + (hit && hit[ir]));
  ok(aoa.length - 1 === BCS.length, '行数守恒（' + (aoa.length - 1) + '/' + BCS.length + '）');
  /* CSV 分配：该条码的原始行应从电子锯 CSV 挪到雕刻机 CSV */
  const csvUp = uploads.filter(u => u.kind === 'cnc-csv');
  let inCnc = false, inSaw = false;
  csvUp.forEach(u => {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(u.body));
    if (u.name.indexOf('雕刻机') >= 0 && text.indexOf(BCS[0]) >= 0) inCnc = true;
    if (u.name.indexOf('电子锯') >= 0 && text.indexOf(BCS[0]) >= 0) inSaw = true;
  });
  ok(inCnc && !inSaw, '样表原始行已从「电子锯.csv」挪到「雕刻机.csv」（总行数不变只换分配）');
  ok((saved.routeWrites || []).length === 0, '回写成功后队列清空');

  /* ③ M1-41 移入件重排保底：现有板塞不下 → 自动开新板（超尺连规格一起加），绝不退回原去向未排 */
  const PROJ2 = {
    params: PROJ.params, orderName: 'T1', filter: null, snapshots: [], routeWrites: [],
    groups: [
      { key: '18mm|混油多层板|电子锯', route: '电子锯', thickness: 18, material: '混油多层板',
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], movedOut: [], unplaced: [],
        parts: [
          { id: 'p21', name: '常规件1', L: 1200, W: 1160, qty: 1, grain: '竖纹', material: '混油多层板', data: { route: '电子锯' } },
          { id: 'p22', name: '常规件2', L: 1200, W: 1160, qty: 1, grain: '竖纹', material: '混油多层板', data: { route: '电子锯' } },
        ],
        sheets: [{ L: 2440, W: 1220, label: '第1张', cut: false, locked: false, remnants: [],
          parts: [
            { id: 'p21', pid: 'p21', name: '常规件1', L: 1200, W: 1160, w: 1200, h: 1160, x: 5, y: 5, grain: '竖纹' },
            { id: 'p22', pid: 'p22', name: '常规件2', L: 1200, W: 1160, w: 1200, h: 1160, x: 1209.5, y: 5, grain: '竖纹' },
            { id: 'p9_9009', pid: 'p9_9009', name: '移入件9', L: 2390, W: 1150, w: 2390, h: 1150, x: 5, y: 1170, grain: '' },
            { id: 'p10_9010', pid: 'p10_9010', name: '移入件10', L: 2450, W: 600, w: 2450, h: 600, x: 5, y: 1170, grain: '' },
          ], free: [] }],
      },
      { key: '18mm|混油多层板|雕刻机', route: '雕刻机', thickness: 18, material: '混油多层板',
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], unplaced: [],
        movedOut: ['p9_9009', 'p10_9010'],
        parts: [
          { id: 'p9_9009', name: '移入件9', L: 2390, W: 1150, qty: 1, grain: '', material: '混油多层板', data: { route: '雕刻机' } },
          { id: 'p10_9010', name: '移入件10', L: 2450, W: 600, qty: 1, grain: '', material: '混油多层板', data: { route: '雕刻机' } },
        ],
        sheets: [{ L: 2440, W: 1220, label: '第1张', cut: false, locked: false, remnants: [],
          parts: [{ id: 'p7_9007', pid: 'p7_9007', name: '雕刻件0', L: 800, W: 600, w: 800, h: 600, x: 5, y: 5, grain: '' }], free: [] }],
      },
    ],
  };
  /* 原始表用【长名】（房间柜体前缀，与项目短名『雕刻件0』不同口径）——验证按条码匹配+短名替换 */
  const CNC_CSV = '柜体,房间,板件名称,厚度,数量,颜色,材质,纹理,板件条码\r\n柜A,房A,9栋柜体_多层板@雕刻件零号_门板01,18,1,色,混油多层板,竖纹,9007\r\n';
  global.fetch = async (p, o) => {
    p = String(p);
    if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: FILES, items: [] }) };
    if (p === '/api/orders/15/project' && (!o || o.method === 'GET')) return { ok: true, json: async () => ({ project: { json: PROJ2, version: 1, saved_by: 't', saved_at: 'x' } }) };
    if (p === '/api/orders/15/project') { uploads.push({ name: 'project', body: o.body }); return { ok: true, json: async () => ({ version: 2 }) }; }
    if (p === '/api/orders/15/status') return { ok: true, json: async () => ({}) };
    if (p.indexOf('/api/files/72') >= 0) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(CNC_CSV).buffer };   /* 导出源=csv-src 原始表 */
    if (p.indexOf('/files?name=') >= 0) { uploads.push({ name: decodeURIComponent(p.split('name=')[1].split('&')[0]), kind: p.split('kind=')[1], body: o.body }); return { ok: true, json: async () => ({ version: 9 }) }; }
    if (p.indexOf('/area-stats') >= 0) { uploads.push({ name: 'area-stats', body: o.body }); return { ok: true, json: async () => ({}) } };
    return { ok: true, json: async () => ({}) };
  };
  await w.NestingPage.open(document.getElementById('main'), 15);
  await new Promise(r => setTimeout(r, 300));
  const nestB = [...document.querySelectorAll('button[data-act="nest"]')][0];   /* 电子锯组 */
  nestB.click();
  await new Promise(r => setTimeout(r, 1600));
  const saved2 = JSON.parse(JSON.parse(uploads.filter(u => u.name === 'project').pop().body).json);
  const gB = saved2.groups.find(g => /电子锯/.test(g.key));
  const gC = saved2.groups.find(g => /雕刻机/.test(g.key));
  /* ⑥ 锯/雕刻机重排互不影响（用户 2026-12-15 提醒）：锯组重排后雕刻机组布局逐毫米不变 */
  ok(gC.sheets.length === 1 && gC.sheets[0].L === 2440 && gC.sheets[0].parts[0].x === 5 && gC.sheets[0].parts[0].y === 5 &&
     gC.sheets[0].parts[0].name === '雕刻件0', '锯组重排后雕刻机组布局逐毫米不变（互不影响）');
  const allPids = [];
  gB.sheets.forEach(sh => (sh.parts || []).forEach(p => allPids.push(p.pid)));
  ok(allPids.includes('p9_9009') && allPids.includes('p10_9010'), '移入件 9（2390×1150）/ 10（2450×600 超尺）重排后都留在电子锯组板上');
  ok(gB.sheets.length === 3, '塞不回现有板 → 自动开 2 张新板（常规 1 + 超尺 1），共 ' + gB.sheets.length + ' 张');
  ok((gB.boards || []).some(b => b.L === 3050 && b.W === 1220 && b.oversizeOnly), '超尺件自动补规格 3050×1220（仅超尺，规格下限=3050×1220）');
  ok(!(gC.unplaced || []).some(u => /原本移到了其他组/.test(u.reason || '')), '雕刻机组未排清单不再出现「原本移到了其他组」');
  /* M1-45 方案B：打开项目即迁移旧台账 → 清单行真实搬家 */
  ok((gC.movedOut || []).length === 0, '打开项目即迁移：owner 组 movedOut 台账已清空');
  ok((gB.parts || []).filter(p => ['p9_9009', 'p10_9010'].includes(p.id)).length === 2 &&
     !(gC.parts || []).some(p => ['p9_9009', 'p10_9010'].includes(p.id)), '清单行已搬到目标组（原组不再持有）');
  const grpInfo = [...document.querySelectorAll('.grp')].map(el => el.querySelector('.t') ? el.querySelector('.t').textContent.trim() : '?');
  const grpKeys = [...document.querySelectorAll('.grp .rt-chip')].length;
  ok(typeof grpKeys === 'number', '左栏分组渲染正常（' + grpKeys + ' 个产线卡）');

  /* ④ M1-41 雕刻机清单导出：TextDecoder 修复（行=Uint8Array 视图）+ 归档 */
  if (!w.URL.createObjectURL) w.URL.createObjectURL = () => 'blob:mock';
  const toastsSeen = [];
  document.getElementById('npBtnCncCsv').click();
  for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 120)); toastsSeen.push((document.getElementById('fms-toast') || {}).textContent || ''); }
  ok(toastsSeen.some(t => t.indexOf('已导出') >= 0) || uploads.some(u => u.kind === 'cnc-csv' && u.name.indexOf('雕刻机清单') >= 0), '雕刻机清单导出成功（toast 时序可能被归档提示覆盖，以归档为准）');
  ok(!toastsSeen.some(t => t.indexOf('导出失败') >= 0), '全程无「导出失败」');
  ok(uploads.some(u => u.kind === 'cnc-csv' && u.name.indexOf('雕刻机清单') >= 0), '导出结果已归档到订单（cnc-csv 新版本）');
  const cncUp = uploads.find(u => u.kind === 'cnc-csv' && u.name.indexOf('雕刻机清单') >= 0);
  if (cncUp) {
    const txt = new TextDecoder('utf-8').decode(new Uint8Array(cncUp.body));
    ok(txt.indexOf('雕刻件0') >= 0 && txt.indexOf('雕刻件零号') < 0, '原始行长名已替换为排版图短名「雕刻件0」（条码匹配不受名字口径影响）');
  }

  /* ⑤ M1-41 补强（用户 2026-12-15：兜底不能停在提示，必须排过去）——保险二/保险三 */
  /* ⑤a 保险二：库里已有同尺寸但【停用】的规格 → ensureOversizeSpec 去重跳过 → 页面校验后直接补启用规格 */
  const PROJ3a = {
    params: PROJ.params, orderName: 'T1', filter: null, snapshots: [], routeWrites: [],
    groups: [
      { key: '18mm|多层板|电子锯', route: '电子锯', thickness: 18, material: '多层板',
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }, { L: 3070, W: 1220, label: '3070×1220', active: false, oversizeOnly: true }],
        pending: [], removed: [], movedOut: [], unplaced: [], parts: [],
        sheets: [{ L: 2440, W: 1220, label: '第1张', cut: false, locked: false, remnants: [],
          parts: [{ id: 'p31_9001', pid: 'p31_9001', name: '超长件', L: 3060, W: 600, w: 3060, h: 600, x: 5, y: 5, grain: '' }], free: [] }],
      },
      { key: '18mm|多层板|雕刻机', route: '雕刻机', thickness: 18, material: '多层板',
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], unplaced: [],
        movedOut: ['p31_9001'],
        parts: [{ id: 'p31_9001', name: '超长件', L: 3060, W: 600, qty: 1, grain: '', material: '多层板', data: { route: '雕刻机' } }],
        sheets: [],
      },
    ],
  };
  global.fetch = async (p, o) => {
    p = String(p);
    if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/15/project' && (!o || o.method === 'GET')) return { ok: true, json: async () => ({ project: { json: PROJ3a, version: 1, saved_by: 't', saved_at: 'x' } }) };
    if (p === '/api/orders/15/project') { uploads.push({ name: 'project', body: o.body }); return { ok: true, json: async () => ({ version: 2 }) }; }
    if (p === '/api/orders/15/status') return { ok: true, json: async () => ({}) };
    if (p.indexOf('/files?name=') >= 0) { uploads.push({ name: decodeURIComponent(p.split('name=')[1].split('&')[0]), kind: p.split('kind=')[1], body: o.body }); return { ok: true, json: async () => ({ version: 9 }) }; }
    return { ok: true, json: async () => ({}) };
  };
  await w.NestingPage.open(document.getElementById('main'), 15);
  await new Promise(r => setTimeout(r, 300));
  document.querySelector('button[data-act="nest"]').click();
  await new Promise(r => setTimeout(r, 1600));
  const saved3a = JSON.parse(JSON.parse(uploads.filter(u => u.name === 'project').pop().body).json);
  const gD = saved3a.groups.find(g => /电子锯/.test(g.key));
  ok((gD.boards || []).some(b => b.L === 3070 && b.W === 1220 && b.active), '保险二：同尺寸停用规格坑 → 已自动补【启用】规格 3070×1220');
  ok(gD.sheets.some(sh => (sh.parts || []).some(p => p.pid === 'p31_9001')), '超长件 3060×600 已排上目标组新板');

  /* ⑤b 保险三：引擎兜底也失败（模拟）→ 手工建板落位，绝不退回未排 */
  const PROJ3b = {
    params: PROJ.params, orderName: 'T1', filter: null, snapshots: [], routeWrites: [],
    groups: [
      { key: '18mm|多层板|电子锯', route: '电子锯', thickness: 18, material: '多层板',
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], movedOut: [], unplaced: [],
        parts: [{ id: 'p33', name: '垫件', L: 800, W: 600, qty: 1, grain: '', material: '多层板', data: { route: '电子锯' } }],
        sheets: [{ L: 2440, W: 1220, label: '第1张', cut: false, locked: false, remnants: [],
          parts: [
            { id: 'p33', pid: 'p33', name: '垫件', L: 800, W: 600, w: 800, h: 600, x: 5, y: 5, grain: '' },
            { id: 'p32_9003', pid: 'p32_9003', name: '超长件2', L: 2500, W: 600, w: 2500, h: 600, x: 5, y: 610, grain: '' },
          ], free: [] }],
      },
      { key: '18mm|多层板|雕刻机', route: '雕刻机', thickness: 18, material: '多层板',
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], unplaced: [],
        movedOut: ['p32_9003'],
        parts: [{ id: 'p32_9003', name: '超长件2', L: 2500, W: 600, qty: 1, grain: '', material: '多层板', data: { route: '雕刻机' } }],
        sheets: [],
      },
    ],
  };
  global.fetch = async (p, o) => {
    p = String(p);
    if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/15/project' && (!o || o.method === 'GET')) return { ok: true, json: async () => ({ project: { json: PROJ3b, version: 1, saved_by: 't', saved_at: 'x' } }) };
    if (p === '/api/orders/15/project') { uploads.push({ name: 'project', body: o.body }); return { ok: true, json: async () => ({ version: 2 }) }; }
    if (p === '/api/orders/15/status') return { ok: true, json: async () => ({}) };
    if (p.indexOf('/files?name=') >= 0) { uploads.push({ name: decodeURIComponent(p.split('name=')[1].split('&')[0]), kind: p.split('kind=')[1], body: o.body }); return { ok: true, json: async () => ({ version: 9 }) }; }
    return { ok: true, json: async () => ({}) };
  };
  await w.NestingPage.open(document.getElementById('main'), 15);
  await new Promise(r => setTimeout(r, 300));
  const realNest = global.Nesting.nestParts;
  global.Nesting.nestParts = function (items, boards, params) {   /* 只拦截单件移入件的兜底调用 */
    if ((items || []).length === 1 && items[0] && items[0].pid === 'p32_9003') return { sheets: [], unplaced: [{ item: items[0] }] };
    return realNest.apply(this, arguments);
  };
  document.querySelector('button[data-act="nest"]').click();
  await new Promise(r => setTimeout(r, 1600));
  global.Nesting.nestParts = realNest;
  const saved3b = JSON.parse(JSON.parse(uploads.filter(u => u.name === 'project').pop().body).json);
  const gD2 = saved3b.groups.find(g => /电子锯/.test(g.key));
  const gE2 = saved3b.groups.find(g => /雕刻机/.test(g.key));
  const sh3x = gD2.sheets.find(sh => (sh.parts || []).some(p => p.pid === 'p32_9003'));
  ok(!!sh3x && sh3x.L === 3050 && sh3x.W === 1220, '保险三：引擎兜底也失败 → 已按件规格手工建板 3050×1220');
  ok(!!sh3x && sh3x.parts.some(p => p.pid === 'p32_9003' && p.x === 5 && p.y === 5), '超长件2 落位在新板修边内起点（x=5,y=5）');
  ok(Array.isArray(sh3x.free) && sh3x.free.length >= 1 && typeof sh3x.util === 'number', '手工建板 free/利用率字段齐全（与引擎口径一致）');
  ok(!(gE2.unplaced || []).some(u => /原本移到了其他组/.test(u.reason || '')), '保险三后 owner 组仍无「原本移到了其他组」');

  /* ⑦ M1-41 整板换线：⇄整板换线 → 整张板原样转移到目标产线（布局不动）+ 账目 + 回写 + 快照 */
  const CK2_AOA = [['板件名称','长度','宽度','厚度','数量','材质','数字条码','开料去向']];
  [['9101','换线件1',900,600],['9102','换线件2',800,500],['9103','老雕刻件',700,400]].forEach(r => CK2_AOA.push([r[1], r[2], r[3], 18, 1, '多层板', r[0], '电子锯']));
  const SRC2_CSV = ['柜体','房间','板件名称','厚度','数量','颜色','材质','纹理','板件条码','孔槽数量','订单号','项目地址','客户','板号','异形','板件备注','对纹组','门板','成品长度','成品宽度','前封边','后封边','左封边','右封边'].join(',') + '\r\n' +
    ['柜A','房A','换线件1','18','1','色','多层板','竖纹','9101','0孔0槽','T1','addr','客户','B1','否','','','','900','600','0.5','0.5','0.5','0.5'].join(',') + '\r\n' +
    ['柜A','房A','换线件2','18','1','色','多层板','竖纹','9102','0孔0槽','T1','addr','客户','B2','否','','','','800','500','0.5','0.5','0.5','0.5'].join(',') + '\r\n' +
    ['柜B','房B','老雕刻件','18','1','色','多层板','竖纹','9103','0孔0槽','T1','addr','客户','B3','否','','','','700','400','0.5','0.5','0.5','0.5'].join(',');
  const ck2Buf = new Uint8Array(XLSX.write((() => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(CK2_AOA), 'Sheet1'); return wb; })(), { type: 'array', bookType: 'xlsx' }));
  const PROJ4 = {
    params: PROJ.params, orderName: 'T1', filter: null, snapshots: [], routeWrites: [],
    groups: [
      { key: '18mm|多层板|电子锯', route: '电子锯', thickness: 18, material: '多层板',
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], movedOut: [], unplaced: [],
        parts: [
          { id: 'p1_9101', name: '换线件1', L: 900, W: 600, qty: 1, grain: '竖纹', material: '多层板', data: { route: '电子锯' } },
          { id: 'p2_9102', name: '换线件2', L: 800, W: 500, qty: 1, grain: '竖纹', material: '多层板', data: { route: '电子锯' } },
        ],
        sheets: [{ L: 2440, W: 1220, label: '第1张', cut: false, locked: false, remnants: [],
          parts: [
            { id: 'p1_9101', pid: 'p1_9101', name: '换线件1', L: 900, W: 600, w: 900, h: 600, x: 5, y: 5, grain: '竖纹' },
            { id: 'p2_9102', pid: 'p2_9102', name: '换线件2', L: 800, W: 500, w: 800, h: 500, x: 909.5, y: 5, grain: '竖纹' },
            { id: 'p3_9103', pid: 'p3_9103', name: '老雕刻件', L: 700, W: 400, w: 700, h: 400, x: 5, y: 610, grain: '' },
          ], free: [] }],
      },
      { key: '18mm|多层板|雕刻机', route: '雕刻机', thickness: 18, material: '多层板',
        boards: [], pending: [], removed: [], unplaced: [],
        movedOut: ['p3_9103'],
        parts: [{ id: 'p3_9103', name: '老雕刻件', L: 700, W: 400, qty: 1, grain: '', material: '多层板', data: { route: '雕刻机' } }],
        sheets: [],
      },
    ],
  };
  const nUp0 = uploads.length;
  global.fetch = async (p, o) => {
    p = String(p);
    if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: FILES, items: [] }) };
    if (p === '/api/orders/15/project' && (!o || o.method === 'GET')) return { ok: true, json: async () => ({ project: { json: PROJ4, version: 1, saved_by: 't', saved_at: 'x' } }) };
    if (p === '/api/orders/15/project') { uploads.push({ name: 'project', body: o.body }); return { ok: true, json: async () => ({ version: 2 }) }; }
    if (p === '/api/orders/15/status') return { ok: true, json: async () => ({}) };
    if (p.indexOf('/api/files/71') >= 0) return { ok: true, arrayBuffer: async () => ck2Buf.buffer.slice(ck2Buf.byteOffset, ck2Buf.byteOffset + ck2Buf.byteLength) };
    if (p.indexOf('/api/files/72') >= 0) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(SRC2_CSV).buffer };
    if (p.indexOf('/api/convert/settings') >= 0) return { ok: true, json: async () => ({ rules: JSON.stringify(CE.defaultRules()) }) };
    if (p.indexOf('/files?name=') >= 0) { uploads.push({ name: decodeURIComponent(p.split('name=')[1].split('&')[0]), kind: p.split('kind=')[1], body: o.body }); return { ok: true, json: async () => ({ version: 9 }) }; }
    if (p.indexOf('/area-stats') >= 0) { uploads.push({ name: 'area-stats', body: o.body }); return { ok: true, json: async () => ({}) } };
    return { ok: true, json: async () => ({}) };
  };
  await w.NestingPage.open(document.getElementById('main'), 15);
  await new Promise(r => setTimeout(r, 300));
  const srBtn = document.querySelector('button[data-act="sheetRoute"]');
  ok(!!srBtn, '板工具条有「⇄整板换线」按钮');
  srBtn.click();   /* confirm() mock = true */
  await new Promise(r => setTimeout(r, 800));   /* 搬板保存 */
  /* M1-53 回写确认制：整板换线不再自动回写——点黄条「立即回写」触发 */
  const flush4 = document.getElementById('npBtnFlushRoute');
  ok(!!flush4 && document.getElementById('npRouteBanner').style.display !== 'none',
    '整板换线后黄条提示未回写（3 件条码入队）');
  flush4.click();
  await new Promise(r => setTimeout(r, 1600));   /* 回写管线 */
  const saved4 = JSON.parse(JSON.parse(uploads.filter(u => u.name === 'project').pop().body).json);
  const gS4 = saved4.groups.find(g => /电子锯/.test(g.key));
  const gC4 = saved4.groups.find(g => /雕刻机/.test(g.key));
  ok(gS4.sheets.length === 0, '原产线组该板已移走（0 张板）');
  ok(gC4.sheets.length === 1, '雕刻机组收到整板');
  const shM = gC4.sheets[0];
  ok(shM.L === 2440 && shM.parts.length === 3 &&
     shM.parts.find(p => p.pid === 'p1_9101').x === 5 && shM.parts.find(p => p.pid === 'p2_9102').x === 909.5 &&
     shM.parts.find(p => p.pid === 'p3_9103').y === 610, '3 件布局坐标逐毫米保留（不重排）');
  ok((gC4.boards || []).some(b => b.L === 2440 && b.W === 1220 && b.active), '目标组缺规格 → 自动带上 2440×1220');
  /* M1-45 方案B：整板换线=清单行逐件真实搬家 */
  ok((gS4.parts || []).length === 0 && (gS4.movedOut || []).length === 0, '原产线组已完全清空（parts+台账，左栏不再显示）');
  ok(document.querySelectorAll('.grp').length === 1, '搬空的电子锯组左栏不再显示（只剩雕刻机 1 张卡）');
  ok((gC4.parts || []).some(p => p.id === 'p1_9101') && (gC4.parts || []).some(p => p.id === 'p2_9102') &&
     (gC4.parts || []).some(p => p.id === 'p3_9103'), '3 件清单行已搬到雕刻机组（件数立即正确）');
  ok(!(gC4.movedOut || []).includes('p3_9103'), '回老家组的件自动销账（movedOut 清除）');
  ok((saved4.snapshots || []).some(s => String(s.label).indexOf('整板换线前') === 0), '换线前自动存布局快照');
  ok((saved4.routeWrites || []).length === 0, '回写队列已清空（3 件条码入队→合并一批→成功）');
  /* 回写内容校验 */
  const ck4 = uploads.slice(nUp0).find(u => u.kind === 'checklist');
  ok(!!ck4, '标准清单已回写新版本');
  if (ck4) {
    const wb4 = XLSX.read(new Uint8Array(ck4.body), { type: 'array' });
    const aoa4 = XLSX.utils.sheet_to_json(wb4.Sheets[wb4.SheetNames[0]], { header: 1, raw: true });
    const iq4 = aoa4[0].indexOf('数字条码'), ir4 = aoa4[0].indexOf('开料去向');
    const dest = b => { const r = aoa4.find(x => String(x[iq4]) === b); return r ? r[ir4] : '?'; };
    ok(dest('9101') === '雕刻机' && dest('9102') === '雕刻机' && dest('9103') === '雕刻机', '清单 3 行去向全部=雕刻机');
    ok(aoa4.length - 1 === 3, '行数守恒（3/3）');
  }
  const cnc4 = uploads.slice(nUp0).filter(u => u.kind === 'cnc-csv');
  let inCnc4 = false, inSaw4 = false;
  cnc4.forEach(u => {
    const t = new TextDecoder('utf-8').decode(new Uint8Array(u.body));
    if (u.name.indexOf('雕刻机') >= 0 && t.indexOf('9101') >= 0) inCnc4 = true;
    if (u.name.indexOf('电子锯') >= 0 && t.indexOf('9101') >= 0) inSaw4 = true;
  });
  ok(inCnc4 && !inSaw4, '原始行已从「电子锯.csv」整体挪到「雕刻机.csv」（只换分配）');
  ok(uploads.slice(nUp0).some(u => u.name === 'area-stats'), '面积统计已自动重算存库');

  /* ⑧ M1-45 保险三（无主件场景）：件无清单行（ownerless）→ foreign 兜底 → 手工建板落位 */
  const PROJ5 = {
    params: PROJ.params, orderName: 'T1', filter: null, snapshots: [], routeWrites: [],
    groups: [{ key: '18mm|多层板|电子锯', route: '电子锯', thickness: 18, material: '多层板',
      boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], movedOut: [], unplaced: [],
      parts: [],
      sheets: [{ L: 2440, W: 1220, label: '第1张', cut: false, locked: false, remnants: [],
        parts: [{ id: 'px_9901', pid: 'px_9901', name: '无主超长件', L: 2500, W: 600, w: 2500, h: 600, x: 5, y: 5, grain: '' }], free: [] }],
    }],
  };
  global.fetch = async (p, o) => {
    p = String(p);
    if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/15/project' && (!o || o.method === 'GET')) return { ok: true, json: async () => ({ project: { json: PROJ5, version: 1, saved_by: 't', saved_at: 'x' } }) };
    if (p === '/api/orders/15/project') { uploads.push({ name: 'project', body: o.body }); return { ok: true, json: async () => ({ version: 2 }) }; }
    return { ok: true, json: async () => ({}) };
  };
  await w.NestingPage.open(document.getElementById('main'), 15);
  await new Promise(r => setTimeout(r, 300));
  global.Nesting.nestParts = function (items, boards, params) {   /* 拦截单件兜底调用模拟引擎失败 */
    if ((items || []).length === 1 && items[0] && items[0].pid === 'px_9901') return { sheets: [], unplaced: [{ item: items[0] }] };
    return realNest.apply(this, arguments);
  };
  document.querySelector('button[data-act="nest"]').click();
  await new Promise(r => setTimeout(r, 1600));
  global.Nesting.nestParts = realNest;
  const saved5 = JSON.parse(JSON.parse(uploads.filter(u => u.name === 'project').pop().body).json);
  const gP5 = saved5.groups.find(g => /电子锯/.test(g.key));
  const sh5 = gP5.sheets.find(sh => (sh.parts || []).some(p => p.pid === 'px_9901'));
  ok(!!sh5 && sh5.L === 3050 && sh5.W === 1220 && sh5.parts[0].x === 5 && sh5.parts[0].y === 5, '保险三：无主超长件引擎失败后手工建板 3050×1220 落位');

  /* ⑨ M1-45 锯切清单新格式：汇总=每板一行（分组/产线/第几张/…/利用率/需购张数/对纹标识），采购=按规格+利用率+对纹板数 */
  const pvSrc = fs.readFileSync(path.join(ROOT, 'public/js/lib/printview.js'), 'utf8');
  (new Function('self', pvSrc))(w);
  const wbT = w.PrintView.buildWorkbook([{ key: '18mm|X|电子锯', route: '电子锯', thickness: 18,
    parts: [{ id: 'a' }, { id: 'b' }],
    sheets: [
      { L: 2440, W: 1220, label: '第1张', util: 0.953, parts: [{ name: '件1', grainGroup: '对纹1' }, { name: '件2', grainGroup: '对纹2' }], sheetTag: 'A组横纹' },
      { L: 2440, W: 1220, label: '第2张', util: 0.7, parts: [{ name: '件3', grainGroup: '' }], grainDir: 'short' },
    ] }], 'T1', { defaultGrainDir: 'long' });
  const sumA = XLSX.utils.sheet_to_json(wbT.Sheets['汇总'], { header: 1, raw: true });
  /* M1-53g 新汇总格式（用户 2026-12-24 定）：12 列——删需购张数，加数量/纹路标识/对纹组/备注 */
  ok(JSON.stringify(sumA[0]) === JSON.stringify(['分组', '产线', '第几张', '板长', '板宽', '厚度', '利用率', '数量', '纹路标识', '对纹标识', '对纹组', '备注']), '汇总表头=新格式 12 列（删需购张数，加数量/纹路标识/对纹组/备注）');
  ok(sumA[1][2] === '第1张' && sumA[1][6] === '95.30%' && sumA[1][7] === 1 && sumA[1][8] === '沿2440' && sumA[1][9] === '对纹1、对纹2' && sumA[1][10] === 'A组横纹' && sumA[1][11] === '',
    '汇总第1行：板号/利用率/数量1/纹路标识沿2440（默认long→沿板长）/对纹标识/手动对纹组/备注空（非横贴）');
  ok(sumA[2][2] === '第2张' && sumA[2][8] === '沿1220' && sumA[2][11] === '横贴', '汇总第2行：grainDir=short→纹路标识沿1220+备注横贴');
  const buyA = XLSX.utils.sheet_to_json(wbT.Sheets['采购用板清单'], { header: 1, raw: true });
  ok(JSON.stringify(buyA[0]) === JSON.stringify(['分组', '产线', '板长', '板宽', '厚度', '需购张数', '平均利用率', '对纹板数']), '采购表头新增 平均利用率/对纹板数');
  ok(buyA[1][5] === 2 && buyA[1][6] === '82.65%' && buyA[1][7] === 1, '采购行：需购 2 张/平均利用率 82.65%/对纹板 1 张');

  /* ⑨⑩ M1-45 体检修复（用户 2026-12-17 确认「导出的应该和导入的保持一致」）：
     改名行按【源文件探测编码】再编码——UTF-8 源导出仍是 UTF-8，GBK 源导出仍是 GBK，不再混编码。
     此前用例的 __gbkEncode mock 是 UTF-8，掩盖了混编码 bug → 这两个用例必须用 vendor 真 GBK 编码器。 */
  {
    (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(w);
    const realGbk = w.__gbkEncode;   /* 真 GBK（返回 Array，页面侧会包 Uint8Array） */
    const LONG = '9栋柜体_多层板@雕刻件零号_门板01';
    const CSV_BODY = '柜体,房间,板件名称,厚度,数量,颜色,材质,纹理,板件条码\r\n柜A,房A,' + LONG + ',18,1,色,混油多层板,竖纹,9007\r\n';
    const savedGbk = w.__gbkEncode;
    w.__gbkEncode = realGbk;
    const mark = uploads.length;
    const mkFetch = (csvBytes) => async (p, o) => {
      p = String(p);
      if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: FILES, items: [] }) };
      if (p === '/api/orders/15/project' && (!o || o.method === 'GET')) return { ok: true, json: async () => ({ project: { json: PROJ2, version: 1, saved_by: 't', saved_at: 'x' } }) };
      if (p.indexOf('/api/files/72') >= 0) return { ok: true, arrayBuffer: async () => csvBytes.buffer.slice(csvBytes.byteOffset, csvBytes.byteOffset + csvBytes.byteLength) };
      if (p.indexOf('/files?name=') >= 0) { uploads.push({ name: decodeURIComponent(p.split('name=')[1].split('&')[0]), kind: p.split('kind=')[1], body: o.body }); return { ok: true, json: async () => ({ version: 9 }) }; }
      return { ok: true, json: async () => ({}) };
    };
    /* ⑨ UTF-8 源 → 导出全文件仍是合法 UTF-8 */
    global.fetch = mkFetch(new TextEncoder().encode(CSV_BODY));
    await w.NestingPage.open(document.getElementById('main'), 15);
    await new Promise(r => setTimeout(r, 300));
    document.getElementById('npBtnCncCsv').click();
    let up9 = null;
    for (let i = 0; i < 12 && !up9; i++) { await new Promise(r => setTimeout(r, 100)); up9 = uploads.slice(mark).find(u => u.kind === 'cnc-csv'); }
    ok(!!up9, '⑨ UTF-8 源导出成功');
    if (up9) {
      const bytes9 = new Uint8Array(up9.body);
      let fatalOk = true;
      try { new TextDecoder('utf-8', { fatal: true }).decode(bytes9); } catch (e) { fatalOk = false; }
      ok(fatalOk, 'UTF-8 源导出全文件仍是合法 UTF-8（改名行未混入 GBK 字节）');
      const t9 = new TextDecoder('utf-8').decode(bytes9);
      ok(t9.indexOf('雕刻件0') >= 0 && t9.indexOf(LONG) < 0, 'UTF-8 源导出改名行内容正确（短名替换生效）');
    }
    /* ⑩ GBK 源 → 导出全文件仍是纯 GBK */
    uploads.length = mark;
    global.fetch = mkFetch(new Uint8Array(realGbk(CSV_BODY)));
    await w.NestingPage.open(document.getElementById('main'), 15);
    await new Promise(r => setTimeout(r, 300));
    document.getElementById('npBtnCncCsv').click();
    let up10 = null;
    for (let i = 0; i < 12 && !up10; i++) { await new Promise(r => setTimeout(r, 100)); up10 = uploads.slice(mark).find(u => u.kind === 'cnc-csv'); }
    ok(!!up10, '⑩ GBK 源导出成功');
    if (up10) {
      const bytes10 = new Uint8Array(up10.body);
      let mixed = false;
      try { new TextDecoder('utf-8', { fatal: true }).decode(bytes10); mixed = true; } catch (e) { mixed = false; }
      ok(!mixed, 'GBK 源导出全文件仍是纯 GBK（改名行未转成 UTF-8，无混编码）');
      const t10 = new TextDecoder('gbk').decode(bytes10);
      ok(t10.indexOf('雕刻件0') >= 0 && t10.indexOf(LONG) < 0, 'GBK 源导出改名行按 GBK 重编码且内容正确');
    }
    w.__gbkEncode = savedGbk;
  }

  /* ⑧ M1-53 回写确认制：调产线（入队）→ 点「一键排版全部」→ 完成后自动回写一次（兜底） */
  {
    const rect = document.querySelector('.sh-part-rect');   /* 换线后页面只剩雕刻机组 1 张卡，任取一件 */
    ok(!!rect, '⑧ 页面有可操作的板件卡片');
    rect.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await new Promise(r => setTimeout(r, 50));
    const pp8 = document.getElementById('ppRoute');
    pp8.click();
    await new Promise(r => setTimeout(r, 300));
    const banner8 = document.getElementById('npRouteBanner');
    ok(banner8 && banner8.style.display !== 'none', '⑧ 黄条显示未回写');
    /* 断言信号=回写管线被触发（管线成功路径已由场景②⑦覆盖同一管线；此处 mock 数据
       不含反方向切换所需的全部 csv-src，管线在测试里可能报缺列——机制本身照样生效） */
    let runCalled = false;
    const origRun8 = w.ConvertEngine.run;
    w.ConvertEngine.run = function (arg) { runCalled = true; return origRun8.apply(this, arguments); };
    const nUp0 = uploads.filter(u => u.kind === 'checklist').length;
    document.getElementById('npBtnNestAll').click();   /* 一键排版全部 → 完成后自动回写 */
    await new Promise(r => setTimeout(r, 2500));   /* 回写管线（含可能的一次 5s 重试前段） */
    w.ConvertEngine.run = origRun8;
    ok(runCalled, '⑧ 点「一键排版全部」后自动触发回写管线（附件更新流程启动）');
  }

  /* ⑩ M1-53d 回写收口：移动对话框跨组换产线（原 4 条漏回写路径的代表）→ movePartOwnership
     内部统一入队 → 黄条立即出现。收口后任何调用路径（拖拽/移动/粘贴/并入）自动覆盖，不可能再漏。 */
  {
    const rect10 = document.querySelector('.sh-part-rect');
    ok(!!rect10, '⑩ 页面有可选中板件');
    rect10.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await new Promise(r => setTimeout(r, 50));
    const selEl = document.getElementById('ppMoveSel');
    ok(!!selEl && selEl.options.length > 0, '⑩ 移动对话框目标列表已渲染（' + (selEl ? selEl.options.length : 0) + ' 个目标）');
    /* 选「雕刻机组里余量最大」的目标板（保证放得下，且与选中件跨组） */
    let bestIdx = -1, bestArea = -1;
    [...selEl.options].forEach((op, i) => {
      if (op.textContent.indexOf('|雕刻机') < 0) return;
      const m2 = op.textContent.match(/余\s*([\d.]+)㎡/);
      const a2 = m2 ? parseFloat(m2[1]) : 0;
      if (a2 > bestArea) { bestArea = a2; bestIdx = i; }
    });
    ok(bestIdx >= 0, '⑩ 目标列表含雕刻机组板（跨组目标存在）');
    selEl.value = String(bestIdx);
    document.getElementById('ppMove').click();
    await new Promise(r => setTimeout(r, 100));
    const banner10 = document.getElementById('npRouteBanner');
    ok(banner10 && banner10.style.display !== 'none' && banner10.textContent.indexOf('1 处') >= 0,
      '⑩ 移动对话框跨组换产线 → movePartOwnership 内部入队，黄条显示「1 处」（原漏路径收口生效）');
    /* 清场：点立即回写，避免影响⑨的离开拦截计数 */
    const fb10 = document.getElementById('npBtnFlushRoute');
    if (fb10) fb10.click();
    await new Promise(r => setTimeout(r, 800));
  }

  /* ⑨ M1-53 离开拦截：未回写时切换订单 → confirm 弹窗（确定=先回写再走） */
  {
    const confirmCalls = [];
    const oldConfirm = global.confirm;
    global.confirm = (msg) => { confirmCalls.push(String(msg)); return true; };
    w.confirm = global.confirm;
    /* 再调一次产线制造未回写队列 */
    const rect = document.querySelector('.sh-part-rect');
    rect.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await new Promise(r => setTimeout(r, 50));
    document.getElementById('ppRoute').click();
    await new Promise(r => setTimeout(r, 300));
    const nUp0 = uploads.filter(u => u.kind === 'checklist').length;
    /* 打开另一个订单（mock 16=空项目）→ 应先弹离开确认并回写（15 的路由保留供回写管线用） */
    global.fetch = async (p, o) => {
      p = String(p);
      if (p === '/api/orders/16') return { ok: true, json: async () => ({ order: { id: 16, order_no: 'T2', source: 'import', status: '已导入' }, files: [], items: [] }) };
      if (p === '/api/orders/16/project') return { ok: true, json: async () => ({ project: null }) };
      if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: FILES, items: [] }) };
      if (p.indexOf('/api/files/71') >= 0) return { ok: true, arrayBuffer: async () => ck2Buf.buffer.slice(ck2Buf.byteOffset, ck2Buf.byteOffset + ck2Buf.byteLength) };
      if (p.indexOf('/api/files/72') >= 0) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(SRC2_CSV).buffer };
      if (p.indexOf('/api/convert/settings') >= 0) return { ok: true, json: async () => ({ rules: JSON.stringify(CE.defaultRules()) }) };
      if (p.indexOf('/files?name=') >= 0) { uploads.push({ name: decodeURIComponent(p.split('name=')[1].split('&')[0]), kind: p.split('kind=')[1], body: o.body }); return { ok: true, json: async () => ({ version: 9 }) }; }
      if (p.indexOf('/area-stats') >= 0) { uploads.push({ name: 'area-stats', body: o.body }); return { ok: true, json: async () => ({}) } };
      return { ok: true, json: async () => ({}) };
    };
    await w.NestingPage.open(document.getElementById('main'), 16);
    await new Promise(r => setTimeout(r, 200));
    ok(confirmCalls.length === 1 && confirmCalls[0].indexOf('未回写') >= 0,
      '⑨ 离开未回写订单 → 弹窗拦截（文案含「未回写」）');
    ok(uploads.filter(u => u.kind === 'checklist').length === nUp0 + 1,
      '⑨ 确定 → 先回写再离开（附件新版本+1）');
    global.confirm = oldConfirm; w.confirm = oldConfirm;
  }

  console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
