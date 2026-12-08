import { J, session, limited } from './auth.mjs';
import { dec } from './meta.mjs';
import { logEvent } from './posts.mjs';

const enc = new TextEncoder();
const hexBytes = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));
const b64 = u8 => btoa(String.fromCharCode(...new Uint8Array(u8)));
async function sha(s) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map(x => x.toString(16).padStart(2, '0')).join(''); }
async function encToken(plain, keyHex) {
  const key = await crypto.subtle.importKey('raw', hexBytes(keyHex), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
  return { iv: b64(iv), ct: b64(ct) };
}
export const emailKey = async email => 'salla_email:' + (await sha(String(email || '').trim().toLowerCase()));

async function refresh(env, merchant, rec) {
  const lock = 'salla_refresh_lock:' + merchant;
  const ticket = crypto.randomUUID();
  if (await env.CONNECT_KV.get(lock)) {
    for (let i = 0; i < 6; i++) {
      await new Promise(r => setTimeout(r, 500));
      const again = await env.CONNECT_KV.get('salla:' + merchant, 'json');
      if (again) { const p = JSON.parse(await dec(again, env.TOKEN_ENC_KEY)); if (p.expires_at > Date.now() + 60000) return p; }
    }
    throw new Error('refresh_locked');
  }
  await env.CONNECT_KV.put(lock, ticket, { expirationTtl: 30 });
  try {
    if ((await env.CONNECT_KV.get(lock)) !== ticket) throw new Error('refresh_locked');
    const r = await fetch(env.SALLA_TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'accept': 'application/json' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: env.SALLA_CLIENT_ID, client_secret: env.SALLA_CLIENT_SECRET, refresh_token: rec.refresh_token }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) { const e = new Error('refresh_failed'); e.detail = j.error || r.status; throw e; }
    const next = { ...rec, access_token: j.access_token, refresh_token: j.refresh_token || '', expires_at: Date.now() + Number(j.expires_in || 0) * 1000, refreshed_at: new Date().toISOString() };
    await env.CONNECT_KV.put('salla:' + merchant, JSON.stringify(await encToken(JSON.stringify(next), env.TOKEN_ENC_KEY)));
    return next;
  } finally { await env.CONNECT_KV.delete(lock); }
}

export async function readIdentity(env, accessToken, merchantHint = '') {
  let merchant = String(merchantHint || ''), owner_email = '', store = { name: '', domain: '' };
  try {
    const ui = await fetch(env.SALLA_USERINFO_URL, { headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' } });
    if (ui.ok) {
      const u = await ui.json();
      const d = u.data || u;
      merchant = merchant || String(d.id || d.merchant_id || d.store_id || '');
      owner_email = String(d.email || d.owner_email || d.user_email || '').trim().toLowerCase();
      store.name = (d.store && (d.store.name || '')) || d.name || store.name;
      store.domain = (d.store && (d.store.domain || d.store.url || '')) || store.domain;
    }
  } catch (e) {}
  try {
    const si = await api(env, accessToken, '/store/info');
    const d = si.data || {};
    merchant = merchant || String(d.id || '');
    owner_email = owner_email || String(d.email || '').trim().toLowerCase();
    store = { name: d.name || store.name || '', domain: d.domain || store.domain || '', username: d.username || '', plan: d.plan || '', type: d.type || '', status: d.status || '', currency: d.currency || '' };
  } catch (e) {}
  return { merchant, owner_email, store };
}

export async function tokenFor(env, merchant) {
  const encRec = await env.CONNECT_KV.get('salla:' + merchant, 'json');
  if (!encRec) return null;
  const rec = JSON.parse(await dec(encRec, env.TOKEN_ENC_KEY));
  if (rec.expires_at && rec.expires_at < Date.now() + 60000) {
    if (!rec.refresh_token) throw new Error('expired');
    return refresh(env, merchant, rec);
  }
  return rec;
}
async function api(env, token, path) {
  const r = await fetch('https://api.salla.dev/admin/v2' + path, { headers: { authorization: 'Bearer ' + token, accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error('salla_api'); e.status = r.status; e.detail = (j.error && (j.error.code + ' ' + j.error.message)) || r.status; throw e; }
  return j;
}
export async function bindEmail(env, email, merchant) { if (email) await env.CONNECT_KV.put(await emailKey(email), merchant); }
export async function unbindMerchant(env, merchant) {
  const uh = await env.CONNECT_KV.get('salla_owner:' + merchant);
  if (uh) await env.CONNECT_KV.delete('salla_user:' + uh);
  const rec = await env.CONNECT_KV.get('salla:' + merchant, 'json');
  if (rec) {
    try { const p = JSON.parse(await dec(rec, env.TOKEN_ENC_KEY)); if (p.owner_email) await env.CONNECT_KV.delete(await emailKey(p.owner_email)); } catch (e) {}
  }
  await env.CONNECT_KV.delete('salla:' + merchant);
  await env.CONNECT_KV.delete('salla_owner:' + merchant);
}
export async function merchantForUser(env, s) {
  let merchant = await env.CONNECT_KV.get('salla_user:' + s.uh);
  if (merchant) return merchant;
  merchant = await env.CONNECT_KV.get(await emailKey(s.u.email));
  if (!merchant) return null;
  // Safe auto-bind: the Salla account email returned by Salla equals this signed-in platform account email.
  await env.CONNECT_KV.put('salla_user:' + s.uh, merchant);
  await env.CONNECT_KV.put('salla_owner:' + merchant, s.uh);
  await logEvent(env, s.uh, 'salla_linked', merchant, 'user', 'connect');
  return merchant;
}
export async function handleSalla(request, env, url) {
  const s = await session(env, request);
  if (!s) return J(env, request, { error: 'auth' }, 401);
  const p = url.pathname;
  if (p === '/api/salla/status') {
    const merchant = await merchantForUser(env, s);
    if (!merchant) return J(env, request, { linked: false });
    try {
      const rec = await tokenFor(env, merchant);
      if (!rec) return J(env, request, { linked: false });
      return J(env, request, { linked: true, merchant, store: rec.store || {}, owner_email: rec.owner_email || null, scope: rec.scope || '', linked_at: rec.linked_at || null, expires_at: rec.expires_at || null });
    } catch (e) { return J(env, request, { linked: false, error: e.message === 'expired' ? 'expired' : 'refresh_failed' }, 409); }
  }
  if (p === '/api/salla/summary') {
    if (await limited(env, request, 'salla', 30)) return J(env, request, { error: 'rate' }, 429);
    const merchant = await merchantForUser(env, s);
    if (!merchant) return J(env, request, { linked: false }, 409);
    const rec = await tokenFor(env, merchant);
    if (!rec) return J(env, request, { linked: false }, 409);
    try {
      const [store, products, orders] = await Promise.all([
        api(env, rec.access_token, '/store/info'),
        api(env, rec.access_token, '/products?per_page=5&format=light'),
        api(env, rec.access_token, '/orders?per_page=5'),
      ]);
      return J(env, request, { linked: true, merchant, store: store.data || null, products: products.data || [], products_pagination: products.pagination || null, orders: orders.data || [], orders_pagination: orders.pagination || null });
    } catch (e) { return J(env, request, { error: 'salla_api', detail: String(e.detail || e.status || '').slice(0, 120) }, 502); }
  }
  if (p === '/api/salla/disconnect' && request.method === 'POST') {
    const merchant = await merchantForUser(env, s);
    if (merchant) { await unbindMerchant(env, merchant); await logEvent(env, s.uh, 'salla_disconnected', merchant, 'user', 'connect'); }
    return J(env, request, { ok: true });
  }
  return J(env, request, { error: 'not_found' }, 404);
}
