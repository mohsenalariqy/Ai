// Write-only secret box for platforms that have no OAuth (API keys, tokens).
// The browser sends the value once over HTTPS; it is AES-GCM encrypted at rest and is NEVER returned by any route.
import { J, session, limited } from './auth.mjs';

const PROVIDERS = ['tiktok', 'snapchat', 'google_ads', 'x', 'linkedin', 'threads', 'other'];
const hexBytes = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));
const b64 = u8 => btoa(String.fromCharCode(...new Uint8Array(u8)));
export async function encrypt(plain, keyHex) {
  const key = await crypto.subtle.importKey('raw', hexBytes(keyHex), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain))) };
}
export async function decrypt(rec, keyHex) {
  const un = x => Uint8Array.from(atob(x), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', hexBytes(keyHex), 'AES-GCM', false, ['decrypt']);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un(rec.iv) }, key, un(rec.ct)));
}

export async function handleSecrets(request, env, url) {
  const s = await session(env, request);
  if (!s) return J(env, request, { error: 'auth' }, 401);
  if (!env.TOKEN_ENC_KEY || !env.CONNECT_KV) return J(env, request, { error: 'not_configured' }, 503);
  const k = pr => 'k:' + s.uh + ':' + pr;
  if (url.pathname === '/api/secrets/list' && request.method === 'GET') {
    const l = await env.CONNECT_KV.list({ prefix: 'k:' + s.uh + ':' });
    const items = await Promise.all(l.keys.map(async x => { const m = await env.CONNECT_KV.get(x.name, 'json'); return m ? { provider: x.name.split(':')[2], saved_at: m.saved_at } : null; }));
    return J(env, request, { items: items.filter(Boolean) }); // names and dates only, never values
  }
  if (request.method !== 'POST') return J(env, request, { error: 'method' }, 405);
  if (await limited(env, request, 'sk', 30)) return J(env, request, { error: 'rate' }, 429);
  let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
  if (!PROVIDERS.includes(b.provider)) return J(env, request, { error: 'provider' }, 400);
  if (url.pathname === '/api/secrets/put') {
    const v = String(b.value || '').trim();
    if (v.length < 8 || v.length > 4096) return J(env, request, { error: 'value' }, 400);
    const e = await encrypt(v, env.TOKEN_ENC_KEY);
    await env.CONNECT_KV.put(k(b.provider), JSON.stringify({ ...e, saved_at: new Date().toISOString() }));
    return J(env, request, { ok: true, provider: b.provider });
  }
  if (url.pathname === '/api/secrets/delete') { await env.CONNECT_KV.delete(k(b.provider)); return J(env, request, { ok: true }); }
  return J(env, request, { error: 'not_found' }, 404);
}
