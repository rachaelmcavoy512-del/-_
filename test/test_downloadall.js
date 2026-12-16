/* 一键下载全部：打包链路 node 模拟测试（canvas 栅格化部分用预生成 JPEG 代替） */
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
global.XLSX = require(path.join(ROOT, 'app/vendor/xlsx.full.min.js'));
const JSZip = require(path.join(ROOT, 'app/vendor/jszip.min.js'));
const PrintViewMod = require(path.join(ROOT, 'app/js/printview.js'));
const PrintView = PrintViewMod.PrintView || PrintViewMod;
const SawExport = require(path.join(ROOT, 'app/js/sawexport.js'));
const PdfGen = require(path.join(ROOT, 'app/js/pdfgen.js'));
const ImporterMod = require(path.join(ROOT, 'app/js/importer.js'));
const Importer = ImporterMod.Importer || ImporterMod;
const Nesting = require(path.join(ROOT, 'app/js/nesting.js'));

(async function () {
  // 1) 真实清单 → 排版
  const wbIn = XLSX.read(fs.readFileSync('C:/Users/change/Desktop/柜柜/排版订单/26-11458新一会所/saw/开料清单_木皮标准尺寸.xlsx'), { type: 'buffer' });
  const parsed = Importer.parseWorkbook(wbIn);
  const groups = Importer.groupParts(parsed.parts, 'material');
  const act = [{L:2440,W:1220},{L:2600,W:1220},{L:2745,W:1220},{L:2800,W:1220},{L:3050,W:1220}];
  const minArea = Math.min(...act.map(b=>b.L*b.W));
  const params = { kerf: 4.5, minRemnant: 100, rotatable: true };
  groups.forEach(g => {
    const boards = act.map((b,i)=>({id:'b'+i, L:b.L, W:b.W, oversizeOnly: b.L*b.W>minArea}));
    const res = Nesting.nestParts(Nesting.expandParts(g.parts), boards, params);
    g.sheets = res.sheets; g.unplaced = res.unplaced || [];
  });

  const batch = '26-11458新一会所';
  // 2) Excel
  const xlsxData = XLSX.write(PrintView.buildWorkbook(groups, batch), { bookType: 'xlsx', type: 'array' });
  console.log('Excel:', xlsxData.byteLength, '字节');
  // 3) PDF（栅格化用预生成 JPEG 模拟浏览器 canvas 输出）
  const sheets = [];
  groups.forEach(g => (g.sheets||[]).forEach(sh => sheets.push({label:sh.label, specText:sh.L+'×'+sh.W, util:sh.util, parts:sh.parts, remnants:sh.remnants, groupName:g.key, L:sh.L, W:sh.W})));
  const fakeJpeg = new Uint8Array(fs.readFileSync(path.join(__dirname, 'output/_test_red.jpg')));
  const pages = sheets.map(() => ({ jpeg: fakeJpeg, w: 1684, h: 1191 }));
  const pdfBytes = PdfGen.buildPdfBytes(pages);
  console.log('PDF:', pdfBytes.length, '字节,', pages.length, '页');
  // 4) JSON
  
  
  // 5) SAW 文本（GBK）
  const opts = { batchName: batch, kerf: 4.5, fileName: batch + '.SAW' };
  const sawText = SawExport.buildSawText(groups, opts);
  const sawGbk = Buffer.from(SawExport.gbkBytes(sawText));
  console.log('SAW:', sawGbk.length, '字节');
  // 6) 打包
  const zip = new JSZip();
  zip.file(batch + '_锯切清单.xlsx', xlsxData);
  zip.file(batch + '_排版图.pdf', pdfBytes);
  zip.file(batch + '_项目.json', JSON.stringify({ groups }));
  zip.file(batch + '.SAW', sawGbk);
  const lf = zip.folder('labels').folder(batch);
  sheets.forEach((sh, i) => lf.file('TEST' + i + '.jpg', fakeJpeg));
  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  const out = path.join(__dirname, 'output/_test_一键下载.zip');
  fs.writeFileSync(out, buf);
  console.log('ZIP:', buf.length, '字节 →', out);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
