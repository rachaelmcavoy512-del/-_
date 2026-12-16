/* PDF 字节流生成器结构测试（node，自包含，无外部依赖） */
const path = require('path');
const fs = require('fs');
const PdfGen = require(path.join(__dirname, '../app/js/pdfgen.js'));

// 内嵌的最小合法 JPEG（1×1）
const JPEG_B64 = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
function jpegBytes() {
  const bin = Buffer.from(JPEG_B64, 'base64');
  return new Uint8Array(bin);
}

const pages = [
  { jpeg: jpegBytes(), w: 1684, h: 1191 },
  { jpeg: jpegBytes(), w: 1684, h: 1191 },
  { jpeg: jpegBytes(), w: 1684, h: 1191 },
];
const bytes = PdfGen.buildPdfBytes(pages);
const out = path.join(__dirname, 'output/_test_gen.pdf');
fs.mkdirSync(path.join(__dirname, 'output'), { recursive: true });
fs.writeFileSync(out, Buffer.from(bytes));
// 供 test_downloadall.js 复用
fs.writeFileSync(path.join(__dirname, 'output/_test_red.jpg'), Buffer.from(jpegBytes()));
console.log('PDF 大小:', bytes.length, '字节,', pages.length, '页 →', out);
console.log('头:', Buffer.from(bytes.slice(0, 8)).toString());
console.log('尾:', Buffer.from(bytes.slice(-8)).toString().replace(/\n/g, '\\n'));
