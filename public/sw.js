// 离线缓存：安装后没有网络也能打开，和电脑对打
// 版本号由 scripts/deploy.sh 在上线时换掉；换了版本，手机下次打开就会更新
const CACHE = 'fighting-__VERSION__';
const FILES = ['./', 'index.html', 'config.js', 'engine.js', 'peerjs.min.js', 'net.js', 'qrcode.js', 'sfx.js', 'game.js', 'render3d.js', 'three.module.min.js', 'pistol.wav', 'manifest.json', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // 同一个网域还有其他 App 的缓存，只清自己的旧版本
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('fighting-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
