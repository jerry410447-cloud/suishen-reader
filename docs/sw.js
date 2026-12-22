// 由 build.py 產生。程式檔整組快取；字型另存，改版時保留。
const V = 'app-3560c13b2e5f', FONT = 'fonts', SHELL = ["./", "index.html", "parse.js", "app.js", "pdf.min.js", "pdf.worker.min.js", "cmaps.json", "manifest.webmanifest", "apple-touch-icon.png", "icon-192.png", "icon-512.png"];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('app-') && k !== V).map(k => caches.delete(k)))).then(() => clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url); if (r.method !== 'GET') return;
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.host)) return e.respondWith(caches.open(FONT).then(async c => {
    const hit = await c.match(r.url); if (hit) return hit;
    const res = await fetch(r.url, { mode: 'cors', credentials: 'omit' }); if (res.ok) c.put(r.url, res.clone()).catch(() => {}); return res;
  }));
  if (u.origin === location.origin) e.respondWith(caches.open(V).then(async c => await c.match(r, { ignoreSearch: true }) || (r.mode === 'navigate' && await c.match('index.html')) || fetch(r)));
});
