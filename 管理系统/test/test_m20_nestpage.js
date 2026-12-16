/* ============================================================
 * test_m20_nestpage.js — 开料排版页 jsdom 集成测试（M1-21）
 * 覆盖：真实附件导入 → 「开料去向」筛选 → 坏值自动纠正 → 批量改判链路
 * 背景：用户云端项目里保存的筛选带错别字"电子据"→全部排除且下拉看着像对的。
 * 运行：node test_m20_nestpage.js（需 npm i jsdom；依赖本机真实标准清单附件）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const ROOT = path.join(__dirname, '..');
const XLSX_PATH = path.join(ROOT, 'public', 'js', 'vendor', 'xlsx.full.min.js');
const CSV_FILE = 'C:/Users/change/Desktop/柜柜/排版完整流程测试/261204-195-26-11506杭州-国悦府21-2_分类导出/261204-195-26-11506杭州-国悦府21-2_样表下载.csv';

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;

  const XLSX = require(XLSX_PATH);
  global.XLSX = XLSX;
  global.window.XLSX = XLSX;
  global.window.ConvertEngine = require(path.join(ROOT, 'public', 'js', 'lib', 'convert-engine.js')).ConvertEngine;

  /* 现场用真实 CSV 转换生成标准清单（不依赖测试环境 DB 文件） */
  const CE0 = global.window.ConvertEngine;
  const csvText0 = new TextDecoder('gbk').decode(fs.readFileSync(CSV_FILE));
  const conv0 = CE0.run({ text: csvText0 });
  const wb0 = CE0.buildWorkbook(XLSX, conv0.fullAoa, conv0.rules);
  const xlsxOut0 = XLSX.write(wb0, { type: 'array', bookType: 'xlsx' });   // ArrayBuffer
  const ab = xlsxOut0;
  global.fetch = async (p) => {
    if (p === '/api/orders/2') return { ok: true, json: async () => ({ order: { id: 2, order_no: '261204-195', source: 'import', status: '排版中' }, files: [{ id: 2, kind: 'checklist', orig_name: '标准清单.xlsx' }], items: [] }) };
    if (p === '/api/orders/2/project') return { ok: true, json: async () => ({ project: null }) };
    if (p === '/api/files/2') return { ok: true, arrayBuffer: async () => ab };
    return { ok: true, json: async () => ({}) };
  };

  const importerSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'lib', 'importer.js'), 'utf8');
  (new Function('self', importerSrc))(dom.window);
  global.Importer = dom.window.Importer;
  require(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  const NP = dom.window.NestingPage;

  /* 场景：本机保存了带错别字的去向筛选（用户真实踩坑：电子据） */
  localStorage.setItem('fms_ns_filter_v1', JSON.stringify({ conds: [{ field: 'route', op: 'contains', value: '电子据', value2: '' }], match: 'all' }));
  const mainEl = document.getElementById('main');
  await NP.open(mainEl, 2);
  await new Promise(r => setTimeout(r, 200));

  const grpHeads = mainEl.querySelectorAll('.grp-h');
  /* M1-40：分组键加「开料去向」后缀 → 同材质按锯/雕拆成两组（11 材质组 → 15 组） */
  ok(grpHeads.length === 15, '导入 180 板件 → 15 个材质×去向分组（实际 ' + grpHeads.length + '）');
  const badFixed = !JSON.parse(localStorage.getItem('fms_ns_filter_v1') || '{}').conds || (localStorage.getItem('fms_ns_filter_v1') || '').includes('电子锯');
  ok(badFixed, '筛选里的错别字"电子据"已自动纠正为有效去向');

  /* 对话框：开料去向=电子锯（等于）→ 应用 → 应排除 94 / 参与 86 */
  document.getElementById('npBtnFilter').click();
  const fieldSel = document.querySelector('#nf-conds select[data-k="field"]');
  fieldSel.value = 'route';
  fieldSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 10));
  const valSel = document.querySelector('#nf-conds select[data-k="value"]');
  const opts = [...valSel.options].map(o => o.value);
  ok(opts.includes('电子锯') && opts.includes('雕刻机'), '去向值下拉=本单实际去向（' + opts.join('/') + '），不会出现错别字');
  valSel.value = '电子锯';
  valSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  document.getElementById('nf-ok').click();
  await new Promise(r => setTimeout(r, 30));
  const toastText = (document.getElementById('fms-toast') || {}).textContent || '';
  ok(/参与排版 86/.test(toastText), '应用后参与排版 86 件（toast：' + toastText.trim().slice(0, 40) + '…）');
  const sidebarZero = [...mainEl.querySelectorAll('.grp-h')].filter(x => /0件/.test(x.textContent)).length;
  ok(sidebarZero < 11, '侧栏分组不再是全 0 件（全 0 = 全排除的征兆）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
