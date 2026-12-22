// The Vault holds every key, visitor and issued font in one Durable Object. It handles one
// request's synchronous work at a time, so a key cannot be claimed twice or used for two fonts.
import { DurableObject } from 'cloudflare:workers';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { buildFont, makeProfile } from './fontcore.js';

const { BY_CP } = globalThis.LaimueCatalog;
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const DEVICE_COOKIE = '__Host-device', ADMIN_COOKIE = '__Host-admin';
const DEVICE_DAYS = 400, ADMIN_HOURS = 12;
const CHUNK = 1 << 20, MAX_BODY = 24 << 20, MAX_PENDING = 500;
const KEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const json = (data, status = 200, headers) => Response.json(data, { status, headers });
class Refused extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha = async text => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const token = () => hex(crypto.getRandomValues(new Uint8Array(32)));
function newKey() {
  let s = '';
  while (s.length < 16) for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 248 && s.length < 16) s += KEY_ALPHABET[b % 31];
  return s.match(/.{4}/g).join('-');
}
const tidyKey = k => (String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g) || []).join('-');
const cookie = (header, name) => { for (const p of (header || '').split(';')) { const [k, v] = p.trim().split('='); if (k === name) return v || ''; } return ''; };
const setCookie = (name, value, seconds, site) => ({ 'Set-Cookie': `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=${site}` });
function text(v, max, required) {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  if (required && s.length < 2) throw new Refused('missing_fields');
  return s;
}
// One home or phone connection keeps its first four IPv6 groups while the rest rotates.
function network(ip) {
  if (!ip.includes(':')) return ip;
  const [a, b] = ip.split('::'), head = a ? a.split(':') : [], tail = b ? b.split(':') : [];
  const full = b === undefined ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return full.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':');
}

export class Vault extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS people(id TEXT PRIMARY KEY, key TEXT UNIQUE, label TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '', who TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', why TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL, device TEXT UNIQUE, ip TEXT, ua TEXT, created INTEGER NOT NULL, joined INTEGER, seen INTEGER,
        font_name TEXT, font_ps TEXT, font_at INTEGER);
      CREATE TABLE IF NOT EXISTS ips(person TEXT, ip TEXT, first INTEGER, last INTEGER, PRIMARY KEY(person, ip));
      CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT, at INTEGER, event TEXT, ip TEXT, ua TEXT);
      CREATE INDEX IF NOT EXISTS log_person ON log(person, id);
      CREATE TABLE IF NOT EXISTS fonts(person TEXT, n INTEGER, data BLOB, PRIMARY KEY(person, n));
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS passkeys(id TEXT PRIMARY KEY, pk BLOB, counter INTEGER, created INTEGER);
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, expires INTEGER);
      CREATE TABLE IF NOT EXISTS challenges(challenge TEXT PRIMARY KEY, kind TEXT, expires INTEGER);
      CREATE TABLE IF NOT EXISTS tries(what TEXT, ip TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS tries_ip ON tries(what, ip, at);`);
  }

  // ---------- Small helpers ----------
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0]; }
  all(q, ...a) { return this.sql.exec(q, ...a).toArray(); }
  meta(k, fallback) { return this.one('SELECT v FROM meta WHERE k=?', k)?.v ?? fallback; }
  setMeta(k, v) { this.sql.exec('INSERT INTO meta VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v); }
  note(person, event, c) { this.sql.exec('INSERT INTO log(person,at,event,ip,ua) VALUES(?,?,?,?,?)', person, Date.now(), event, c?.ip ?? null, c?.ua ?? null); }
  limit(what, ip, max, span) {
    const now = Date.now(), net = network(ip);
    this.sql.exec('DELETE FROM tries WHERE at<?', now - DAY);
    if (this.one('SELECT count(*) n FROM tries WHERE what=? AND ip=? AND at>?', what, net, now - span).n >= max) throw new Refused('too_many_tries', 429);
    this.sql.exec('INSERT INTO tries VALUES(?,?,?)', what, net, now);
  }
  settings() { return { output: this.meta('output', 'image'), ipLock: this.meta('ip_lock', '0') === '1' }; }

  async visitor(cookies) {
    const t = cookie(cookies, DEVICE_COOKIE);
    if (!/^[0-9a-f]{64}$/.test(t)) return null;
    const h = await sha(t);
    return this.one('SELECT * FROM people WHERE device=?', h) || null;
  }
  // What this person may do right now, given the address they come from.
  standing(p, ip) {
    if (!p) return 'none';
    if (p.status === 'active' && this.settings().ipLock && p.ip && network(p.ip) !== network(ip)) return 'wrong_ip';
    return p.status;
  }
  touch(p, c) {
    const now = Date.now(), row = this.one('SELECT last FROM ips WHERE person=? AND ip=?', p.id, c.ip);
    if (row && now - row.last < 10 * MIN) return;
    this.sql.exec('INSERT INTO ips VALUES(?,?,?,?) ON CONFLICT(person,ip) DO UPDATE SET last=excluded.last', p.id, c.ip, now, now);
    this.sql.exec('UPDATE people SET seen=? WHERE id=?', now, p.id);
  }
  async canEnter(cookies, ip) { return this.standing(await this.visitor(cookies), ip) === 'active'; }

  // ---------- Routing ----------
  async fetch(req) {
    const url = new URL(req.url);
    const c = { req, url, cookies: req.headers.get('Cookie') || '', ip: req.headers.get('CF-Connecting-IP') || 'local', ua: (req.headers.get('User-Agent') || '').slice(0, 300) };
    try {
      const route = `${req.method} ${url.pathname}`;
      if (url.pathname.startsWith('/api/admin/')) return await this.admin(route, c);
      switch (route) {
        case 'GET /api/me': return await this.me(c);
        case 'POST /api/request': return await this.requestAccess(c);
        case 'POST /api/key': return await this.useKey(c);
        case 'POST /api/font': return await this.makeFont(c);
        case 'GET /api/font.ttf': return await this.download(c, 'ttf');
        case 'GET /api/font.mobileconfig': return await this.download(c, 'mobileconfig');
      }
      throw new Refused('not_found', 404);
    } catch (e) {
      if (e instanceof Refused) return json({ error: e.code }, e.status);
      console.error(e);
      return json({ error: 'server_error' }, 500);
    }
  }
  async body(c, max = 64 << 10) {
    if (+(c.req.headers.get('Content-Length') || 0) > max) throw new Refused('too_big', 413);
    const parts = []; let n = 0;
    for await (const chunk of c.req.body || []) { n += chunk.byteLength; if (n > max) throw new Refused('too_big', 413); parts.push(chunk); }
    let v; try { v = JSON.parse(await new Blob(parts).text()); } catch { throw new Refused('bad_json'); }
    if (!v || typeof v !== 'object') throw new Refused('bad_json');
    return v;
  }

  // ---------- Visitors ----------
  async me(c) {
    const p = await this.visitor(c.cookies), state = this.standing(p, c.ip);
    if (!p) return json({ state });
    if (state === 'active') this.touch(p, c);
    if (state !== 'active') return json({ state, name: p.name });
    return json({ state, name: p.name, output: this.settings().output, font: p.font_at ? { name: p.font_name, at: p.font_at } : null });
  }
  form(b) { return { name: text(b.name, 80, true), who: text(b.who, 300, true), source: text(b.source, 300, true), why: text(b.why, 600, true) }; }

  async requestAccess(c) {
    const f = this.form(await this.body(c));
    const old = await this.visitor(c.cookies);
    if (old?.status === 'pending' || old?.status === 'active') return json({ state: old.status });
    const t = token(), h = await sha(t);
    this.limit('request', c.ip, 5, HOUR);
    if (this.one("SELECT count(*) n FROM people WHERE status='pending'").n >= MAX_PENDING) throw new Refused('queue_full', 503);
    const id = crypto.randomUUID();
    this.sql.exec('INSERT INTO people(id,name,who,source,why,status,device,ip,ua,created) VALUES(?,?,?,?,?,?,?,?,?,?)',
      id, f.name, f.who, f.source, f.why, 'pending', h, c.ip, c.ua, Date.now());
    this.note(id, 'request', c);
    return json({ state: 'pending' }, 200, setCookie(DEVICE_COOKIE, t, DEVICE_DAYS * 86400, 'Lax'));
  }

  async useKey(c) {
    const b = await this.body(c), f = this.form(b), key = tidyKey(b.key);
    const old = await this.visitor(c.cookies);
    if (old?.status === 'active') return json({ state: 'active' });
    const t = token(), h = await sha(t);
    this.limit('key', c.ip, 10, 10 * MIN);
    const p = this.one('SELECT * FROM people WHERE key=?', key);
    if (!p) throw new Refused('key_wrong', 403);
    if (p.status === 'kicked') { this.note(p.id, 'try_kicked', c); throw new Refused('key_wrong', 403); }
    if (p.status !== 'unused') { this.note(p.id, 'try_other_device', c); throw new Refused('key_used', 403); }
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      if (old?.status === 'pending') this.erase(old.id);
      this.sql.exec("UPDATE people SET name=?,who=?,source=?,why=?,status='active',device=?,ip=?,ua=?,joined=?,seen=? WHERE id=?",
        f.name, f.who, f.source, f.why, h, c.ip, c.ua, now, now, p.id);
      this.note(p.id, 'key_used', c);
    });
    this.touch(this.one('SELECT * FROM people WHERE id=?', p.id), c);
    return json({ state: 'active' }, 200, setCookie(DEVICE_COOKIE, t, DEVICE_DAYS * 86400, 'Lax'));
  }

  async activeVisitor(c) {
    const p = await this.visitor(c.cookies);
    if (this.standing(p, c.ip) !== 'active') throw new Refused('no_access', 403);
    return p;
  }

  async makeFont(c) {
    await this.activeVisitor(c);
    const b = await this.body(c, MAX_BODY);
    // Look again after the upload: they may have been kicked, or have sent the same request twice.
    const p = await this.activeVisitor(c);
    if (this.settings().output !== 'file') throw new Refused('files_off', 403);
    if (p.font_at) throw new Refused('font_used', 409);
    this.limit('font', c.ip, 20, HOUR);
    const samples = checkSamples(b.samples), num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
    const family = text(b.familyName, 40) || 'ลายมือของฉัน';
    const ps = 'LaimueHand-' + p.id.replace(/-/g, '').slice(0, 10).toUpperCase();
    let font;
    try {
      font = buildFont(samples, {
        familyName: family, postScriptName: ps, thickness: num(b.thickness, 0.5, 2, 1), letterSpacing: Math.round(num(b.spacing, -80, 150, 0)),
        owner: `ลายมือของ ${p.name} (รหัส ${p.id.slice(0, 8)}) ห้ามส่งต่อ`,
      });
    } catch (e) { console.error(e); throw new Refused('build_failed', 422); }
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM fonts WHERE person=?', p.id);
      for (let n = 0; n * CHUNK < font.length; n++) this.sql.exec('INSERT INTO fonts VALUES(?,?,?)', p.id, n, font.slice(n * CHUNK, (n + 1) * CHUNK));
      this.sql.exec('UPDATE people SET font_name=?,font_ps=?,font_at=? WHERE id=?', family, ps, Date.now(), p.id);
      this.note(p.id, 'font_made', c);
    });
    return json({ font: { name: family, at: Date.now() } });
  }

  async download(c, kind) {
    const p = await this.activeVisitor(c);
    if (this.settings().output !== 'file') throw new Refused('files_off', 403);
    if (!p.font_at) throw new Refused('no_font', 404);
    const rows = this.all('SELECT data FROM fonts WHERE person=? ORDER BY n', p.id).map(r => new Uint8Array(r.data));
    const font = new Uint8Array(rows.reduce((a, r) => a + r.length, 0)); let at = 0;
    for (const r of rows) { font.set(r, at); at += r.length; }
    this.note(p.id, 'download_' + kind, c);
    const file = `${p.font_ps}.${kind}`;
    if (kind === 'ttf') return new Response(font, { headers: { 'Content-Type': 'font/ttf', 'Content-Disposition': `attachment; filename="${file}"` } });
    return new Response(makeProfile(font, p.font_ps + '.ttf', p.font_name, 'app.laimue.font.' + p.font_ps),
      { headers: { 'Content-Type': 'application/x-apple-aspen-config', 'Content-Disposition': `attachment; filename="${file}"` } });
  }

  // ---------- Owner sign-in (passkey only) ----------
  async setupOpen() { const h = this.env.ADMIN_SETUP_HASH; return /^[0-9a-f]{64}$/.test(h || '') && this.meta('setup_used') !== h; }
  async setupCode(b) {
    const h = await sha(String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (!(await this.setupOpen()) || h !== this.env.ADMIN_SETUP_HASH) throw new Refused('setup_wrong', 403);
    return h;
  }
  challenge(kind, value) {
    this.sql.exec('DELETE FROM challenges WHERE expires<?', Date.now());
    this.sql.exec('INSERT INTO challenges VALUES(?,?,?)', value, kind, Date.now() + 5 * MIN);
  }
  spend(kind) { return value => this.sql.exec('DELETE FROM challenges WHERE challenge=? AND kind=? AND expires>? RETURNING 1', value, kind, Date.now()).toArray().length === 1; }
  async openSession() {
    const t = token(), h = await sha(t);
    this.sql.exec('DELETE FROM sessions WHERE expires<?', Date.now());
    this.sql.exec('INSERT INTO sessions VALUES(?,?)', h, Date.now() + ADMIN_HOURS * HOUR);
    return setCookie(ADMIN_COOKIE, t, ADMIN_HOURS * 3600, 'Strict');
  }
  async isAdmin(c) {
    const t = cookie(c.cookies, ADMIN_COOKIE);
    if (!t) return false;
    return !!this.one('SELECT 1 x FROM sessions WHERE hash=? AND expires>?', await sha(t), Date.now());
  }

  async admin(route, c) {
    const rpID = c.url.hostname, origin = c.url.origin;
    switch (route) {
      case 'GET /api/admin/state': return json({ signedIn: await this.isAdmin(c), setupOpen: await this.setupOpen() });
      case 'POST /api/admin/setup/options': {
        const b = await this.body(c);
        this.limit('setup', c.ip, 20, HOUR);
        await this.setupCode(b);
        const o = await generateRegistrationOptions({
          rpName: 'ฟ้อนลายมือ แอดมิน', rpID, userName: 'เจ้าของเว็บ', attestationType: 'none',
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        });
        this.challenge('setup', o.challenge);
        return json(o);
      }
      case 'POST /api/admin/setup/verify': {
        const b = await this.body(c), h = await this.setupCode(b);
        let v; try {
          v = await verifyRegistrationResponse({ response: b.response, expectedChallenge: this.spend('setup'), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
        } catch (e) { console.warn(e.message); }
        if (!v?.verified) throw new Refused('passkey_failed', 403);
        if (!(await this.setupOpen())) throw new Refused('setup_wrong', 403);
        const k = v.registrationInfo.credential;
        // A new registration replaces the old owner device and signs it out.
        this.ctx.storage.transactionSync(() => {
          this.setMeta('setup_used', h);
          this.sql.exec('DELETE FROM passkeys'); this.sql.exec('DELETE FROM sessions');
          this.sql.exec('INSERT INTO passkeys VALUES(?,?,?,?)', k.id, k.publicKey, k.counter, Date.now());
        });
        return json({ ok: true }, 200, await this.openSession());
      }
      case 'POST /api/admin/login/options': {
        this.limit('login', c.ip, 60, HOUR);
        const o = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
        this.challenge('login', o.challenge);
        return json(o);
      }
      case 'POST /api/admin/login/verify': {
        const b = await this.body(c), k = this.one('SELECT * FROM passkeys WHERE id=?', String(b.response?.id || ''));
        if (!k) throw new Refused('passkey_failed', 403);
        let v; try {
          v = await verifyAuthenticationResponse({
            response: b.response, expectedChallenge: this.spend('login'), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
            credential: { id: k.id, publicKey: new Uint8Array(k.pk), counter: k.counter },
          });
        } catch (e) { console.warn(e.message); }
        if (!v?.verified) throw new Refused('passkey_failed', 403);
        this.sql.exec('UPDATE passkeys SET counter=? WHERE id=?', v.authenticationInfo.newCounter, k.id);
        return json({ ok: true }, 200, await this.openSession());
      }
    }

    // Everything below needs the owner to be signed in.
    if (!(await this.isAdmin(c))) throw new Refused('not_admin', 401);
    switch (route) {
      case 'GET /api/admin/people': return json(this.overview());
      case 'POST /api/admin/logout':
        this.sql.exec('DELETE FROM sessions WHERE hash=?', await sha(cookie(c.cookies, ADMIN_COOKIE)));
        return json({ ok: true }, 200, setCookie(ADMIN_COOKIE, '', 0, 'Strict'));
      case 'POST /api/admin/keys': {
        const b = await this.body(c), id = crypto.randomUUID(), key = newKey();
        this.sql.exec("INSERT INTO people(id,key,label,status,created) VALUES(?,?,?,'unused',?)", id, key, text(b.label, 80), Date.now());
        this.note(id, 'key_made');
        return json({ id, key });
      }
      case 'POST /api/admin/settings': {
        const b = await this.body(c);
        if (b.output === 'file' || b.output === 'image') this.setMeta('output', b.output);
        if (typeof b.ipLock === 'boolean') this.setMeta('ip_lock', b.ipLock ? '1' : '0');
        return json(this.settings());
      }
      case 'POST /api/admin/act': {
        const b = await this.body(c);
        this.act(String(b.id || ''), String(b.action || ''));
        return json({ ok: true });
      }
    }
    throw new Refused('not_found', 404);
  }

  overview() {
    const ips = Map.groupBy(this.all('SELECT * FROM ips ORDER BY last DESC'), r => r.person);
    const log = Map.groupBy(this.all('SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY person ORDER BY id DESC) r FROM log) WHERE r<=20 ORDER BY id DESC'), r => r.person);
    const people = this.all('SELECT id,key,label,name,who,source,why,status,ip,ua,created,joined,seen,font_name,font_at FROM people ORDER BY created DESC')
      .map(p => ({ ...p, ips: (ips.get(p.id) || []).map(({ ip, first, last }) => ({ ip, first, last })), log: (log.get(p.id) || []).map(({ at, event, ip, ua }) => ({ at, event, ip, ua })) }));
    return { people, settings: this.settings() };
  }
  erase(id) { for (const t of ['log', 'ips', 'fonts']) this.sql.exec(`DELETE FROM ${t} WHERE person=?`, id); this.sql.exec('DELETE FROM people WHERE id=?', id); }
  act(id, action) {
    const p = this.one('SELECT * FROM people WHERE id=?', id);
    if (!p) throw new Refused('not_found', 404);
    const from = (...s) => { if (!s.includes(p.status)) throw new Refused('wrong_state', 409); };
    this.ctx.storage.transactionSync(() => {
      switch (action) {
        case 'approve':
          from('pending', 'rejected');
          this.sql.exec("UPDATE people SET status='active', key=coalesce(key,?), joined=? WHERE id=?", newKey(), Date.now(), id); break;
        case 'reject': from('pending'); this.sql.exec("UPDATE people SET status='rejected' WHERE id=?", id); break;
        case 'kick': from('active', 'unused'); this.sql.exec("UPDATE people SET status='kicked' WHERE id=?", id); break;
        case 'restore': from('kicked'); this.sql.exec('UPDATE people SET status=? WHERE id=?', p.device ? 'active' : 'unused', id); break;
        // Frees the key: the old device is out, and the next device to enter the key takes over.
        case 'move': from('active'); this.sql.exec("UPDATE people SET status='unused', device=NULL, ip=NULL WHERE id=?", id); break;
        case 'new_font': from('active'); this.sql.exec('DELETE FROM fonts WHERE person=?', id); this.sql.exec('UPDATE people SET font_name=NULL,font_ps=NULL,font_at=NULL WHERE id=?', id); break;
        case 'delete': this.erase(id); return;
        default: throw new Refused('bad_action');
      }
      this.note(id, 'admin_' + action);
    });
  }
}

// Accept only known characters and sane numbers, so an upload cannot tie up the font engine.
function checkSamples(input) {
  if (!input || typeof input !== 'object') throw new Refused('no_samples');
  const out = {}; let points = 0;
  for (const [cp, list] of Object.entries(input)) {
    if (!BY_CP.has(+cp) || !Array.isArray(list)) continue;
    const good = [];
    for (const sample of list.slice(0, 8)) {
      if (!Array.isArray(sample)) continue;
      const strokes = [];
      for (const st of sample.slice(0, 60)) {
        if (!Array.isArray(st) || !st.length) continue;
        points += st.length;
        if (points > 1.5e6 || st.length > 5000) throw new Refused('too_big', 413);
        for (const q of st) if (!Array.isArray(q) || q.length !== 3 || !q.every(v => Number.isFinite(v) && Math.abs(v) <= 4000)) throw new Refused('bad_samples');
        strokes.push(st);
      }
      if (strokes.length) good.push(strokes);
    }
    if (good.length) out[cp] = good;
  }
  if (!Object.keys(out).length) throw new Refused('no_samples');
  return out;
}
