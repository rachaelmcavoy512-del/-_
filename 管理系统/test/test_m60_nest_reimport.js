/* ============================================================
 * test_m60_nest_reimport.js — 补单标准清单版本更新时提示重新导入（正单零影响）
 * 运行：node test/test_m60_nest_reimport.js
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

async function main() {
  const rawBuf = fs.readFileSync(SAMPLE);
  const csvText = new TextDecoder('gbk').decode(rawBuf);
  const XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  const conv = CE.run({ text: csvText });
  const wb = CE.buildWorkbook(XLSX, conv.fullAoa.slice(0, 3), conv.rules);   // 表头 + 2 块
  const xlsxBuf = Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));

  async function scenario(source) {
    let confirmCalls = 0, savedState = null, checklistFileId = 10;
    const baseGroups = [{ key: '18|木皮|电子锯', parts: [{ id: 'p0_001', name: '老板件', L: 1000, W: 500, T: 18, qty: 1 }], boards: [], sheets: [], unplaced: [], removed: [], movedOut: [], util: 0 }];
    const oldProject = { groups: baseGroups, checklistFileId: 10, params: { grouping: 'material' }, snapshots: [], routeWrites: [] };
    const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    global.window = dom.window; global.document = dom.window.document;
    global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
    global.Event = dom.window.Event;
    global.confirm = () => { confirmCalls++; return true; };
    dom.window.confirm = global.confirm;
    global.XLSX = XLSX; dom.window.XLSX = XLSX; dom.window.ConvertEngine = CE;
    (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/lib/importer.js'), 'utf8')))(dom.window);
    global.Importer = dom.window.Importer;
    const fetches = [];
    global.fetch = async (p, init) => {
      const u = String(p);
      fetches.push(u + (init && init.method ? ':' + init.method : ''));
      if (u === '/api/orders/2') return { ok: true, json: async () => ({
        order: { id: 2, order_no: 'BD-20261223-01', source: source, customer: '测试', status: '排版中' },
        files: [{ id: 11, kind: 'checklist', orig_name: '新标准清单.xlsx' }], items: [],
      }) };
      if (u === '/api/files/11') return { ok: true, arrayBuffer: async () => xlsxBuf.buffer.slice(xlsxBuf.byteOffset, xlsxBuf.byteOffset + xlsxBuf.byteLength) };
      if (u === '/api/orders/2/project' && init && init.method === 'PUT') {
        const payload = JSON.parse(init.body);
        savedState = typeof payload.json === 'string' ? JSON.parse(payload.json) : payload.json;
        return { ok: true, json: async () => ({ ok: true, version: 2 }) };
      }
      if (u === '/api/orders/2/project') return { ok: true, json: async () => ({ project: { json: savedState || oldProject, version: 1 } }) };
      return { ok: true, json: async () => ({}) };
    };
    require(path.join(ROOT, 'public/js/nesting-page.js'));
    await (dom.window.NestingPage || global.__NP).open(document.getElementById('main'), 2);
    global.__NP = dom.window.NestingPage || global.__NP;
    await new Promise(r => setTimeout(r, 1400));   // 云端防抖保存 1200ms
    return { confirmCalls, savedState: savedState || oldProject };
  }

  const sup = await scenario('manual');
  ok(sup.confirmCalls === 1, '补单清单版本变化时弹窗询问是否重新导入（confirm 调用 1 次）');
  ok(sup.savedState.checklistFileId === 11 && sup.savedState.groups.some(g => g.parts.some(p => p.name === '老板件') === false),
    '确认后重新导入新清单并更新 checklistFileId=11');

  /* M1-74（用户 2026-12-26 确认，订单 261226-293 事故）：清单更新检测从「仅补单」推广到全部单型——
     正单（import）清单版本变化同样弹窗询问（此前正单不提示，排版沿用旧分组致数据校验 33 处不一致）。 */
  const normal = await scenario('import');
  ok(normal.confirmCalls === 1, 'M1-74：正单清单版本变化同样弹窗询问（旧口径=不弹窗，已按新规则更新）');
  ok(normal.savedState.checklistFileId === 11, 'M1-74：正单确认后同样重导并更新 checklistFileId=11');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
