"""由 ../reader 產生主畫面 App 版到 docs/。用法：python3 build.py <來源資料夾> <輸出資料夾>"""
import hashlib, json, pathlib, shutil, sys
src, out = map(pathlib.Path, sys.argv[1:3]); out.mkdir(parents=True, exist_ok=True)
FILES = ['parse.js', 'app.js', 'pdf.min.js', 'pdf.worker.min.js', 'cmaps.json']
for f in FILES: shutil.copyfile(src / f, out / f)
h = (src / 'index.html').read_text('utf-8')
def r(a, b):
    global h
    assert h.count(a) == 1, a
    h = h.replace(a, b)
r('<html lang="zh-Hant">', '<html lang="zh-Hant" data-app="home">')
r('<link rel="stylesheet"', '''<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon-192.png"><link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="隨身書閣"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="stylesheet"''')
r('<claude-share style="--claude-color:#fff;--claude-background:transparent"></claude-share>', '')
r('<main id="shelf">', '<main id="shelf">\n  <p id="tip" hidden>先點 Safari 的分享按鈕，選「加入主畫面」，再從主畫面的圖示打開並匯入書。這個分頁和主畫面 App 的書是分開存的。</p>')
r('/* 書架 */', '#tip{margin:0;background:#ffe9b8;color:#3a2a00;font-size:15px;padding-block:calc(var(--t) + 12px) 12px}\n#tip:not([hidden])+.top{padding-top:10px}\n/* 書架 */')
(out / 'index.html').write_text(h, 'utf-8')
(out / 'manifest.webmanifest').write_text(json.dumps({"name": "隨身書閣", "short_name": "隨身書閣", "lang": "zh-Hant", "start_url": "./", "scope": "./", "id": "./", "display": "standalone", "background_color": "#1d3a5c", "theme_color": "#1d3a5c", "icons": [{"src": f"icon-{n}.png", "sizes": f"{n}x{n}", "type": "image/png"} for n in (192, 512)]}, ensure_ascii=False, indent=1), 'utf-8')
(out / '.nojekyll').write_text('')
shell = ['./', 'index.html', *FILES, 'manifest.webmanifest', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png']
v = hashlib.sha256(b''.join((out / f).read_bytes() for f in shell[1:])).hexdigest()[:12]
(out / 'sw.js').write_text('''// 由 build.py 產生。程式檔整組快取；字型另存，改版時保留。
const V = 'app-%s', FONT = 'fonts', SHELL = %s;
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('app-') && k !== V).map(k => caches.delete(k)))).then(() => clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url); if (r.method !== 'GET') return;
  if (/^fonts\\.(googleapis|gstatic)\\.com$/.test(u.host)) return e.respondWith(caches.open(FONT).then(async c => {
    const hit = await c.match(r.url); if (hit) return hit;
    const res = await fetch(r.url, { mode: 'cors', credentials: 'omit' }); if (res.ok) c.put(r.url, res.clone()).catch(() => {}); return res;
  }));
  if (u.origin === location.origin) e.respondWith(caches.open(V).then(async c => await c.match(r, { ignoreSearch: true }) || (r.mode === 'navigate' && await c.match('index.html')) || fetch(r)));
});
''' % (v, json.dumps(shell)), 'utf-8')
print(v)
