// Meta (Facebook/Instagram) linking, per signed-in user. Inactive until the
// META_APP_ID and META_APP_SECRET Worker secrets (and TOKEN_ENC_KEY) are set.
// Tokens are stored AES-GCM encrypted under meta:<userhash>; the secret never leaves the server.
import { J, session, limited } from './auth.mjs';
import { canPublish, logEvent } from './posts.mjs';

const b64 = u8 => btoa(String.fromCharCode(...new Uint8Array(u8)));
const hexBytes = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));
async function enc(plain, keyHex) {
  const key = await crypto.subtle.importKey('raw', hexBytes(keyHex), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
  return { iv: b64(iv), ct: b64(ct) };
}
export async function dec(rec, keyHex) {
  const un = x => Uint8Array.from(atob(x), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', hexBytes(keyHex), 'AES-GCM', false, ['decrypt']);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un(rec.iv) }, key, un(rec.ct)));
}
export async function wipeMeta(env, uh) {
  const mm = await env.CONNECT_KV.get('metameta:' + uh, 'json');
  if (mm && mm.fbid) await env.CONNECT_KV.delete('mu:' + mm.fbid);
  await env.CONNECT_KV.delete('meta:' + uh);
  await env.CONNECT_KV.delete('metameta:' + uh);
}
const b64urlBytes = x => Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((x.length + 3) % 4)), c => c.charCodeAt(0));
// Verify a Meta signed_request (HMAC-SHA256 of the payload with the App Secret). Returns the payload or null.
export async function verifySigned(signed, secret) {
  try {
    const [sig, payload] = String(signed || '').split('.');
    if (!sig || !payload) return null;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('HMAC', key, b64urlBytes(sig), new TextEncoder().encode(payload));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(b64urlBytes(payload)));
    return data.algorithm && String(data.algorithm).toUpperCase() !== 'HMAC-SHA256' ? null : data;
  } catch (e) { return null; }
}
export async function metaHooks(request, env, url) {
  if (request.method !== 'POST' || !env.META_APP_SECRET || !env.CONNECT_KV) return new Response('no', { status: 400 });
  const form = await request.formData().catch(() => null);
  const data = form && await verifySigned(form.get('signed_request'), env.META_APP_SECRET);
  if (!data || !data.user_id) return new Response('bad signature', { status: 400 });
  const uh = await env.CONNECT_KV.get('mu:' + data.user_id);
  if (uh) await wipeMeta(env, uh);
  if (url.pathname === '/meta/data-deletion') {
    const code = crypto.randomUUID();
    return Response.json({ url: (env.PAGES_CONNECT || '').replace('connect.html', 'delete.html') + '?code=' + code, confirmation_code: code });
  }
  return new Response('ok', { status: 200 });
}
export const ready = env => Boolean(env.META_APP_ID && env.META_APP_SECRET && env.TOKEN_ENC_KEY && env.CONNECT_KV);
export const ver = env => env.META_GRAPH_VERSION || 'v21.0'; // verify against the app's dashboard version
const cb = env => env.META_CALLBACK_URL || 'https://connect.itmamsa3.workers.dev/meta/callback';

async function listPages(env, user, uh) {
  const g = 'https://graph.facebook.com/' + ver(env);
  const r = await fetch(g + '/me/accounts?fields=id,name&limit=100', { headers: { Authorization: 'Bearer ' + user } });
  if (!r.ok) {
    const er = await r.json().catch(() => ({}));
    await logEvent(env, uh, 'meta_pages_failed', String((er.error && (er.error.code + ' ' + er.error.message)) || r.status).slice(0, 120), 'user', 'meta');
    const e = new Error('pages'); e.meta = er.error || {}; e.status = r.status; throw e;
  }
  const pages = ((await r.json()).data || []);
  // FLB asset grants can omit selected Pages from /me/accounts. Recover granted IDs from debug_token, then address each Page directly. App secret stays server-side.
  try {
    const dbg = await fetch(g + '/debug_token?input_token=' + encodeURIComponent(user), { headers: { Authorization: 'Bearer ' + env.META_APP_ID + '|' + env.META_APP_SECRET } });
    const dj = dbg.ok ? (await dbg.json()).data : null;
    const ids = new Set();
    const scopes = [];
    for (const gr of ((dj && dj.granular_scopes) || [])) if (String(gr.scope || '').startsWith('pages_')) { scopes.push(String(gr.scope) + ':' + String((gr.target_ids || []).length)); for (const id of (gr.target_ids || [])) ids.add(String(id)); }
    await logEvent(env, uh, 'meta_pages_debug', scopes.join(' | ') || 'no page target ids', 'user', 'meta');
    const have = new Set(pages.map(x => String(x.id)));
    const added = [];
    const missed = [];
    for (const id of ids) {
      if (have.has(id)) continue;
      const pr = await fetch(g + '/' + encodeURIComponent(id) + '?fields=id,name', { headers: { Authorization: 'Bearer ' + user } });
      if (pr.ok) { const pg = await pr.json(); if (pg && pg.id && pg.name) { pages.push({ id: String(pg.id), name: String(pg.name) }); have.add(String(pg.id)); added.push(String(pg.name)); } }
      else { const pe = await pr.json().catch(() => ({})); missed.push(String((pe.error && (pe.error.code + ' ' + pe.error.message)) || pr.status).slice(0, 80)); }
    }
    if (missed.length) await logEvent(env, uh, 'meta_pages_direct_failed', missed.join(' | '), 'user', 'meta');
    if (added.length) await logEvent(env, uh, 'meta_pages_recovered', added.join(' | '), 'user', 'meta');
  } catch (e) { /* Keep the API list if token debugging is unavailable. */ }
  return pages;
}

export async function handleMeta(request, env, url) {
  const s = await session(env, request);
  if (!s) return J(env, request, { error: 'auth' }, 401);
  const p = url.pathname;
  if (p === '/api/meta/status') {
    const rec = await env.CONNECT_KV.get('metameta:' + s.uh, 'json');
    const left = rec && rec.expires_at ? rec.expires_at - Date.now() : null;
    return J(env, request, { configured: ready(env), linked: Boolean(rec), name: rec ? rec.name : null, linked_at: rec ? rec.linked_at : null, expires_at: rec ? rec.expires_at || null : null, needs_relink: left !== null && left < 7 * 864e5 });
  }
  if (request.method !== 'POST' && !(p === '/api/meta/pages' && request.method === 'GET')) return J(env, request, { error: 'method' }, 405);
  if (p === '/api/meta/start') {
    if (!ready(env)) return J(env, request, { error: 'not_configured' }, 503);
    if (await limited(env, request, 'ms', 20)) return J(env, request, { error: 'rate' }, 429);
    const state = crypto.randomUUID();
    await env.CONNECT_KV.put('mstate:' + state, s.uh, { expirationTtl: 600 });
    const q = new URLSearchParams({ client_id: env.META_APP_ID, redirect_uri: cb(env), state, response_type: 'code' });
    // Facebook Login for Business uses a configuration ID instead of scopes (set META_CONFIG_ID in wrangler.toml once created).
    if (env.META_CONFIG_ID) q.set('config_id', env.META_CONFIG_ID); else q.set('scope', env.META_SCOPES || 'public_profile');
    return J(env, request, { url: 'https://www.facebook.com/' + ver(env) + '/dialog/oauth?' + q });
  }
  if (p === '/api/meta/finish') {
    let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
    const k = 'mpend:' + String(b.c || '');
    const pend = await env.CONNECT_KV.get(k, 'json');
    await env.CONNECT_KV.delete(k); // single use, even on mismatch
    if (!pend || pend.uh !== s.uh) return J(env, request, { error: 'session_mismatch' }, 403);
    await env.CONNECT_KV.put('meta:' + s.uh, JSON.stringify(pend.tok));
    await env.CONNECT_KV.put('metameta:' + s.uh, JSON.stringify({ name: pend.name, fbid: pend.fbid, linked_at: new Date().toISOString(), expires_at: pend.expires_at }));
    if (pend.fbid) await env.CONNECT_KV.put('mu:' + pend.fbid, s.uh);
    try { const user = JSON.parse(await dec(pend.tok, env.TOKEN_ENC_KEY)).access_token; const pages = await listPages(env, user, s.uh); await logEvent(env, s.uh, 'meta_pages_listed', pages.map(x => x.name).join(' | '), 'user', 'meta'); } catch (e) {}
    return J(env, request, { ok: true, name: pend.name });
  }
  if (p === '/api/meta/disconnect') {
    await wipeMeta(env, s.uh);
    { const l = await env.CONNECT_KV.list({ prefix: 'p:' + s.uh + ':', limit: 1000 }); for (const k of l.keys) { const x = await env.CONNECT_KV.get(k.name, 'json'); if (x && x.status === 'scheduled') await env.CONNECT_KV.put(k.name, JSON.stringify({ ...x, status: 'draft', auto_note: 'not_linked', updated: Date.now() })); } }
    return J(env, request, { ok: true });
  }
  if (p === '/api/meta/pages' || p === '/api/meta/publish') {
    if (!ready(env)) return J(env, request, { error: 'not_configured' }, 503);
    const rec = await env.CONNECT_KV.get('meta:' + s.uh, 'json');
    if (!rec) return J(env, request, { error: 'not_linked' }, 409);
    let user; try { user = JSON.parse(await dec(rec, env.TOKEN_ENC_KEY)).access_token; } catch (e) { return J(env, request, { error: 'token' }, 500); }
    let pages; try { pages = await listPages(env, user, s.uh); } catch (e) { if (e.meta && e.meta.code === 190) return J(env, request, { error: 'relink' }, 401); return J(env, request, { error: 'pages_permission', hint: 'pages_show_list' }, 403); }
    if (p === '/api/meta/pages') { await logEvent(env, s.uh, 'meta_pages_listed', pages.map(x => x.name).join(' | '), 'user', 'meta'); return J(env, request, { pages: pages.map(x => ({ id: x.id, name: x.name })) }); }
    // Publish ONE already-approved post. Never publishes anything else.
    if (await limited(env, request, 'mp', 20)) return J(env, request, { error: 'rate' }, 429);
    let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
    const key = 'p:' + s.uh + ':' + String(b.id || '');
    const post = await env.CONNECT_KV.get(key, 'json');
    if (!post) return J(env, request, { error: 'not_found' }, 404);
    await logEvent(env, s.uh, 'meta_publish_attempt', (b.dry_run ? 'dry_run ' : 'publish ') + post.id, 'user', 'meta');
    if (!canPublish(post)) return J(env, request, { error: 'not_publishable', status: post.status, platform: post.platform }, 409);
    const page = pages.find(x => x.id === String(b.page_id || (pages.length === 1 ? pages[0].id : '')));
    if (!page) return J(env, request, { error: 'choose_page', pages: pages.map(x => ({ id: x.id, name: x.name })) }, 409);
    const pt = await fetch(g + '/' + page.id + '?fields=access_token', { headers: { Authorization: 'Bearer ' + user } });
    const ptok = pt.ok ? (await pt.json()).access_token : null;
    if (!ptok) return J(env, request, { error: 'page_token' }, 403);
    if (b.dry_run) return J(env, request, { ok: true, dry_run: true, page: page.name });
    { const claim = crypto.randomUUID(); await env.CONNECT_KV.put(key, JSON.stringify({ ...post, status: 'publishing', claim, claim_at: Date.now() })); const mine = await env.CONNECT_KV.get(key, 'json'); if (!mine || mine.claim !== claim) return J(env, request, { error: 'in_progress' }, 409); }
    const pub = await fetch(g + '/' + page.id + '/feed', { method: 'POST', headers: { Authorization: 'Bearer ' + ptok, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ message: post.text }) });
    const out = await pub.json().catch(() => ({}));
    if (!pub.ok || !out.id) { await env.CONNECT_KV.put(key, JSON.stringify({ ...post, status: 'approved' })); return J(env, request, { error: 'publish_failed', code: out.error && out.error.code }, 502); }
    const done = { ...post, status: 'published', remote_id: out.id, page: page.name, published_at: Date.now(), updated: Date.now() };
    await env.CONNECT_KV.put(key, JSON.stringify(done));
    await logEvent(env, s.uh, 'post_published', 'facebook');
    return J(env, request, { post: done });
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
  // Exchange for a long-lived token. If this fails we do NOT keep the short token (it dies in ~1-2h): fail clearly.
  let t2; try { t2 = await fetch(g + '/oauth/access_token?' + new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, fb_exchange_token: tok.access_token })); } catch (e) { return back('failed'); }
  if (!t2.ok) return back('failed');
  const lj = await t2.json().catch(() => ({})); if (!lj.access_token) return back('failed');
  tok = lj;
  let name = '', fbid = '';
  try { const me = await fetch(g + '/me?fields=id,name', { headers: { Authorization: 'Bearer ' + tok.access_token } }); if (me.ok) { const j = await me.json(); name = j.name || ''; fbid = j.id || ''; } } catch (e) {}
  const payload = JSON.stringify({ access_token: tok.access_token, expires_at: tok.expires_in ? Date.now() + Number(tok.expires_in) * 1000 : null });
  // The browser returning here has no session header (top-level redirect), so we cannot prove who it is.
  // Park the encrypted token and let the signed-in browser claim it via /api/meta/finish (checks session == starter).
  const c = crypto.randomUUID();
  await env.CONNECT_KV.put('mpend:' + c, JSON.stringify({ uh, tok: await enc(payload, env.TOKEN_ENC_KEY), name, fbid, expires_at: tok.expires_in ? Date.now() + Number(tok.expires_in) * 1000 : null }), { expirationTtl: 600 });
  const bk = new URL(env.PAGES_CONNECT); bk.searchParams.set('meta', 'pending'); bk.searchParams.set('c', c);
  return Response.redirect(bk.toString(), 302);

}
