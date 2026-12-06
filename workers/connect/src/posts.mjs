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
    reopen: { rejected: 'draft', approved: 'draft', pending: 'draft' },
  };
  const to = allowed[action] && allowed[action][from];
  if (!to) return null;
  return { ...post, status: to };
}
export function canPublish(post) { return Boolean(post) && post.status === 'approved' && post.platform === 'facebook' && Boolean(post.text); }
export function applyEdit(post, patch) {
  const next = { ...post };
  if (typeof patch.text === 'string') next.text = patch.text.trim().slice(0, 2000);
  if (patch.when !== undefined) next.when = patch.when ? Number(patch.when) : null;
  // Any edit after submission or approval invalidates it: back to draft.
  if (post.status !== 'draft') next.status = 'draft';
  return next;
}

const EVENT = { submit: 'post_submitted', approve: 'post_approved', reject: 'post_rejected' };

export async function logEvent(env, uh, type, detail) {
  const ts = Date.now();
  const r = Array.from(crypto.getRandomValues(new Uint8Array(3))).map(b => b.toString(16).padStart(2, '0')).join('');
  await env.CONNECT_KV.put('a:' + uh + ':' + String(ts).padStart(14, '0') + ':' + r, JSON.stringify({ ts, type, count: 1, actor: 'user', source: 'calendar', detail: String(detail || '').slice(0, 120) }));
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
    if ((await listPosts(env, s.uh)).length >= MAX_POSTS) return J(env, request, { error: 'limit' }, 429);
    const id = Date.now().toString(36) + Array.from(crypto.getRandomValues(new Uint8Array(3))).map(x => x.toString(16).padStart(2, '0')).join('');
    const post = { id, platform: b.platform, text, when: b.when ? Number(b.when) : null, status: 'draft', created: Date.now(), updated: Date.now() };
    await env.CONNECT_KV.put(key(id), JSON.stringify(post));
    await logEvent(env, s.uh, 'post_drafted', b.platform);
    return J(env, request, { post });
  }
  const id = String(b.id || '');
  const cur = id && await env.CONNECT_KV.get(key(id), 'json');
  if (!cur) return J(env, request, { error: 'not_found' }, 404);

  if (p === '/api/posts/update') {
    if (cur.status === 'published') return J(env, request, { error: 'published' }, 409);
    const next = applyEdit(cur, b); if (!next.text) return J(env, request, { error: 'empty' }, 400);
    next.updated = Date.now();
    await env.CONNECT_KV.put(key(id), JSON.stringify(next));
    return J(env, request, { post: next });
  }
  if (p === '/api/posts/action') {
    if (cur.status === 'published' && b.action !== 'delete') return J(env, request, { error: 'published' }, 409);
    if (b.action === 'delete') { await env.CONNECT_KV.delete(key(id)); return J(env, request, { ok: true }); }
    const next = applyAction(cur, b.action);
    if (!next) return J(env, request, { error: 'transition', from: cur.status }, 409);
    next.updated = Date.now();
    await env.CONNECT_KV.put(key(id), JSON.stringify(next));
    if (EVENT[b.action]) await logEvent(env, s.uh, EVENT[b.action], cur.platform);
    return J(env, request, { post: next });
  }
  return J(env, request, { error: 'not_found' }, 404);
}
