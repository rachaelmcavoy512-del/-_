/* ============================================================
 * test_m75_grainarrow.js — M1-75 大板纹路双箭头虚线（2026-12-28 用户确认方案A）
 * 木皮/免漆大板排版图画纹路双箭头虚线（横=纹沿板长/竖=纹沿板宽，半透明无文字）；
 * 材质含「混油」的大板无纹路不画；界面卡片 + 打印排版图 + 一键下载 PDF 同步生效。
 * 运行：node test/test_m75_grainarrow.js（需 npm i jsdom）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const ROOT = path.join(__dirname, '..');
global.XLSX = require(path.join(ROOT, 'public', 'js', 'vendor', 'xlsx.full.min.js'));
const PrintView = require(path.join(ROOT, 'public', 'js', 'lib', 'printview.js')).PrintView;

/* 提取箭头 <line> 判断方向 */
const lineOf = (svg) => {
  const m = svg.match(/np-grain-line[\s\S]*?<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/);
  return m ? { x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4] } : null;
};
const arrowsOf = (svg) => (svg.match(/<polyline /g) || []).length;

const mkSheet = (grainDir) => ({
  label: '第1张', L: 2440, W: 1220, util: 0.6, remnants: [],
  parts: [{ id: 'p1', pid: 'p1', name: '背板02', x: 5, y: 5, w: 600, h: 400, rot: false }],
  grainDir,
});

async function main() {
  console.log('1. PrintView.sheetSvg 纹路箭头');
  const sLong = PrintView.sheetSvg(mkSheet('long'), 0.15, true, 'long');
  const lL = lineOf(sLong);
  ok(!!lL && lL.y1 === lL.y2, '① 木皮板 grainDir=long：箭头横向（y1=y2，纹沿板长）');
  ok(arrowsOf(sLong) === 2, '① 两端双箭头（polyline×2，无 marker 文字）');
  ok(sLong.indexOf('木纹') < 0 && sLong.indexOf('沿2440') < 0, '① 线中央无文字标注（用户定）');

  const sShort = PrintView.sheetSvg(mkSheet('short'), 0.15, true, 'short');
  const lS = lineOf(sShort);
  ok(!!lS && lS.x1 === lS.x2, '② grainDir=short：箭头纵向（x1=x2，纹沿板宽）');

  const sNone = PrintView.sheetSvg(mkSheet(null), 0.15, true, null);
  ok(sNone.indexOf('np-grain-line') < 0, '③ grainDir=null（混油大板）：不画箭头');
  const sUndef = PrintView.sheetSvg(mkSheet(undefined), 0.15, true, undefined);
  ok(sUndef.indexOf('np-grain-line') < 0, '③ 未传 grainDir：不画（向后兼容旧调用）');

  console.log('2. buildLayoutDoc 透传（打印排版图）');
  const doc = PrintView.buildLayoutDoc([mkSheet('long'), mkSheet(null)], '测试订单', '12mm|木皮欧松板木皮1|电子锯');
  ok((doc.match(/np-grain-line/g) || []).length === 1, '④ 文档两页：木皮页有箭头、混油页无（实际 np-grain-line×' + (doc.match(/np-grain-line/g) || []).length + '）');

  console.log('3. 界面卡片（jsdom）：木皮画、混油不画');
  {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    global.window = dom.window; global.document = dom.window.document;
    global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
    global.Event = dom.window.Event; global.CSS = { escape: s => String(s) };
    global.confirm = () => true; dom.window.confirm = () => true;
    document.elementsFromPoint = () => [];
    const mkPart = (id, name) => ({ id, pid: id, name, L: 600, W: 400, T: 18, material: '混油多层板', color: '', grain: '无纹理', grainGroup: '', data: {} });
    const proj = {
      params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 },
      orderName: 'M1-75纹路箭头测试',
      groups: [
        { key: '12mm|木皮欧松板木皮1|电子锯', route: '电子锯', material: '木皮欧松板木皮1', thickness: 12,
          parts: [mkPart('a1', '木皮板件1')], boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
          sheets: [{ L: 2440, W: 1220, label: '第1张', locked: false, cut: false, parts: [{ id: 'a1', pid: 'a1', name: '木皮板件1', x: 5, y: 5, w: 600, h: 400, rot: false, L: 600, W: 400, grain: '无纹理', grainGroup: '' }], free: [], remnants: [], util: 0.1, usedArea: 240000, waste: 0 }],
          unplaced: [], removed: [], movedOut: [], pending: [], util: 0.1, grainNotes: [] },
        { key: '18mm|混油多层板|电子锯', route: '电子锯', material: '混油多层板', thickness: 18,
          parts: [mkPart('b1', '混油板件1')], boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
          sheets: [{ L: 2440, W: 1220, label: '第1张', locked: false, cut: false, parts: [{ id: 'b1', pid: 'b1', name: '混油板件1', x: 5, y: 5, w: 600, h: 400, rot: false, L: 600, W: 400, grain: '无纹理', grainGroup: '' }], free: [], remnants: [], util: 0.1, usedArea: 240000, waste: 0 }],
          unplaced: [], removed: [], movedOut: [], pending: [], util: 0.1, grainNotes: [] },
      ],
      openKey: '12mm|木皮欧松板木皮1|电子锯', clip: [], snapshots: [], routeWrites: [],
      filter: null, search: null, groupFilter: '',
    };
    global.fetch = async (p) => {
      if (p === '/api/orders/99') return { ok: true, json: async () => ({ order: { id: 99, order_no: 'T-75', source: 'import', status: '排版中' }, files: [], items: [] }) };
      if (p === '/api/orders/99/project') return { ok: true, json: async () => ({ project: { json: proj, version: 1, saved_by: 't', saved_at: 'x' } }) };
      return { ok: true, json: async () => ({}) };
    };
    (new Function('self', fs.readFileSync(path.join(ROOT, 'public', 'js', 'lib', 'importer.js'), 'utf8')))(dom.window);
    global.Importer = dom.window.Importer;
    const npPath = require.resolve(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
    delete require.cache[npPath];
    global.Nesting = require(path.join(ROOT, 'public', 'js', 'lib', 'nesting.js'));
    dom.window.Nesting = global.Nesting;
    require(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
    await dom.window.NestingPage.open(document.getElementById('main'), 99);
    await new Promise(r => setTimeout(r, 300));
    const cards = [...document.querySelectorAll('.sh-card')];
    const woodSvg = cards.find(c => c.querySelector('.ttl') && c.querySelector('.ttl').textContent.indexOf('木皮') >= 0);
    const osSvg = cards.find(c => c.querySelector('.ttl') && c.querySelector('.ttl').textContent.indexOf('混油') >= 0);
    ok(woodSvg && woodSvg.querySelector('.np-grain-line'), '⑤ 木皮组卡片排版图有纹路箭头');
    ok(osSvg && !osSvg.querySelector('.np-grain-line'), '⑥ 混油组卡片排版图无箭头');
  }

  console.log('\n========== M1-75 结果: ' + pass.length + ' 通过, ' + fail.length + ' 失败 ==========');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('测试异常:', e); process.exit(1); });
