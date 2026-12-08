import { handlePosts, logEvent } from './posts.mjs';
import { handleMeta, wipeMeta } from './meta.mjs';
import { handleSecrets } from './secrets.mjs';
import { handleIdentity } from './identity.mjs';
import { handleSalla } from './salla.mjs';
import { handleAutopilot } from './autopilot.mjs';
import { handleBrain } from './brain.mjs';
// Email signup/login. Passwords: PBKDF2-SHA256 + per-user salt. Sessions: random bearer tokens, stored hashed.
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = h => new Uint8Array(h.match(/.{2}/g).map(b => parseInt(b, 16)));
async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function pbkdf2(pw, saltHex) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations: 100000 }, k, 256));
}
function eq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
export function cors(env, req) {
  const o = req.headers.get('Origin');
  const h = { 'Vary': 'Origin' };
  if (o === env.PAGES_ORIGIN) { h['Access-Control-Allow-Origin'] = o; h['Access-Control-Allow-Headers'] = 'Content-Type, Authorization'; h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'; }
  return h;
}
export const J = (env, req, obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(env, req) } });
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
export async function limited(env, req, bucket, max) {
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const key = 'rl:' + bucket + ':' + (await sha(ip)).slice(0, 16) + ':' + Math.floor(Date.now() / 600000);
  const n = Number(await env.CONNECT_KV.get(key) || 0);
  if (n >= max) return true;
  await env.CONNECT_KV.put(key, String(n + 1), { expirationTtl: 700 });
  return false;
}
export async function session(env, req) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!t) return null;
  const sh = await sha(t);
  const s = await env.CONNECT_KV.get('s:' + sh, 'json');
  if (!s) return null;
  const u = await env.CONNECT_KV.get('u:' + s.uh, 'json');
  return u ? { u, uh: s.uh, sh } : null;
}
async function newSession(env, uh) {
  const tok = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.CONNECT_KV.put('s:' + await sha(tok), JSON.stringify({ uh }), { expirationTtl: 60 * 60 * 24 * 30 });
  return tok;
}
export async function handleAuth(request, env, url) {
  const p = url.pathname;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env, request) });
  if (request.headers.get('Origin') !== env.PAGES_ORIGIN && request.method === 'POST') return J(env, request, { error: 'origin' }, 403);
  if (p.startsWith('/api/posts')) return handlePosts(request, env, url);
  if (p.startsWith('/api/meta')) return handleMeta(request, env, url);
  if (p.startsWith('/api/secrets')) return handleSecrets(request, env, url);
  if (p.startsWith('/api/brain')) return handleBrain(request, env, url);
  if (p.startsWith('/api/autopilot')) return handleAutopilot(request, env, url);
  if (p.startsWith('/api/identity')) return handleIdentity(request, env, url);
  if (p.startsWith('/api/salla')) return handleSalla(request, env, url);
  if (p === '/api/event' && request.method === 'POST') {
    const s = await session(env, request);
    if (!s) return J(env, request, { error: 'auth' }, 401);
    if (await limited(env, request, 'ev', 120)) return J(env, request, { error: 'rate' }, 429);
    let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
    const TYPES = ['content_generated', 'design_created', 'landing_created'];
    if (!TYPES.includes(b.type)) return J(env, request, { error: 'type' }, 400);
    const n = Math.max(1, Math.min(10, Number(b.count) || 1));
    const ts = Date.now();
    await env.CONNECT_KV.put('a:' + s.uh + ':' + String(ts).padStart(14, '0') + ':' + hex(crypto.getRandomValues(new Uint8Array(3))), JSON.stringify({ ts, type: b.type, count: n, actor: 'user_tool', source: 'client_tool', detail: String(b.detail || '').slice(0, 120) }));
    return J(env, request, { ok: true });
  }
  if (p === '/api/media/create' && request.method === 'POST') {
    const s = await session(env, request);
    if (!s) return J(env, request, { error: 'auth' }, 401);
    if (await limited(env, request, 'media', 30)) return J(env, request, { error: 'rate' }, 429);
    let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
    const m = String(b.data_url || '').match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) return J(env, request, { error: 'media_type' }, 400);
    const raw = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
    if (!raw.length || raw.length > 4 * 1024 * 1024) return J(env, request, { error: 'media_size' }, 400);
    const ext = m[1].toLowerCase().includes('png') ? '.png' : m[1].toLowerCase().includes('webp') ? '.webp' : '.jpg';
    const id = crypto.randomUUID();
    await env.CONNECT_KV.put('media:' + id, raw, { expirationTtl: 7 * 86400, metadata: { type: m[1], uh: s.uh } });
    const media_url = new URL(request.url).origin + '/media/' + id + ext;
    await logEvent(env, s.uh, 'media_uploaded', ext.slice(1), 'user', 'calendar');
    return J(env, request, { media_url, expires_at: Date.now() + 7 * 86400000 });
  }
  if (p === '/api/stats') {
    const s = await session(env, request);
    if (!s) return J(env, request, { error: 'auth' }, 401);
    const l = await env.CONNECT_KV.list({ prefix: 'a:' + s.uh + ':', limit: 1000 });
    const ev = (await Promise.all(l.keys.map(k => env.CONNECT_KV.get(k.name, 'json')))).filter(Boolean).sort((x, y) => y.ts - x.ts);
    const day = t => new Date(t + 3 * 3600e3).toISOString().slice(0, 10);
    const today = day(Date.now());
    const sum = (type, onlyToday) => ev.filter(e => e.type === type && (!onlyToday || day(e.ts) === today)).reduce((a, e) => a + e.count, 0);
    return J(env, request, {
      today: { designs: sum('design_created', true), content_runs: sum('content_generated', true), landing_pages: sum('landing_created', true), published: 0 },
      total: { designs: sum('design_created'), content_runs: sum('content_generated'), landing_pages: sum('landing_created'), published: 0 },
      log: ev.slice(0, 20).map(e => ({ ts: e.ts, type: e.type, count: e.count, detail: e.detail })),
      truncated: !l.list_complete,
    });
  }
  if (p === '/auth/signup' && request.method === 'POST') {
    if (await limited(env, request, 'su', 8)) return J(env, request, { error: 'rate' }, 429);
    let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
    const email = String(b.email || '').trim().toLowerCase(), pw = String(b.password || '');
    if (!EMAIL.test(email)) return J(env, request, { error: 'email' }, 400);
    if (pw.length < 8 || pw.length > 200) return J(env, request, { error: 'password' }, 400);
    if (b.consent !== true) return J(env, request, { error: 'consent' }, 400);
    const uh = await sha(email);
    if (await env.CONNECT_KV.get('u:' + uh)) return J(env, request, { error: 'exists' }, 409);
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    await env.CONNECT_KV.put('u:' + uh, JSON.stringify({ email, salt, hash: await pbkdf2(pw, salt), created: new Date().toISOString(), consent_at: new Date().toISOString(), plan: 'free', autopilot_consent_at: b.autopilot_consent === true ? new Date().toISOString() : null }));
    return J(env, request, { token: await newSession(env, uh), email });
  }
  if (p === '/auth/google' && request.method === 'POST') {
    if (await limited(env, request, 'go', 20)) return J(env, request, { error: 'rate' }, 429);
    let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
    const cred = String(b.credential || '');
    if (!cred || cred.length > 4000) return J(env, request, { error: 'bad' }, 400);
    let info;
    try { const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cred)); if (!r.ok) return J(env, request, { error: 'google' }, 401); info = await r.json(); } catch (e) { return J(env, request, { error: 'google' }, 502); }
    const email = String(info.email || '').toLowerCase();
    if (info.aud !== env.GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(info.iss) || String(info.email_verified) !== 'true' || !EMAIL.test(email) || Number(info.exp) * 1000 < Date.now()) return J(env, request, { error: 'google' }, 401);
    const uh = await sha(email);
    let u = await env.CONNECT_KV.get('u:' + uh, 'json');
    if (!u) {
      if (b.consent !== true) return J(env, request, { error: 'consent' }, 400);
      u = { email, google: true, created: new Date().toISOString(), consent_at: new Date().toISOString(), plan: 'free', autopilot_consent_at: b.autopilot_consent === true ? new Date().toISOString() : null };
      await env.CONNECT_KV.put('u:' + uh, JSON.stringify(u));
    } else if (!u.google) {
      // Google verified this email: drop any password set before the email was proven, so it cannot be used to take over this account.
      delete u.salt; delete u.hash; u.google = true;
      await env.CONNECT_KV.put('u:' + uh, JSON.stringify(u));
    }
    return J(env, request, { token: await newSession(env, uh), email });
  }
  if (p === '/auth/login' && request.method === 'POST') {
    if (await limited(env, request, 'li', 15)) return J(env, request, { error: 'rate' }, 429);
    let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
    const email = String(b.email || '').trim().toLowerCase(), pw = String(b.password || '');
    const uh = await sha(email);
    const u = await env.CONNECT_KV.get('u:' + uh, 'json');
    const h = await pbkdf2(pw.slice(0, 200), u && u.salt ? u.salt : '00'.repeat(16));
    if (!u || !u.hash || !eq(h, u.hash)) return J(env, request, { error: 'credentials' }, 401);
    return J(env, request, { token: await newSession(env, uh), email: u.email });
  }
  if (p === '/auth/me') {
    const s = await session(env, request);
    if (!s) return J(env, request, { error: 'auth' }, 401);
    return J(env, request, { email: s.u.email, created: s.u.created, plan: s.u.plan });
  }
  if (p === '/auth/logout' && request.method === 'POST') {
    const s = await session(env, request);
    if (s) await env.CONNECT_KV.delete('s:' + s.sh);
    return J(env, request, { ok: true });
  }
  if (p === '/auth/delete' && request.method === 'POST') {
    const s = await session(env, request);
    if (!s) return J(env, request, { error: 'auth' }, 401);
    let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
    if (s.u.hash) { if (!eq(await pbkdf2(String(b.password || '').slice(0, 200), s.u.salt), s.u.hash)) return J(env, request, { error: 'credentials' }, 401); }
    else if (b.confirm !== 'DELETE') return J(env, request, { error: 'credentials' }, 401);
    await env.CONNECT_KV.delete('u:' + s.uh);
    await env.CONNECT_KV.delete('s:' + s.sh);
    await wipeMeta(env, s.uh);
    const sallaMerchant = await env.CONNECT_KV.get('salla_user:' + s.uh);
    if (sallaMerchant) {
      await env.CONNECT_KV.delete('salla_user:' + s.uh);
      await env.CONNECT_KV.delete('salla_owner:' + sallaMerchant);
      await env.CONNECT_KV.delete('salla:' + sallaMerchant);
      await env.CONNECT_KV.delete('salla_email:' + await sha(s.u.email));
    }
    { let c; do { const l = await env.CONNECT_KV.list({ prefix: 'l:', cursor: c }); for (const k of l.keys) { const v = await env.CONNECT_KV.get(k.name, 'json'); if (v && v.uh === s.uh) await env.CONNECT_KV.delete(k.name); } c = l.list_complete ? null : l.cursor; } while (c); }
    await env.CONNECT_KV.delete('i:' + s.uh);
    await env.CONNECT_KV.delete('ac:' + s.uh + ':' + new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10));
    for (const pre of ['p:', 'a:', 'k:', 'ac:', 'm:', 'ck:', 'rv:']) { let cur; do { const l = await env.CONNECT_KV.list({ prefix: pre + s.uh + ':', cursor: cur }); await Promise.all(l.keys.map(k => env.CONNECT_KV.delete(k.name))); cur = l.list_complete ? null : l.cursor; } while (cur); }
    return J(env, request, { ok: true });
  }
  return J(env, request, { error: 'not_found' }, 404);
}
