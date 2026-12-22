// Font engine. Runs only on the server, so visitors never receive the code that makes a font file.
// Turns handwriting samples into a TrueType font whose repeated letters rotate
// through the written samples (GSUB calt), with Thai mark placement (GPOS mark-to-base,
// tone lowering via GSUB).
import '../public/app/catalog.js';

const { CATALOG, G, isMark } = globalThis.LaimueCatalog;

  // Swift's .rounded(): half away from zero.
  const rnd = v => (v < 0 ? -Math.round(-v) : Math.round(v));
  const hyp = (x, y) => Math.hypot(x, y);

  // ---------- Stroke outliner ----------
  // stroke = array of [x, y, width]; returns contours of {x, y, on}.
  function outline(strokes, thickness) {
    const minimumWidth = 14, tol = 1.6;
    const out = [];
    for (const s of strokes) { const c = strokeContour(s); if (c) out.push(c); }
    return out;

    function strokeContour(raw) {
      let pts = [];
      for (const p of raw) {
        const l = pts[pts.length - 1];
        if (l && hyp(p[0] - l[0], p[1] - l[1]) < 2.0) continue;
        pts.push(p);
      }
      const last = raw[raw.length - 1], kept = pts[pts.length - 1];
      if (last && kept && (kept[0] !== last[0] || kept[1] !== last[1] || kept[2] !== last[2]) && pts.length > 1) pts[pts.length - 1] = last;
      if (!pts.length) return null;
      const radii = pts.map(p => Math.max(p[2] * thickness, minimumWidth) / 2);
      let length = 0;
      for (let i = 1; i < pts.length; i++) length += hyp(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const rmax = Math.max(...radii);
      if (pts.length === 1 || length < rmax * 0.6) {
        const c = pts[Math.floor(pts.length / 2)], poly = [];
        for (let j = 0; j < 12; j++) { const a = -j / 12 * 2 * Math.PI; poly.push([c[0] + Math.cos(a) * rmax, c[1] + Math.sin(a) * rmax]); }
        return quad(poly);
      }
      const n = pts.length, left = [], right = [], normals = [];
      for (let i = 0; i < n; i++) {
        const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, n - 1)];
        let tx = b[0] - a[0], ty = b[1] - a[1];
        const len = hyp(tx, ty);
        if (len < 1e-6) { tx = 1; ty = 0; } else { tx /= len; ty /= len; }
        const nx = -ty, ny = tx;
        normals.push([nx, ny]);
        left.push([pts[i][0] + nx * radii[i], pts[i][1] + ny * radii[i]]);
        right.push([pts[i][0] - nx * radii[i], pts[i][1] - ny * radii[i]]);
      }
      let poly = simplify(left, tol);
      poly = poly.concat(cap(pts[n - 1], normals[n - 1], radii[n - 1], true));
      poly = poly.concat(simplify(right, tol).reverse());
      poly = poly.concat(cap(pts[0], normals[0], radii[0], false));
      return quad(poly);
    }
    function cap(c, nrm, r, fromLeft) {
      const base = Math.atan2(nrm[1], nrm[0]) + (fromLeft ? 0 : Math.PI), res = [];
      for (let j = 1; j <= 5; j++) { const a = base - Math.PI * j / 6; res.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]); }
      return res;
    }
    function quad(poly) {
      const f = poly[0], l = poly[poly.length - 1];
      const o = [{ x: rnd((f[0] + l[0]) / 2), y: rnd((f[1] + l[1]) / 2), on: true }];
      for (const p of poly) {
        const q = { x: rnd(p[0]), y: rnd(p[1]), on: false }, prev = o[o.length - 1];
        if (prev.x === q.x && prev.y === q.y) continue;
        o.push(q);
      }
      return o;
    }
    function simplify(p, t) {
      if (p.length <= 2) return p.slice();
      const keep = new Array(p.length).fill(false); keep[0] = keep[p.length - 1] = true;
      const st = [[0, p.length - 1]];
      while (st.length) {
        const [s, e] = st.pop();
        if (e <= s + 1) continue;
        const [ax, ay] = p[s], [bx, by] = p[e], dx = bx - ax, dy = by - ay;
        const len = Math.max(hyp(dx, dy), 1e-9);
        let best = -1, idx = -1;
        for (let i = s + 1; i < e; i++) {
          const d = Math.abs(dy * p[i][0] - dx * p[i][1] + bx * ay - by * ax) / len;
          if (d > best) { best = d; idx = i; }
        }
        if (best > t) { keep[idx] = true; st.push([s, idx]); st.push([idx, e]); }
      }
      return p.filter((_, i) => keep[i]);
    }
  }

  // ---------- Binary helpers ----------
  class Bytes {
    constructor() { this.a = []; }
    u8(v) { this.a.push(v & 255); }
    u16(v) { v &= 0xFFFF; this.a.push(v >> 8, v & 255); }
    i16(v) { v = Math.max(-32768, Math.min(32767, v)); this.u16(v < 0 ? v + 65536 : v); }
    u32(v) { v = v >>> 0; this.u16(v >>> 16); this.u16(v & 0xFFFF); }
    i64(v) { this.u32(Math.floor(v / 4294967296)); this.u32(v % 4294967296); }
    tag(s) { for (let i = 0; i < 4; i++) this.a.push(i < s.length ? s.charCodeAt(i) : 32); }
    pad4() { while (this.a.length % 4) this.a.push(0); }
  }
  class Node extends Bytes {
    constructor() { super(); this.links = []; }
    off16(n) { if (n) this.links.push([this.a.length, n]); this.u16(0); }
    serialize() {
      const order = [], pos = new Map(); let cur = 0;
      const place = n => { if (pos.has(n)) return; pos.set(n, cur); order.push(n); cur += n.a.length; for (const l of n.links) place(l[1]); };
      place(this);
      const out = [];
      for (const n of order) for (const b of n.a) out.push(b);
      for (const n of order) {
        const base = pos.get(n);
        for (const [p, t] of n.links) {
          const d = pos.get(t) - base;
          if (d <= 0 || d > 0xFFFF) throw new Error('ข้อมูลฟอนต์ใหญ่เกินไป ลองลดจำนวนแบบต่อตัว');
          out[base + p] = d >> 8; out[base + p + 1] = d & 255;
        }
      }
      return out;
    }
  }

  // ---------- Font builder ----------
  function nikhahitFromSaraAm(sample) {
    const limit = G.xHeight + 40;
    const circle = sample.filter(s => s.length && s.every(p => p[1] > limit));
    const xs = circle.flatMap(s => s.map(p => p[0]));
    if (!xs.length) return null;
    const shift = G.ghostCenterX + 90 - (Math.min(...xs) + Math.max(...xs)) / 2;
    return circle.map(s => s.map(p => [p[0] + shift, p[1], p[2]]));
  }

  function bbox(contours) {
    let b = null;
    for (const c of contours) for (const p of c) {
      if (!b) b = [p.x, p.y, p.x, p.y];
      else { b[0] = Math.min(b[0], p.x); b[1] = Math.min(b[1], p.y); b[2] = Math.max(b[2], p.x); b[3] = Math.max(b[3], p.y); }
    }
    return b || [0, 0, 0, 0];
  }

  /**
   * samples: { [codepoint]: sample[] }, sample = stroke[], stroke = [x, y, width][] (font units)
   * options: { familyName, postScriptName, thickness=1, sideBearing=50, letterSpacing=0, spaceWidth=320, version='1.000', date, owner }
 * owner: text written into the font's copyright and description fields
   * returns Uint8Array (.ttf)
   */
  function buildFont(input, opt) {
    opt = Object.assign({ thickness: 1, sideBearing: 50, letterSpacing: 0, spaceWidth: 320, version: '1.000' }, opt);
    const samples = Object.assign({}, input);
    const nonEmpty = list => (list || []).filter(s => !s.every(st => st.length === 0));
    if (!nonEmpty(samples[0x0E4D]).length && samples[0x0E33]) {
      const d = samples[0x0E33].map(nikhahitFromSaraAm).filter(Boolean);
      if (d.length) samples[0x0E4D] = d;
    }
    const sb = opt.sideBearing;
    const glyphs = [notdef(), { contours: [], advance: opt.spaceWidth, mark: false }];
    const chars = [], pending = [];
    for (const c of CATALOG) {
      const usable = nonEmpty(samples[c.cp]);
      if (!usable.length) continue;
      chars.push({ c, gids: [glyphs.length] });
      glyphs.push(makeGlyph(usable[0], c));
      for (const s of usable.slice(1)) pending.push([chars.length - 1, s]);
    }
    if (!chars.length) throw new Error('ยังไม่มีตัวอักษรที่เขียนไว้');
    for (const [ci, s] of pending) { chars[ci].gids.push(glyphs.length); glyphs.push(makeGlyph(s, chars[ci].c)); }
    const lowTone = new Map();
    for (const cg of chars) if (cg.c.role === 'tone') for (const g of cg.gids) {
      const src = glyphs[g];
      const low = Object.assign({}, src, { contours: src.contours.map(c => c.map(p => ({ x: p.x, y: p.y - G.toneDrop, on: p.on }))) });
      lowTone.set(g, glyphs.length); glyphs.push(low);
    }
    if (glyphs.length >= 65000) throw new Error('จำนวนตัวอักษรเกินที่ฟอนต์รองรับ');
    for (const g of glyphs) { g.bb = bbox(g.contours); g.points = g.contours.reduce((a, c) => a + c.length, 0); }

    const cmap = new Map([[0x20, 1], [0xA0, 1]]);
    for (const cg of chars) cmap.set(cg.c.cp, cg.gids[0]);

    const T = {};
    const [glyf, loca] = glyfLoca(glyphs);
    T.glyf = glyf; T.loca = loca;
    T.head = head(glyphs); T.hhea = hhea(glyphs); T.hmtx = hmtx(glyphs); T.maxp = maxp(glyphs);
    T['OS/2'] = os2(glyphs, cmap); T.name = name(); T.cmap = cmapTable(cmap); T.post = post();
    T.GDEF = gdef(glyphs).serialize();
    T.GSUB = gsub(chars, lowTone).serialize();
    if (glyphs.some(g => g.mark)) T.GPOS = gpos(glyphs).serialize();
    return new Uint8Array(assemble(T));

    function makeGlyph(sample, c) {
      const g = { contours: outline(sample, opt.thickness), advance: 0, mark: isMark(c.role), markClass: 0, markAnchor: [0, 0], upper: [0, 0], lower: [0, 0] };
      const b = bbox(g.contours);
      let dx;
      if (g.mark) {
        dx = -(G.ghostMaxX + sb);
        g.markClass = c.role === 'lowerVowel' ? 1 : 0;
        g.markAnchor = [G.ghostCenterX + dx, 0];
      } else {
        dx = sb - b[0];
        const w = b[2] - b[0];
        g.advance = Math.max(w + 2 * sb + opt.letterSpacing, sb);
        const center = Math.trunc(w / 2) + sb;
        g.upper = [c.ascender ? center - Math.trunc(w * 0.28) : center, 0];
        g.lower = [center, c.descender ? -200 : 0];
      }
      g.contours = g.contours.map(ct => ct.map(p => ({ x: p.x + dx, y: p.y, on: p.on })));
      return g;
    }
    function notdef() {
      const rect = (x0, y0, x1, y1, cw) => { const p = [[x0, y0], [x0, y1], [x1, y1], [x1, y0]]; return (cw ? p : p.reverse()).map(q => ({ x: q[0], y: q[1], on: true })); };
      return { contours: [rect(50, 0, 450, 650, true), rect(100, 50, 400, 600, false)], advance: 500, mark: false };
    }
    function encode(g) {
      if (!g.contours.length) return [];
      const w = new Bytes(), b = g.bb;
      w.i16(g.contours.length); w.i16(b[0]); w.i16(b[1]); w.i16(b[2]); w.i16(b[3]);
      let end = -1; for (const c of g.contours) { end += c.length; w.u16(end); }
      w.u16(0);
      const fl = [], xs = [], ys = []; let px = 0, py = 0;
      for (const c of g.contours) for (const p of c) {
        let f = p.on ? 1 : 0; const dx = p.x - px, dy = p.y - py;
        if (dx === 0) f |= 0x10; else if (Math.abs(dx) < 256) { f |= 0x02; if (dx > 0) f |= 0x10; xs.push(Math.abs(dx)); } else { const v = dx < 0 ? dx + 65536 : dx; xs.push(v >> 8, v & 255); }
        if (dy === 0) f |= 0x20; else if (Math.abs(dy) < 256) { f |= 0x04; if (dy > 0) f |= 0x20; ys.push(Math.abs(dy)); } else { const v = dy < 0 ? dy + 65536 : dy; ys.push(v >> 8, v & 255); }
        fl.push(f); px = p.x; py = p.y;
      }
      w.a.push(...fl, ...xs, ...ys); w.pad4();
      return w.a;
    }
    function glyfLoca(gs) {
      const glyf = [], loca = new Bytes();
      for (const g of gs) { loca.u32(glyf.length); for (const b of encode(g)) glyf.push(b); }
      loca.u32(glyf.length);
      return [glyf, loca.a];
    }
    function fontBBox(gs) {
      let r = [0, G.descender, 0, G.capHeight];
      for (const g of gs) if (g.contours.length) { const b = g.bb; r = [Math.min(r[0], b[0]), Math.min(r[1], b[1]), Math.max(r[2], b[2]), Math.max(r[3], b[3])]; }
      return r;
    }
    function head(gs) {
      const w = new Bytes(), b = fontBBox(gs);
      const now = Math.floor((opt.date || Date.now()) / 1000) + 2082844800;
      w.u32(0x10000); w.u32(Math.trunc((parseFloat(opt.version) || 1) * 65536)); w.u32(0); w.u32(0x5F0F3CF5);
      w.u16(0x000B); w.u16(1000); w.i64(now); w.i64(now);
      w.i16(b[0]); w.i16(b[1]); w.i16(b[2]); w.i16(b[3]);
      w.u16(0); w.u16(8); w.i16(2); w.i16(1); w.i16(0);
      return w.a;
    }
    function hhea(gs) {
      const w = new Bytes(); let minL = 0, minR = 0, maxE = 0;
      for (const g of gs) if (g.contours.length) { minL = Math.min(minL, g.bb[0]); minR = Math.min(minR, g.advance - g.bb[2]); maxE = Math.max(maxE, g.bb[2]); }
      w.u32(0x10000); w.i16(1000); w.i16(-320); w.i16(80);
      w.u16(Math.max(...gs.map(g => g.advance))); w.i16(minL); w.i16(minR); w.i16(maxE);
      w.i16(1); w.i16(0); w.i16(0); for (let i = 0; i < 4; i++) w.i16(0); w.i16(0); w.u16(gs.length);
      return w.a;
    }
    function hmtx(gs) { const w = new Bytes(); for (const g of gs) { w.u16(Math.max(g.advance, 0)); w.i16(g.contours.length ? g.bb[0] : 0); } return w.a; }
    function maxp(gs) {
      const w = new Bytes();
      w.u32(0x10000); w.u16(gs.length);
      w.u16(Math.min(Math.max(...gs.map(g => g.points)), 0xFFFF)); w.u16(Math.max(...gs.map(g => g.contours.length)));
      w.u16(0); w.u16(0); w.u16(2); for (let i = 0; i < 7; i++) w.u16(0); w.u16(0);
      return w.a;
    }
    function os2(gs, cm) {
      const w = new Bytes(), b = fontBBox(gs);
      const bases = gs.filter(g => !g.mark && g.advance > 0);
      const avg = bases.length ? Math.trunc(bases.reduce((a, g) => a + g.advance, 0) / bases.length) : 500;
      const codes = [...cm.keys()].sort((x, y) => x - y);
      w.u16(4); w.i16(avg); w.u16(400); w.u16(5); w.u16(0);
      for (const v of [650, 600, 0, 75, 650, 600, 0, 350, 50, 260]) w.i16(v);
      w.i16(0); for (let i = 0; i < 10; i++) w.u8(i === 0 ? 3 : 0);
      w.u32((1 << 0) | (1 << 24)); w.u32(0); w.u32(0); w.u32(0);
      w.tag('LAIM'); w.u16(0x40 | 0x80);
      w.u16(Math.min(codes[0], 0xFFFF)); w.u16(Math.min(codes[codes.length - 1], 0xFFFF));
      w.i16(1000); w.i16(-320); w.i16(80);
      w.u16(Math.max(1000, b[3])); w.u16(Math.max(320, -b[1]));
      w.u32((1 << 0) | (1 << 16)); w.u32(0);
      w.i16(G.xHeight); w.i16(G.capHeight); w.u16(0); w.u16(0x20); w.u16(4);
      return w.a;
    }
    function name() {
      const family = opt.familyName || 'Laimue';
      const ps = (opt.postScriptName || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 63);
      const recs = [...(opt.owner ? [[0, opt.owner]] : []), [1, family], [2, 'Regular'], [3, `${ps};${opt.version}`], [4, family], [5, `Version ${opt.version}`], [6, ps || 'LaimueHand'], ...(opt.owner ? [[10, opt.owner]] : [])];
      const w = new Bytes(), str = [];
      w.u16(0); w.u16(recs.length); w.u16(6 + 12 * recs.length);
      for (const [id, text] of recs) {
        w.u16(3); w.u16(1); w.u16(0x409); w.u16(id); w.u16(text.length * 2); w.u16(str.length);
        for (let i = 0; i < text.length; i++) { const u = text.charCodeAt(i); str.push(u >> 8, u & 255); }
      }
      return w.a.concat(str);
    }
    function cmapTable(cm) {
      const codes = [...cm.keys()].filter(c => c < 0xFFFF).sort((x, y) => x - y), seg = codes.length + 1;
      const s = new Bytes();
      s.u16(4); s.u16(16 + seg * 8); s.u16(0); s.u16(seg * 2);
      let p = 1, e = 0; while (p * 2 <= seg) { p *= 2; e++; }
      s.u16(2 * p); s.u16(e); s.u16(2 * seg - 2 * p);
      for (const c of codes) s.u16(c); s.u16(0xFFFF); s.u16(0);
      for (const c of codes) s.u16(c); s.u16(0xFFFF);
      for (const c of codes) s.u16((cm.get(c) - c + 65536) % 65536); s.u16(1);
      for (const _ of codes) s.u16(0); s.u16(0);
      const w = new Bytes(); w.u16(0); w.u16(2); w.u16(0); w.u16(3); w.u32(20); w.u16(3); w.u16(1); w.u32(20);
      return w.a.concat(s.a);
    }
    function post() { const w = new Bytes(); w.u32(0x30000); w.u32(0); w.i16(-100); w.i16(50); w.u32(0); for (let i = 0; i < 4; i++) w.u32(0); return w.a; }

    function coverage(gids) { const s = [...new Set(gids)].sort((x, y) => x - y), n = new Node(); n.u16(1); n.u16(s.length); for (const g of s) n.u16(g); return n; }
    function single(map) { const k = [...map.keys()].sort((x, y) => x - y), n = new Node(); n.u16(2); n.off16(coverage(k)); n.u16(k.length); for (const x of k) n.u16(map.get(x)); return n; }
    function chain(back, input, ahead, lookup) {
      const n = new Node(); n.u16(3);
      n.u16(back.length); for (const b of back) n.off16(coverage(b));
      n.u16(1); n.off16(coverage(input));
      n.u16(ahead.length); for (const l of ahead) n.off16(coverage(l));
      if (lookup != null) { n.u16(1); n.u16(0); n.u16(lookup); } else n.u16(0);
      return n;
    }
    function lookupNode(type, flag, subs) { const n = new Node(); n.u16(type); n.u16(flag); n.u16(subs.length); for (const s of subs) n.off16(s); return n; }
    function layout(features, lookups) {
      const r = new Node(), sl = new Node(), fl = new Node(), ll = new Node();
      r.u16(1); r.u16(0); r.off16(sl); r.off16(fl); r.off16(ll);
      const feats = features.filter(f => f[1].length).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const scripts = ['DFLT', 'latn', 'thai'];
      sl.u16(scripts.length);
      for (const s of scripts) {
        const sc = new Node(), ls = new Node();
        sc.off16(ls); sc.u16(0);
        ls.u16(0); ls.u16(0xFFFF); ls.u16(feats.length); feats.forEach((_, i) => ls.u16(i));
        sl.tag(s); sl.off16(sc);
      }
      fl.u16(feats.length);
      for (const [tag, idx] of feats) { const f = new Node(); f.u16(0); f.u16(idx.length); for (const i of idx) f.u16(i); fl.tag(tag); fl.off16(f); }
      ll.u16(lookups.length); for (const l of lookups) ll.off16(l);
      return r;
    }
    function gsub(chars, lowTone) {
      const bases = chars.filter(x => x.c.role === 'base'), marks = chars.filter(x => isMark(x.c.role));
      const tones = chars.filter(x => x.c.role === 'tone'), lowers = chars.filter(x => x.c.role === 'lowerVowel');
      const am = chars.filter(x => x.c.cp === 0x0E33);
      // Each letter walks its samples in its own shuffled cycle, so the same letter
      // never repeats back to back and the order does not look like 1 2 3 1 2 3.
      // The step taken depends on which sample the previous letter used, so mixed
      // text gets a different order again.
      let seed = 2166136261;
      for (const ch of String(opt.postScriptName || '')) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619) >>> 0;
      function cycleNext(cp, m) {
        let x = (seed ^ Math.imul(cp, 2654435761)) >>> 0 || 1;
        const rand = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
        const order = [0];
        const rest = Array.from({ length: m - 1 }, (_, i) => i + 1);
        while (rest.length) order.push(rest.splice(Math.floor(rand() * rest.length), 1)[0]);
        const next = new Array(m);
        order.forEach((v, i) => { next[v] = order[(i + 1) % m]; });
        return next;
      }
      function rotation(group, flag) {
        const n = Math.max(1, ...group.map(g => g.gids.length)), steps = [];
        const nexts = new Map(group.map(cg => [cg, cycleNext(cg.c.cp, cg.gids.length)]));
        for (let k = 0; k < n; k++) {
          const map = new Map();
          for (const cg of group) {
            const m = cg.gids.length; if (m < 2) continue;
            const t = nexts.get(cg)[k % m];
            if (t !== 0) map.set(cg.gids[0], cg.gids[t]);
          }
          if (map.size) steps.push([k, map]);
        }
        return { flag, group, steps };
      }
      const rots = [rotation(bases, 0x0008), rotation(marks, 0x0002)].filter(r => r.steps.length);
      const hasLow = lowTone.size > 0 && bases.length > 0;
      const chainCount = rots.length + (hasLow ? 1 : 0);
      const singles = [], chains = [];
      for (const r of rots) {
        const subs = [];
        for (const [k, map] of r.steps) {
          const backSet = r.group.filter(g => k < g.gids.length).map(g => g.gids[k]);
          const idx = chainCount + singles.length; singles.push(map);
          subs.push(chain([backSet], r.group.map(g => g.gids[0]), [], idx));
        }
        chains.push(lookupNode(6, r.flag, subs));
      }
      if (hasLow) {
        const idx = chainCount + singles.length; singles.push(lowTone);
        const baseAll = bases.flatMap(x => x.gids), high = tones.flatMap(x => x.gids), subs = [];
        if (am.length) subs.push(chain([baseAll], high, [am.flatMap(x => x.gids)], null));
        subs.push(chain([baseAll], high, [], idx));
        if (lowers.length) subs.push(chain([lowers.flatMap(x => x.gids), baseAll], high, [], idx));
        chains.push(lookupNode(6, 0, subs));
      }
      const fi = chains.map((_, i) => i);
      return layout([['calt', fi], ['ccmp', fi]], chains.concat(singles.map(m => lookupNode(1, 0, [single(m)]))));
    }
    function gpos(gs) {
      const markG = [], baseG = [];
      gs.forEach((g, i) => { if (g.mark) markG.push(i); else if (g.contours.length && i !== 0) baseG.push(i); });
      const anchor = p => { const a = new Node(); a.u16(1); a.i16(p[0]); a.i16(p[1]); return a; };
      const sub = new Node(), ma = new Node(), ba = new Node();
      sub.u16(1); sub.off16(coverage(markG)); sub.off16(coverage(baseG)); sub.u16(2); sub.off16(ma); sub.off16(ba);
      ma.u16(markG.length); for (const g of markG) { ma.u16(gs[g].markClass); ma.off16(anchor(gs[g].markAnchor)); }
      ba.u16(baseG.length); for (const g of baseG) { ba.off16(anchor(gs[g].upper)); ba.off16(anchor(gs[g].lower)); }
      return layout([['mark', [0]]], [lookupNode(4, 0, [sub])]);
    }
    function gdef(gs) {
      const r = new Node(), cd = new Node();
      r.u16(1); r.u16(0); r.off16(cd); r.off16(null); r.off16(null); r.off16(null);
      const ranges = [];
      for (let g = 1; g < gs.length; g++) {
        const cls = gs[g].mark ? 3 : 1, l = ranges[ranges.length - 1];
        if (l && l[1] === g - 1 && l[2] === cls) l[1] = g; else ranges.push([g, g, cls]);
      }
      cd.u16(2); cd.u16(ranges.length); for (const x of ranges) { cd.u16(x[0]); cd.u16(x[1]); cd.u16(x[2]); }
      return r;
    }
    function checksum(d) {
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s = (s + (((d[i] | 0) << 24) >>> 0) + ((d[i + 1] | 0) << 16) + ((d[i + 2] | 0) << 8) + (d[i + 3] | 0)) >>> 0;
      return s;
    }
    function assemble(T) {
      const tags = Object.keys(T).sort(), n = tags.length, w = new Bytes();
      let p = 1, e = 0; while (p * 2 <= n) { p *= 2; e++; }
      w.u32(0x10000); w.u16(n); w.u16(p * 16); w.u16(e); w.u16(n * 16 - p * 16);
      let body = [], headOff = 0;
      for (const t of tags) {
        const d = T[t], off = 12 + 16 * n + body.length;
        w.tag(t); w.u32(checksum(d)); w.u32(off); w.u32(d.length);
        if (t === 'head') headOff = off;
        for (const b of d) body.push(b);
        while (body.length % 4) body.push(0);
      }
      const font = w.a.concat(body);
      const adj = (0xB1B0AFBA - checksum(font) + 4294967296) % 4294967296;
      font[headOff + 8] = adj >>> 24; font[headOff + 9] = (adj >>> 16) & 255; font[headOff + 10] = (adj >>> 8) & 255; font[headOff + 11] = adj & 255;
      return font;
    }
  }

  // ---------- Configuration profile (.mobileconfig) ----------
  function b64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return typeof btoa === 'function' ? btoa(s) : Buffer.from(s, 'binary').toString('base64');
  }
  function uuid() {
    const h = '0123456789ABCDEF'; let s = '';
    for (let i = 0; i < 32; i++) s += h[Math.floor(Math.random() * 16)];
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-8${s.slice(17, 20)}-${s.slice(20)}`;
  }
  function makeProfile(fontBytes, fileName, displayName, identifier) {
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const data = b64(fontBytes).replace(/.{1,68}/g, '$&\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadContent</key>
	<array>
		<dict>
			<key>Font</key>
			<data>
${data}</data>
			<key>Name</key>
			<string>${esc(fileName)}</string>
			<key>PayloadDisplayName</key>
			<string>${esc(displayName)}</string>
			<key>PayloadIdentifier</key>
			<string>${esc(identifier)}.font</string>
			<key>PayloadType</key>
			<string>com.apple.font</string>
			<key>PayloadUUID</key>
			<string>${uuid()}</string>
			<key>PayloadVersion</key>
			<integer>1</integer>
		</dict>
	</array>
	<key>PayloadDescription</key>
	<string>ติดตั้งฟอนต์ลายมือ ${esc(displayName)} ให้ใช้ได้ในทุกแอป</string>
	<key>PayloadDisplayName</key>
	<string>ฟอนต์ ${esc(displayName)}</string>
	<key>PayloadIdentifier</key>
	<string>${esc(identifier)}</string>
	<key>PayloadOrganization</key>
	<string>ฟ้อนลายมือ</string>
	<key>PayloadRemovalDisallowed</key>
	<false/>
	<key>PayloadType</key>
	<string>Configuration</string>
	<key>PayloadUUID</key>
	<string>${uuid()}</string>
	<key>PayloadVersion</key>
	<integer>1</integer>
</dict>
</plist>
`;
  }

export { buildFont, makeProfile };
