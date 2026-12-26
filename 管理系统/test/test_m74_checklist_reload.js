/* ============================================================
 * test_m74_checklist_reload.js — M1-74 标准清单更新检测推广到全部单型（2026-12-26）
 * 事故：订单 261226-293（import 单）第二次上传清单（全电子锯）后进排版无提示，
 * 排版继续按旧清单分组（雕刻机 4 组 33 件），重排无效，数据校验暴露 33 处不一致。
 * 根因：M1-60 检测只对补单（source==='manual'）生效。修复：全部单型统一检测。
 * 运行：node test/test_m74_checklist_reload.js（需 npm i jsdom）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const ROOT = path.join(__dirname, '..');

/* 新版标准清单（全电子锯 4 件——模拟用户第二次上传） */
function buildChecklistXlsx() {
  const XLSX = require(path.join(ROOT, 'public', 'js', 'vendor', 'xlsx.full.min.js'));
  const wb = XLSX.utils.book_new();
  const aoa = [
    ['板件名称', '长度', '宽度', '厚度', '材质', '纹理', '数字条码', '开料去向'],
    ['背板02', 600, 400, 18, '混油多层板', '无纹理', '2646954013611', '电子锯'],
    ['护墙板02', 800, 300, 18, '混油多层板', '无纹理', '2646962254495', '电子锯'],
    ['台面-倒圆角', 700, 350, 18, '混油多层板', '无纹理', '2646945892959', '电子锯'],
    ['层板-开灯槽', 500, 300, 18, '混油多层板', '无纹理', '2646945242655', '电子锯'],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '标准清单');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}

const mkPart = (id, name) => ({ id, pid: id, name, L: 600, W: 400, T: 18, material: '混油多层板', color: '', grain: '无纹理', grainGroup: '', route: '雕刻机', data: {} });

/* 旧项目：雕刻机组（2件）+ 电子锯组（2件），checklistFileId=277（旧版） */
function mkProj(checklistFileId) {
  const proj = {
    params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 },
    orderName: 'M1-74清单更新检测',
    groups: [
      {
        key: '18mm|混油多层板|雕刻机', route: '雕刻机', material: '混油多层板', thickness: 18,
        parts: [mkPart('p1_2646954013611', '背板02'), mkPart('p2_2646962254495', '护墙板02')],
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
        sheets: [], unplaced: [], removed: [], movedOut: [], pending: [], util: 0, grainNotes: [],
      },
      {
        key: '18mm|混油多层板|电子锯', route: '电子锯', material: '混油多层板', thickness: 18,
        parts: [mkPart('p3_2646945892959', '台面-倒圆角'), mkPart('p4_2646945242655', '层板-开灯槽')],
        boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
        sheets: [], unplaced: [], removed: [], movedOut: [], pending: [], util: 0, grainNotes: [],
      },
    ],
    openKey: '18mm|混油多层板|电子锯', clip: [], snapshots: [], routeWrites: [],
    filter: null, search: null, groupFilter: '',
  };
  if (checklistFileId !== undefined) proj.checklistFileId = checklistFileId;
  return proj;
}

async function boot(opts) {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.CSS = { escape: s => String(s) };
  const confirmCalls = [];
  global.confirm = dom.window.confirm = (msg) => { confirmCalls.push(msg); return !!opts.confirmResult; };
  document.elementsFromPoint = () => [];
  dom.window.SVGElement.prototype.getBoundingClientRect = function () {
    return { left: 0, top: 0, right: 596, bottom: 300, width: 596, height: 300, x: 0, y: 0 };
  };
  const proj = mkProj(opts.checklistFileId);
  const putPayloads = [];
  const xlsxAb = opts.withChecklistFile === false ? null : buildChecklistXlsx();
  global.fetch = async (p, o) => {
    if (p === '/api/orders/99') {
      return {
        ok: true,
        json: async () => ({
          order: { id: 99, order_no: 'T-74', source: 'import', status: '排版中' },
          files: opts.withChecklistFile === false ? [] : [{ id: 281, kind: 'checklist', orig_name: '标准清单.xlsx' }],
          items: [],
        }),
      };
    }
    if (p === '/api/orders/99/project' && o && o.method === 'PUT') {
      const outer = JSON.parse(o.body);
      putPayloads.push(typeof outer.json === 'string' ? JSON.parse(outer.json) : outer.json);
      return { ok: true, json: async () => ({ ok: true, version: 2 }) };
    }
    if (p === '/api/orders/99/project') return { ok: true, json: async () => ({ project: { json: proj, version: 1, saved_by: 't', saved_at: 'x' } }) };
    if (p === '/api/files/281') return { ok: true, arrayBuffer: async () => xlsxAb };
    return { ok: true, json: async () => ({}) };
  };
  const XLSX = require(path.join(ROOT, 'public', 'js', 'vendor', 'xlsx.full.min.js'));
  global.XLSX = XLSX;
  dom.window.XLSX = XLSX;
  const importerSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'lib', 'importer.js'), 'utf8');
  (new Function('self', importerSrc))(dom.window);
  global.Importer = dom.window.Importer;   /* M1-73 教训：裸引用必须挂 global */
  const npPath = require.resolve(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  delete require.cache[npPath];
  global.Nesting = require(path.join(ROOT, 'public', 'js', 'lib', 'nesting.js'));
  dom.window.Nesting = global.Nesting;
  require(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  await dom.window.NestingPage.open(document.getElementById('main'), 99);
  await new Promise(r => setTimeout(r, 300));
  return { dom, confirmCalls, putPayloads };
}
const grpKeys = () => [...document.querySelectorAll('.grp-h')].map(x => x.textContent);

async function main() {
  /* ===== ① import 单 + 清单已更新 + 用户确认 → 重新导入按新清单重建 ===== */
  console.log('1. import 单清单已更新 + 确认 → 自动重新导入（修复核心场景）');
  let r = await boot({ checklistFileId: 277, confirmResult: true });
  ok(r.confirmCalls.length === 1 && /标准清单已更新/.test(r.confirmCalls[0]), '① 弹窗询问是否重新导入（此前 import 单无任何提示）');
  await new Promise(x => setTimeout(x, 1800));   // save 防抖 1.2s——等重新导入后的自动保存落盘
  const keys1 = grpKeys();
  ok(keys1.length === 1 && keys1[0].indexOf('电子锯') >= 0, '① 重新导入后分组=新清单口径（1 组全电子锯，实际: ' + keys1.map(k => k.slice(0, 26)).join(' | ') + '）');
  ok(r.putPayloads.some(d => d.checklistFileId === 281), '① 保存的项目 checklistFileId 更新为最新清单 281');

  /* ===== ② 用户点取消 → 保持旧排版 + 提醒 ===== */
  console.log('2. 用户取消 → 保持现状 + 提示可数据校验');
  r = await boot({ checklistFileId: 277, confirmResult: false });
  ok(r.confirmCalls.length === 1, '② 仍弹窗询问');
  const keys2 = grpKeys();
  ok(keys2.some(k => k.indexOf('雕刻机') >= 0), '② 取消后保留旧分组（雕刻机组仍在，实际 ' + keys2.length + ' 组）');
  const toastEl = document.getElementById('fms-toast');
  ok(toastEl && /数据校验/.test(toastEl.textContent), '② 取消后弹提示引导「✓数据校验」查看明细（实际: ' + (toastEl ? toastEl.textContent.slice(0, 40) : '') + '…）');

  /* ===== ③ 排版对应最新清单 → 不打扰 ===== */
  console.log('3. checklistFileId=最新 → 不弹窗');
  r = await boot({ checklistFileId: 281, confirmResult: true });
  ok(r.confirmCalls.length === 0, '③ 版本一致不弹窗（正常打开零打扰）');

  /* ===== ④ 老项目无 checklistFileId → 静默补记，不弹窗 ===== */
  console.log('4. 老项目缺 checklistFileId → 补记不弹窗');
  r = await boot({ checklistFileId: undefined, confirmResult: true });
  ok(r.confirmCalls.length === 0, '④ 首次打开不弹窗（补记行为）');
  await new Promise(x => setTimeout(x, 1800));   // save 防抖 1.2s
  ok(r.putPayloads.some(d => d.checklistFileId === 281), '④ 补记 checklistFileId=281 随保存落盘');

  console.log('\n========== M1-74 结果: ' + pass.length + ' 通过, ' + fail.length + ' 失败 ==========');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('测试异常:', e); process.exit(1); });
