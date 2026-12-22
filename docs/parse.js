// 把檔案變成 {title, chapters:[{t:章名, v:卷名, b:[段落]}]}。
// 一般段落是字串；其他是 [類型, 文字]：h 小標、q 引文、l 清單、c 程式碼、r 分隔線。
const Parse = (() => {
  const CH = /^(第\s*[0-9０-９零〇一二兩三四五六七八九十百千]+\s*[章回節節话話集幕]|序章|序幕|楔子|引子|前言|尾聲|終章|後記|番外|chapter\s+\d+)/i;

  function decode(buf) {
    const u = new Uint8Array(buf);
    if (u[0] === 0xff && u[1] === 0xfe) return new TextDecoder('utf-16le').decode(u);
    if (u[0] === 0xfe && u[1] === 0xff) return new TextDecoder('utf-16be').decode(u);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u); } catch {}
    // 舊檔案常見 Big5 或 GBK：看哪一種解出較多常用字
    const score = s => (s.match(/[的一是不了我在有他她這这們们，。]/g) || []).length - 5 * (s.match(/\ufffd/g) || []).length;
    const a = new TextDecoder('big5').decode(u), b = new TextDecoder('gb18030').decode(u);
    return score(a) >= score(b) ? a : b;
  }

  const strip = s => s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<\/?[a-z][^>]*>/gi, '').replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, '$1');
  const plain = s => strip(s).replace(/(\*\*|__|~~|`)/g, '').replace(/\*([^*]+)\*/g, '$1').replace(/\s*#+\s*$/, '').trim();

  function markdown(text, name) {
    text = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
    let title = '';
    const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
    if (fm && /^\w+\s*:/m.test(fm[1])) {
      title = (fm[1].match(/^title\s*:\s*["']?(.+?)["']?\s*$/m) || [])[1] || '';
      text = text.slice(fm[0].length);
    }
    const out = []; // {l:標題層級, x:文字} 或段落
    let code = null, open = false;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i], s = raw.replace(/^[\s\u3000]+|\s+$/g, '');
      if (/^(```|~~~)/.test(s)) { if (code) { out.push(['c', code.join('\n')]); code = null; } else code = []; open = false; continue; }
      if (code) { code.push(raw); continue; }
      if (!s) { open = false; continue; }
      let m;
      if (m = s.match(/^(#{1,6})\s+(.*)$/)) { const x = plain(m[2]); if (x) out.push({ l: m[1].length, x }); open = false; continue; }
      if (/^([-*_])(\s*\1){2,}$/.test(s) || /^={3,}$/.test(s)) { out.push(['r', '']); open = false; continue; }
      if (m = s.match(/^>\s?(.*)$/)) { if (m[1].trim()) out.push(['q', strip(m[1].replace(/^>\s?/, ''))]); open = false; continue; }
      if (m = s.match(/^([-*+]|\d+[.)])\s+(.*)$/)) { out.push(['l', (/\d/.test(m[1]) ? m[1] : '•') + ' ' + strip(m[2])]); open = false; continue; }
      if (/^\|?[\s:|-]+\|[\s:|-]*$/.test(s) && s.includes('--')) continue;
      if (/^\|.*\|$/.test(s)) { out.push(['l', strip(s.slice(1, -1).split('|').map(c => c.trim()).join('　'))]); open = false; continue; }
      const x = strip(s);
      // 中文小說一行就是一段；西文硬換行則接回同一段
      if (open && typeof out[out.length - 1] === 'string' && /[a-z,;]$/i.test(out[out.length - 1]) && /^[\x20-\x7e]/.test(x)) out[out.length - 1] += ' ' + x;
      else out.push(x);
      open = true;
    }
    if (code) out.push(['c', code.join('\n')]);
    return split(out, title, name);
  }

  function split(out, title, name) {
    const heads = out.filter(o => o.l), n = k => heads.filter(o => o.l === k).length;
    if (!heads.some(h => CH.test(h.x)) && out.filter(o => typeof o === 'string' && o.length < 40 && CH.test(o)).length >= 2)
      out = out.map(o => typeof o === 'string' && o.length < 40 && CH.test(o) ? { l: 2, x: o } : o);
    const hs = out.filter(o => o.l), c = k => hs.filter(o => o.l === k).length;
    const chapterLevel = [1, 2, 3].find(k => hs.some(o => o.l === k && CH.test(o.x)));
    const L = chapterLevel || (c(2) >= 2 ? 2 : c(1) ? 1 : c(2) ? 2 : 3);
    const first = out.find(o => o.l);
    if (!title && c(1) === 1 && first && first.l === 1 && L > 1) { title = first.x; out = out.filter(o => o !== first); }
    const chapters = []; let cur = null, vol = '';
    for (const o of out) {
      if (o.l && o.l < L) { vol = o.x; cur = null; continue; }
      if (o.l === L) { chapters.push(cur = { t: o.x, v: vol, b: [] }); continue; }
      if (!cur) chapters.push(cur = { t: vol || (chapters.length ? '附記' : hs.length ? '開篇' : title || name), v: vol, b: [] });
      cur.b.push(o.l ? ['h', o.x] : o);
    }
    return { title: title || name, chapters: chunk(chapters.filter(x => x.b.length || x.t)) };
  }

  // 沒有章節標題的長文，每一萬多字切一段，手機才不會卡
  function chunk(chs) {
    return chs.flatMap(c => {
      if (size(c) < 24000) return [c];
      const r = []; let cur = null, n = 0;
      for (const b of c.b) { if (!cur || n > 12000) { r.push(cur = { t: '', v: c.v, b: [] }); n = 0; } cur.b.push(b); n += len(b); }
      r.forEach((x, i) => x.t = c.t + '（' + (i + 1) + '）');
      return r;
    });
  }
  const txt = b => typeof b === 'string' ? b : b[1];
  const len = b => txt(b).length;
  const size = c => c.b.reduce((a, b) => a + len(b), 0);

  // 檔名排序：第二章排在第十章前面
  function num(s) {
    const D = { 零: 0, '〇': 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }, U = { 十: 10, 百: 100, 千: 1000 };
    if (![...s].some(c => U[c])) return +[...s].map(c => D[c]).join('');
    let t = 0, d = 0; for (const c of s) if (c in D) d = D[c]; else { t += (d || 1) * U[c]; d = 0; } return t + d;
  }
  const key = s => s.replace(/[零〇一二兩三四五六七八九十百千]+/g, num);
  const byName = (a, b) => key(a).localeCompare(key(b), 'zh-Hant', { numeric: true });

  // PDF：依座標組行，去掉頁首頁尾，再把行接成段落
  function pdfPage(tc, H) {
    const lines = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) { if (it.str && lines.length) lines[lines.length - 1].sp = true; continue; }
      const h = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10, x = it.transform[4], y = it.transform[5];
      const L = lines[lines.length - 1];
      if (L && Math.abs(L.y - y) < Math.max(h, L.h) * .5 && x >= L.r - h) {
        const gap = x - L.r;
        L.s += (gap > h * .18 && /[\x21-\x7e]$/.test(L.s) && /^[\x21-\x7e]/.test(it.str) || L.sp && /[\x21-\x7e]$/.test(L.s) ? ' ' : '') + it.str;
        L.r = x + it.width; L.h = Math.max(L.h, h); L.sp = false;
      } else lines.push({ s: it.str, x, r: x + it.width, y, h, H });
    }
    return lines.map(l => ({ ...l, s: l.s.trim() })).filter(l => l.s);
  }
  const mid = a => a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0;

  function pdfBook(pages, outline, name) {
    const seen = {}, k = s => s.replace(/[\d０-９\s]+/g, '#');
    const edge = l => l.y > l.H * .9 || l.y < l.H * .1;
    pages.forEach(p => new Set(p.filter(edge).map(l => k(l.s))).forEach(x => seen[x] = (seen[x] || 0) + 1));
    const lim = Math.max(3, pages.length * .2);
    const clean = pages.map(p => p.filter(l => !(edge(l) && (/^[-–—\s]*[\divxlc]+[-–—\s]*$/i.test(l.s) || /^第?\s*\d+\s*頁?(\s*[\/／共]\s*\d+\s*頁?)?$/.test(l.s) || seen[k(l.s)] >= lim))));
    const all = clean.flat(), fs = mid(all.map(l => l.h));
    const marks = {}; outline.forEach(o => (marks[o.p] = marks[o.p] || []).push(o.t));
    const out = []; let prev = null;
    clean.forEach((p, i) => {
      if (marks[i]) { out.push({ l: 2, x: marks[i].join(' · ') }); prev = null; }
      else if (!outline.length && i % 10 === 0) out.push({ pg: i + 1 });
      const left = mid(p.map(l => l.x)), right = Math.max(0, ...p.map(l => l.r));
      p.forEach(l => {
        const big = l.h > fs * 1.22 && l.s.length < 50, ch = l.s.length < 40 && CH.test(l.s) && !/[。，；]$/.test(l.s);
        if (big || ch) {
          if (marks[i] && marks[i].some(t => t.replace(/\s/g, '') === l.s.replace(/\s/g, ''))) { prev = null; return; }
          out.push({ l: ch && !outline.length ? 2 : 4, x: l.s }); prev = null; return;
        }
        const last = out[out.length - 1];
        const join = prev && typeof last === 'string' && !(prev.r < prev.R - fs * 2.2) && !(l.x > left + fs * 1.2) && !(prev.i === i && prev.y - l.y > fs * 3.2);
        if (join) out[out.length - 1] = /[A-Za-z]-$/.test(last) && /^[a-z]/.test(l.s) ? last.slice(0, -1) + l.s : last + (/[\x21-\x7e]$/.test(last) && /^[\x21-\x7e]/.test(l.s) ? ' ' : '') + l.s;
        else out.push(l.s);
        prev = { r: l.r, R: right, y: l.y, i };
      });
    });
    const hasCh = out.some(o => o.l === 2);
    const conv = []; for (const o of out) {
      if (o.pg) { if (!hasCh) conv.push({ l: 2, x: '第 ' + o.pg + '–' + Math.min(o.pg + 9, pages.length) + ' 頁' }); }
      else conv.push(o);
    }
    const chapters = []; let cur = null;
    for (const o of conv) {
      if (o.l === 2) { chapters.push(cur = { t: o.x, v: '', b: [] }); continue; }
      if (!cur) chapters.push(cur = { t: '開篇', v: '', b: [] });
      cur.b.push(o.l ? ['h', o.x] : o);
    }
    return { title: name, chapters: chunk(chapters), chars: all.reduce((a, l) => a + l.s.length, 0) };
  }

  return { decode, markdown, pdfPage, pdfBook, byName, txt, len, size };
})();
if (typeof module !== 'undefined') module.exports = Parse;
