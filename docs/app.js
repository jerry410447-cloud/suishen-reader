'use strict';
{
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const k in props) k in e ? e[k] = props[k] : e.setAttribute(k, props[k]); e.append(...kids); return e; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const APP = document.documentElement.dataset.app === 'home'; // 主畫面 App 版：沒有 Claude 帳號同步
const COLORS = ['#1d3a5c', '#7d2a22', '#4a4038', '#5b3a63', '#2c5560', '#8a5a1c'];
const color = id => COLORS[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

/* ---------- 本機儲存 ---------- */
let idb = null; const mem = new Map();
const idbReady = new Promise(ok => {
  try {
    const r = indexedDB.open('reader', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => { idb = r.result; ok(); }; r.onerror = r.onblocked = () => ok();
  } catch { ok(); }
});
const tx = (mode, f) => new Promise((ok, no) => { const t = idb.transaction('kv', mode), q = f(t.objectStore('kv')); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); });
const kv = {
  get: async k => { if (mem.has(k)) return mem.get(k); return idb ? tx('readonly', s => s.get(k)).catch(() => undefined) : undefined; },
  set: async (k, v) => { if (!idb) { mem.set(k, v); return false; } try { await tx('readwrite', s => s.put(v, k)); mem.delete(k); return true; } catch { mem.set(k, v); return false; } },
  del: async k => { mem.delete(k); if (idb) await tx('readwrite', s => s.delete(k)).catch(() => {}); },
  metas: async () => idb ? (await tx('readonly', s => s.getAll(IDBKeyRange.bound('m:', 'm:\uffff'))).catch(() => [])) : []
};

/* ---------- 書籍與同步 ---------- */
// meta: {id,title,kind,rev,n,ch:[[章名,字數,卷名]],pages,pos:{c,b,o},pg,orig,bm,added,opened,upd,del}
const books = new Map();
const sample = Parse.markdown($('sample').textContent, '古文小集');
const chList = chs => chs.map(c => [c.t, Parse.size(c), c.v || '']);
let cloud = null, uid = null, cloudSeen = false;
const pending = new Map(); let pushing = false;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function retry(f) { for (let i = 0; ; i++) try { return await f(); } catch (e) { if (i > 4 || !['unavailable', 'resource_exhausted'].includes(e?.code)) throw e; await wait(800 * 2 ** i + Math.random() * 400); } }
const chunksOf = id => cloud.collection('data/users/' + uid + '/text/' + id);

async function save(m, delay = 0) {
  m.upd = Date.now(); books.set(m.id, m);
  await kv.set('m:' + m.id, JSON.parse(JSON.stringify(m)));
  if (cloud && cloudSeen) queue(m.id, delay);
}
let pushT = 0;
function queue(id, delay = 0) { pending.set(id, 1); clearTimeout(pushT); pushT = setTimeout(push, delay); }
async function push() {
  if (pushing || !cloud) return; pushing = true;
  try {
    while (pending.size) {
      const id = pending.keys().next().value; pending.delete(id);
      const m = books.get(id); if (!m) continue;
      if (!m.del && m.kind !== 'sample' && m.ch.length && m.upRev !== m.rev) {
        const chs = await kv.get('t:' + id); if (!chs) continue;
        setSync('正在同步《' + m.title + '》…');
        const s = JSON.stringify(chs), N = 55000, k = Math.ceil(s.length / N), rev = m.rev;
        for (let i = 0; i < k; i++) await retry(() => chunksOf(id).doc(rev + '-' + i).set({ s: s.slice(i * N, i * N + N) }));
        const old = m.upRev, oldN = m.n;
        m.upRev = rev; m.n = k; await kv.set('m:' + id, JSON.parse(JSON.stringify(m)));
        await retry(() => cloud.doc('data/users/' + uid + '/' + id).set(JSON.parse(JSON.stringify(m))));
        if (old) for (let i = 0; i < oldN; i++) await chunksOf(id).doc(old + '-' + i).delete().catch(() => {});
      } else {
        await retry(() => cloud.doc('data/users/' + uid + '/' + id).set(JSON.parse(JSON.stringify(m))));
        if (m.del && m.upRev) for (let i = 0; i < m.n; i++) await chunksOf(id).doc(m.upRev + '-' + i).delete().catch(() => {});
      }
    }
    setSync('文字與進度已同步到你的 Claude 帳號，換裝置打開也能接著讀。');
  } catch (e) {
    setSync(e?.code === 'quota_exceeded' ? '同步空間已滿，新書只存在這台裝置。刪除不看的書可以騰出空間。' : '目前無法同步，內容先存在這台裝置。');
  }
  pushing = false;
}
const setSync = s => $('sync').textContent = s;

async function connect() {
  setSync(APP ? '書和進度只存在這支手機的這個 App 裡，請定期備份到 iCloud。' : '書存在這台裝置的瀏覽器裡。');
  if (APP) { navigator.storage?.persist?.().catch(() => {}); return; }
  const C = window.claude; if (!C?.use) return;
  const [db, user] = await Promise.all([C.use('db'), C.use('user')]);
  const id = db && user && await user.id(); if (!id) return;
  cloud = db; uid = id;
  db.collection('data/users/' + id).onSnapshot(async snap => {
    for (const d of snap.docs) {
      const m = JSON.parse(JSON.stringify(d.data())), old = books.get(m.id);
      if (!m.id || old && old.upd >= m.upd && !(m.del && !old.del)) continue; // 刪除一律優先
      if (m.del && R.m?.id === m.id) { quit(false); toast('這本書已在另一台裝置刪除'); }
      if (R.m && R.m.id === m.id) { R.m.bm = m.bm; continue; } // 正在讀的書以手上的位置為準
      books.set(m.id, m); kv.set('m:' + m.id, m);
      if (m.del) { kv.del('t:' + m.id); kv.del('f:' + m.id); }
    }
    if (!snap.metadata.fromCache && !cloudSeen) {
      cloudSeen = true;
      const there = new Map(snap.docs.map(d => [d.id, d.data().upd]));
      for (const m of books.values()) if (m.upd && !(there.get(m.id) >= m.upd)) pending.set(m.id, 1);
      push();
    }
    if (!R.m) shelf();
  }, () => { cloud = null; setSync('目前無法同步，內容先存在這台裝置。'); });
}

async function textOf(m) {
  if (m.kind === 'sample') return sample.chapters;
  const have = await kv.get('t:' + m.id);
  if (have && (await kv.get('r:' + m.id)) === m.rev) return have;
  if (!cloud || !m.upRev) { if (have) return have; throw Error('這本書的內容不在這台裝置上，也還沒同步完成。'); }
  toast('正在下載內容…', 0);
  let s = '';
  for (let i = 0; i < m.n; i++) { const d = await retry(() => chunksOf(m.id).doc(m.upRev + '-' + i).get()); if (!d.exists) throw Error('內容還沒同步完成，請稍後再試。'); s += d.data().s; }
  const chs = JSON.parse(s); await kv.set('t:' + m.id, chs); await kv.set('r:' + m.id, m.rev); toast(''); return chs;
}

/* ---------- 書架 ---------- */
const total = m => m.ch.reduce((a, c) => a + c[1], 0);
function pct(m) {
  if (!m.opened) return 0;
  if (m.orig && m.pages) return Math.round((m.pg || 1) / m.pages * 100);
  return Math.round((m.r || 0) * 100);
}
// 題簽：中文一字一格直排，西文書名轉向
const label = t => /[\u3400-\u9fff]/.test(t[0]) ? el('b', {}, ...[...t.replace(/\s/g, '')].slice(0, 7).map(c => el('span', {}, c))) : el('b', { className: 'w' }, t.slice(0, 14));
const cover = m => el('span', { className: 'cover', style: '--c:' + color(m.id) }, label(m.title), el('small', {}, m.kind === 'pdf' ? 'PDF' : m.kind === 'sample' ? '範例' : ''));
function shelf() {
  const all = [...books.values()].filter(m => !m.del).sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
  const m = all[0], now = $('now'); now.replaceChildren();
  if (m) {
    const p = pct(m), c = m.ch[m.pos?.c || 0];
    const b = el('button', { className: 'now', onclick: () => open(m.id) }, cover(m), el('span', {}, el('h2', {}, m.title), el('p', {}, m.orig ? '第 ' + (m.pg || 1) + ' 頁' : c ? c[0] : ''), el('span', { className: 'meter', style: 'display:block' }, el('i', { style: 'width:' + p + '%' })), el('p', {}, '已讀 ' + p + '%'), el('span', { className: 'go' }, m.opened ? '繼續閱讀' : '開始閱讀')));
    now.append(b);
  } else now.append(el('p', {}, '書架是空的。匯入一本 MD 或 PDF 就能開始讀。'), el('button', { className: 'go', onclick: importSheet }, '匯入第一本書'));
  $('list').replaceChildren(...all.map(m => el('div', { className: 'bk' },
    el('button', { className: 'o', onclick: () => open(m.id), 'aria-label': '閱讀《' + m.title + '》' }, cover(m), el('strong', {}, m.title)),
    el('div', { className: 'm' }, el('span', {}, m.opened ? '已讀 ' + pct(m) + '%' : '未讀'), el('button', { 'aria-label': '管理《' + m.title + '》', onclick: () => manage(m) }, '⋯')))));
}
function manage(m) {
  const name = el('input', { className: 'f', id: 'rename', value: m.title, 'aria-label': '書名' });
  const del = el('button', { className: 'act d' }, '從書架刪除');
  del.onclick = async () => {
    if (!del.dataset.y) { del.dataset.y = 1; del.textContent = '確定刪除？所有裝置都會移除'; return; }
    await kv.del('t:' + m.id); await kv.del('f:' + m.id); m.del = true; await save(m); close(); shelf(); toast('已刪除');
  };
  const total_ = total(m).toLocaleString();
  sheet('管理這本書', name, el('p', { className: 'note' }, m.ch.length ? '共 ' + m.ch.length + ' 章，' + total_ + ' 字' : '共 ' + m.pages + ' 頁'),
    el('button', { className: 'act', onclick: async () => { m.title = name.value.trim() || m.title; await save(m); close(); shelf(); } }, '儲存書名'),
    ...(m.kind === 'md' ? [el('button', { className: 'act p', onclick: () => { close(); pick(m); } }, '加入新章節檔案')] : []), del);
}

/* ---------- 備份 ---------- */
// 備份檔含書的文字、進度、書籤與版面設定；原版 PDF 與自訂字型檔太大，不放進去
async function backup() {
  toast('正在整理備份…', 0);
  const list = [], miss = [];
  for (const m of books.values()) if (!m.del && m.upd) try { list.push({ m: { ...m, upRev: undefined, n: undefined }, t: m.kind === 'sample' ? null : await textOf(m) }); } catch { miss.push(m.title); }
  if (!list.length) return toast('還沒有可以備份的書');
  const d = new Date(), name = '隨身書閣備份-' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.json';
  const data = JSON.stringify({ app: 'reader-backup', v: 1, books: list, settings: S }), n = list.length, note = miss.length ? '；《' + miss.join('》《') + '》的內容不在這台裝置，沒有放入' : '';
  toast('');
  // iPhone 的分享選單要由點按直接觸發，所以整理好再讓使用者點一次
  sheet('備份好了', el('p', { className: 'note' }, '共 ' + n + ' 本書' + note + '。原版 PDF 和自己加入的字型不在備份裡，請保留原始檔。'), el('button', { className: 'act', onclick: async () => {
    try { if (await saveFile(name, data)) { close(); toast('備份已儲存'); } } catch (e) { if (e?.name !== 'AbortError') toast('這裡無法儲存檔案'); }
  } }, APP ? '儲存到「檔案」' : '儲存備份檔'));
}
async function saveFile(name, data) {
  if (!APP) { const d = await window.claude?.use?.('downloads'); if (!d) throw Error(); await d.save({ filename: name, data }); return true; }
  const f = new File([data], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f] }); return true; }
  const a = el('a', { href: URL.createObjectURL(f), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true;
}
async function restore(f) {
  toast('正在還原備份…', 0);
  let d; try { d = JSON.parse(await f.text()); } catch { throw Error('這個備份檔打不開'); }
  if (d?.app !== 'reader-backup' || !Array.isArray(d.books)) throw Error('這不是隨身書閣的備份檔');
  let n = 0, skip = 0;
  for (const { m, t } of d.books) {
    if (!m || !/^[\w-]+$/.test(m.id) || typeof m.title !== 'string' || !Array.isArray(m.ch) || !(m.kind === 'sample' || Array.isArray(t))) continue;
    const old = books.get(m.id); if (old && !old.del && old.upd >= m.upd) { skip++; continue; } // 手機上的進度比較新就保留
    if (m.kind !== 'sample') {
      m.rev = Date.now().toString(36) + n; if (!await kv.set('t:' + m.id, t)) throw Error('手機空間不足，還原到一半停止了'); await kv.set('r:' + m.id, m.rev);
      if (old?.del) { delete m.del; }
    }
    await save(m); n++;
  }
  if (d.settings && !await kv.get('settings')) { const { ff, voice, ...rest } = d.settings; Object.assign(S, rest, FONTS.some(x => x[0] === ff) ? { ff } : {}); await kv.set('settings', { ...S }); }
  shelf(); toast('已還原 ' + n + ' 本書' + (skip ? '，' + skip + ' 本已是最新' : ''), 4000);
}
$('bak').onclick = () => backup().catch(() => toast('備份沒有完成，請再試一次'));

/* ---------- 匯入 ---------- */
let target = null;
function pick(m) { target = m || null; $('file').value = ''; $('file').click(); }
$('addb').onclick = $('addt').onclick = () => importSheet();
function importSheet() {
  sheet('匯入', el('button', { className: 'src', onclick: () => { close(); pick(); } }, el('strong', {}, '從手機選檔案'), el('span', {}, '開啟「檔案」，可選 iCloud 雲碟、下載項目裡的 MD、TXT 或 PDF。一次選多個 MD 能合併成一本。')),
    el('button', { className: 'src', onclick: pasteSheet }, el('strong', {}, '貼上文字'), el('span', {}, '在備忘錄、訊息或網頁複製小說內容，貼上後就能讀。')),
    el('button', { className: 'src', onclick: () => { close(); pick(); } }, el('strong', {}, '還原備份'), el('span', {}, '選之前儲存的「隨身書閣備份」檔，書和進度都會回來。')),
    el('p', { className: 'note' }, '檔案在 LINE 或郵件裡時，先點分享，選「儲存到檔案」，再回來匯入。' + (APP ? '' : '電腦上打開這個閱讀器也能匯入。')));
}
let draft = { t: '', x: '' };
function pasteSheet() {
  const t = el('input', { className: 'f', id: 'ptitle', placeholder: '書名（可不填）', value: draft.t, 'aria-label': '書名', oninput: e => draft.t = e.target.value });
  const x = el('textarea', { className: 'f', id: 'ptext', placeholder: '在這裡貼上文字', value: draft.x, 'aria-label': '小說內容', oninput: e => draft.x = e.target.value });
  sheet('貼上文字', t, x, el('p', { className: 'note' }, '「第一章」這類標題會自動變成目錄。'), el('button', { className: 'act', onclick: async () => {
    if (!draft.x.trim()) return toast('還沒有貼上內容');
    const first = draft.x.trim().split('\n')[0].replace(/^#+\s*/, '').slice(0, 20), name = draft.t.trim(), p = Parse.markdown(draft.x, name || first);
    if (!p.chapters.some(c => c.b.length)) return toast('內容只有標題，沒有內文');
    const title = name || p.title; close(); draft = { t: '', x: '' }; done(await store({ id: newId(), title, kind: 'md', added: Date.now() }, p.chapters), title);
  } }, '加入書架'));
  t.focus();
}
$('file').onchange = async e => {
  const fs = [...e.target.files], into = target; target = null; if (!fs.length) return;
  const isPdf = f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf', isMd = f => /\.(md|markdown|txt|text)$/i.test(f.name) || /^text\/(plain|markdown)/.test(f.type);
  const md = fs.filter(isMd).sort((a, b) => Parse.byName(a.name, b.name)), pdf = fs.filter(f => isPdf(f) && !isMd(f));
  const bad = fs.length - md.length - pdf.length;
  try {
    const json = fs.find(f => /\.json$/i.test(f.name)); if (json) return await restore(json);
    if (into) { if (!md.length) return toast('加入章節請選 MD 或 TXT 檔'); return await append(into, md); }
    for (const f of pdf) await addPdf(f);
    if (md.length > 1) return askMerge(md);
    if (md.length) await addMd(md, false);
    if (bad) toast('有 ' + bad + ' 個檔案不是 MD、TXT 或 PDF，已略過');
  } catch (err) { toast(err.message || '這個檔案打不開'); }
};
const base = f => f.name.replace(/\.[^.]+$/, '').normalize('NFC');
function askMerge(fs) {
  const heads = fs.map(base); let p = heads[0]; for (const h of heads) while (!h.startsWith(p)) p = p.slice(0, -1);
  p = p.replace(/[\s_\-—第0-9(（]+$/, '');
  const name = el('input', { className: 'f', id: 'mname', value: p, placeholder: '書名', 'aria-label': '書名' });
  const go = one => async () => { close(); try { await addMd(fs, one, name.value.trim()); } catch (e) { toast(e.message); } };
  sheet('選了 ' + fs.length + ' 個檔案', name, el('p', { className: 'note' }, '合併時依檔名順序排列：' + heads.slice(0, 3).join('、') + (heads.length > 3 ? '…' + heads[heads.length - 1] : '')),
    el('button', { className: 'act', onclick: go(true) }, '合併成一本'), el('button', { className: 'act p', onclick: go(false) }, '每個檔案各一本'));
}
const newId = () => 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
async function store(m, chs, file) {
  m.rev = Date.now().toString(36); m.ch = chList(chs);
  let ok = await kv.set('t:' + m.id, chs); await kv.set('r:' + m.id, m.rev);
  if (file) ok = await kv.set('f:' + m.id, file) && ok;
  await save(m); shelf(); return ok;
}
async function readMd(f) { const p = Parse.markdown(Parse.decode(await f.arrayBuffer()), base(f)); if (!p.chapters.some(c => c.b.length)) throw Error('《' + base(f) + '》裡沒有文字'); return p; }
async function addMd(fs, merge, title) {
  toast('正在匯入…', 0);
  if (merge) {
    const chs = []; for (const f of fs) { const p = await readMd(f); if (p.chapters.length > 1) p.chapters.forEach(c => c.v = c.v || p.title); chs.push(...p.chapters); }
    done(await store({ id: newId(), title: title || base(fs[0]), kind: 'md', added: Date.now() }, chs), title || base(fs[0]));
  } else for (const f of fs) { const p = await readMd(f); done(await store({ id: newId(), title: p.title, kind: 'md', added: Date.now() }, p.chapters), p.title); }
}
const done = (ok, t) => toast(ok ? '已加入《' + t + '》' : '已加入《' + t + '》，但瀏覽器不允許儲存，關閉後需重新匯入');
async function append(m, fs) {
  toast('正在加入章節…', 0);
  const chs = (await textOf(m)).slice(); let add = 0, rep = 0;
  for (const f of fs) for (const c of (await readMd(f)).chapters) {
    const i = chs.findIndex(x => x.t === c.t); if (i >= 0) { chs[i] = { ...c, v: chs[i].v }; rep++; } else { chs.push(c); add++; }
  }
  await store(m, chs); toast('新增 ' + add + ' 章' + (rep ? '，更新 ' + rep + ' 章' : ''));
}

let pdfLib = null, cmaps = null;
function loadPdf() {
  return pdfLib = pdfLib || new Promise((ok, no) => {
    const s = el('script', { src: 'pdf.min.js' });
    s.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js'; ok(pdfjsLib); };
    s.onerror = () => { pdfLib = null; no(Error('PDF 元件載入失敗，請檢查網路後再試')); }; document.head.append(s);
  });
}
// 中文 PDF 的字碼對照表隨頁面附上，用到才下載
class CMaps {
  async fetch({ name }) {
    cmaps = cmaps || fetch('cmaps.json').then(r => r.json()); const b = (await cmaps)[name]; if (!b) throw Error('cmap ' + name);
    return { cMapData: Uint8Array.from(atob(b), c => c.charCodeAt(0)), compressionType: 1 };
  }
}
async function openPdf(buf) {
  const lib = await loadPdf();
  const task = lib.getDocument({ data: new Uint8Array(buf.slice(0)), isEvalSupported: false, useWorkerFetch: false, CMapReaderFactory: CMaps, cMapUrl: './', cMapPacked: true });
  return task.promise.catch(e => { throw Error(e.name === 'PasswordException' ? '這份 PDF 有密碼保護，請先解除密碼再匯入' : '這份 PDF 打不開，檔案可能已損壞'); });
}
async function addPdf(f) {
  toast('正在打開 PDF…', 0);
  const buf = await f.arrayBuffer(), doc = await openPdf(buf), pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    if (i % 5 === 1) toast('正在讀取第 ' + i + '／' + doc.numPages + ' 頁', 0);
    const p = await doc.getPage(i); pages.push(Parse.pdfPage(await p.getTextContent(), p.view[3] - p.view[1])); p.cleanup();
  }
  const outline = [];
  for (const o of await doc.getOutline().catch(() => null) || []) try {
    const d = typeof o.dest === 'string' ? await doc.getDestination(o.dest) : o.dest; if (d) outline.push({ t: o.title.trim(), p: typeof d[0] === 'number' ? d[0] : await doc.getPageIndex(d[0]) });
  } catch {}
  const r = Parse.pdfBook(pages, outline.length > 1 ? outline : [], base(f)), scan = r.chars < doc.numPages * 15, n = doc.numPages;
  doc.destroy();
  const ok = await store({ id: newId(), title: r.title, kind: 'pdf', pages: n, orig: scan, pg: 1, added: Date.now() }, scan ? [] : r.chapters, buf);
  scan ? toast('這份 PDF 是掃描圖片，沒有文字可重排，將以原版頁面顯示', 5000) : done(ok, r.title);
}

/* ---------- 閱讀 ---------- */
const S = { fs: 20, lh: 1.8, mx: 24, pg: .6, ti: true, ff: 'serif', c: '', tc: {}, wt: 0, mode: 'page', rate: 1 };
const BASE = { fs: 20, lh: 1.8, mx: 24, pg: .6, ti: true, ff: 'serif', tc: {}, wt: 0 };
// 三種底色，各自配好幾種字色；第一個是預設
const BG = {
  white: ['白', '#ffffff', ['#1c1c1e', '#4a4a4f', '#1d3a5c', '#5a3a22', '#24543a']],
  paper: ['米', '#f1e7d3', ['#33291c', '#5c4a33', '#111111', '#22405e', '#7a2a1e']],
  black: ['黑', '#000000', ['#b4b4b4', '#e6e6e6', '#8c8c8c', '#d8c39a', '#9fc4a4']]
};
const R = { m: null, chs: null, c: 0, page: 0, n: 1, step: 1 };
const read = $('read'), view = $('view'), flow = $('flow');
const dark = matchMedia('(prefers-color-scheme:dark)');
// [代號, 名稱, 說明, font-family, Google Fonts 名稱]
const FONTS = [
  ['serif', '思源宋體', '明體，筆畫清楚，適合長時間讀小說', 'var(--serif)'],
  ['cactus', '仙人掌明體', '明體，帶舊書鉛字的味道', '"Cactus Classical Serif",serif', 'Cactus Classical Serif'],
  ['sung', '昭源宋體', '明體，字面較大', '"Chiron Sung HK",serif', 'Chiron Sung HK'],
  ['sans', '蘋方', '黑體，iPhone 內建', 'var(--sans)'],
  ['choco', '朱古力黑體', '黑體，傳統字形', '"Chocolate Classical Sans",sans-serif', 'Chocolate Classical Sans'],
  ['round', '昭源環方', '圓體，線條柔和', '"Chiron GoRound TC",sans-serif', 'Chiron GoRound TC'],
  ['huninn', '粉圓', '圓體，活潑可愛', '"Huninn",sans-serif', 'Huninn'],
  ['kai', '霞鶩文楷', '楷體，溫潤工整', 'var(--kai)'],
  ['iansui', '芫荽', '楷體，像學生手寫', '"Iansui",serif', 'Iansui'],
  ['bpmf', '芫荽注音', '每個字旁附注音，適合陪孩子讀', '"Bpmf Iansui",serif', 'Bpmf Iansui']
];
let mine = []; // 使用者自己的字型 [{id,name}]，檔案只存在這台裝置
const loaded = new Set();
function fam(k) {
  const f = FONTS.find(f => f[0] === k);
  if (f) { if (f[4] && !loaded.has(k)) { loaded.add(k); document.head.append(el('link', { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=' + f[4].replace(/ /g, '+') + '&display=swap' })); } return f[3]; }
  const u = mine.find(u => u.id === k); if (!u) return 'var(--serif)';
  if (!loaded.has(k)) { loaded.add(k); kv.get('font:' + k).then(b => b && new FontFace(k, b).load()).then(f => { if (f) { document.fonts.add(f); relayout(); } }).catch(() => {}); }
  return '"' + k + '",var(--serif)';
}
const fontName = () => (FONTS.find(f => f[0] === S.ff) || [])[1] || mine.find(u => u.id === S.ff)?.name || '思源宋體';
async function addFont(f) {
  if (!/\.(ttf|otf|woff2?)$/i.test(f.name)) throw Error('請選 TTF、OTF 或 WOFF 字型檔');
  const id = 'u' + Date.now().toString(36), buf = await f.arrayBuffer(); let face;
  try { face = await new FontFace(id, buf.slice(0)).load(); } catch { throw Error('這個字型檔打不開'); }
  document.fonts.add(face); loaded.add(id); mine.push({ id, name: f.name.replace(/\.[^.]+$/, '').normalize('NFC') });
  const ok = await kv.set('font:' + id, buf); await kv.set('fonts', mine); toast(ok ? '已加入字型' : '已加入字型，但瀏覽器不允許儲存，關閉後需重新加入'); return id;
}
const theme = () => BG[S.c] ? S.c : (document.documentElement.dataset.theme || (dark.matches ? 'dark' : 'light')) === 'dark' ? 'black' : 'white'; // 還沒選過就跟隨系統
const ink = () => S.tc[theme()] || BG[theme()][2][0];
const lum = h => [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
function style() {
  read.dataset.c = theme(); read.classList.toggle('dk', theme() === 'black'); read.classList.toggle('scr', S.mode === 'scroll');
  const mx = Math.max(S.mx, (innerWidth - 680) / 2), s = read.style;
  s.setProperty('--mx', mx + 'px'); s.setProperty('--fs', S.fs + 'px'); s.setProperty('--lh', S.lh); s.setProperty('--pg', S.pg + 'em'); s.setProperty('--ti', S.ti ? '2em' : 0);
  s.setProperty('--ff', fam(S.ff)); s.setProperty('--tx', ink()); s.setProperty('--wt', S.wt + 'px');
}
const MARK = /(\*\*|__)(.+?)\1|\*([^*\s][^*]*)\*|~~(.+?)~~|`([^`]+)`/g;
const bare = b => Parse.txt(b).replace(MARK, (_, a, x, y, z, w) => x || y || z || w);
function inline(e, s) { // **粗體**、*斜體*；一律以純文字節點寫入
  const re = new RegExp(MARK); let i = 0, m;
  while (m = re.exec(s)) { if (m.index > i) e.append(s.slice(i, m.index)); e.append(m[2] ? el('strong', {}, m[2]) : m[3] ? el('em', {}, m[3]) : m[4] || m[5]); i = re.lastIndex; }
  if (i < s.length) e.append(s.slice(i)); return e;
}
function block(b) {
  if (typeof b === 'string') return inline(el('p'), b);
  const [k, x] = b;
  return k === 'h' ? el('h4', {}, x) : k === 'q' ? inline(el('blockquote'), x) : k === 'l' ? inline(el('p', { className: 'l' }), x) : k === 'c' ? el('pre', {}, x) : el('p', { className: 'hr' }, '＊＊＊');
}
function render() {
  const c = R.chs[R.c];
  flow.classList.remove('an'); flow.style.transform = '';
  flow.replaceChildren(el('h2', {}, c.t), ...c.b.map(block));
  if (S.mode === 'scroll') flow.append(el('div', { className: 'next' }, ...(R.c ? [el('button', { onclick: () => chap(R.c - 1) }, '上一章')] : []), ...(R.c < R.chs.length - 1 ? [el('button', { onclick: () => chap(R.c + 1) }, '下一章')] : [])));
  $('hc').textContent = c.t; measure();
}
function measure() {
  if (S.mode === 'scroll') { flow.style.columnWidth = 'auto'; return; }
  const w = Math.floor(view.clientWidth), g = 40;
  flow.style.width = w + 'px'; flow.style.columnWidth = w + 'px'; flow.style.columnGap = g + 'px';
  R.step = w + g; R.n = Math.max(1, Math.round((flow.scrollWidth + g) / R.step));
}
// 位置記到「第幾段第幾字」，換字級或換裝置都回到同一句
function spot(b, o) {
  const e = flow.children[b]; if (!e) return null;
  const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let t, last = null;
  while (t = w.nextNode()) { last = t; if (o < t.length) break; o -= t.length; }
  if (!last) return e.getBoundingClientRect();
  const r = document.createRange(), i = clamp(o, 0, last.length - 1); r.setStart(last, i); r.setEnd(last, i + 1);
  return r.getClientRects()[0] || e.getBoundingClientRect();
}
const at = (b, o) => { const r = spot(b, o); if (!r) return 0; return S.mode === 'scroll' ? r.top - view.getBoundingClientRect().top : Math.floor((r.left - flow.getBoundingClientRect().left + 2) / R.step); };
function where() {
  const min = S.mode === 'scroll' ? -4 : R.page, N = R.chs[R.c].b.length;
  let lo = 0, hi = N; // 第一個結尾落在目前畫面之後的段落
  while (lo < hi) { const k = (lo + hi) >> 1; at(k, 1e9) >= min ? hi = k : lo = k + 1; }
  let a = 0, z = Math.max(0, flow.children[lo].textContent.length - 1);
  while (a < z) { const k = (a + z) >> 1; at(lo, k) >= min ? z = k : a = k + 1; }
  return { c: R.c, b: lo, o: a };
}
function goto(p, pin) {
  if (p.c !== R.c || !flow.children.length) { R.c = clamp(p.c, 0, R.chs.length - 1); render(); }
  if (S.mode === 'scroll') view.scrollTop = p.b || p.o ? view.scrollTop + at(p.b, p.o) : 0; else turn(at(p.b, p.o));
  mark(pin);
}
function turn(p, anim) {
  R.page = clamp(p, 0, R.n - 1); flow.classList.toggle('an', !!anim); flow.style.transform = 'translateX(' + -(R.page * R.step) + 'px)';
}
function chap(c, end) {
  if (c < 0) return toast('已經是第一頁'); if (c >= R.chs.length) return toast('已經讀到最後');
  R.c = c; render(); S.mode === 'scroll' ? view.scrollTop = 0 : turn(end ? R.n - 1 : 0); mark();
}
function step(d) {
  if (R.m.orig) return $('orig').scrollBy(0, d * innerHeight * .85);
  if (S.mode === 'scroll') return view.scrollBy({ top: d * view.clientHeight * .88 });
  const p = R.page + d; if (p < 0) return R.c ? chap(R.c - 1, true) : (turn(0, true), toast('已經是第一頁'));
  if (p >= R.n) return R.c < R.chs.length - 1 ? chap(R.c + 1) : (turn(R.n - 1, true), toast('已經讀到最後'));
  turn(p, true); mark();
}
let markT = 0;
function mark(pin) { // 更新頁尾並延後存檔
  const m = R.m; if (!m || m.orig) return;
  const inCh = S.mode === 'scroll' ? clamp((view.scrollTop + view.clientHeight) / Math.max(1, view.scrollHeight), 0, 1) : (R.page + 1) / R.n;
  let before = 0; for (let i = 0; i < R.c; i++) before += m.ch[i][1];
  m.r = clamp((before + m.ch[R.c][1] * inCh) / Math.max(1, total(m)), 0, 1);
  $('fp').textContent = S.mode === 'scroll' ? '' : (R.page + 1) + '／' + R.n + ' 頁'; $('fr').textContent = '全書 ' + (m.r * 100).toFixed(1) + '%'; $('sl').value = Math.round(m.r * 1000);
  if (pin) m.pos = pin; else if (S.mode === 'page') m.pos = where();
  clearTimeout(markT); markT = setTimeout(keep, 350);
}
function keep() {
  clearTimeout(markT); const m = R.m; if (!m) return;
  if (!m.orig) { if (S.mode === 'scroll' || !m.pos) m.pos = where(); $('mark').setAttribute('aria-pressed', !!marked()); }
  m.opened = Date.now(); save(m, 2500);
}
const marked = () => { const m = R.m, p = m.pos; if (!m.bm || !p) return null; return m.bm.find(b => b.c === p.c && (S.mode === 'scroll' ? b.b === p.b : b.c === R.c && at(b.b, b.o) === R.page)); };
$('mark').onclick = () => {
  const m = R.m; m.pos = where(); m.bm = m.bm || []; const x = marked();
  if (x) { m.bm = m.bm.filter(b => b !== x); toast('已移除書籤'); }
  else { const b = R.chs[R.c].b[m.pos.b - 1]; m.bm.push({ ...m.pos, x: b ? bare(b).slice(m.pos.o, m.pos.o + 40) : '', at: Date.now() }); toast('已加入書籤'); }
  $('mark').setAttribute('aria-pressed', !x); save(m, 500);
};

let opening = false;
async function open(id) {
  if (opening) return; opening = true;
  const m = books.get(id);
  try {
    if (m.ch.length) R.chs = await textOf(m); else R.chs = [];
    R.m = m; O.z = 1; flow.replaceChildren(); $('ttl').textContent = m.title; $('shelf').hidden = true; read.hidden = false; read.classList.add('off'); style();
    $('swap').hidden = m.kind !== 'pdf' || !m.ch.length;
    if (m.kind === 'pdf' && !m.ch.length) m.orig = true;
    await showOrig(m.orig, m.pos || { c: 0, b: 0, o: 0 });
    document.fonts?.ready.then(() => { if (R.m === m && !m.orig) relayout(); });
    prefetchFont();
    if (!m.opened) toast('點畫面中間開啟選單，點左右兩側翻頁', 3500);
  } catch (e) { toast(e.message || '打不開這本書'); quit(false); }
  opening = false;
}
function quit(k = true) {
  if (k && R.m) keep(); clearTimeout(markT); hush(); closeOrig(); R.m = null; read.hidden = true; $('shelf').hidden = false; shelf();
}
$('back').onclick = () => quit();
function relayout() { if (!R.m || R.m.orig) return; const p = R.m.pos && R.m.pos.c === R.c ? R.m.pos : where(); style(); measure(); goto(p, p); } // 調整版面時釘住原句，來回調字級也不會漂移
let rsT = 0, rsW = innerWidth, rsH = innerHeight;
addEventListener('resize', () => { if (innerWidth === rsW && innerHeight === rsH) return; rsW = innerWidth; rsH = innerHeight; clearTimeout(rsT); rsT = setTimeout(() => { if (R.m?.orig) { style(); sizeOrig(); } else relayout(); }, 120); });
document.fonts?.addEventListener?.('loadingdone', () => { clearTimeout(rsT); rsT = setTimeout(relayout, 150); });
dark.addEventListener('change', style); const themeWatch = new MutationObserver(style); themeWatch.observe(document.documentElement, { attributeFilter: ['data-theme'] });
addEventListener('pagehide', () => R.m && keep()); document.addEventListener('visibilitychange', () => document.hidden && R.m && keep());

/* 觸控：跟手拖曳翻頁，輕點分左中右 */
let T = null;
const chrome = on => read.classList.toggle('off', !on);
view.addEventListener('pointerdown', e => { if (e.isPrimary && e.button === 0) T = { x: e.clientX, y: e.clientY, t: Date.now(), d: 0 }; });
view.addEventListener('pointermove', e => {
  if (!T || !e.isPrimary || S.mode === 'scroll' || String(getSelection())) return;
  const d = e.clientX - T.x; if (!T.go && Math.abs(d) < 10) return; if (!T.go && Date.now() - T.t > 450) { T = null; return; }
  T.go = true; T.d = d; flow.classList.remove('an'); flow.style.transform = 'translateX(' + (-(R.page * R.step) + d) + 'px)';
});
view.addEventListener('pointercancel', () => { if (T?.go) turn(R.page, true); T = null; });
view.addEventListener('pointerup', e => {
  const t = T; T = null; if (!t) return;
  if (t.go) { const fast = Date.now() - t.t < 300; Math.abs(t.d) > (fast ? 25 : R.step * .25) ? step(t.d < 0 ? 1 : -1) : turn(R.page, true); return; }
  if (String(getSelection()) || e.target.closest('button') || Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10 || Date.now() - t.t > 450) return;
  tap(e.clientX);
});
function tap(x) {
  if (!read.classList.contains('off')) return chrome(false);
  const z = x / innerWidth; if (S.mode === 'scroll' || z > .3 && z < .7) chrome(true); else step(z < .5 ? -1 : 1);
}
view.addEventListener('scroll', () => S.mode === 'scroll' && R.m && !R.m.orig && mark(), { passive: true });
addEventListener('keydown', e => {
  if (e.key === 'Escape') return !$('sheet').hidden ? close() : R.m && quit();
  if (!R.m || !$('sheet').hidden || /INPUT|BUTTON/.test(e.target.tagName)) return;
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); step(1); } if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); step(-1); }
});
$('pv').onclick = () => chap(R.c - 1); $('nx').onclick = () => chap(R.c + 1);
$('sl').onchange = e => {
  const m = R.m, f = e.target.value / 1000; if (m.orig) return toPage(Math.ceil(f * m.pages) || 1);
  let x = f * total(m), c = 0; while (c < m.ch.length - 1 && x > m.ch[c][1]) x -= m.ch[c++][1];
  let b = 0; const bs = R.chs[c].b; while (b < bs.length - 1 && x > Parse.len(bs[b])) x -= Parse.len(bs[b++]);
  goto({ c, b: x < 1 && !b ? 0 : b + 1, o: 0 });
};

/* ---------- PDF 原版頁面 ---------- */
const O = { doc: null, ob: null, z: 1, ratios: [] };
function closeOrig() { O.ob?.disconnect(); O.doc?.destroy(); O.doc = O.ob = null; $('orig').replaceChildren(); $('orig').hidden = true; }
async function showOrig(on, pos) {
  const m = R.m; closeOrig();
  if (on) {
    const buf = await kv.get('f:' + m.id);
    if (!buf) { if (!m.ch.length) throw Error('原版 PDF 只存在當初匯入的裝置，請在這台裝置重新匯入'); toast('原版 PDF 只存在當初匯入的裝置，這裡先顯示文字'); on = false; }
    else {
      toast('正在打開 PDF…', 0); const doc = await openPdf(buf); if (R.m !== m) return doc.destroy(); O.doc = doc;
      const v = (await doc.getPage(1)).getViewport({ scale: 1 }); O.ratios = Array(doc.numPages).fill(v.height / v.width); toast('');
    }
  }
  m.orig = !!on; read.classList.toggle('off', !on && read.classList.contains('off'));
  view.hidden = on; $('orig').hidden = !on; $('hc').parentNode.hidden = $('fp').parentNode.hidden = on;
  $('swap').textContent = on ? '重排' : '原版'; $('zoom').hidden = !on; $('mark').hidden = on;
  for (const b of ['btoc', 'bfind', 'bsay', 'bset', 'pv', 'nx']) $(b).hidden = on; if (!('speechSynthesis' in window)) $('bsay').hidden = true;
  if (!on) return goto(pos);
  $('orig').replaceChildren(...O.ratios.map((_, i) => el('div', { 'data-p': i + 1, 'aria-label': '第 ' + (i + 1) + ' 頁' })));
  sizeOrig();
  O.ob = new IntersectionObserver(es => es.forEach(e => e.isIntersecting ? paint(e.target) : wipe(e.target)), { root: $('orig'), rootMargin: '80% 0px' });
  [...$('orig').children].forEach(d => O.ob.observe(d)); m.opened = Date.now(); save(m, 1500);
}
function wipe(d) { d._w = 0; const c = d.firstChild; if (c) { c.width = c.height = 0; d.replaceChildren(); } } // 放掉畫布，避免 iPhone 記憶體不足
async function paint(d) {
  const w = d.clientWidth, doc = O.doc; if (!doc || d._w === w) return; d._w = w;
  const p = await doc.getPage(+d.dataset.p).catch(() => null); if (!p || O.doc !== doc || d._w !== w) return;
  const v1 = p.getViewport({ scale: 1 }), i = d.dataset.p - 1; if (Math.abs(O.ratios[i] - v1.height / v1.width) > .01) { O.ratios[i] = v1.height / v1.width; d.style.height = w * O.ratios[i] + 'px'; }
  const v = p.getViewport({ scale: Math.min(w * Math.min(devicePixelRatio || 1, 2.5), 2400) / v1.width }), c = el('canvas', { width: Math.round(v.width), height: Math.round(v.height) });
  try { await p.render({ canvasContext: c.getContext('2d'), viewport: v }).promise; if (d._w === w && O.doc === doc) d.replaceChildren(c); } catch {}
}
function sizeOrig() {
  const o = $('orig'), pg = R.m.pg || 1, w = Math.min(innerWidth, 900) * O.z;
  [...o.children].forEach((d, i) => { d.style.width = w + 'px'; d.style.height = w * O.ratios[i] + 'px'; if (d._w) { d._w = 0; paint(d); } });
  toPage(pg); $('zoom').textContent = O.z * 100 + '%';
}
const pad = () => $('swap').closest('.chrome').offsetHeight;
function toPage(n) { const d = $('orig').children[n - 1]; if (d) $('orig').scrollTop = d.offsetTop - (n > 1 ? 0 : pad()); }
$('orig').addEventListener('scroll', () => {
  const m = R.m; if (!m?.orig) return; const o = $('orig'), y = o.scrollTop + o.clientHeight * .4; let lo = 0, hi = o.children.length - 1;
  while (lo < hi) { const k = (lo + hi + 1) >> 1; o.children[k].offsetTop <= y ? lo = k : hi = k - 1; }
  m.pg = lo + 1; $('ttl').textContent = m.pg + '／' + m.pages + ' 頁'; $('sl').value = m.pg / m.pages * 1000; clearTimeout(markT); markT = setTimeout(keep, 600);
}, { passive: true });
$('orig').onclick = () => chrome(read.classList.contains('off'));
$('zoom').onclick = () => { O.z = O.z === 1 ? 1.5 : O.z === 1.5 ? 2 : 1; sizeOrig(); $('orig').scrollLeft = ($('orig').scrollWidth - innerWidth) / 2; };
$('swap').onclick = async () => { hush(); try { const on = !R.m.orig; if (on) R.m.pos = where(); await showOrig(on, R.m.pos || { c: 0, b: 0, o: 0 }); $('ttl').textContent = R.m.orig ? (R.m.pg || 1) + '／' + R.m.pages + ' 頁' : R.m.title; } catch (e) { toast(e.message); } };

/* ---------- 面板 ---------- */
let back = null;
function sheet(title, ...kids) { $('sheet').classList.remove('low'); back = document.activeElement; $('sh').textContent = title; $('body').replaceChildren(...kids); $('mask').hidden = $('sheet').hidden = false; $('body').scrollTop = 0; $('sx').focus({ preventScroll: true }); }
function close() { $('mask').hidden = $('sheet').hidden = true; back?.focus?.({ preventScroll: true }); }
$('mask').onclick = $('sx').onclick = close;
let toastT = 0;
function toast(s, ms = 2400) { clearTimeout(toastT); $('toast').textContent = s; $('toast').hidden = !s; if (s && ms) toastT = setTimeout(() => $('toast').hidden = true, ms); }
const seg = (opts, get, set) => { const d = el('div', { className: 'seg' }); const draw = () => [...d.children].forEach((b, i) => b.setAttribute('aria-pressed', opts[i][0] === get())); d.append(...opts.map(([v, t]) => el('button', { onclick: () => { set(v); draw(); } }, t))); draw(); return d; };
const row = (t, x) => el('div', { className: 'row' }, el('span', {}, t), x);

$('btoc').onclick = () => {
  const box = el('div'), m = R.m;
  const draw = k => {
    if (k === 'bm') { const bm = (m.bm || []).slice().sort((a, b) => a.c - b.c || a.b - b.b || a.o - b.o); box.replaceChildren(...(bm.length ? bm.map(b => el('button', { className: 'li', onclick: () => { close(); chrome(false); goto(b); } }, b.x || '（章首）', el('small', {}, m.ch[b.c]?.[0] || ''))) : [el('p', { className: 'note' }, '還沒有書籤。讀到想留下的地方，點右上角的書籤圖示。')])); return; }
    let v = ''; const kids = []; m.ch.forEach((c, i) => { if (c[2] && c[2] !== v) kids.push(el('div', { className: 'vol' }, v = c[2])); const b = el('button', { className: 'li', onclick: () => { close(); chrome(false); goto({ c: i, b: 0, o: 0 }); } }, c[0]); if (i === R.c) b.setAttribute('aria-current', 'true'); kids.push(b); });
    box.replaceChildren(...kids); setTimeout(() => box.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' }));
  };
  let k = 'toc'; sheet(m.title, seg([['toc', '目錄'], ['bm', '書籤']], () => k, v => draw(k = v)), box); draw(k);
};
let lastQ = '';
$('bfind').onclick = () => {
  const q = el('input', { className: 'f', id: 'q', type: 'search', enterKeyHint: 'search', placeholder: '搜尋整本書', value: lastQ, 'aria-label': '搜尋整本書' }), out = el('div'); let t = 0;
  const run = () => {
    const s = lastQ = q.value.trim(); if (!s) return out.replaceChildren(); const low = s.toLowerCase(), hits = []; let n = 0;
    R.chs.forEach((c, i) => c.b.forEach((b, j) => { const x = bare(b), y = x.toLowerCase(); let o = -1; while ((o = y.indexOf(low, o + 1)) >= 0) { n++; if (hits.length < 200) hits.push([i, j, o, x]); } }));
    out.replaceChildren(el('p', { className: 'note' }, n ? '找到 ' + n + ' 處' + (n > 200 ? '，顯示前 200 處' : '') : '找不到「' + s + '」'), ...hits.map(([c, b, o, x]) => el('button', { className: 'li', onclick: () => { close(); chrome(false); goto({ c, b: b + 1, o }); flash(b); } }, (o > 14 ? '…' : '') + x.slice(Math.max(0, o - 14), o), el('mark', {}, x.slice(o, o + s.length)), x.slice(o + s.length, o + s.length + 26), el('small', {}, R.chs[c].t))));
  };
  q.oninput = () => { clearTimeout(t); t = setTimeout(run, 250); }; q.onkeydown = e => e.key === 'Enter' && q.blur();
  sheet('搜尋', q, out); q.focus(); run();
};
function flash(b) { const e = flow.children[b + 1]; if (!e) return; e.classList.add('on'); setTimeout(() => e.classList.remove('on'), 1800); }
$('bset').onclick = () => {
  const set = (k, v) => { R.m.pos = R.m.pos && R.m.pos.c === R.c ? R.m.pos : where(); S[k] = v; kv.set('settings', { ...S }); if (k === 'mode') { style(); render(); } relayout(); if (k === 'ff') prefetchFont(); };
  // 滑桿粗調，兩側按鈕一格一格微調，右邊顯示目前數值
  const slide = (k, a, z, st, name, unit = '') => {
    const show = () => +S[k].toFixed(1) + unit, out = el('output', {}, show());
    const inp = el('input', { type: 'range', id: 's-' + k, min: a, max: z, step: st, value: S[k], 'aria-label': name, oninput: e => { set(k, +e.target.value); out.textContent = show(); } });
    const nudge = d => () => { set(k, clamp(+(S[k] + d * st).toFixed(2), a, z)); inp.value = S[k]; out.textContent = show(); };
    return el('div', { className: 'sl' }, el('button', { 'aria-label': name + '減少', onclick: nudge(-1) }, '−'), inp, el('button', { 'aria-label': name + '增加', onclick: nudge(1) }, '＋'), out);
  };
  const bg = el('div', { className: 'bgs' }), tc = el('div', { className: 'sw' }), warn = el('p', { className: 'note', hidden: true }, '這個字色和底色太接近，久讀容易疲勞。');
  const pickInk = v => set('tc', { ...S.tc, [theme()]: v });
  const draw = () => {
    const now = theme(), cur = ink(), list = BG[now][2];
    bg.replaceChildren(...Object.entries(BG).map(([k, [t, b]]) => el('button', { style: 'background:' + b + ';color:' + (S.tc[k] || BG[k][2][0]), 'aria-pressed': k === now, onclick: () => { set('c', k); draw(); } }, t)));
    const own = el('input', { type: 'color', id: 's-ink', value: cur, 'aria-label': '自訂字色', oninput: e => { pickInk(e.target.value); check(); }, onchange: draw });
    tc.replaceChildren(...list.map((c, i) => el('button', { style: 'background:' + BG[now][1] + ';color:' + c, 'aria-label': '字色 ' + (i + 1), 'aria-pressed': c === cur, onclick: () => { pickInk(c); draw(); } }, '文')), el('label', { className: 'own' + (list.includes(cur) ? '' : ' on') }, own, '自訂'));
    check();
  };
  const check = () => warn.hidden = contrast(ink(), BG[theme()][1]) >= 4;
  draw();
  sheet('版面', row('底色', bg), row('字色', tc), warn, row('字級', slide('fs', 12, 40, 1, '字級')),
    row('字體', el('button', { className: 'pickf', id: 'bfont', onclick: () => fontSheet(v => set('ff', v)) }, el('span', { style: 'font-family:' + fam(S.ff).replace(/"/g, "'") }, fontName()), el('span', {}, '更換'))),
    row('粗細', seg([[0, '標準'], [.3, '稍粗'], [.6, '加粗']], () => S.wt, v => set('wt', v))),
    row('行距', slide('lh', 1.2, 2.8, .1, '行距')), row('段距', slide('pg', 0, 2, .1, '段落間距')), row('邊距', slide('mx', 8, 60, 2, '左右邊距')),
    row('縮排', seg([[true, '首行空兩格'], [false, '不縮排']], () => S.ti, v => set('ti', v))), row('翻頁', seg([['page', '左右翻頁'], ['scroll', '上下捲動']], () => S.mode, v => set('mode', v))),
    ...('speechSynthesis' in window ? [row('朗讀', el('button', { className: 'pickf', onclick: voiceSheet }, el('span', {}, voiceNow()?.name || '語音'), el('span', {}, '更換')))] : []),
    el('button', { className: 'act p', onclick: () => { Object.assign(S, BASE, { tc: {} }); set('ti', true); $('bset').onclick(); } }, '文字恢復預設'));
  $('sheet').classList.add('low');
  $('mask').style.background = 'transparent'; const x = new MutationObserver(() => { $('mask').style.background = ''; x.disconnect(); }); x.observe($('mask'), { attributeFilter: ['hidden'] });
};

function fontSheet(set) {
  const box = el('div'), file = el('input', { type: 'file', id: 'ffile', hidden: true, 'aria-label': '選擇字型檔' });
  const item = (k, name, note) => {
    const e = el('button', { className: 'li ft1', 'aria-pressed': k === S.ff, onclick: () => { set(k); draw(); } }, el('span', {}, name + '　落英繽紛，豁然開朗'), el('small', {}, note)); e.firstChild.style.fontFamily = fam(k);
    if (note !== MINE) return e;
    return el('div', { className: 'own' }, e, el('button', { 'aria-label': '移除字型 ' + name, onclick: async () => { mine = mine.filter(u => u.id !== k); await kv.set('fonts', mine); await kv.del('font:' + k); if (S.ff === k) set('serif'); draw(); } }, '移除'));
  };
  const MINE = '自己加入的字型，只存在這台裝置';
  const draw = () => box.replaceChildren(...FONTS.map(f => item(f[0], f[1], f[2])), ...mine.map(u => item(u.id, u.name, MINE)));
  file.onchange = async () => { const f = file.files[0]; file.value = ''; if (f) try { set(await addFont(f)); draw(); } catch (e) { toast(e.message); } };
  draw(); sheet('字體', box, file, el('button', { className: 'act p', onclick: () => file.click() }, '加入自己的字型檔'), el('button', { className: 'act', onclick: () => $('bset').onclick() }, '回版面設定'));
}

// 主畫面 App：把整本書用到的字先下載好，斷網時字體才完整
let gotFonts = '';
function prefetchFont() {
  if (!APP || !R.m || !R.chs.length || !navigator.onLine) return;
  const f = FONTS.find(x => x[0] === S.ff), name = f && (f[4] || { serif: 'Noto Serif TC', kai: 'LXGW WenKai TC' }[f[0]]), key = name + R.m.id + R.m.rev;
  if (!name || gotFonts === key) return; gotFonts = key;
  const chars = [...new Set(R.chs.flatMap(c => [c.t, ...c.b.map(Parse.txt)]).join(''))].join('');
  setTimeout(() => document.fonts.load('20px "' + name + '"', chars).then(a => { if (!a.length) gotFonts = ''; }, () => gotFonts = ''), 1500);
}

/* ---------- 朗讀 ---------- */
const V = { on: false, b: 0, tok: 0, paused: false };
function hush() { V.on = false; V.tok++; window.speechSynthesis?.cancel(); $('say').hidden = true; flow.querySelector('.on')?.classList.remove('on'); }
// 語音清單由系統提供，每台裝置不同；同名同語言的重複項只留一個
const REGION = [[/TW|Hant(?!.*HK)/i, '台灣國語'], [/HK|yue/i, '粵語'], [/./, '普通話']];
const region = v => REGION.find(([re]) => re.test(v.lang))[1];
function voices() {
  const seen = new Set(), zh = (window.speechSynthesis?.getVoices() || []).filter(v => /^(zh|yue|cmn)/i.test(v.lang)).filter(v => { const k = v.name + '|' + v.lang; return !seen.has(k) && seen.add(k); });
  return [REGION[0], REGION[2], REGION[1]].flatMap(x => zh.filter(v => region(v) === x[1]));
}
const voiceNow = () => { const a = voices(); return a.find(v => v.voiceURI === S.voice) || a[0]; };
function voiceSheet() {
  const box = el('div'), rate = el('output', {}, S.rate + '×');
  const sample = () => { // 朗讀中就直接換聲音繼續念，沒在念才放試聽句
    V.tok++; speechSynthesis.cancel(); if (V.on && !V.paused) return speak();
    const v = voiceNow(), u = V.u = new SpeechSynthesisUtterance('夜色漸深，雨聲敲著窗。他推開門，輕聲問道：「有人在嗎？」'); u.rate = S.rate; u.lang = v?.lang || 'zh-TW'; if (v) u.voice = v; speechSynthesis.speak(u);
  };
  const keepS = () => kv.set('settings', { ...S });
  const draw = () => {
    const a = voices(), cur = voiceNow(); let g = '';
    box.replaceChildren(...(a.length ? a.flatMap(v => { const t = region(v), b = el('button', { className: 'li', 'aria-pressed': v === cur, onclick: () => { S.voice = v.voiceURI; keepS(); draw(); sample(); } }, v.name + (/premium/i.test(v.voiceURI) ? '（高音質）' : /enhanced/i.test(v.voiceURI) ? '（加強版）' : '')); if (v === cur) b.setAttribute('aria-current', 'true'); return t !== g ? [el('div', { className: 'vol' }, g = t), b] : [b]; }) : [el('p', { className: 'note' }, '這台裝置沒有提供中文語音給網頁使用。')]));
  };
  const inp = el('input', { type: 'range', id: 's-rate', min: .5, max: 2, step: .05, value: S.rate, 'aria-label': '語速', oninput: e => { S.rate = +e.target.value; rate.textContent = S.rate + '×'; $('srate').textContent = S.rate + '×'; }, onchange: () => { keepS(); sample(); } });
  const nudge = d => () => { S.rate = clamp(+(S.rate + d).toFixed(2), .5, 2); inp.value = S.rate; inp.oninput({ target: inp }); inp.onchange(); };
  draw(); speechSynthesis.onvoiceschanged = draw; // 有些瀏覽器稍後才給清單
  sheet('朗讀語音', row('語速', el('div', { className: 'sl' }, el('button', { 'aria-label': '語速減少', onclick: nudge(-.05) }, '−'), inp, el('button', { 'aria-label': '語速增加', onclick: nudge(.05) }, '＋'), rate)), el('p', { className: 'note' }, '點一下就能試聽。能選的聲音由手機系統決定。'), box);
  $('sheet').classList.add('low');
  const stop = new MutationObserver(() => { if ($('sheet').hidden) { stop.disconnect(); speechSynthesis.onvoiceschanged = null; if (!V.on || V.paused) speechSynthesis.cancel(); } }); stop.observe($('sheet'), { attributeFilter: ['hidden'] });
}
$('svoice').onclick = voiceSheet;
function speak() {
  if (!V.on) return; const tok = ++V.tok, e = flow.children[V.b];
  flow.querySelector('.on')?.classList.remove('on');
  if (!e || e.className === 'next') { if (R.c >= R.chs.length - 1) { hush(); return toast('已經讀到最後'); } chap(R.c + 1); V.b = 0; return speak(); }
  e.classList.add('on'); S.mode === 'scroll' ? e.scrollIntoView({ block: 'center' }) : turn(at(V.b, 0), true); mark();
  // 長段落分句念，避免語音中途停掉
  const parts = e.textContent.match(/[^。！？!?；;]+[。！？!?；;」』”]*|[。！？!?；;」』”]+/g) || []; let i = 0;
  const voice = voiceNow();
  const nextPart = () => {
    if (tok !== V.tok) return; if (i >= parts.length) { V.b++; return speak(); }
    const s = parts[i++]; if (!/[\p{L}\p{N}]/u.test(s)) return nextPart();
    const u = V.u = new SpeechSynthesisUtterance(s); u.rate = S.rate; if (/[\u4e00-\u9fff]/.test(s)) { u.lang = voice?.lang || 'zh-TW'; if (voice) u.voice = voice; }
    u.onstart = () => { const o = e.textContent.indexOf(s); if (tok === V.tok && S.mode === 'page' && o >= 0) { const p = at(V.b, o); if (p !== R.page) { turn(p, true); mark(); } } };
    u.onend = nextPart; u.onerror = x => { if (tok !== V.tok) return; hush(); toast('這裡無法使用語音，請改用 Safari 開啟'); }; speechSynthesis.speak(u);
  };
  nextPart();
}
$('bsay').onclick = () => { hush(); V.on = true; V.paused = false; V.b = where().b; $('say').hidden = false; $('spause').textContent = '暫停'; $('srate').textContent = S.rate + '×'; chrome(false); speak(); };
$('sstop').onclick = hush;
$('spause').onclick = () => { V.paused = !V.paused; $('spause').textContent = V.paused ? '繼續' : '暫停'; if (V.paused) { V.tok++; speechSynthesis.cancel(); } else speak(); };
$('srate').onclick = () => { const r = [1, 1.25, 1.5, 2, .8]; S.rate = r[(r.indexOf(S.rate) + 1) % r.length]; $('srate').textContent = S.rate + '×'; kv.set('settings', { ...S }); if (!V.paused) { V.tok++; speechSynthesis.cancel(); speak(); } };

/* ---------- 啟動 ---------- */
if (APP) {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  // Safari 分頁與主畫面 App 的資料是分開的，先提醒加入主畫面再匯入
  if (navigator.standalone === false) $('tip').hidden = false;
}
const hot = window.claude?.hot; hot?.snapshot?.(() => ({ id: R.m?.id || null, draft }));
(async () => {
  await idbReady; Object.assign(S, await kv.get('settings') || {}); mine = await kv.get('fonts') || [];
  S.c = { leaf: 'paper', gray: 'black', auto: '' }[S.c] ?? S.c; // 舊版底色換成現在的三種
  for (const m of await kv.metas()) books.set(m.id, m);
  if (!books.has('sample')) books.set('sample', { id: 'sample', title: sample.title, kind: 'sample', ch: chList(sample.chapters), added: 1, upd: 0 });
  shelf(); connect().catch(() => {});
  const start = d => { if (d?.draft?.x) { draft = d.draft; pasteSheet(); } d?.id && books.has(d.id) && !R.m && open(d.id); }; hot?.ready ? hot.ready(start) : start(hot?.data);
})();
addEventListener('claude:export', e => e.detail.setRows('#list', [...books.values()].filter(m => !m.del).map(m => ({ 書名: m.title, 章數: m.ch.length, 進度: pct(m) + '%' }))));
}
