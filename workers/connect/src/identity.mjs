// Project identity memory: one record per user (name, palette, tone, logo spec, landing copy). Plain data, no secrets.
import { J, session, limited } from './auth.mjs';
const S = (v, n) => String(v == null ? '' : v).slice(0, n);
const HEX = /^#[0-9a-fA-F]{6}$/;
export function cleanIdentity(b) {
  const pal = b.palette || {};
  const col = (k, d) => (HEX.test(pal[k]) ? pal[k] : d);
  const L = b.landing || {};
  return {
    name: S(b.name, 60), tagline: S(b.tagline, 120), sector: S(b.sector, 80), audience: S(b.audience, 160), tone: S(b.tone, 200),
    palette: { primary: col('primary', '#2e7cf6'), secondary: col('secondary', '#0a0e14'), accent: col('accent', '#22c55e'), bg: col('bg', '#0a0e14'), ink: col('ink', '#e8edf5') },
    logo: { shape: ['circle', 'rounded', 'hex'].includes(b.logo && b.logo.shape) ? b.logo.shape : 'rounded', mark: S(b.logo && b.logo.mark, 3) },
    landing: { headline: S(L.headline, 120), sub: S(L.sub, 240), bullets: (Array.isArray(L.bullets) ? L.bullets : []).slice(0, 4).map(x => S(x, 120)), cta: S(L.cta, 40) },
    updated: Date.now(),
  };
}
export async function handleIdentity(request, env, url) {
  const s = await session(env, request);
  if (!s) return J(env, request, { error: 'auth' }, 401);
  const k = 'i:' + s.uh;
  if (url.pathname === '/api/identity' && request.method === 'GET') return J(env, request, { identity: await env.CONNECT_KV.get(k, 'json') });
  if (request.method !== 'POST') return J(env, request, { error: 'method' }, 405);
  if (await limited(env, request, 'id', 60)) return J(env, request, { error: 'rate' }, 429);
  let b; try { b = await request.json(); } catch (e) { return J(env, request, { error: 'bad' }, 400); }
  if (url.pathname === '/api/identity/put') {
    const id = cleanIdentity(b || {});
    if (!id.name) return J(env, request, { error: 'name' }, 400);
    await env.CONNECT_KV.put(k, JSON.stringify(id));
    return J(env, request, { identity: id });
  }
  return J(env, request, { error: 'not_found' }, 404);
}
