// competitor-discovery worker: automatic competitor discovery for Salla merchants.
// POST /discover {storeUrl, turnstileToken} -> verified competitor candidates with evidence.
// Never invents competitors: only URLs actually returned by search can become candidates,
// and each must pass an independent read + AI comparison before it is returned.

import { safeUrl, storeKey, readPublic, classifyPage, isSocial } from './security.mjs';
import { profile, compare } from './ai.mjs';
import { search, extract } from './tavily.mjs';
import { verify } from './turnstile.mjs';
import { SearchGate } from './gate.mjs';

function cors(env) {
  return { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': env.PAGES_ORIGIN, 'Vary': 'Origin' };
}
function reply(env, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: cors(env) });
}

// Tavily extract first (keyed quota, reliable from workers); Jina as fallback.
async function readSmart(env, href) {
  try { return classifyPage(await extract(env, href)); }
  catch { return readPublic(href); }
}

export async function discover(request, env) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...cors(env), 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
  }
  if (request.headers.get('Origin') !== env.PAGES_ORIGIN) return reply(env, { error: 'origin_rejected' }, 403);
  if (request.method !== 'POST') return reply(env, { error: 'method_not_allowed' }, 405);
  if (!env.TAVILY_API_KEY || !env.SEARCH_GATE || !env.TURNSTILE_SECRET) return reply(env, { error: 'not_configured' }, 503);
  if (Number(request.headers.get('content-length') || 0) > 8000) return reply(env, { error: 'too_large' }, 413);
  const raw = await request.text();
  if (raw.length > 8000) return reply(env, { error: 'too_large' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return reply(env, { error: 'invalid_json' }, 400); }
  const url = safeUrl(body.storeUrl);
  if (!url) return reply(env, { error: 'invalid_url' }, 400);
  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!await verify(env, body.turnstileToken, ip)) return reply(env, { error: 'verification_failed' }, 403);

  try {
    // 0) 24h per-store cache: a repeat discovery costs no credits and no quota.
    const gate = env.SEARCH_GATE.get(env.SEARCH_GATE.idFromName('global'));
    const cacheKey = storeKey(url.href) || url.hostname;
    try {
      const hit = await gate.fetch('https://gate/cache-get', { method: 'POST', body: JSON.stringify({ key: cacheKey }) });
      const hj = await hit.json();
      if (hj.hit && hj.payload) return reply(env, { ...JSON.parse(hj.payload), cached: true });
    } catch { /* cache miss or gate hiccup: continue uncached */ }

    // 1) Read the source store first. Under-construction/blocked pages return a gap, not invented competitors.
    const store = await readSmart(env, url.href);
    if (!store.ok) return reply(env, { error: store.reason, needsDescription: true }, 422);

    // 2) Category and market must have evidence quoted from the page.
    const uid = 'comp-' + (storeKey(url.href) || 'unknown').slice(0, 80);
    const prof = await profile(env, { text: store.text, url: url.href, uid });
    if (!prof) return reply(env, { error: 'market_or_category_unclear', needsDescription: true }, 422);

    // 3) Reserve quota atomically right before spending a Tavily credit. Fail closed.
    const allowance = await gate.fetch('https://gate/reserve', { method: 'POST', body: JSON.stringify({ ip, units: 1 }) });
    if (!allowance.ok) return reply(env, { error: 'free_limit_reached' }, 429);

    // 4) Search. Only results actually returned can become candidates.
    const query = String(prof.category + ' ' + prof.market + ' متجر شراء').slice(0, 200);
    const results = await search(env, query);
    const seen = new Set([storeKey(url.href)]), candidates = [];
    for (const hit of results) {
      const link = safeUrl(hit.url), key = link && storeKey(link.href);
      if (!link || seen.has(key)) continue;
      seen.add(key);
      if (isSocial(link.hostname)) continue;
      // Articles, guides and blog posts are not storefronts even when a shop publishes them.
      if (/\/(blog|blogs|news|article|articles|post|posts|guide|guides)(\/|$|\.)/i.test(link.pathname)) continue;
      candidates.push({ url: link.href, title: String(hit.title || '').slice(0, 200) });
      if (candidates.length === 4) break;
    }

    // 5) Re-read each candidate and verify same category, same market, real storefront.
    const competitors = [];
    for (const c of candidates) {
      try {
        const page = await readSmart(env, c.url);
        if (!page.ok) continue;
        const match = await compare(env, { store: store.text, candidate: page.text, profile: prof, uid });
        if (match?.isStore === true && match?.sameCategory === true && match?.sameMarket === true && match.evidence.length) {
          competitors.push({ url: c.url, title: c.title, evidence: match.evidence });
        }
      } catch {}
      if (competitors.length === 3) break;
    }

    const payload = {
      storeUrl: url.href,
      profile: prof,
      query,
      source: 'Tavily',
      checkedAt: new Date().toISOString(),
      competitors,
      partial: competitors.length < 3,
      notice: competitors.length ? 'Potential competitors, not a complete market survey.' : 'No competitors could be verified. No comparison was invented.'
    };
    try {
      await gate.fetch('https://gate/cache-put', { method: 'POST', body: JSON.stringify({ key: cacheKey, payload: JSON.stringify(payload) }) });
    } catch { /* caching is best-effort */ }
    return reply(env, payload);
  } catch (e) {
    console.error('discover_failed', e && (e.stack || e.message || String(e)));
    return reply(env, { error: 'discovery_unavailable', manualInputAvailable: true }, 502);
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/discover') return discover(request, env);
    if (path === '/health') return reply(env, { ok: true });
    return reply(env, { error: 'not_found' }, 404);
  }
};

export { SearchGate };
