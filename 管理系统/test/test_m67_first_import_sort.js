/* ============================================================
 * test_m67_first_import_sort.js — 首次导入清单后木皮1/木皮2 聚拢排序（与退出重进一致）
 * 根因：importParts 建组后漏调 Importer.sortGroups，只走了 groupParts 旧序；
 *       恢复云端项目时 open() 调 sortGroups，所以重进才对。
 * 运行：node test/test_m67_first_import_sort.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; dom.window.confirm = () => true; global.confirm = () => true;
  const XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  global.XLSX = XLSX; dom.window.XLSX = XLSX;
  require(path.join(ROOT, 'public/js/vendor/gbk.js'));
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/lib/importer.js'), 'utf8')))(dom.window);
  global.Importer = dom.window.Importer;

  const mk = (pid, T, material) => ({ pid, name: '板' + pid, L: 600, W: 400, T: String(T), qty: 1, material,
    color: '', grain: '', edge: '0|0|0|0', note: '', grain_group: '', barcode: 'BC' + pid, order_name: '测试地址' });
  /* 故意交错输入木皮1/木皮2 与不同厚度，模拟用户 261223-267 场景 */
  const items = [
    mk('001', 18, '双面木皮多层板木皮2'),
    mk('002', 18, '双面木皮多层板木皮1'),
    mk('003', 5, '双面木皮多层板木皮1'),
    mk('004', 18, '双面木皮多层板木皮2'),
    mk('005', 22, '木皮铝蜂窝木皮1'),
  ];
  global.fetch = async p => {
    const u = String(p);
    if (u === '/api/orders/2') return { ok: true, json: async () => ({
      order: { id: 2, order_no: '261223-267', source: 'manual', status: '已导入', customer: '测试', address: '测试地址' },
      files: [], items: items, project: null,
    }) };
    if (u === '/api/orders/2/project' || u.indexOf('/api/orders/2/project') === 0) return { ok: true, json: async () => ({ project: null }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/nesting-page.js'));
  await dom.window.NestingPage.open(document.getElementById('main'), 2);
  await new Promise(r => setTimeout(r, 120));

  const heads = Array.prototype.map.call(document.querySelectorAll('#main .grp-h'), el => el.textContent);
  const mats = heads.map(h => (h.match(/(\d+mm\|[^|（(]+)/) || [])[1] || '');
  ok(mats.length === 4, '首次导入 → 4 个材质/厚度分组（实际 ' + mats.length + '）：' + mats.join(' / '));
  const i1 = mats.map((m, i) => m && m.includes('木皮1') ? i : -1).filter(i => i >= 0);
  const i2 = mats.map((m, i) => m && m.includes('木皮2') ? i : -1).filter(i => i >= 0);
  ok(i1.length === 3 && i2.length === 1, '木皮1 三个厚度组、木皮2 一个厚度组');
  ok(Math.max.apply(null, i1) < Math.min.apply(null, i2),
    '首次导入即按木皮种类聚拢：木皮1 全部排在木皮2 之前（' + mats.join(' / ') + '）');
  const t1 = i1.map(i => parseInt(mats[i], 10));
  ok(t1.every((v, k) => k === 0 || t1[k - 1] <= v), '木皮1 种类内仍按厚度升序（5→18→22mm）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
