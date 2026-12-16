/* 端到端测试：模拟浏览器 app.js 的完整流程（真实订单数据） */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

// 加载与浏览器一致的模块
const XLSX = require(path.join(ROOT, 'app/vendor/xlsx.full.min.js'));
global.XLSX = XLSX; // importer/printview 在浏览器里用全局 XLSX
const _qr = require(path.join(ROOT, 'app/vendor/qrcode.min.js'));
global.qrcode = typeof _qr === 'function' ? _qr : (_qr.qrcode || _qr.default);
const Nesting = require(path.join(ROOT, 'app/js/nesting.js'));
const { Importer } = require(path.join(ROOT, 'app/js/importer.js'));
const { Labels } = require(path.join(ROOT, 'app/js/labels.js'));
const { PrintView } = require(path.join(ROOT, 'app/js/printview.js'));

const SRC = process.argv[2] || 'C:/Users/change/Desktop/柜柜/排版订单/26-11458新一会所/saw/开料清单.xls';
const OUT = path.join(ROOT, 'test/output');
fs.mkdirSync(OUT, { recursive: true });

const params = { kerf: 4, minRemnant: 100, rotatable: true, grouping: 'material' };

// 1. 导入
const wb = XLSX.read(fs.readFileSync(SRC), { type: 'buffer' });
const parsed = Importer.parseWorkbook(wb);
console.log('① 导入:', parsed.parts.length, '件 | 跳过', parsed.skipped.length, '| 警告', parsed.warnings.length);
const orderName = parsed.parts[0].orderName;

// 2. 分组
const groups = Importer.groupParts(parsed.parts, params.grouping).map(g => {
  const maxL = Math.max(...g.parts.map(p => p.L));
  const maxW = Math.max(...g.parts.map(p => p.W));
  const L = Math.max(2440, maxL), W = Math.max(1220, maxW);
  return Object.assign(g, { boards: [{ L, W, label: L + '×' + W, active: true }], sheets: [], unplaced: [], removed: [], util: 0 });
});
console.log('② 分组:', groups.length, '组 →', groups.map(g => g.key + '(' + g.parts.length + ')').join('  '));

// 3. 排版
const t0 = Date.now();
groups.forEach(g => {
  const boards = g.boards.filter(b => b.active).map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.label }));
  const res = Nesting.nestParts(Nesting.expandParts(g.parts), boards, params);
  res.sheets.forEach((sh, i) => { sh.label = '第' + (i + 1) + '张'; });
  g.sheets = res.sheets; g.unplaced = res.unplaced; g.util = res.score;
});
console.log('③ 排版耗时:', Date.now() - t0, 'ms');
let totB = 0, totP = 0, area = 0, used = 0, errSheets = 0;
groups.forEach(g => {
  g.sheets.forEach(sh => {
    totB++; totP += sh.parts.length; area += sh.L * sh.W; used += sh.usedArea;
    const e = Nesting.validateSheet({ parts: sh.parts, L: sh.L, W: sh.W }, params.kerf);
    if (e) errSheets++;
  });
  console.log('   ', g.key, '→', g.sheets.length, '张 | 利用率', (g.util * 100).toFixed(1) + '%', '| 未排', g.unplaced.length);
});
console.log('   合计:', totP, '件 /', totB, '张板 | 综合利用率', (used / area * 100).toFixed(1) + '%', '| 校验错误板数:', errSheets);

// 4. 标签（前 50 张 + 全量文档构建）
const labels = [];
groups.forEach(g => {
  const bm = {};
  g.sheets.forEach(sh => sh.parts.forEach(p => { bm[p.pid] = g.key + ' ' + sh.label; }));
  g.parts.forEach(p => labels.push(Labels.makeLabel(p, bm[p.id] || '')));
});
const lblDoc = Labels.buildLabelDoc(labels);
fs.writeFileSync(path.join(OUT, '标签预览.html'), lblDoc);
console.log('④ 标签:', labels.length, '张，文档', (lblDoc.length / 1024).toFixed(0), 'KB，含QR:', lblDoc.includes('<svg'));

// 5. 排版图
const sheetsFlat = [];
groups.forEach(g => g.sheets.forEach(sh => sheetsFlat.push({
  label: sh.label, specText: sh.L + '×' + sh.W + '×' + g.thickness, util: sh.util, parts: sh.parts, remnants: sh.remnants, groupName: g.key, L: sh.L, W: sh.W,
})));
const lyDoc = PrintView.buildLayoutDoc(sheetsFlat, orderName);
fs.writeFileSync(path.join(OUT, '排版图预览.html'), lyDoc);
console.log('⑤ 排版图:', sheetsFlat.length, '页，文档', (lyDoc.length / 1024).toFixed(0), 'KB');

// 6. Excel 导出（node 下直接落盘验证内容）
try {
  const saveWb = XLSX.writeFile;
  XLSX.writeFile = function (wb2, name) {
    const buf = XLSX.write(wb2, { type: 'buffer', bookType: 'xlsx' });
    fs.writeFileSync(path.join(OUT, name), buf);
  };
  PrintView.exportExcel(groups, orderName);
  console.log('⑥ Excel: 已生成 →', fs.readdirSync(OUT).filter(f => f.endsWith('.xlsx')).join(', '));
} finally { delete XLSX.writeFile; }

console.log('\n✅ 端到端测试完成，输出目录:', OUT);
