// ฟ้อนลายมือ – writing pad, typing preview, image/PDF export. Drawing: ink.js.
// Font files are made on the server; nothing here can produce one.
{
  const FC = window.LaimueCatalog, G = FC.G, Ink = window.LaimueInk;
  const $ = id => document.getElementById(id);
  const LS_KEY = 'laimue.v1';

  // ---------- State ----------
  const defaults = () => ({
    familyName: 'ลายมือของฉัน',
    perChar: 5, thickness: 1, spacing: 0, pen: 45, finger: true, auto: true,
    boardH: 440,      // height of the writing box on screen, px
    boardW: 1000,     // width of the writing box, font units (height is always 1300)
  });
  let settings = defaults();
  let samples = {};               // cp -> [{id, s: strokes}]
  let current = FC.CATALOG[0];
  let strokes = [];               // strokes being written, font units
  let me = { output: 'image', font: null };

  const list = cp => samples[cp] || [];
  const done = c => list(c.cp).length >= settings.perChar;
  const label = c => (FC.isMark(c.role) ? '◌' : '') + c.ch;

  // ---------- Storage: this browser ----------
  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ settings, samples })); setSync('เก็บไว้ในเครื่องนี้'); }
    catch (e) { setSync('บันทึกในเบราว์เซอร์ไม่ได้ กด สำรองลายมือ ที่แท็บ ตั้งค่า ไว้ก่อน'); }
  }
  function loadLocal() {
    try {
      const d = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (d) { settings = Object.assign(defaults(), d.settings); samples = d.samples || {}; }
    } catch (e) { /* ignore */ }
  }
  function setSync(t) { $('sync').textContent = t; }

  // ---------- Tabs ----------
  const tabs = [...document.querySelectorAll('#tabs button')];
  function showTab(name) {
    for (const b of tabs) b.setAttribute('aria-selected', String(b.dataset.tab === name));
    for (const s of document.querySelectorAll('.tab')) s.classList.toggle('on', s.id === 'tab-' + name);
    if (name === 'write') sizeBoard();
    if (name === 'preview') renderSheet();
    if (name === 'font') renderFontBox();
  }
  tabs.forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

  // ---------- Writing board ----------
  const board = $('board'), gc = $('guides'), ic = $('ink');
  let scale = 1, dpr = 1;   // css px per font unit
  const toX = u => (u - G.boxMinX) * scale, toY = u => (G.boxMaxY - u) * scale;

  function sizeBoard() {
    const r = board.getBoundingClientRect();
    if (!r.width) return;
    dpr = window.devicePixelRatio || 1;
    scale = r.width / settings.boardW;
    for (const c of [gc, ic]) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    drawGuides(); drawInk();
  }
  new ResizeObserver(sizeBoard).observe(board);
  function applyBoardSize() {
    const H = G.boxMaxY - G.boxMinY;
    board.style.aspectRatio = `${settings.boardW} / ${H}`;
    const w = Math.round(settings.boardH * settings.boardW / H);
    board.style.width = `${w}px`;
    board.closest('.pad').style.width = `${Math.max(w, 380)}px`;
    $('bh').value = settings.boardH; $('bw').value = settings.boardW;
    sizeBoard();
  }
  $('bh').addEventListener('input', () => { settings.boardH = +$('bh').value; applyBoardSize(); });
  $('bw').addEventListener('input', () => { settings.boardW = +$('bw').value; applyBoardSize(); });
  for (const id of ['bh', 'bw']) $(id).addEventListener('change', save);

  function drawGuides() {
    const x = gc.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = gc.width / dpr;
    x.clearRect(0, 0, W, gc.height / dpr);
    const line = (u, color, dash, lab, w = 1) => {
      x.beginPath(); x.setLineDash(dash); x.strokeStyle = color; x.lineWidth = w;
      x.moveTo(0, toY(u)); x.lineTo(W, toY(u)); x.stroke(); x.setLineDash([]);
      x.fillStyle = color; x.font = '11px "IBM Plex Sans Thai", sans-serif'; x.fillText(lab, 6, toY(u) - 4);
    };
    line(G.descender, '#b8bfd0', [4, 4], 'หาง');
    line(G.baseline, '#2343d6', [], 'เส้นฐาน', 1.6);
    line(G.xHeight, '#8a93ad', [6, 4], 'ความสูงตัวไทย / x');
    line(G.capHeight, '#b8bfd0', [2, 4], 'ตัวพิมพ์ใหญ่');
    if (FC.isMark(current.role)) {
      line(G.upperVowelTop, '#e08a00', [2, 4], 'สระบน');
      line(G.toneTop, '#e08a00', [2, 4], 'วรรณยุกต์');
      const gx = toX(G.ghostMinX), gw = toX(G.ghostMaxX) - gx, gy = toY(G.xHeight), gh = toY(0) - gy;
      x.fillStyle = 'rgba(120,128,150,.12)'; roundRect(x, gx, gy, gw, gh, 10); x.fill();
      x.fillStyle = 'rgba(120,128,150,.4)'; x.font = `${gh * 0.95}px "IBM Plex Sans Thai", sans-serif`;
      x.textAlign = 'center'; x.textBaseline = 'alphabetic'; x.fillText('ก', gx + gw / 2, toY(0) - gh * 0.02); x.textAlign = 'start';
      if (current.role === 'tone') {
        const vx = toX(G.ghostCenterX - 120), vy = toY(G.upperVowelTop), vw = toX(G.ghostMaxX) - vx, vh = toY(G.xHeight + 60) - vy;
        x.setLineDash([4, 3]); x.strokeStyle = '#e08a00'; roundRect(x, vx, vy, vw, vh, 8); x.stroke(); x.setLineDash([]);
        x.fillStyle = '#e08a00'; x.font = '11px "IBM Plex Sans Thai", sans-serif'; x.textAlign = 'center';
        x.fillText('สระบน', vx + vw / 2, vy + vh / 2 + 4); x.textAlign = 'start';
      }
    }
    drawShadows(x);
  }
  // Faint shadow of what was already written for this letter, so the next try can follow it.
  function drawShadows(x) {
    const prev = list(current.cp);
    prev.forEach((sm, i) => {
      const last = i === prev.length - 1;
      x.globalAlpha = last ? 0.22 : 0.08;
      x.strokeStyle = x.fillStyle = '#111'; x.lineCap = 'round'; x.lineJoin = 'round';
      for (const st of sm.s) {
        x.beginPath();
        x.lineWidth = Math.max(1, st.reduce((a, p) => a + p[2], 0) / st.length * scale);
        st.forEach((p, j) => j ? x.lineTo(toX(p[0]), toY(p[1])) : x.moveTo(toX(p[0]), toY(p[1])));
        if (st.length === 1) x.lineTo(toX(st[0][0]) + 0.1, toY(st[0][1]));
        x.stroke();
      }
    });
    x.globalAlpha = 1;
  }
  function roundRect(x, a, b, w, h, r) { x.beginPath(); x.roundRect ? x.roundRect(a, b, w, h, r) : x.rect(a, b, w, h); }

  function drawInk() {
    const x = ic.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, ic.width, ic.height);
    for (const s of strokes) drawStroke(x, s, 0);
  }
  function drawStroke(x, s, from) {
    x.strokeStyle = '#111'; x.lineCap = 'round'; x.lineJoin = 'round';
    if (s.length === 1) {
      x.beginPath(); x.fillStyle = '#111'; x.arc(toX(s[0][0]), toY(s[0][1]), s[0][2] * scale / 2, 0, Math.PI * 2); x.fill(); return;
    }
    for (let i = Math.max(1, from); i < s.length; i++) {
      x.beginPath(); x.lineWidth = Math.max(1, (s[i][2] + s[i - 1][2]) / 2 * scale);
      x.moveTo(toX(s[i - 1][0]), toY(s[i - 1][1])); x.lineTo(toX(s[i][0]), toY(s[i][1])); x.stroke();
    }
  }

  let active = null;   // {id, stroke}
  function unitPoint(e) {
    const r = ic.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const pressure = e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5;
    const w = settings.pen * (e.pointerType === 'pen' ? 0.55 + 0.9 * pressure : 1);
    return [+(G.boxMinX + px / scale).toFixed(1), +(G.boxMaxY - py / scale).toFixed(1), +w.toFixed(1)];
  }
  ic.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' && !settings.finger) return;
    if (active) return;
    e.preventDefault();
    ic.setPointerCapture(e.pointerId);
    active = { id: e.pointerId, s: [unitPoint(e)] };
    strokes.push(active.s);
    drawStroke(ic.getContext('2d'), active.s, 0);
    updateButtons();
  });
  ic.addEventListener('pointermove', e => {
    if (!active || e.pointerId !== active.id) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    const before = active.s.length;
    for (const ev of (evs.length ? evs : [e])) {
      const p = unitPoint(ev), l = active.s[active.s.length - 1];
      if (Math.hypot(p[0] - l[0], p[1] - l[1]) >= 1.5) active.s.push(p);
    }
    drawStroke(ic.getContext('2d'), active.s, before);
  });
  const end = e => { if (active && e.pointerId === active.id) { active = null; updateButtons(); } };
  ic.addEventListener('pointerup', end); ic.addEventListener('pointercancel', end);
  // Stop iPad Safari from scrolling or zooming while writing.
  ic.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
  ic.addEventListener('touchmove', e => e.preventDefault(), { passive: false });

  $('clear').addEventListener('click', () => { strokes = []; drawInk(); updateButtons(); });
  $('undo').addEventListener('click', () => { strokes.pop(); drawInk(); updateButtons(); });
  $('next').addEventListener('click', () => goNext());
  $('save').addEventListener('click', () => {
    const s = strokes.filter(st => st.length);
    if (!s.length) return;
    (samples[current.cp] = list(current.cp)).push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), s });
    strokes = [];
    save();
    if (settings.auto && done(current)) goNext(); else { drawGuides(); drawInk(); renderWrite(); }
  });
  function updateButtons() { $('save').disabled = !strokes.length; $('undo').disabled = !strokes.length; $('clear').disabled = !strokes.length; }

  function goNext() {
    const all = FC.CATALOG, i = all.indexOf(current);
    const order = all.slice(i + 1).concat(all.slice(0, i));
    select(order.find(c => !done(c)) || all[(i + 1) % all.length]);
  }
  function select(c) {
    current = c; strokes = [];
    drawGuides(); drawInk(); renderWrite();
    if (window.matchMedia('(max-width: 899px)').matches) board.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  const HINTS = {
    base: 'เขียนให้ตัวอักษรวางบนเส้นฐาน (เส้นทึบสีน้ำเงิน) ตัวหัวกลมเขียนให้สูงถึงเส้นประเส้นแรก เงาจางๆ คือครั้งก่อนที่เขียนไว้ เขียนให้ต่างกันนิดหน่อยตามธรรมชาติ',
    upperVowel: 'เขียนสระเหนือตัว ก สีเทา ตรงตำแหน่งที่ปกติเขียน',
    tone: 'เขียนวรรณยุกต์ในตำแหน่งสูง เหนือกรอบสระบน ถ้าคำไหนไม่มีสระบน ฟอนต์จะลดลงมาเอง',
    lowerVowel: 'เขียนสระใต้ตัว ก สีเทา ตรงตำแหน่งที่ปกติเขียน',
  };

  // Sample drawn as SVG (thumbnails and grid cells).
  function svg(sample, h) {
    const maxX = Math.max(G.boxMaxX, ...sample.flat().map(p => p[0] + 40));
    const s = h / (G.boxMaxY - G.boxMinY), w = (maxX - G.boxMinX) * s;
    let paths = '';
    for (const st of sample) {
      if (!st.length) continue;
      const lw = (st.reduce((a, p) => a + p[2], 0) / st.length) * s;
      const d = st.map((p, i) => (i ? 'L' : 'M') + ((p[0] - G.boxMinX) * s).toFixed(1) + ' ' + ((G.boxMaxY - p[1]) * s).toFixed(1)).join('');
      paths += st.length === 1
        ? `<circle cx="${((st[0][0] - G.boxMinX) * s).toFixed(1)}" cy="${((G.boxMaxY - st[0][1]) * s).toFixed(1)}" r="${Math.max(lw / 2, .6).toFixed(1)}" fill="#111"/>`
        : `<path d="${d}" fill="none" stroke="#111" stroke-width="${Math.max(lw, 1).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    return `<svg viewBox="0 0 ${w.toFixed(1)} ${h}" aria-hidden="true">${paths}</svg>`;
  }

  function renderWrite() {
    const n = list(current.cp).length;
    $('bigchar').textContent = FC.isMark(current.role) ? 'ก' + current.ch : current.ch;
    $('count').textContent = `เขียนแล้ว ${n}/${settings.perChar}`;
    $('count').classList.toggle('done', n >= settings.perChar);
    $('hint').textContent = HINTS[current.role];
    $('thumbs').innerHTML = list(current.cp).map((sm, i) =>
      `<div class="thumb">${svg(sm.s, 84)}<button data-del="${i}" aria-label="ลบแบบที่ ${i + 1}">×</button></div>`).join('')
      || '<span class="hint">ยังไม่มี</span>';
    updateButtons();
    renderGroups();
  }
  $('thumbs').addEventListener('click', e => {
    const b = e.target.closest('[data-del]'); if (!b) return;
    list(current.cp).splice(+b.dataset.del, 1);
    save(); drawGuides(); renderWrite();
  });

  function renderGroups() {
    const all = FC.CATALOG, nDone = all.filter(done).length;
    $('total').textContent = `เขียนครบ ${nDone} จาก ${all.length} ตัว`;
    $('meter').style.width = (100 * nDone / all.length).toFixed(1) + '%';
    $('groups').innerHTML = FC.GROUPS.map(([g, title]) => {
      const cs = all.filter(c => c.group === g);
      return `<div class="group"><h3>${title}<span>${cs.filter(done).length}/${cs.length}</span></h3><div class="grid">${cs.map(c => {
        const ls = list(c.cp);
        return `<button class="cell${done(c) ? ' done' : ''}${c === current ? ' cur' : ''}" data-cp="${c.cp}" aria-label="${c.ch} เขียนแล้ว ${ls.length} ครั้ง">${
          ls.length ? svg(ls[0].s, 36) : `<span class="c">${label(c)}</span>`}<small>${ls.length}/${settings.perChar}</small></button>`;
      }).join('')}</div></div>`;
    }).join('');
  }
  $('groups').addEventListener('click', e => {
    const b = e.target.closest('[data-cp]'); if (b) select(FC.BY_CP.get(+b.dataset.cp));
  });

  // ---------- Typing with the handwriting ----------
  const sheetOptions = () => ({ samples, thickness: settings.thickness, spacing: settings.spacing });
  let sheetTimer = 0;
  function queueSheet() { cancelAnimationFrame(sheetTimer); sheetTimer = requestAnimationFrame(renderSheet); }
  function renderSheet() {
    const cv = $('sheet'), w = cv.parentElement.clientWidth;
    if (!w) return;
    Ink.toCanvas(cv, $('ptext').value, { ...sheetOptions(), size: +$('psize').value, width: w, pad: 16, scale: window.devicePixelRatio || 1, background: '#fff' });
    renderMissing();
  }
  function renderMissing() {
    const seen = new Set(), miss = [];
    for (const ch of $('ptext').value) {
      const c = FC.BY_CP.get(ch.codePointAt(0));
      if (c && !list(c.cp).length && !seen.has(c.cp)) { seen.add(c.cp); miss.push(label(c)); }
    }
    $('missing').textContent = miss.length ? 'ตัวที่ยังไม่ได้เขียน (แสดงเป็นตัวพิมพ์ปกติ): ' + miss.join(' ') : '';
  }
  $('psize').addEventListener('input', queueSheet);
  $('ptext').addEventListener('input', queueSheet);
  new ResizeObserver(queueSheet).observe($('sheet').parentElement);

  // ---------- Downloads ----------
  function download(filename, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  async function exportAs(kind, btn) {
    const st = $('dlstatus');
    btn.disabled = true; st.textContent = 'กำลังทำไฟล์…';
    try {
      if (!(await refreshMe())) return;
      const opt = { ...sheetOptions(), size: +$('psize').value, width: $('sheet').parentElement.clientWidth, pad: 16 };
      const blob = kind === 'png'
        ? await Ink.toPNG($('ptext').value, { ...opt, background: $('clearbg').checked ? null : '#fff' })
        : await Ink.toPDF($('ptext').value, opt);
      download('ลายมือ.' + kind, blob); st.textContent = 'บันทึกแล้ว';
    } catch (e) { st.textContent = 'ทำไฟล์ไม่สำเร็จ: ' + e.message; }
    btn.disabled = false;
  }
  $('dlpng').addEventListener('click', e => exportAs('png', e.currentTarget));
  $('dlpdf').addEventListener('click', e => exportAs('pdf', e.currentTarget));

  // ---------- Access and the one font file ----------
  // Someone who was removed goes back to the entry page the next time the page checks.
  async function refreshMe() {
    try {
      const r = await fetch('/api/me');
      if (!r.ok) return true;
      const d = await r.json();
      if (d.state !== 'active') { location.reload(); return false; }
      me = d; renderFontBox();
    } catch (e) { /* offline: keep writing, the server checks again later */ }
    return true;
  }
  setInterval(() => { if (!document.hidden) refreshMe(); }, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshMe(); });

  function renderFontBox() {
    $('filebox').hidden = me.output !== 'file';
    $('fontnew').hidden = !!me.font; $('fontready').hidden = !me.font;
    if (me.font) $('fontinfo').textContent = `ทำฟอนต์ "${me.font.name}" แล้วเมื่อ ${new Date(me.font.at).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })} โหลดไฟล์เดิมซ้ำได้จากเครื่องนี้`;
  }
  $('mkfont').addEventListener('click', () => {
    const left = FC.CATALOG.filter(c => !list(c.cp).length).length;
    $('mkwarn').textContent = (left ? `ยังไม่ได้เขียนอีก ${left} ตัว ตัวพวกนี้จะไม่มีในฟอนต์ ` : '') + 'ทำไฟล์ได้ครั้งเดียว ทำเลยไหม ';
    $('mkask').hidden = false;
  });
  $('mk-no').addEventListener('click', () => { $('mkask').hidden = true; });
  const FONT_ERRORS = {
    font_used: 'คีย์นี้ทำไฟล์ฟอนต์ไปแล้ว', files_off: 'ตอนนี้เจ้าของเว็บปิดการทำไฟล์ฟอนต์อยู่', no_samples: 'ยังไม่มีลายมือ ไปที่แท็บ เขียน ก่อน',
    too_big: 'ลายมือมีข้อมูลเยอะเกินไป ลองลดจำนวนแบบต่อตัว', build_failed: 'สร้างไม่สำเร็จ ลองลดจำนวนแบบต่อตัว ยังไม่นับว่าใช้สิทธิ์', too_many_tries: 'ลองบ่อยเกินไป รอสักพักแล้วลองใหม่',
  };
  $('mk-yes').addEventListener('click', async e => {
    const st = $('fontstatus'), b = e.currentTarget;
    b.disabled = true; st.textContent = 'กำลังทำไฟล์ฟอนต์…';
    const input = {};
    for (const [cp, ls] of Object.entries(samples)) if (ls.length) input[cp] = ls.map(x => x.s);
    try {
      const r = await fetch('/api/font', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ samples: input, familyName: settings.familyName, thickness: settings.thickness, spacing: settings.spacing }) });
      const d = await r.json();
      st.textContent = r.ok ? 'ทำเสร็จแล้ว กดดาวน์โหลดได้เลย' : FONT_ERRORS[d.error] || 'ทำไม่สำเร็จ ลองใหม่อีกครั้ง';
      $('mkask').hidden = true;
    } catch (err) { st.textContent = 'ต่อเซิร์ฟเวอร์ไม่ได้ เช็กอินเทอร์เน็ตแล้วลองใหม่'; }
    b.disabled = false;
    await refreshMe();
  });

  // ---------- Backup / restore ----------
  $('backup').addEventListener('click', () => {
    const name = 'ลายมือ-' + new Date().toLocaleDateString('sv-SE') + '.json';
    download(name, new Blob([JSON.stringify({ app: 'laimue', version: 1, settings, samples })], { type: 'application/json' }));
  });
  $('restore').addEventListener('change', async () => {
    const f = $('restore').files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.app !== 'laimue' || typeof d.samples !== 'object') throw new Error('ไม่ใช่ไฟล์สำรองของฟ้อนลายมือ');
      let n = 0;
      for (const [cp, ls] of Object.entries(d.samples)) {
        if (!Array.isArray(ls) || !FC.BY_CP.has(+cp)) continue;
        samples[cp] = ls.filter(x => x && Array.isArray(x.s)); n += samples[cp].length;
      }
      if (d.settings) settings = Object.assign(defaults(), d.settings);
      save(); applyBoardSize(); renderAll();
      $('backupstatus').textContent = `นำเข้าแล้ว ${n} แบบ`;
    } catch (e) { $('backupstatus').textContent = 'นำเข้าไม่สำเร็จ: ' + e.message; }
    $('restore').value = '';
  });

  // ---------- Settings form ----------
  function renderForm() {
    $('fname').value = settings.familyName;
    $('perchar').value = String(settings.perChar);
    $('thick').value = settings.thickness; $('thickv').textContent = (+settings.thickness).toFixed(1) + ' เท่า';
    $('space').value = settings.spacing; $('spacev').textContent = settings.spacing;
    $('pen').value = settings.pen; $('penv').textContent = settings.pen;
    $('finger').checked = settings.finger; $('auto').checked = settings.auto;
    const n = Object.values(samples).reduce((a, l) => a + l.length, 0);
    $('storeinfo').textContent = `เขียนไว้ทั้งหมด ${n} แบบ บันทึกไว้ในเบราว์เซอร์นี้เท่านั้น ถ้าล้างข้อมูลเบราว์เซอร์ ลายมือจะหายและต้องขอเจ้าของเว็บปลดล็อกคีย์ใหม่ ควรกด สำรองลายมือ เก็บไว้`;
  }
  const bind = (id, key, conv) => $(id).addEventListener('input', () => {
    settings[key] = conv($(id));
    save(); renderForm(); renderWrite();
  });
  bind('fname', 'familyName', e => e.value);
  bind('perchar', 'perChar', e => +e.value);
  bind('thick', 'thickness', e => +e.value);
  bind('space', 'spacing', e => +e.value);
  bind('pen', 'pen', e => +e.value);
  bind('finger', 'finger', e => e.checked);
  bind('auto', 'auto', e => e.checked);
  $('perchar').addEventListener('change', () => { settings.perChar = +$('perchar').value; save(); renderWrite(); });
  $('erase').addEventListener('click', () => { $('eraseask').hidden = false; });
  $('erase-no').addEventListener('click', () => { $('eraseask').hidden = true; });
  $('erase-yes').addEventListener('click', () => {
    samples = {};
    save();
    $('eraseask').hidden = true; renderAll();
  });

  function renderAll() { renderForm(); drawGuides(); drawInk(); renderWrite(); renderMissing(); }

  // ---------- Start ----------
  loadLocal();
  current = FC.CATALOG.find(c => !done(c)) || FC.CATALOG[0];
  setSync('เก็บไว้ในเครื่องนี้');
  applyBoardSize(); renderAll();
  if (document.fonts?.ready) document.fonts.ready.then(drawGuides);
  refreshMe();
}
