const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 3918;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = f(); if (v) return v; await sleep(10); }
  assert.fail('等不到：' + what);
}
function client(name, token) {
  const c = { got: {}, count: {}, n: 0, send: m => c.ws.send(JSON.stringify(m)) };
  c.input = i => c.send({ t: 'input', n: ++c.n, mx: 0, my: 0, ax: 1, ay: 0, fire: false, ...i });
  c.open = () => new Promise(ok => {
    c.n = 0;
    c.got = {};
    c.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    c.ws.on('open', () => { c.send({ t: 'join', name, token }); ok(); });
    c.ws.on('message', d => { const m = JSON.parse(d); c.got[m.t] = m; c.count[m.t] = (c.count[m.t] || 0) + 1; c.raw = String(d); });
  });
  return c;
}

test('热点版整套流程', async t => {
  const srv = spawn('node', [path.join(__dirname, '../server.js')], { env: { ...process.env, PORT, COUNTDOWN: 300, MATCH_TIME: 6 }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => srv.kill());
  await new Promise(ok => srv.stdout.once('data', ok));
  const a = client('甲', 'token-aaaa'), b = client('乙', 'token-bbbb');
  await a.open(); await until(() => a.got.lobby, '甲进大厅');
  await b.open(); await until(() => a.got.lobby.players.length === 2, '乙进大厅');
  assert.equal(a.got.lobby.hostId, a.got.welcome.id);
  a.send({ t: 'team', team: 'red' }); b.send({ t: 'team', team: 'blue' });
  await until(() => a.got.lobby.players.every(p => p.team), '选队');
  b.send({ t: 'start' }); await sleep(80);
  assert.equal(a.got.lobby.phase, 'lobby', '不是房主不能开始');
  a.send({ t: 'start' });
  await until(() => b.got.start && a.got.start, '开始');
  assert.equal(a.got.start.roster.length, 6, '电脑补到 3v3');
  assert(!JSON.stringify(a.got.start).includes('token') && !JSON.stringify(a.got.lobby).includes('token'), '不能泄漏 token');

  // 移动：走 0.5 秒大约 110；比较旧的操作不会盖掉新的
  await until(() => a.got.state && a.got.state.cd === 0, '倒数完');
  const x0 = a.got.state.me.x;
  a.input({ mx: 1 });
  a.send({ t: 'input', n: 0, mx: -1, my: 0, ax: 1, ay: 0, fire: false });
  await sleep(500);
  const x1 = a.got.state.me.x;
  assert(x1 - x0 > 60 && x1 - x0 < 170, `移动了 ${x1 - x0}`);
  assert.equal(a.got.state.in, 1);
  assert(a.got.state.ia > 300);
  a.input({ fire: true });
  await until(() => a.got.ev && a.got.ev.ev.some(e => e.k === 'sh' && e.me), '听到自己的枪声');
  assert(a.raw.length < 1500);

  // 断线：人物留在场上由电脑代打，重连拿回同一个人物
  const id = b.got.welcome.id;
  b.ws.terminate();
  await until(() => a.got.lobby.players.find(p => p.id === id).off, '看到乙离线');
  await b.open();
  await until(() => b.got.start && b.got.state, '乙回到场上');
  assert.equal(b.got.welcome.id, id);
  assert.equal(b.got.state.me.id, id);

  await until(() => a.got.end, '这一关结束', 15000);
  a.got.start = null;
  a.send({ t: 'next' });
  await until(() => a.got.start || a.got.error, '下一关');
  a.send({ t: 'abort' });
  await until(() => b.got.abort && b.got.lobby.phase === 'lobby', '回大厅');

  // 乱送资料不会让服务器停掉
  b.ws.send('{'); b.ws.send('null'); b.send({ t: 'input', n: 'x', mx: 'y' }); b.send({ t: 'team', team: '__proto__' });
  await sleep(100);
  assert.equal(srv.exitCode, null);
});
