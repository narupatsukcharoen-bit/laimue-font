// End-to-end check against a local copy of the Worker, in a real browser with a virtual passkey.
// Run: npm test  (needs Playwright with Chromium)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');

const PORT = 8799, BASE = `http://localhost:${PORT}`, ROOT = path.join(__dirname, '../..');
const SHOTS = process.env.SHOTS, CODE = 'TEST-CODE-ONLY-FOR-LOCAL';
const hash = crypto.createHash('sha256').update(CODE.replace(/-/g, '')).digest('hex');
const store = fs.mkdtempSync(path.join(os.tmpdir(), 'laimue-'));
const server = spawn(path.join(ROOT, 'node_modules/.bin/wrangler'), ['dev', '--port', PORT, '--persist-to', store, '--var', `ADMIN_SETUP_HASH:${hash}`], { cwd: ROOT, detached: true });
let out = ''; server.stdout.on('data', d => { out += d; }); server.stderr.on('data', d => { out += d; });
let passed = 0; const ok = (v, what) => { assert.ok(v, what); passed++; console.log('ok', what); };

(async () => {
  for (let i = 0; ; i++) { try { await fetch(BASE + '/api/me'); break; } catch { if (i > 60) throw new Error('server did not start\n' + out); await new Promise(r => setTimeout(r, 500)); } }
  const browser = await chromium.launch(), errors = [];
  const device = async (opt = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 820, height: 1100 }, deviceScaleFactor: 2, ...opt });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (/Content Security Policy/.test(m.text())) errors.push(m.text()); });
    return page;
  };
  const shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true }); };
  const post = (p, url, body) => p.evaluate(async ([u, b]) => { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; }, [url, body]);
  const status = (p, url) => p.evaluate(async u => (await fetch(u)).status, url);
  const fill = async (p, name, key) => {
    await p.fill('#name', name); await p.fill('#who', 'เพื่อนที่โรงเรียน'); await p.fill('#source', '<img src=x onerror=alert(1)>'); await p.fill('#why', 'อยากทำฟอนต์ลายมือตัวเอง');
    if (key) await p.fill('#key', key); await p.click('#send');
  };

  // Strangers see only the form, and cannot fetch the app itself.
  const a = await device(); await a.goto(BASE);
  await a.waitForSelector('#s-form:not([hidden])'); await shot(a, 'gate');
  for (const u of ['/app/app.js', '/app/index.html', '/app/ink.js', '/%61pp/app.js', '//app/app.js', '/APP/app.js', '/gate.js/../app/app.js'])
    ok([403, 404].includes((await a.request.get(BASE + u)).status()), 'stranger blocked: ' + u);
  ok((await a.request.post(BASE + '/api/request', { data: {} })).status() === 403, 'post without our origin is refused');

  // Owner sign-in.
  const adm = await device(); const cdp = await adm.context().newCDPSession(adm);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await adm.goto(BASE + '/admin'); await adm.waitForSelector('#s-setup:not([hidden])');
  ok(await status(adm, '/api/admin/people') === 401, 'admin data closed before sign-in');
  await adm.fill('#code', 'WRONG'); await adm.click('#setup button'); await adm.waitForFunction(() => document.querySelector('#msg').textContent);
  ok(await adm.isVisible('#s-setup'), 'wrong setup code refused');
  await adm.goto(BASE + '/admin#setup=' + CODE); await adm.reload(); await adm.waitForSelector('#s-setup:not([hidden])');
  await adm.click('#setup button'); await adm.waitForSelector('#s-main:not([hidden])'); ok(true, 'owner passkey registered');
  ok((await post(a, '/api/admin/setup/options', { code: CODE })).status === 403, 'setup code works once only');
  await adm.click('#logout'); await adm.waitForSelector('#s-login:not([hidden])');
  await adm.click('#login'); await adm.waitForSelector('#s-main:not([hidden])'); ok(true, 'owner signs in with passkey, no password');
  const thief = await device(); await thief.goto(BASE + '/admin'); await thief.waitForSelector('#s-login:not([hidden])');
  ok(await status(thief, '/api/admin/people') === 401 && (await post(thief, '/api/admin/act', { id: 'x', action: 'approve' })).status === 401, 'someone else with the admin link gets nothing');
  const cdp2 = await thief.context().newCDPSession(thief); await cdp2.send('WebAuthn.enable');
  await cdp2.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await thief.click('#login'); await thief.waitForFunction(() => document.querySelector('#msg').textContent, null, { timeout: 90000 });
  ok(await thief.isVisible('#s-login'), 'another person\'s passkey is refused');

  // Request, approve, enter.
  await a.click('#send'); ok(await a.isVisible('#s-form'), 'empty form is not sent');
  await fill(a, 'สมชาย'); await a.waitForSelector('#s-pending:not([hidden])'); await shot(a, 'pending');
  ok(await status(a, '/app/app.js') === 403, 'pending person still blocked');
  await adm.click('#refresh'); await adm.waitForSelector('.person'); await shot(adm, 'admin-pending');
  ok(await adm.locator('.person img').count() === 0, 'visitor text is not run as HTML');
  await adm.click('.person >> text=อนุมัติ'); await adm.waitForFunction(() => !document.querySelector('.person'));
  await a.reload(); await a.waitForSelector('#board'); ok(true, 'approved person enters');

  // Keys: first device only.
  await adm.fill('#label', 'ฟ้า'); await adm.click('#maker button'); await adm.waitForSelector('.keyout');
  const key = await adm.textContent('.keyout'); await shot(adm, 'admin-key');
  const b = await device(); await b.goto(BASE); await fill(b, 'ฟ้า', key.toLowerCase().replace(/-/g, ' ')); await b.waitForSelector('#board'); ok(true, 'key opens the site');
  const c = await device(); await c.goto(BASE); await fill(c, 'คนอื่น', key); await c.waitForFunction(() => document.querySelector('#err').textContent);
  ok(/เครื่องอื่น/.test(await c.textContent('#err')), 'same key on a second device refused');
  await c.fill('#key', 'AAAA-BBBB-CCCC-DDDD'); await c.click('#send'); await c.waitForFunction(() => /ใช้ไม่ได้/.test(document.querySelector('#err').textContent)); ok(true, 'made-up key refused');

  // Handwriting, preview, image and PDF.
  await b.evaluate(() => {
    const { CATALOG, G } = window.LaimueCatalog, samples = {}, cv = document.createElement('canvas').getContext('2d');
    for (const c of CATALOG) samples[c.cp] = [0, 1, 2, 3, 4].map(k => {
      const st = [], y = c.role === 'upperVowel' ? 600 : c.role === 'tone' ? 820 : c.role === 'lowerVowel' ? -130 : 225, r = c.role === 'base' ? 200 : 70, n = 3 + c.cp % 5;
      for (let i = 0; i <= 60; i++) { const t = i / 60 * 2 * Math.PI; st.push([+(500 + (r + 12 * k) * Math.cos(t)).toFixed(1), +(y + r * Math.sin(t) * (1 - .4 * Math.abs(Math.sin(n * t)))).toFixed(1), 45]); }
      return { id: c.cp + '-' + k, s: [st] };
    });
    localStorage.setItem('laimue.v1', JSON.stringify({ settings: {}, samples }));
  });
  await b.reload(); await b.click('[data-tab=preview]'); await b.waitForTimeout(400); await shot(b, 'typing');
  const save = async (sel, f) => { const [d] = await Promise.all([b.waitForEvent('download'), b.click(sel)]); const p = path.join(store, f); await d.saveAs(p); return fs.readFileSync(p); };
  const png = await save('#dlpng', 'x.png'), pdf = await save('#dlpdf', 'x.pdf');
  ok(png.subarray(1, 4).toString() === 'PNG' && pdf.subarray(0, 5).toString() === '%PDF-' && !pdf.includes('/Font'), 'image and font-free PDF saved');
  if (SHOTS) { fs.writeFileSync(SHOTS + '/export.pdf', pdf); }
  await b.click('[data-tab=font]'); ok(!(await b.isVisible('#filebox')), 'no font file while set to images only');
  const samples = await b.evaluate(() => Object.fromEntries(Object.entries(JSON.parse(localStorage['laimue.v1']).samples).map(([k, l]) => [k, l.map(x => x.s)])));
  ok((await post(b, '/api/font', { samples })).body.error === 'files_off', 'server refuses font files while off');

  // One font file each.
  await adm.check('[name=output][value=file]'); await b.waitForTimeout(300); await b.reload(); await b.click('[data-tab=font]'); await b.waitForSelector('#mkfont');
  await b.click('#mkfont'); await shot(b, 'font-ask');
  const twice = await b.evaluate(async s => Promise.all([1, 2].map(async () => (await fetch('/api/font', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ samples: s, familyName: 'ลายมือฟ้า' }) })).status)), samples);
  ok(twice.sort().join() === '200,409', 'two font requests at once give one font');
  const ttf = await (await b.request.get(BASE + '/api/font.ttf')).body(); fs.writeFileSync(path.join(SHOTS || store, 'font.ttf'), ttf);
  ok(ttf.readUInt32BE(0) === 0x10000 && ttf.length > 50000, `font file served (${(ttf.length / 1024).toFixed(0)} KB)`);
  ok((await (await b.request.get(BASE + '/api/font.mobileconfig')).text()).includes('com.apple.font'), 'install profile served');
  ok(await status(c, '/api/font.ttf') === 403, 'others cannot fetch the font');

  // Kick, restore, move.
  await adm.click('#refresh'); await adm.click('#filters >> text=ใช้อยู่'); await adm.locator('.person details').first().evaluate(d => { d.open = true; }); await shot(adm, 'admin-active');
  const fah = adm.locator('.person', { hasText: 'ลายมือฟ้า' });
  ok(/มีเครื่องอื่นลองใช้/.test(await fah.textContent()), 'owner sees the other device\'s try');
  await fah.locator('text=เตะออก').click(); await adm.waitForFunction(() => document.querySelectorAll('.person').length === 1);
  ok(await status(b, '/api/font.ttf') === 403 && await status(b, '/app/app.js') === 403, 'kicked person loses access at once');
  await b.reload(); await b.waitForSelector('#s-closed:not([hidden])'); await shot(b, 'kicked');
  await adm.click('#filters >> text=เตะแล้ว'); await adm.click('.person >> text=ให้กลับเข้ามา'); await adm.waitForFunction(() => !document.querySelector('.person'));
  await b.reload(); await b.waitForSelector('#board'); ok(true, 'restored person is back in');
  await adm.click('#filters >> text=ใช้อยู่'); await fah.locator('text=ปลดล็อกให้ย้ายเครื่อง').click(); await adm.waitForFunction(() => document.querySelectorAll('.person').length === 1);
  ok(await status(b, '/app/app.js') === 403, 'old device is out after a move');
  await fill(c, 'ฟ้า', key); await c.waitForSelector('#board'); ok(true, 'key works on the new device after a move');
  ok((await post(c, '/api/font', { samples })).body.error === 'font_used', 'moving does not give a second font');

  // IP lock, off until the owner turns it on.
  await c.context().setExtraHTTPHeaders({ 'CF-Connecting-IP': '203.0.113.9' }); ok(await status(c, '/app/app.js') === 200, 'another network is fine while the IP lock is off');
  await adm.check('#iplock'); await adm.waitForTimeout(300); ok(await status(c, '/app/app.js') === 403, 'IP lock blocks another network');
  await c.context().setExtraHTTPHeaders({}); ok(await status(c, '/app/app.js') === 200, 'IP lock lets the first network in');

  // Phone layout.
  const m = await device({ viewport: { width: 375, height: 750 } }); await m.goto(BASE); await m.waitForSelector('#s-form:not([hidden])');
  ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'entry page fits a phone'); await shot(m, 'gate-phone');
  await adm.setViewportSize({ width: 375, height: 750 }); ok(await adm.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'owner page fits a phone'); await shot(adm, 'admin-phone');
  assert.deepStrictEqual(errors, []); console.log(`\n${passed} checks passed`);
  await browser.close();
})().then(() => 0, e => { console.error(e, '\n', out.slice(-2000)); return 1; }).then(code => { try { process.kill(-server.pid); } catch {} fs.rmSync(store, { recursive: true, force: true }); process.exit(code); });
