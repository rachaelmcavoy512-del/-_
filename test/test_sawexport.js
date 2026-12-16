/* 测试 SAW 导出：真实数据 → buildSawText → GBK 回读校验 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const XLSX = require(path.join(ROOT, 'app/vendor/xlsx.full.min.js'));
global.XLSX = XLSX;
global.JSZip = require(path.join(ROOT, 'app/vendor/jszip.min.js'));
require(path.join(ROOT, 'app/vendor/gbk.js'));

const Nesting = require(path.join(ROOT, 'app/js/nesting.js'));
const { Importer } = require(path.join(ROOT, 'app/js/importer.js'));
const SawExport = require(path.join(ROOT, 'app/js/sawexport.js'));

const SRC = 'C:/Users/change/Desktop/柜柜/排版订单/26-11458新一会所/saw/开料清单.xls';

// 复刻 app 流程
const wb = XLSX.read(fs.readFileSync(SRC), { type: 'buffer' });
const parsed = Importer.parseWorkbook(wb);
const params = { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material' };
const groups = Importer.groupParts(parsed.parts, params.grouping).map(g => {
  const maxL = Math.max(...g.parts.map(p => p.L));
  const maxW = Math.max(...g.parts.map(p => p.W));
  const L = Math.max(2440, maxL), W = Math.max(1220, maxW);
  return Object.assign(g, { boards: [{ L, W, label: L + '×' + W, active: true }], sheets: [], unplaced: [], removed: [], util: 0 });
});
groups.forEach(g => {
  const boards = g.boards.filter(b => b.active).map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.label }));
  const res = Nesting.nestParts(Nesting.expandParts(g.parts), boards, params);
  res.sheets.forEach((sh, i) => { sh.label = '第' + (i + 1) + '张'; });
  g.sheets = res.sheets; g.unplaced = res.unplaced; g.util = res.score;
});
console.log('排版完成:', groups.length, '组,', groups.reduce((s, g) => s + g.sheets.length, 0), '张板');

// 生成 SAW
const opts = { batchName: '26-11458新一会所', kerf: 4.5 };
const text = SawExport.buildSawText(groups, opts);
console.log('SAW 文本行数:', text.split('\r\n').length);

// GBK 编码回读校验（交给外部 Python 验证，node 无 gbk 解码）
const bytes = SawExport.gbkBytes(text);
const buf = Buffer.from(bytes);
console.log('GBK 字节数:', buf.length, '(原始字符数:', text.length, ')');

// 结构检查
const lines = text.split('\r\n');
const nBrd = lines.filter(l => l.startsWith('BRD2,')).length;
const nPnl = lines.filter(l => l.startsWith('PNL2,')).length;
const nPtn = lines.filter(l => l.startsWith('PTN2,')).length;
const nPtnr = lines.filter(l => l.startsWith('PTNR,')).length;
const nMat = lines.filter(l => l.startsWith('MAT2,')).length;
console.log('BRD2:', nBrd, '| PNL2:', nPnl, '(应=936) | PTN图案:', nPtn, '| PTNR:', nPtnr, '| MAT2:', nMat);

// PTNR 树中序号完整性：1..nPnl 每个出现且仅一次
const refs = [];
for (const l of lines.filter(l => l.startsWith('PTNR,'))) {
  for (const m of l.match(/\d+/g) || []) refs.push(+m);
}
const uniq = new Set(refs);
let ok = refs.length === nPnl && uniq.size === nPnl && Math.max(...refs) === nPnl && Math.min(...refs) === 1;
console.log('PTNR 序号覆盖 1..' + nPnl + ':', ok ? '✓' : '✗', '| 引用数:', refs.length);

// PNL2 字段数=44、无未转义逗号
const pnlLines = lines.filter(l => l.startsWith('PNL2,'));
const badField = pnlLines.filter(l => l.split(',').length !== 44).length;
console.log('PNL2 字段数=44:', badField === 0 ? '✓' : '✗ 异常行数 ' + badField);

// 板件尺寸不超所属大板（抽样）
let over = 0;
groups.forEach(g => {
  g.sheets.forEach(sh => sh.parts.forEach(p => {
    if (p.w > sh.L || p.h > sh.W) over++;
  }));
});
console.log('超板尺寸板件:', over);

// 与样例对比头部结构
console.log('\n--- 生成文件头部预览 ---');
console.log(lines.slice(0, 12).join('\n').slice(0, 600));

fs.writeFileSync(path.join(ROOT, 'test/output/生成测试.SAW'), buf);
console.log('\n✅ 已写出 test/output/生成测试.SAW，可拷到豪德锯实测导入');
