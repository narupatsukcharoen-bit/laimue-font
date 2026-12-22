// Owner page. Everything visitors typed is shown with textContent only, never as HTML.
{
  const $ = id => document.getElementById(id);
  const show = id => { for (const s of document.querySelectorAll('.admin > section')) s.hidden = s.id !== id; $('refresh').hidden = $('logout').hidden = id !== 's-main'; };
  const say = t => { $('msg').textContent = t; };
  const when = t => (t ? new Date(t).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : '-');
  const ERRORS = {
    setup_wrong: 'รหัสตั้งค่าไม่ถูกต้องหรือถูกใช้ไปแล้ว', passkey_failed: 'เครื่องนี้ไม่ใช่ของเจ้าของ หรือยืนยันไม่สำเร็จ',
    too_many_tries: 'ลองบ่อยเกินไป รอสักพักแล้วลองใหม่', wrong_state: 'สถานะเปลี่ยนไปแล้ว โหลดรายชื่อใหม่ให้แล้ว',
  };
  const EVENTS = {
    request: 'ส่งคำขอ', key_made: 'สร้างคีย์', key_used: 'ใช้คีย์ครั้งแรก', try_other_device: 'มีเครื่องอื่นลองใช้คีย์นี้', try_kicked: 'ลองใช้คีย์ที่โดนเตะ', font_made: 'ทำไฟล์ฟอนต์',
    download_ttf: 'โหลดไฟล์ฟอนต์', download_mobileconfig: 'โหลดโปรไฟล์ติดตั้ง', admin_approve: 'คุณอนุมัติ', admin_reject: 'คุณไม่อนุมัติ', admin_kick: 'คุณเตะออก',
    admin_restore: 'คุณให้กลับเข้ามา', admin_move: 'คุณปลดล็อกเครื่อง', admin_new_font: 'คุณให้ทำฟอนต์ใหม่',
  };
  const GROUPS = [['pending', 'รออนุมัติ'], ['active', 'ใช้อยู่'], ['unused', 'คีย์ยังไม่ใช้'], ['out', 'เตะแล้ว']];
  const ACTIONS = {
    pending: [['approve', 'อนุมัติ', 'primary'], ['reject', 'ไม่ให้เข้า', 'danger']],
    active: [['kick', 'เตะออก', 'danger'], ['move', 'ปลดล็อกให้ย้ายเครื่อง', 'ghost']],
    unused: [['kick', 'ยกเลิกคีย์', 'danger']],
    kicked: [['restore', 'ให้กลับเข้ามา', 'ghost'], ['delete', 'ลบประวัติ', 'danger']],
    rejected: [['approve', 'อนุมัติ', 'ghost'], ['delete', 'ลบประวัติ', 'danger']],
  };
  let data = null, group = 'pending';

  async function call(path, body) {
    const r = await fetch('/api/admin/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json();
    if (r.status === 401) { start(); throw new Error('หมดเวลาแล้ว เข้าใหม่อีกครั้ง'); }
    if (!r.ok) throw Object.assign(new Error(ERRORS[d.error] || 'ทำไม่สำเร็จ ลองใหม่อีกครั้ง'), { code: d.error });
    return d;
  }
  // Runs one button's work with the button off, and shows what went wrong.
  async function run(btn, work) {
    say(''); if (btn) btn.disabled = true;
    try { await work(); } catch (e) { say(e.name === 'NotAllowedError' ? 'ยกเลิกการสแกน หรือเครื่องนี้ไม่มีสิทธิ์เข้า' : e.message); if (e.code === 'wrong_state') load(); }
    if (btn) btn.disabled = false;
  }

  // ---------- Passkey ----------
  const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ids = l => (l || []).map(c => ({ ...c, id: bytes(c.id) }));
  const pack = (c, response) => ({ id: c.id, rawId: b64(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults(), response });
  async function register(o) {
    const c = await navigator.credentials.create({ publicKey: { ...o, challenge: bytes(o.challenge), user: { ...o.user, id: bytes(o.user.id) }, excludeCredentials: ids(o.excludeCredentials) } });
    return pack(c, { clientDataJSON: b64(c.response.clientDataJSON), attestationObject: b64(c.response.attestationObject), transports: c.response.getTransports?.() || [] });
  }
  async function signIn(o) {
    const c = await navigator.credentials.get({ publicKey: { ...o, challenge: bytes(o.challenge), allowCredentials: ids(o.allowCredentials) } }), r = c.response;
    return pack(c, { clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.authenticatorData), signature: b64(r.signature), userHandle: r.userHandle ? b64(r.userHandle) : undefined });
  }
  $('setup').addEventListener('submit', e => {
    e.preventDefault();
    run(e.submitter, async () => {
      const code = $('code').value;
      const response = await register(await call('setup/options', { code }));
      await call('setup/verify', { code, response });
      history.replaceState(null, '', '/admin'); $('code').value = '';
      await load();
    });
  });
  $('login').addEventListener('click', e => run(e.currentTarget, async () => {
    await call('login/verify', { response: await signIn(await call('login/options', {})) });
    await load();
  }));
  $('logout').addEventListener('click', e => run(e.currentTarget, async () => { await call('logout', {}); data = null; $('people').replaceChildren(); $('made').hidden = true; await start(); }));

  // ---------- People ----------
  function el(tag, cls, ...kids) { const n = document.createElement(tag); if (cls) n.className = cls; n.append(...kids); return n; }
  function button(label, cls, fn) { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', () => fn(b)); return b; }
  function copyButton(key) {
    return button('คัดลอกคีย์', 'ghost', async b => { try { await navigator.clipboard.writeText(key); b.textContent = 'คัดลอกแล้ว'; } catch { b.textContent = 'แตะค้างที่คีย์เพื่อคัดลอก'; } });
  }
  function device(ua) {
    if (!ua) return '-';
    const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'iPad หรือ Mac' : 'ไม่ทราบเครื่อง';
    const app = /\bLine\//.test(ua) ? 'LINE' : /Edg/.test(ua) ? 'Edge' : /CriOS|Chrome/.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : '';
    return app ? `${os} · ${app}` : os;
  }
  const inGroup = (p, g) => (g === 'out' ? p.status === 'kicked' || p.status === 'rejected' : p.status === g);

  function card(p) {
    const box = el('article', 'person', el('h3', '', p.name || p.label || 'ยังไม่ได้ใส่ชื่อ'));
    const tries = p.log.filter(l => l.event === 'try_other_device').length;
    if (tries) box.append(el('p', 'alert', `มีเครื่องอื่นลองใช้คีย์นี้ ${tries} ครั้ง`));
    const dl = el('dl'), row = (k, v) => { if (v) dl.append(el('dt', '', k), el('dd', '', v)); };
    if (p.name && p.label && p.label !== p.name) row('คีย์ทำไว้ให้', p.label);
    row('เป็นใคร', p.who); row('ได้มาจาก', p.source); row('ทำไม', p.why);
    if (p.name) row('เครื่อง', device(p.ua));
    if (p.status === 'pending' || p.status === 'rejected') row('ส่งคำขอ', when(p.created));
    if (p.joined) row('เริ่มใช้', when(p.joined));
    if (p.seen) row('เข้าล่าสุด', when(p.seen));
    if (p.font_at) row('ไฟล์ฟอนต์', `${p.font_name} (${when(p.font_at)})`);
    if (p.key) row('คีย์', p.key);
    box.append(dl);
    const more = el('details', '', el('summary', '', 'ดู IP และประวัติ'));
    const ips = p.ips.length ? p.ips : p.ip ? [{ ip: p.ip, last: p.created }] : [];
    more.append(el('ul', '', ...ips.map(i => el('li', '', `IP ${i.ip} ล่าสุด ${when(i.last)}`)), ...p.log.map(l => el('li', '', `${when(l.at)} ${EVENTS[l.event] || l.event}${l.ip ? ` จาก IP ${l.ip}` : ''}${l.event.startsWith('try_') ? ` (${device(l.ua)})` : ''}`))));
    box.append(more);
    const bar = el('div', 'bar');
    for (const [act, label, cls] of ACTIONS[p.status]) bar.append(button(label, cls, b => {
      // Deleting cannot be undone, so it takes a second tap.
      if (act === 'delete' && !b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'ลบถาวร แตะอีกครั้ง'; return; }
      run(b, async () => { await call('act', { id: p.id, action: act }); await load(); });
    }));
    if (p.status === 'active' && p.font_at) bar.append(button('ให้ทำฟอนต์ใหม่ 1 ครั้ง', 'ghost', b => run(b, async () => { await call('act', { id: p.id, action: 'new_font' }); await load(); })));
    if (p.key && p.status === 'unused') bar.append(copyButton(p.key));
    box.append(bar);
    return box;
  }
  function render() {
    $('filters').replaceChildren(...GROUPS.map(([g, label]) => {
      const n = data.people.filter(p => inGroup(p, g)).length, b = button(label + ' ', '', () => { group = g; render(); });
      b.setAttribute('aria-pressed', String(g === group)); b.setAttribute('aria-selected', String(g === group));
      b.append(g === 'pending' && n ? el('span', 'count-badge', String(n)) : String(n));
      return b;
    }));
    const list = data.people.filter(p => inGroup(p, group));
    $('people').replaceChildren(...(list.length ? list.map(card) : [el('p', 'hint', 'ไม่มีใครในกลุ่มนี้')]));
    for (const r of document.querySelectorAll('[name=output]')) r.checked = r.value === data.settings.output;
    $('iplock').checked = data.settings.ipLock;
  }
  async function load() { data = await call('people'); render(); show('s-main'); }

  $('refresh').addEventListener('click', e => run(e.currentTarget, load));
  $('maker').addEventListener('submit', e => {
    e.preventDefault();
    run(e.submitter, async () => {
      const d = await call('keys', { label: $('label').value });
      $('made').replaceChildren(el('div', 'keyout', d.key), el('p', 'hint', `ส่งคีย์นี้พร้อมลิงก์ ${location.origin} ให้คนนั้น ใช้ได้กับเครื่องแรกที่ใส่`), copyButton(d.key));
      $('made').hidden = false; $('label').value = ''; group = 'unused';
      await load();
    });
  });
  for (const r of document.querySelectorAll('[name=output]')) r.addEventListener('change', () => run(null, async () => { data.settings = await call('settings', { output: r.value }); render(); }));
  $('iplock').addEventListener('change', () => run(null, async () => { data.settings = await call('settings', { ipLock: $('iplock').checked }); render(); }));

  async function start() {
    try {
      const s = await call('state');
      if (s.signedIn) return await load();
      // A setup link carries the code after #, which browsers never send to a server.
      if (location.hash.startsWith('#setup=')) $('code').value = decodeURIComponent(location.hash.slice(7));
      show(s.setupOpen ? 's-setup' : 's-login');
    } catch (e) { say(e.message); }
  }
  start();
}
