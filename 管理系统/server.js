/* 服务端入口：零依赖 HTTP 服务（静态前端 + JSON API）
 * 部署：环境变量 PORT(默认8688)、DATA_DIR、FILES_DIR、BACKUP_DIR
 * 开发：node server.js 后访问 http://127.0.0.1:8688
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const DB = require('./src/db');
const API = require('./src/api');

const PORT = parseInt(process.env.PORT || '8688', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

const info = DB.open();
console.log('[启动] 数据库：' + info.dbPath + (info.fresh ? '（新建）' : ''));
DB.startBackupTimer();

/* ---------------- 静态文件 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
function serveStatic(req, res, urlPath) {
  let p = urlPath === '/' ? '/index.html' : urlPath;
  p = p.split('?')[0];
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store', // 前端无缓存问题由版本号 URL 兜底
    });
    res.end(buf);
  });
}

/* ---------------- 请求处理 ---------------- */
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const pathname = decodeURIComponent(url.pathname);
  if (pathname.startsWith('/api/')) {
    API.handle(req, res, pathname, url).catch(err => {
      console.error('[API错误]', pathname, err);
      /* M1-80：带 err.status 的错误（如 413 超限）是正常业务拒绝，返回对应状态码+原因，
         不再一律 500——旧实现配合 req.destroy() 致浏览器只看到 Failed to fetch */
      const code = (err && err.status) || 500;
      if (!res.headersSent) res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err && err.status ? err.message : ('服务器内部错误：' + err.message) }));
    });
  } else {
    serveStatic(req, res, pathname);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('[启动] 工厂管理系统已就绪  端口 ' + PORT);
  console.log('[启动] 本机访问 http://127.0.0.1:' + PORT + '  局域网访问 http://<本机IP>:' + PORT);
});

process.on('uncaughtException', err => console.error('[未捕获异常]', err));
process.on('unhandledRejection', err => console.error('[未处理的Promise]', err));
