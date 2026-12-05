// Meta (Facebook/Instagram) linking, per signed-in user. Inactive until the
// META_APP_ID and META_APP_SECRET Worker secrets (and TOKEN_ENC_KEY) are set.
// Tokens are stored AES-GCM encrypted under meta:<userhash>; the secret never leaves the server.
import { J, session, limited } from './auth.mjs';

const b64 = u8 => btoa(String.fromCharCode(...new Uint8Array(u8)));
const hexBytes = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));
async function enc(plain, keyHex) {
  const key = await crypto.subtle.importKey('raw', hexBytes(keyHex), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
  return { iv: b64(iv), ct: b64(ct) };
}
const ready = env => Boolean(env.META_APP_ID && env.META_APP_SECRET && env.TOKEN_ENC_KEY && env.CONNECT_KV);
const ver = env => env.META_GRAPH_VERSION || 'v21.0'; // verify against the app's dashboard version
const cb = env => env.META_CALLBACK_URL || 'https://connect.itmamsa3.workers.dev/meta/callback';

export async function handleMeta(request, env, url) {
  const s = await session(env, request);
  if (!s) return J(env, request, { error: 'auth' }, 401);
  const p = url.pathname;
  if (p === '/api/meta/status') {
    const rec = await env.CONNECT_KV.get('metameta:' + s.uh, 'json');
    return J(env, request, { configured: ready(env), linked: Boolean(rec), name: rec ? rec.name : null, linked_at: rec ? rec.linked_at : null });
  }
  if (request.method !== 'POST') return J(env, request, { error: 'method' }, 405);
  if (p === '/api/meta/start') {
    if (!ready(env)) return J(env, request, { error: 'not_configured' }, 503);
    if (await limited(env, request, 'ms', 20)) return J(env, request, { error: 'rate' }, 429);
    const state = crypto.randomUUID();
    await env.CONNECT_KV.put('mstate:' + state, s.uh, { expirationTtl: 600 });
    const q = new URLSearchParams({ client_id: env.META_APP_ID, redirect_uri: cb(env), state, response_type: 'code', scope: env.META_SCOPES || 'public_profile' });
    return J(env, request, { url: 'https://www.facebook.com/' + ver(env) + '/dialog/oauth?' + q });
  }
  if (p === '/api/meta/disconnect') {
    await env.CONNECT_KV.delete('meta:' + s.uh);
    await env.CONNECT_KV.delete('metameta:' + s.uh);
    return J(env, request, { ok: true });
  }
  return J(env, request, { error: 'not_found' }, 404);
}

export async function metaCallback(request, env, url, page) {
  const back = (q) => { const b = new URL(env.PAGES_CONNECT); b.searchParams.set('meta', q); return Response.redirect(b.toString(), 302); };
  if (!ready(env)) return back('unavailable');
  const code = url.searchParams.get('code'), state = url.searchParams.get('state') || '';
  const uh = state && await env.CONNECT_KV.get('mstate:' + state);
  if (state) await env.CONNECT_KV.delete('mstate:' + state);
  if (!code || !uh) return back('failed');
  const g = 'https://graph.facebook.com/' + ver(env);
  const t1 = await fetch(g + '/oauth/access_token?' + new URLSearchParams({ client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, redirect_uri: cb(env), code }));
  if (!t1.ok) return back('failed');
  let tok = await t1.json(); if (!tok.access_token) return back('failed');
  // Upgrade to a long-lived token (best effort).
  try {
    const t2 = await fetch(g + '/oauth/access_token?' + new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, fb_exchange_token: tok.access_token }));
    if (t2.ok) { const j = await t2.json(); if (j.access_token) tok = j; }
  } catch (e) { /* keep short-lived token */ }
  let name = '';
  try { const me = await fetch(g + '/me?fields=id,name', { headers: { Authorization: 'Bearer ' + tok.access_token } }); if (me.ok) name = (await me.json()).name || ''; } catch (e) {}
  const payload = JSON.stringify({ access_token: tok.access_token, expires_at: tok.expires_in ? Date.now() + Number(tok.expires_in) * 1000 : null });
  await env.CONNECT_KV.put('meta:' + uh, JSON.stringify(await enc(payload, env.TOKEN_ENC_KEY)));
  await env.CONNECT_KV.put('metameta:' + uh, JSON.stringify({ name, linked_at: new Date().toISOString() }));
  return back('ok');
}
