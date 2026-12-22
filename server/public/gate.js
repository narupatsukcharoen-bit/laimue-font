// Entry page: introduce yourself, then use a key or wait for the owner's approval.
{
  const $ = id => document.getElementById(id);
  const show = id => { for (const s of document.querySelectorAll('.gate section')) s.hidden = s.id !== id; };
  const ERRORS = {
    key_wrong: 'คีย์นี้ใช้ไม่ได้ เช็กตัวสะกดหรือขอคีย์จากเจ้าของเว็บ', key_used: 'คีย์นี้ผูกกับเครื่องอื่นไปแล้ว ถ้าเป็นคีย์ของคุณ ขอให้เจ้าของเว็บย้ายเครื่องให้',
    missing_fields: 'กรอกให้ครบทุกช่องก่อน (คีย์เว้นว่างได้)', too_many_tries: 'ลองบ่อยเกินไป รอสักพักแล้วลองใหม่', queue_full: 'ตอนนี้มีคนรออนุมัติเยอะ ลองใหม่ทีหลัง',
  };
  const CLOSED = {
    kicked: ['สิทธิ์ของคุณถูกปิดแล้ว', 'ถ้าคิดว่าผิดพลาด ติดต่อเจ้าของเว็บ'],
    rejected: ['คำขอนี้ไม่ได้รับอนุมัติ', 'ถ้ารู้จักเจ้าของเว็บ ติดต่อขอคีย์โดยตรงได้'],
    wrong_ip: ['เข้าจากเน็ตนี้ไม่ได้', 'คีย์ของคุณล็อกกับเน็ตที่ใช้ครั้งแรก กลับไปต่อเน็ตเดิม หรือขอให้เจ้าของเว็บย้ายให้'],
  };

  // LINE's own browser keeps separate data, so a key used there would not work in Safari or Chrome.
  const ua = navigator.userAgent, params = new URLSearchParams(location.search);
  if (/\bLine\//.test(ua) && !params.has('openExternalBrowser')) location.replace('/?openExternalBrowser=1');
  $('inapp').hidden = !/\bLine\/|FBAN|FBAV|Instagram|TikTok|musical_ly/.test(ua);

  function render(state) {
    if (state === 'active') { location.reload(); return; }
    if (state === 'pending') { show('s-pending'); return; }
    if (CLOSED[state]) {
      [$('closedtitle').textContent, $('closedtext').textContent] = CLOSED[state];
      $('again').hidden = state === 'wrong_ip'; show('s-closed'); return;
    }
    show('s-form');
  }
  async function check() {
    try { render((await (await fetch('/api/me')).json()).state); } catch { show('s-offline'); }
  }
  $('again').addEventListener('click', () => show('s-form'));
  $('key').addEventListener('input', () => { $('send').textContent = $('key').value.trim() ? 'เข้าด้วยคีย์' : 'ส่งคำขอ'; });
  $('form').addEventListener('submit', async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    $('send').disabled = true; $('err').textContent = '';
    try {
      const r = await fetch(data.key.trim() ? '/api/key' : '/api/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      const d = await r.json();
      if (r.ok) render(d.state); else $('err').textContent = ERRORS[d.error] || 'ส่งไม่สำเร็จ ลองใหม่อีกครั้ง';
    } catch { $('err').textContent = 'ต่อเซิร์ฟเวอร์ไม่ได้ เช็กอินเทอร์เน็ตแล้วลองใหม่'; }
    $('send').disabled = false;
  });
  const waiting = () => !$('s-pending').hidden && !document.hidden;
  setInterval(() => { if (waiting()) check(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (waiting()) check(); });
  check();
}
