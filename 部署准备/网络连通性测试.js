// 工厂管理系统 · 网络连通性测试服务
// 用途：正式系统还没开发好之前，先验证"其它电脑能不能访问这台服务器"
// 用法：在这台服务器电脑上打开 cmd，执行：  node 网络连通性测试.js
// 然后在其它任何电脑的浏览器打开  http://本机IP:8688  看到"测试成功"即通
const http = require('http');
const os = require('os');
const PORT = 8688;

// 自动列出本机所有局域网 IP，方便其它电脑照着访问
const nets = os.networkInterfaces();
const ips = [];
Object.keys(nets).forEach(function (name) {
  (nets[name] || []).forEach(function (n) {
    if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
  });
});

http.createServer(function (req, res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<h1>✔ 工厂管理系统服务器测试成功</h1><p>这台电脑就是未来的服务器，网络已通。</p><p>本机局域网 IP：' + (ips.join('、') || '未检测到') + '</p>');
}).listen(PORT, '0.0.0.0', function () {
  console.log('测试服务已启动，端口 ' + PORT);
  console.log('本机局域网 IP：' + (ips.join('、') || '未检测到'));
  console.log('请到其它电脑浏览器打开： http://' + (ips[0] || '本机IP') + ':' + PORT);
  console.log('按 Ctrl+C 停止。');
});
