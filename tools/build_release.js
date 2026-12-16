/* ============================================================
 * build_release.js — 打包单文件发布版
 *
 * 作用：把 app/ 下的 index.html + css + 全部 js 内联成一个
 *       独立 HTML 文件，任何电脑双击即可用（无需安装、无需网络）。
 *
 * 用法：node tools/build_release.js [版本号]
 *       例：node tools/build_release.js 1.0.1
 * 输出：release/开料排版工具_v版本号.html
 *
 * 更新流程：改完代码 → 跑一次本脚本（升版本号）→ 把生成的
 *           单个 html 发到目标电脑，替换旧文件即可。
 * ============================================================ */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'app');
const OUT_DIR = path.join(ROOT, 'release');

// 版本号：命令行参数 > 默认值
const VERSION = process.argv[2] || '1.0.0';
const DATE = new Date().toISOString().slice(0, 10);
const VER_LABEL = 'v' + VERSION + ' · ' + DATE;

// 0) 归档旧版本：release/ 只保留最新一个，旧版移入 release/历史版本/
const ARCHIVE = path.join(OUT_DIR, '历史版本');
if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR);
if (!fs.existsSync(ARCHIVE)) fs.mkdirSync(ARCHIVE);
const relRe = /^开料排版工具_v[\d.]+\.html$/;
fs.readdirSync(OUT_DIR).forEach(function (f) {
  if (relRe.test(f) && f !== '开料排版工具_v' + VERSION + '.html') {
    fs.renameSync(path.join(OUT_DIR, f), path.join(ARCHIVE, f));
    console.log('   已归档旧版本：' + f + ' → release/历史版本/');
  }
});

function read(p) {
  const full = path.join(APP, p);
  if (!fs.existsSync(full)) { console.error('❌ 找不到文件：' + full); process.exit(1); }
  return fs.readFileSync(full, 'utf8');
}

let html = read('index.html');

// 1) 内联 CSS
const linkRe = /<link rel="stylesheet" href="([^"]+)">/;
if (linkRe.test(html)) {
  const cssPath = html.match(linkRe)[1];
  html = html.replace(linkRe, '<style>\n' + read(cssPath) + '\n</style>');
} else {
  console.error('❌ 未找到 CSS link 标签'); process.exit(1);
}

// 2) 按顺序内联全部 <script src>
const scriptRe = /<script src="([^"]+)"><\/script>/g;
let m, count = 0;
html = html.replace(scriptRe, function (whole, src) {
  count++;
  return '<script>\n/* ===== 内联自 ' + src + ' ===== */\n' + read(src) + '\n</script>';
});
if (count === 0) { console.error('❌ 未找到任何 <script src> 标签'); process.exit(1); }

// 3) 注入版本号（必须在业务脚本之前执行）
html = html.replace('<body>', '<body>\n<script>window.APP_VERSION="' + VER_LABEL + '";</script>');

// 4) 校验
if (/<script src=/.test(html)) { console.error('❌ 仍有未内联的 script 引用'); process.exit(1); }
if (/<link rel="stylesheet"/.test(html)) { console.error('❌ 仍有未内联的 CSS'); process.exit(1); }

// 5) 输出
if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR);
const outFile = path.join(OUT_DIR, '开料排版工具_v' + VERSION + '.html');
fs.writeFileSync(outFile, html);
const sizeMB = (fs.statSync(outFile).size / 1024 / 1024).toFixed(2);

console.log('✅ 发布版已生成：' + outFile);
console.log('   版本：' + VER_LABEL + ' | 大小：' + sizeMB + ' MB | 内联脚本 ' + count + ' 个');
console.log('   使用：整个文件拷到任何电脑，双击用 Chrome/Edge 打开即可');
console.log('   更新：把新版本文件发过去替换旧文件即可（项目数据靠"保存项目"导出的 json 迁移）');
