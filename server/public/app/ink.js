// Lays out and draws text from the written strokes: on screen, as PNG, or as a picture-only PDF.
// It follows the same metrics as the server's font engine, so the preview matches the font file.
(function () {
  'use strict';
  const { BY_CP, G, isMark } = globalThis.LaimueCatalog;
  const SIDE = 50, SPACE = 320, MIN_WIDTH = 14, LINE = 1.4, ASCENT = 1.0;
  const FALLBACK = '"IBM Plex Sans Thai", system-ui, sans-serif';
  const measure = document.createElement('canvas').getContext('2d');

  const strokeWidth = (p, thick) => Math.max(p[2] * thick, MIN_WIDTH);
  function bounds(sample, thick) {
    let lo = Infinity, hi = -Infinity;
    for (const st of sample) for (const p of st) { const r = strokeWidth(p, thick) / 2; lo = Math.min(lo, p[0] - r); hi = Math.max(hi, p[0] + r); }
    return [lo, hi];
  }

  // Each letter walks its samples in its own shuffled order, so the same shape never repeats back to back.
  function picker(samples) {
    const state = new Map();
    return cp => {
      const ls = (samples[cp] || []).map(x => x.s).filter(s => s.some(st => st.length));
      if (!ls.length) return null;
      let st = state.get(cp);
      if (!st) {
        let x = (Math.imul(cp, 2654435761) ^ 2166136261) >>> 0 || 1;
        const rand = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
        const rest = ls.map((_, i) => i), order = [];
        while (rest.length) order.push(rest.splice(Math.floor(rand() * rest.length), 1)[0]);
        state.set(cp, st = { order, i: 0 });
      }
      return ls[st.order[st.i++ % st.order.length]];
    };
  }

  // One letter with its marks. Positions are font units relative to the letter's left edge.
  function clusters(text, opt) {
    const pick = picker(opt.samples), out = [], chars = [...text];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i], c = BY_CP.get(ch.codePointAt(0));
      if (ch === '\n') { out.push({ newline: true, text: ch }); continue; }
      if (/\s/.test(ch)) { out.push({ space: true, text: ch, advance: SPACE, ink: [], plain: [] }); continue; }
      const last = out[out.length - 1];
      if (c && isMark(c.role) && last && last.anchor) {
        last.text += ch;
        // A tone with no upper vowel sits lower, except before sara am, whose circle needs the room.
        const drop = c.role === 'tone' && !last.upper && chars[i + 1] !== 'ำ' ? -G.toneDrop : 0;
        if (c.role === 'upperVowel') last.upper = true;
        const s = pick(c.cp), low = c.role === 'lowerVowel';
        if (s) last.ink.push({ s, dx: (low ? last.anchor.low[0] : last.anchor.up) - G.ghostCenterX, dy: low ? last.anchor.low[1] : drop });
        else last.plain.push({ ch, x: last.anchor.up, mark: true });
        continue;
      }
      const s = c && !isMark(c.role) ? pick(c.cp) : null;
      if (s) {
        const [lo, hi] = bounds(s, opt.thickness), w = hi - lo, mid = w / 2 + SIDE;
        out.push({ text: ch, advance: Math.max(w + 2 * SIDE + opt.spacing, SIDE), ink: [{ s, dx: SIDE - lo, dy: 0 }], plain: [],
          anchor: { up: c.ascender ? mid - w * 0.28 : mid, low: [mid, c.descender ? -200 : 0] } });
      } else {
        measure.font = `1000px ${FALLBACK}`;
        const w = measure.measureText(ch).width || 500;
        out.push({ text: ch, advance: w + opt.spacing, ink: [], plain: [{ ch, x: 0 }], anchor: { up: w / 2, low: [w / 2, 0] } });
      }
    }
    return out;
  }

  // Break lines between words; a word wider than the line breaks between letters.
  function lines(text, opt, room) {
    const cl = clusters(text, opt), breaks = new Set();
    if (window.Intl && Intl.Segmenter) for (const w of new Intl.Segmenter('th', { granularity: 'word' }).segment(text)) breaks.add(w.index);
    let pos = 0; for (const c of cl) { c.start = pos; pos += c.text.length; }
    const out = [[]]; let width = 0;
    for (let i = 0; i < cl.length;) {
      if (cl[i].newline) { out.push([]); width = 0; i++; continue; }
      let j = i + 1;
      while (j < cl.length && !cl[j].newline && !cl[j].space && !cl[i].space && breaks.size && !breaks.has(cl[j].start)) j++;
      const word = cl.slice(i, j), w = word.reduce((a, c) => a + c.advance, 0);
      if (width && width + w > room && !cl[i].space) { out.push([]); width = 0; }
      for (const c of word) {
        if (width && width + c.advance > room && !c.space) { out.push([]); width = 0; }
        out[out.length - 1].push(c); width += c.advance;
      }
      i = j;
    }
    return out;
  }

  function drawLine(x, line, left, base, k, opt) {
    x.fillStyle = x.strokeStyle = '#111'; x.lineCap = x.lineJoin = 'round';
    let at = 0;
    for (const c of line) {
      for (const { s, dx, dy } of c.ink) {
        const X = p => left + (at + p[0] + dx) * k, Y = p => base - (p[1] + dy) * k, W = p => strokeWidth(p, opt.thickness) * k;
        for (const st of s) {
          if (!st.length) continue;
          x.beginPath(); x.arc(X(st[0]), Y(st[0]), W(st[0]) / 2, 0, 7); x.fill();
          for (let i = 1; i < st.length; i++) {
            x.beginPath(); x.lineWidth = (W(st[i]) + W(st[i - 1])) / 2;
            x.moveTo(X(st[i - 1]), Y(st[i - 1])); x.lineTo(X(st[i]), Y(st[i])); x.stroke();
          }
        }
      }
      for (const p of c.plain) {
        x.font = `${1000 * k}px ${FALLBACK}`; x.textAlign = p.mark ? 'center' : 'left';
        x.fillText(p.ch, left + (at + p.x) * k, base);
      }
      at += c.advance;
    }
  }

  // opt: { samples, thickness, spacing, size, width, pad, scale, background }
  function paint(canvas, ls, opt) {
    const k = opt.size / 1000, h = opt.height || Math.ceil(ls.length * opt.size * LINE + 2 * opt.pad);
    canvas.width = Math.round(opt.width * opt.scale); canvas.height = Math.round(h * opt.scale);
    const x = canvas.getContext('2d');
    x.setTransform(opt.scale, 0, 0, opt.scale, 0, 0);
    if (opt.background) { x.fillStyle = opt.background; x.fillRect(0, 0, opt.width, h); }
    ls.forEach((l, i) => drawLine(x, l, opt.pad, opt.pad + i * opt.size * LINE + opt.size * ASCENT, k, opt));
  }
  const layout = (text, opt) => lines(text, opt, (opt.width - 2 * opt.pad) / (opt.size / 1000));
  function toCanvas(canvas, text, opt) {
    const ls = layout(text, opt), h = ls.length * opt.size * LINE + 2 * opt.pad;
    // Browsers refuse very large canvases, so long texts are drawn at a lower resolution.
    paint(canvas, ls, { ...opt, scale: Math.min(opt.scale, 16000 / h, Math.sqrt(16e6 / (h * opt.width))) });
  }
  const blobOf = (cv, type, q) => new Promise((ok, no) => cv.toBlob(b => (b ? ok(b) : no(new Error('รูปใหญ่เกินไป ลองลดข้อความหรือขนาด'))), type, q));
  function toPNG(text, opt) {
    const cv = document.createElement('canvas');
    toCanvas(cv, text, { ...opt, scale: 3 });
    return blobOf(cv, 'image/png');
  }

  // A4 pages, each holding one picture. There is no text or font in the file to pull out.
  async function toPDF(text, opt) {
    const W = 595, H = 842, pad = 48, size = opt.size * 0.75, o = { ...opt, width: W, pad, size };
    const ls = layout(text, o), per = Math.max(1, Math.floor((H - 2 * pad) / (size * LINE)));
    const enc = new TextEncoder(), parts = [], offs = []; let len = 0;
    const put = d => { const b = typeof d === 'string' ? enc.encode(d) : d; parts.push(b); len += b.length; };
    const obj = (n, ...body) => { offs[n] = len; put(`${n} 0 obj\n`); body.forEach(put); put('\nendobj\n'); };
    const pages = Math.max(1, Math.ceil(ls.length / per)), cv = document.createElement('canvas');
    put('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
    for (let i = 0; i < pages; i++) {
      paint(cv, ls.slice(i * per, (i + 1) * per), { ...o, height: H, scale: 3.5, background: '#fff' });
      const jpg = new Uint8Array(await (await blobOf(cv, 'image/jpeg', 0.92)).arrayBuffer());
      const n = 3 + i * 3, draw = `q ${W} 0 0 ${H} 0 0 cm /I Do Q`;
      obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${n + 1} 0 R /Resources << /XObject << /I ${n + 2} 0 R >> >> >>`);
      obj(n + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
      obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${cv.width} /Height ${cv.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream');
    }
    const xref = len, count = 3 + pages * 3;
    put(`xref\n0 ${count}\n0000000000 65535 f \n` + offs.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join(''));
    put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  globalThis.LaimueInk = { toCanvas, toPNG, toPDF };
})();
