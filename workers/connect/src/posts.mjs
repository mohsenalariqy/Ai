// Content calendar with approval workflow: draft -> pending -> approved | rejected.
// "approved" = the user explicitly approved it. Only /api/meta/publish may move approved -> published.
import { J, session, limited } from './auth.mjs';

const PLATFORMS = ['facebook', 'instagram', 'tiktok', 'snapchat', 'threads', 'x', 'linkedin'];
const MAX_POSTS = 200;

// Pure transition rules (kept separate so they can be unit-tested).
export function applyAction(post, action) {
  const from = post.status;
  const allowed = {
    submit: { draft: 'pending' },
    approve: { pending: 'approved' },
    reject: { pending: 'rejected' },
    reopen: { rejected: 'draft', approved: 'draft', pending: 'draft', scheduled: 'draft' },
    // schedule is only offered when the user's mode is 'auto' (checked by the caller with publishMode()).
    schedule: { draft: 'scheduled', pending: 'scheduled', approved: 'scheduled' },
  };
  const to = allowed[action] && allowed[action][from];
  if (!to) return null;
  return { ...post, status: to };
}
// Publishing mode, computed on the server only. Organic posts only; paid/sponsored never auto-publish.
// manual: every post needs the user's explicit approval. trial: first 7 days after signup, or after a
// client/brand-specific trial start when one is recorded (manual).
// auto: only after the user's one-time consent, after the trial week, and while not paused.
export const TRIAL_MS = 7 * 864e5;
export function publishMode(u, now = Date.now()) {
  if (!u || !u.autopilot_consent_at || u.autopilot_paused) return 'manual';
  const start = Date.parse(u.autopilot_trial_started_at || u.created || '') || now;
  return now < start + TRIAL_MS ? 'trial' : 'auto';
}
export const DAILY_AUTO_CAP = 3;
export function canAutoPublish(post, now = Date.now()) {
  return Boolean(post) && post.status === 'scheduled' && (post.kind || 'organic') === 'organic' && post.platform === 'facebook' && Boolean(post.text) && Number(post.when) > 0 && Number(post.when) <= now;
}
export function canPublish(post) { return Boolean(post) && post.status === 'approved' && post.platform === 'facebook' && Boolean(post.text); }
export function applyEdit(post, patch) {
  const next = { ...post };
  if (typeof patch.text === 'string') next.text = patch.text.trim().slice(0, 2000);
  if (patch.when !== undefined) next.when = patch.when ? Number(patch.when) : null;
  if (patch.media_url !== undefined) {
    const u = String(patch.media_url || '').trim();
    if (u && !/^https:\/\//i.test(u)) throw new Error('media_url');
    next.media_url = u || null;
  }
  // Any edit after submission or approval invalidates it: back to draft.
  if (post.status !== 'draft') next.status = 'draft';
  return next;
}

const EVENT = { submit: 'post_submitted', approve: 'post_approved', reject: 'post_rejected', schedule: 'post_scheduled_auto' };

export async function logEvent(env, uh, type, detail, actor = 'user', source = 'calendar') {
  const ts = Date.now();
  const r = Array.from(crypto.getRandomValues(new Uint8Array(3))).map(b => b.toString(16).padStart(2, '0')).join('');
  await env.CONNECT_KV.put('a:' + uh + ':' + String(ts).padStart(14, '0') + ':' + r, JSON.stringify({ ts, type, count: 1, actor, source, detail: String(detail || '').slice(0, 120) }));
}
async function listPosts(env, uh) {
  const l = await env.CONNECT_KV.list({ prefix: 'p:' + uh + ':', limit: 1000 });
  const posts = (await Promise.all(l.keys.map(k => env.CONNECT_KV.get(k.name, 'json')))).filter(Boolean);
  return posts.sort((a, b) => (a.when || a.created) - (b.when || b.created));
}

export async function handlePosts(request, env, url) {
  const s = await session(env, request);
  if (!s) return J(env, request, { error: 'auth' }, 401);
  const p = url.pathname;
  const key = id => 'p:' + s.uh + ':' + id;
  if (p === '/api/posts' && request.method === 'GET') {
    return J(env, request, { posts: await listPosts(env, s.uh) });
  }
  if (request.method !== 'POST') return J(env, request, { error: 'method' }, 405);
  if (await limited(env, request, 'po', 120)) return J(env, request, { error: 'rate' }, 429);
  let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }

  if (p === '/api/posts/create') {
    const text = String(b.text || '').trim().slice(0, 2000);
    if (!text) return J(env, request, { error: 'empty' }, 400);
    if (!PLATFORMS.includes(b.platform)) return J(env, request, { error: 'platform' }, 400);
    if (b.kind !== undefined && b.kind !== 'organic') return J(env, request, { error: 'paid_not_supported' }, 400); // paid/sponsored posts are never created or published here
    if ((await listPosts(env, s.uh)).length >= MAX_POSTS) return J(env, request, { error: 'limit' }, 429);
    const mediaUrl = String(b.media_url || '').trim();
    if (mediaUrl && !/^https:\/\//i.test(mediaUrl)) return J(env, request, { error: 'media_url' }, 400);
    const id = Date.now().toString(36) + Array.from(crypto.getRandomValues(new Uint8Array(3))).map(x => x.toString(16).padStart(2, '0')).join('');
    const post = { id, platform: b.platform, text, when: b.when ? Number(b.when) : null, media_url: mediaUrl || null, kind: 'organic', source: b.source === 'onboarding' ? 'onboarding' : undefined, status: 'draft', created: Date.now(), updated: Date.now() };
    await env.CONNECT_KV.put(key(id), JSON.stringify(post));
    await logEvent(env, s.uh, 'post_drafted', b.platform);
    return J(env, request, { post });
  }
  const id = String(b.id || '');
  const cur = id && await env.CONNECT_KV.get(key(id), 'json');
  if (!cur) return J(env, request, { error: 'not_found' }, 404);

  if (p === '/api/posts/update') {
    if (cur.status === 'published') return J(env, request, { error: 'published' }, 409);
    let next; try { next = applyEdit(cur, b); } catch (e) { return J(env, request, { error: e.message === 'media_url' ? 'media_url' : 'bad' }, 400); } if (!next.text) return J(env, request, { error: 'empty' }, 400);
    next.updated = Date.now();
    await env.CONNECT_KV.put(key(id), JSON.stringify(next));
    return J(env, request, { post: next });
  }
  if (p === '/api/posts/action') {
    if (cur.status === 'published' && b.action !== 'delete') return J(env, request, { error: 'published' }, 409);
    if (b.action === 'delete') { await env.CONNECT_KV.delete(key(id)); return J(env, request, { ok: true }); }
    if (b.action === 'schedule') {
      if (publishMode(s.u) !== 'auto') return J(env, request, { error: 'autopilot_off', mode: publishMode(s.u) }, 409);
      if (!(Number(cur.when) > Date.now())) return J(env, request, { error: 'need_future_time' }, 400);
      if ((cur.kind || 'organic') !== 'organic') return J(env, request, { error: 'paid_needs_approval' }, 409);
    }
    const next = applyAction(cur, b.action);
    if (!next) return J(env, request, { error: 'transition', from: cur.status }, 409);
    next.updated = Date.now();
    await env.CONNECT_KV.put(key(id), JSON.stringify(next));
    if (EVENT[b.action]) await logEvent(env, s.uh, EVENT[b.action], cur.platform);
    return J(env, request, { post: next });
  }
  return J(env, request, { error: 'not_found' }, 404);
}
