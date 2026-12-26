// 连接层：画面（game.js）只管送出和收到消息，不用知道资料怎么传
//   lan   Termux 热点版，用 WebSocket 连服务器
//   host  房主：游戏核心就在这只手机里跑；有房号时，朋友用 WebRTC（PeerJS）连进来
//   guest 朋友：用房号连到房主的手机
// cb：{ message(消息), status(文字 或 null), room(房号或 null, 是否连上配对服务, 是否 1~9 都有人用), end(原因) }
window.Net = (() => {
  const PREFIX = 'cnshow-fighting-';
  const BEAT = 2000, LOST = 7000;    // 每 2 秒互相报到，7 秒没消息就当作断线
  const FULL = 32768;                // 还没送出去的资料超过这么多，就跳过位置画面
  const SAVE_KEY = 'fighting.save', SAVE_TTL = 3 * 3600e3;
  // 只用 STUN 帮忙找到彼此的地址，不用中继服务器：以同一个 Wi-Fi 或热点为准
  const peerOptions = () => ({ debug: 0, config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }, ...(window.FIGHTING.peer || {}) });
  // 房号只有一位数，好记好讲：从 1 开始找，有人在用就换下一个，到 9 再绕回 1
  const ROOM = /^[1-9]$/;
  const nextRoom = r => String((Number(r) % 9) + 1);
  const GHOST = 75000;   // App 被关掉后，配对服务最久要一分钟左右才会放开旧的房号

  function lan(joinMsg, cb) {
    let ws, closed = false;
    (function open() {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
      ws.onopen = () => { cb.status(null); ws.send(JSON.stringify(joinMsg)); cb.joined(); };
      ws.onmessage = e => cb.message(JSON.parse(e.data));
      ws.onclose = e => {
        if (closed) return;
        if (e.code === 4001) { cb.status('已在另一个分页打开，这一页停用。重新整理可以拿回来。'); return; }
        cb.status('与服务器断开，正在重连…');
        setTimeout(open, 1500);
      };
    })();
    return { send: m => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }, leave() { closed = true; ws.close(); } };
  }

  // 位置画面和操作用的第二条通道：漏掉一张就算了，不重传、不排队，才不会越来越慢
  function fastLane(c, onMessage) {
    let ch = null;
    try {
      ch = c.peerConnection.createDataChannel('fast', { negotiated: true, id: 100, ordered: false, maxRetransmits: 0 });
      ch.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMessage(m); };
    } catch { /* 不支持时改走一般通道 */ }
    return m => {
      if (ch && ch.readyState === 'open') { if (ch.bufferedAmount < FULL) ch.send(JSON.stringify(m)); }
      else if (c.open && !(c.dataChannel && c.dataChannel.bufferedAmount > FULL)) c.send(m);
    };
  }

  // ===== 房主的 App 被系统关掉时，用同一个房号重开，大家回到原来的队伍 =====
  function savedRoom() {
    try {
      const d = JSON.parse(localStorage.getItem(SAVE_KEY));
      return d && ROOM.test(d.room) && Date.now() - d.at < SAVE_TTL ? d : null;
    } catch { return null; }
  }

  // online：要不要让朋友连进来（单人练习不用）；saved：用上次的房号
  function host(joinMsg, cb, { online, saved }) {
    const back = online && saved ? saved.room : null;   // 回到上次的房间
    let room = online ? back || '1' : null;
    let stopped = false, peer = null, everOpen = false, taken = 0;
    const began = Date.now();
    // 还没拿到之前房号可能会换，先不要给别人看
    const known = () => (everOpen || back ? room : null);
    const guests = new Set();
    function store() {
      if (stopped || !known()) return;
      try { localStorage.setItem(SAVE_KEY, JSON.stringify({ at: Date.now(), room, teams: game.teams() })); } catch {}
    }
    const game = window.Engine.createGame({
      config: window.FIGHTING.config,
      teams: saved && saved.teams,
      onChange: store,
    });

    // 房主自己：不经过网络，但一样只拿到自己看得到的资料
    const me = game.attach({
      send: m => { const copy = JSON.stringify(m); queueMicrotask(() => { if (!stopped) cb.message(JSON.parse(copy)); }); },
      isOpen: () => !stopped,
      close() {},
    });

    function accept(c) {
      const g = { c, last: Date.now(), dead: false };
      let fast = null;
      const send = m => { try { c.send(m); } catch { drop(g); } };
      const link = game.attach({
        send: (m, lossy) => { if (lossy && fast) { try { fast(m); } catch { drop(g); } } else send(m); },
        isOpen: () => !g.dead && c.open,
        close: why => { send({ t: why }); g.dead = true; guests.delete(g); setTimeout(() => c.close(), 300); },
      });
      const receive = m => {
        g.last = Date.now();
        if (!m || typeof m !== 'object') return;
        if (m.t === 'ping') return send({ t: 'pong' });
        // 房主点到自己发的邀请链接：挡下来，不然会抢走自己的位置
        if (m.t === 'join' && m.token === joinMsg.token) return send({ t: 'self' });
        if (!stopped && !g.dead) link.message(m);
      };
      g.gone = () => link.closed();
      c.on('open', () => { guests.add(g); fast = fastLane(c, receive); });
      c.on('data', receive);
      c.on('close', () => drop(g));
      c.on('error', () => drop(g));
    }
    function drop(g) {
      if (g.dead) return;
      g.dead = true;
      guests.delete(g);
      try { g.c.close(); } catch {}
      if (!stopped) g.gone();
    }

    function openPeer() {
      if (stopped) return;
      const p = peer = new window.Peer(PREFIX + room, peerOptions());
      p.on('open', () => { everOpen = true; taken = 0; store(); cb.room(room, true); });
      p.on('connection', accept);
      p.on('error', e => {
        // 房号有人用：换下一个。回到上次的房间时先等旧的连接被清掉，朋友才能用原房号回来
        if (e.type !== 'unavailable-id' || everOpen || (back && Date.now() - began < GHOST)) return;
        room = nextRoom(room);
        taken++;
      });
      // 和配对服务断线不影响已经连上的朋友，只是新的人暂时进不来
      p.on('disconnected', () => {
        cb.room(known(), false);
        setTimeout(() => { if (!stopped && !p.destroyed && p.disconnected) p.reconnect(); }, 3000);
      });
      p.on('close', () => { if (p === peer) { cb.room(known(), false, taken >= 9); setTimeout(openPeer, taken % 9 ? 150 : 3000); } });
    }

    let lastBeat = Date.now();
    const beat = setInterval(() => {
      const now = Date.now(), slept = now - lastBeat > BEAT * 2;   // 刚从背景回来：先给大家时间报到
      lastBeat = now;
      for (const g of [...guests]) { if (slept) g.last = now; else if (now - g.last > LOST) drop(g); }
    }, BEAT);

    cb.room(known(), false);
    me.message(joinMsg);
    if (online) openPeer();
    return {
      send: m => me.message(m),
      leave() {
        for (const g of guests) { try { g.c.send({ t: 'bye' }); } catch {} }
        stopped = true;
        game.stop();
        clearInterval(beat);
        if (online) { try { localStorage.removeItem(SAVE_KEY); } catch {} }
        const p = peer;
        peer = null;
        if (p) setTimeout(() => p.destroy(), 400);
      },
    };
  }

  function guest(joinMsg, cb, room) {
    let peer = null, conn = null, fast = null, last = 0, ever = false, stopped = false, started = 0, retry = null;
    function end(why) { if (!stopped) { leave(); cb.end(why); } }
    function again() {
      if (stopped || retry) return;
      conn = null;
      last = 0;
      if (ever) cb.status('连接中断，正在重连…');
      retry = setTimeout(open, ever ? 1500 : 800);
    }
    function open() {
      retry = null;
      if (peer) peer.destroy();
      started = Date.now();
      const p = peer = new window.Peer(peerOptions());
      p.on('open', () => {
        const c = conn = p.connect(PREFIX + room, { reliable: true, serialization: 'json' });
        const receive = m => {
          if (c !== conn || stopped) return;
          last = Date.now();
          if (m.t === 'pong') return;
          if (m.t === 'bye') return end('房主关闭了房间');
          if (m.t === 'self') return end('这只手机就是房主，请回到原本的画面');
          if (m.t === 'replaced') return end('已在另一个分页打开');
          const first = !ever;
          ever = true;
          if (m.t === 'welcome') cb.status(null);
          cb.message(m);
          if (first) cb.joined();
        };
        c.on('open', () => { if (c === conn) { last = Date.now(); fast = fastLane(c, receive); c.send(joinMsg); } });
        c.on('data', receive);
        c.on('close', () => { if (c === conn) again(); });
      });
      p.on('error', e => {
        if (p !== peer || last && Date.now() - last < BEAT * 2) return;
        if (e.type === 'peer-unavailable' && !ever) return end(`找不到房间 ${room}，请确认房号，并请房主开着 App`);
        if (!ever && e.type === 'network') return end('连不上配对服务，请确认手机可以上网');
        again();
      });
    }
    const beat = setInterval(() => {
      const now = Date.now();
      if (conn && conn.open && last) {
        if (now - last > LOST) again();
        else conn.send({ t: 'ping' });
      } else if (!retry && now - started > 20000) {
        if (ever) again();
        else end('连不上房主的手机。请大家连同一个 Wi-Fi 或热点再试一次');
      }
    }, BEAT);
    function leave() {
      stopped = true;
      clearInterval(beat);
      clearTimeout(retry);
      if (peer) peer.destroy();
    }
    open();
    return {
      send: (m, lossy) => { if (conn && conn.open) { if (lossy && fast) fast(m); else conn.send(m); } },
      leave,
    };
  }

  return { lan, host, guest, savedRoom, ROOM };
})();
