// Autopilot for ORGANIC posts only. Rules (product decision by the owner):
//  - first 7 days after signup, or after a recorded client/brand trial start: every post needs the user's explicit approval (mode 'trial');
//  - after that, and only if the user gave one-time consent at signup/settings, scheduled organic Facebook posts publish themselves;
//  - paid/sponsored content has no automatic path at all; the user can pause at any time; every automatic post is logged; daily cap applies.
import { J, session, limited } from './auth.mjs';
import { publishMode, canAutoPublish, TRIAL_MS, DAILY_AUTO_CAP, logEvent } from './posts.mjs';
import { dec, ready, ver } from './meta.mjs';

const dayKey = t => new Date(t + 3 * 3600e3).toISOString().slice(0, 10);

export function statusOf(u, now = Date.now(), usedToday = 0) {
  const start = Date.parse(u.autopilot_trial_started_at || u.created || '') || now;
  return { mode: publishMode(u, now), consent: Boolean(u.autopilot_consent_at), paused: Boolean(u.autopilot_paused), trial_ends: start + TRIAL_MS, cap: DAILY_AUTO_CAP, used_today: usedToday, page_id: u.autopilot_page_id || null };
}
async function usedToday(env, uh, now) {
  const v = await env.CONNECT_KV.get('ac:' + uh + ':' + dayKey(now));
  return Number(v || 0);
}
async function setUser(env, uh, patch) {
  const u = await env.CONNECT_KV.get('u:' + uh, 'json'); if (!u) return null;
  const n = { ...u, ...patch }; await env.CONNECT_KV.put('u:' + uh, JSON.stringify(n)); return n;
}
async function revertScheduled(env, uh, reason) {
  const l = await env.CONNECT_KV.list({ prefix: 'p:' + uh + ':', limit: 1000 });
  for (const k of l.keys) {
    const p = await env.CONNECT_KV.get(k.name, 'json');
    if (p && p.status === 'scheduled') await env.CONNECT_KV.put(k.name, JSON.stringify({ ...p, status: 'draft', auto_note: reason, updated: Date.now() }));
  }
}

export async function handleAutopilot(request, env, url) {
  const s = await session(env, request);
  if (!s) return J(env, request, { error: 'auth' }, 401);
  const p = url.pathname, now = Date.now();
  if (p === '/api/autopilot/status') return J(env, request, statusOf(s.u, now, await usedToday(env, s.uh, now)));
  if (request.method !== 'POST') return J(env, request, { error: 'method' }, 405);
  if (await limited(env, request, 'ap', 60)) return J(env, request, { error: 'rate' }, 429);
  let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
  if (p === '/api/autopilot/consent') {
    if (b.consent !== true) return J(env, request, { error: 'consent' }, 400);
    const u = await setUser(env, s.uh, { autopilot_consent_at: new Date().toISOString(), autopilot_paused: false });
    await logEvent(env, s.uh, 'autopilot_consented', '', 'user', 'settings');
    return J(env, request, statusOf(u, now, await usedToday(env, s.uh, now)));
  }
  if (p === '/api/autopilot/pause') {
    const paused = b.paused !== false;
    const u = await setUser(env, s.uh, { autopilot_paused: paused });
    if (paused) await revertScheduled(env, s.uh, 'paused_by_user');
    await logEvent(env, s.uh, paused ? 'autopilot_paused' : 'autopilot_resumed', '', 'user', 'settings');
    return J(env, request, statusOf(u, now, await usedToday(env, s.uh, now)));
  }
  if (p === '/api/autopilot/revoke') {
    const u = await setUser(env, s.uh, { autopilot_consent_at: null, autopilot_paused: false });
    await revertScheduled(env, s.uh, 'consent_revoked');
    await logEvent(env, s.uh, 'autopilot_revoked', '', 'user', 'settings');
    return J(env, request, statusOf(u, now, await usedToday(env, s.uh, now)));
  }
  if (p === '/api/autopilot/page') {
    const id = String(b.page_id || '').replace(/[^0-9]/g, '').slice(0, 30);
    if (!id) return J(env, request, { error: 'bad' }, 400);
    const u = await setUser(env, s.uh, { autopilot_page_id: id });
    return J(env, request, statusOf(u, now, await usedToday(env, s.uh, now)));
  }
  return J(env, request, { error: 'not_found' }, 404);
}

// Cron: publish due scheduled organic posts for users in 'auto' mode. Failures revert the post to draft with the reason (no silent retries).
export async function runAutopilot(env, now = Date.now()) {
  if (!ready(env)) return { skipped: 'not_configured' };
  let cur, users = 0, published = 0, failed = 0;
  do {
    const l = await env.CONNECT_KV.list({ prefix: 'u:', cursor: cur, limit: 500 });
    for (const k of l.keys) {
      const uh = k.name.slice(2);
      const u = await env.CONNECT_KV.get(k.name, 'json');
      if (!u || publishMode(u, now) !== 'auto') continue;
      users++;
      { const lk = 'lk:' + uh, tk = crypto.randomUUID(); if (await env.CONNECT_KV.get(lk)) continue; await env.CONNECT_KV.put(lk, tk, { expirationTtl: 60 }); if ((await env.CONNECT_KV.get(lk)) !== tk) continue; }
      const pl = await env.CONNECT_KV.list({ prefix: 'p:' + uh + ':', limit: 1000 });
      const due = [];
      for (const pk of pl.keys) { const post = await env.CONNECT_KV.get(pk.name, 'json'); if (canAutoPublish(post, now)) due.push([pk.name, post]); }
      if (!due.length) continue;
      due.sort((a, b) => a[1].when - b[1].when);
      let used = await usedToday(env, uh, now);
      const fail = async (key, post, why) => { failed++; await env.CONNECT_KV.put(key, JSON.stringify({ ...post, claim: undefined, status: 'draft', auto_note: why, updated: Date.now() })); await logEvent(env, uh, 'post_auto_failed', why, 'agent', 'autopilot'); };
      const rec = await env.CONNECT_KV.get('meta:' + uh, 'json');
      let userTok = null;
      if (rec) { try { userTok = JSON.parse(await dec(rec, env.TOKEN_ENC_KEY)).access_token; } catch (e) {} }
      const g = 'https://graph.facebook.com/' + ver(env);
      for (const [key, post] of due) {
        if (used >= DAILY_AUTO_CAP) break; // leave it scheduled for tomorrow
        if (!userTok) { await fail(key, post, 'not_linked'); continue; }
        let pageId = u.autopilot_page_id;
        if (!pageId) { await fail(key, post, 'choose_page'); continue; }
        // Claim before publishing so an overlapping run skips this post (read-after-write check).
        const claim = crypto.randomUUID();
        await env.CONNECT_KV.put(key, JSON.stringify({ ...post, status: 'publishing', claim, claim_at: Date.now(), updated: Date.now() }));
        const mine = await env.CONNECT_KV.get(key, 'json');
        if (!mine || mine.claim !== claim) continue;
        const pt = await fetch(g + '/' + pageId + '?fields=access_token', { headers: { Authorization: 'Bearer ' + userTok } });
        const ptok = pt.ok ? (await pt.json().catch(() => ({}))).access_token : null;
        if (!ptok) { await fail(key, post, 'page_token'); continue; }
        const pub = await fetch(g + '/' + pageId + '/feed', { method: 'POST', headers: { Authorization: 'Bearer ' + ptok, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ message: post.text }) });
        const out = await pub.json().catch(() => ({}));
        if (!pub.ok || !out.id) { await fail(key, post, 'publish_failed_' + ((out.error && out.error.code) || pub.status)); continue; }
        used++; published++;
        await env.CONNECT_KV.put('ac:' + uh + ':' + dayKey(now), String(used), { expirationTtl: 172800 });
        await env.CONNECT_KV.put(key, JSON.stringify({ ...post, claim: undefined, status: 'published', remote_id: out.id, auto: true, published_at: Date.now(), updated: Date.now() }));
        await logEvent(env, uh, 'post_published_auto', 'facebook', 'agent', 'autopilot');
      }
    }
    cur = l.list_complete ? null : l.cursor;
  } while (cur);
  return { users, published, failed };
}
