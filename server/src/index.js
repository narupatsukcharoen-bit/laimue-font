// Front door. Decides which page a visitor gets and passes API calls to the Vault.
import { Vault } from './vault.js';
export { Vault };

const CSP = [
  "default-src 'self'", "img-src 'self' blob: data:", "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

const PUBLIC = new Set(['/gate.js', '/admin.js', '/style.css']);

function harden(res) {
  const out = new Response(res.body, res);
  out.headers.set('Content-Security-Policy', CSP);
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('Referrer-Policy', 'no-referrer');
  out.headers.set('X-Robots-Tag', 'noindex');
  out.headers.set('Cache-Control', 'no-store');
  return out;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const vault = env.VAULT.get(env.VAULT.idFromName('main'));
    const asset = path => env.ASSETS.fetch(new Request(new URL(path, url.origin)));
    const path = url.pathname;

    if (path.startsWith('/api/')) {
      // Changes are only accepted from our own pages.
      if (req.method !== 'GET' && req.headers.get('Origin') !== url.origin) return harden(Response.json({ error: 'bad_origin' }, { status: 403 }));
      return harden(await vault.fetch(req));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return harden(new Response('Method not allowed', { status: 405 }));
    if (path === '/admin' || path === '/admin/') return harden(await asset('/admin.html'));

    if (path !== '/' && PUBLIC.has(path)) return harden(await asset(path));
    // Anything not listed as public needs an approved device.
    const ok = await vault.canEnter(req.headers.get('Cookie') || '', req.headers.get('CF-Connecting-IP') || 'local');
    if (path === '/') return harden(await asset(ok ? '/app/index.html' : '/gate.html'));
    if (!ok) return harden(new Response('Forbidden', { status: 403 }));
    return harden(await asset(path));
  },
};
