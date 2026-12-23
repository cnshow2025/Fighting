// 局域网 5v5 掩体射击游戏 —— 服务器
// 运行：node server.js   然后其他手机浏览器打开 http://<本机IP>:3000

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const { createGame } = require('./public/engine.js');

const PORT = process.env.PORT || 3000;

// ===== 静态文件服务 =====
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wav': 'audio/wav', '.png': 'image/png', '.json': 'application/manifest+json; charset=utf-8' };

// 本机局域网 IP（给邀请二维码用）
function localIPs() {
  const ips = [];
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal) ips.push(a.address);
    }
  } catch { /* Termux 新版安卓可能无权读取网卡信息 */ }
  return ips;
}

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/api/ip') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ips: localIPs(), port: PORT }));
  }
  if (p === '/config.js') {   // 告诉网页：这是热点版，连回这台服务器
    res.writeHead(200, { 'Content-Type': MIME['.js'] });
    return res.end('window.FIGHTING = { lan: true };');
  }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ===== 游戏 =====
const config = {};
for (const k of ['MATCH_TIME', 'COUNTDOWN']) if (process.env[k]) config[k] = Number(process.env[k]);
const game = createGame({ config });

const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on('connection', ws => {
  const link = game.attach({
    // 手机收得太慢时，位置画面直接跳过，不要越堆越多
    send: (m, fast) => { if (!fast || ws.bufferedAmount < 65536) ws.send(JSON.stringify(m)); },
    isOpen: () => ws.readyState === 1,
    close: why => ws.close(4001, why),
  });
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    link.message(m);
  });
  ws.on('close', link.closed);
});

// 手机锁屏或走远时不一定会通知断线，所以定期确认
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 6000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`游戏服务器已启动，端口 ${PORT}`);
  const ips = localIPs();
  for (const ip of ips) console.log(`  其他手机浏览器打开： http://${ip}:${PORT}`);
  if (!ips.length) {
    console.log('  未能自动获取 IP。安卓热点通常是 http://192.168.43.1:' + PORT);
    console.log('  （或在 设置 > 热点 / WLAN 中查看本机 IP）');
  }
  console.log(`  本机自己玩：打开 http://localhost:${PORT}`);
});
