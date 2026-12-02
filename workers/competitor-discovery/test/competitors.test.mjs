// Tests: node --test test/   (Node 22, no dependencies)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeUrl, storeKey, classifyPage, isSocial } from '../src/security.mjs';
import { validProfile, validCompare } from '../src/ai.mjs';
import { decide } from '../src/gate.mjs';
import { discover } from '../src/index.mjs';

// ---------- URL validation (SSRF surface) ----------
test('safeUrl rejects non-https, credentials, ports, local hosts', () => {
  for (const bad of ['http://shop.com', 'https://127.0.0.1', 'https://[::1]', 'https://a.local', 'https://u:p@shop.com', 'https://shop.com:8080', 'javascript:alert(1)', 'https://a.internal', 'https://no-tld'])
    assert.equal(safeUrl(bad), null, bad);
});
test('safeUrl accepts normal storefronts and strips hash', () => {
  assert.equal(safeUrl('https://salla.sa/shop#top').href, 'https://salla.sa/shop');
  assert.equal(safeUrl('https://sub.shop.sa/p/1?x=2').hostname, 'sub.shop.sa');
});
test('storeKey separates Salla path stores, merges domains', () => {
  assert.equal(storeKey('https://salla.sa/shop/product/123'), 'salla.sa/shop');
  assert.notEqual(storeKey('https://salla.sa/shop-a'), storeKey('https://salla.sa/shop-b'));
  assert.equal(storeKey('https://www.shop.com/a'), 'shop.com');
});

// ---------- Page classification ----------
test('classifyPage detects under construction, blocked, insufficient', () => {
  assert.equal(classifyPage('ترقَّب إطلاق المتجر').ok, false);
  assert.equal(classifyPage('Access denied captcha ' + 'x'.repeat(900)).ok, false);
  assert.equal(classifyPage('short').reason, 'insufficient_content');
  assert.equal(classifyPage('أهلًا بكم في متجر الهدايا '.repeat(40)).ok, true);
});
test('isSocial excludes social domains only', () => {
  assert.ok(isSocial('m.facebook.com') && isSocial('tiktok.com'));
  assert.ok(!isSocial('salla.sa') && !isSocial('shop.com'));
});

// ---------- AI output validation ----------
test('validProfile requires category, market, evidence', () => {
  assert.equal(validProfile(null), null);
  assert.equal(validProfile({ category: 'هدايا', market: 'السعودية', evidence: [] }), null);
  assert.equal(validProfile({ category: 'هدايا', market: null, evidence: ['x'] }), null);
  const p = validProfile({ category: '  هدايا وتوزيعات  ', market: 'السعودية', evidence: ['شحن داخل السعودية', 42, 'توزيعات مواليد'] });
  assert.deepEqual(p, { category: 'هدايا وتوزيعات', market: 'السعودية', evidence: ['شحن داخل السعودية', 'توزيعات مواليد'] });
});
test('validCompare requires boolean verdicts', () => {
  assert.equal(validCompare({ isStore: 'yes', sameCategory: true, sameMarket: true }), null);
  const c = validCompare({ isStore: true, sameCategory: true, sameMarket: false, evidence: ['متجر سلة'] });
  assert.deepEqual(c, { isStore: true, sameCategory: true, sameMarket: false, evidence: ['متجر سلة'] });
});

// ---------- Quota decision ----------
test('decide enforces monthly and per-IP daily caps', () => {
  assert.equal(decide({ monthlyUsed: 899, ipUsed: 0, units: 1, monthlyCap: 900, ipDailyCap: 5 }).ok, true);
  assert.equal(decide({ monthlyUsed: 900, ipUsed: 0, units: 1, monthlyCap: 900, ipDailyCap: 5 }).reason, 'monthly_cap');
  assert.equal(decide({ monthlyUsed: 0, ipUsed: 5, units: 1, monthlyCap: 900, ipDailyCap: 5 }).reason, 'ip_daily_cap');
  assert.equal(decide({ monthlyUsed: 0, ipUsed: 0, units: 0, monthlyCap: 900, ipDailyCap: 5 }).reason, 'bad_units');
});

// ---------- discover() with mocked fetch ----------
const ORIGIN = 'https://mohsenalariqy.github.io';
const LONG = 'متجر هدايا وتوزيعات مناسبات ومواليد، شحن لكل مدن السعودية، الدفع عند الاستلام. '.repeat(12);

function envWith(gate) {
  return {
    PAGES_ORIGIN: ORIGIN,
    TURNSTILE_HOSTNAME: 'mohsenalariqy.github.io',
    TURNSTILE_ACTION: 'competitor_search',
    TAVILY_API_KEY: 'k',
    TURNSTILE_SECRET: 's',
    SEARCH_GATE: gate || { idFromName: () => 'g', get: () => ({ fetch: async () => Response.json({ ok: true, monthlyUsed: 1 }) }) }
  };
}
function req(body) {
  return new Request('https://w/discover', { method: 'POST', headers: { 'Origin': ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' }, body: JSON.stringify(body ?? { storeUrl: 'https://salla.sa/myshop', turnstileToken: 't' }) });
}
// routes: {prefix: handler} matched against url startsWith, in order
function mockFetch(t, routes) {
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push(String(url));
    for (const [prefix, h] of routes) if (String(url).startsWith(prefix)) return h(url, opts);
    throw new Error('unexpected fetch: ' + url);
  };
  t.after(() => { delete globalThis.fetch; });
  return calls;
}
const okTurnstile = ['https://challenges.cloudflare.com', () => Response.json({ success: true, hostname: 'mohsenalariqy.github.io', action: 'competitor_search' })];
const failExtract = ['https://api.tavily.com/extract', () => { throw new Error('extract off in this test'); }];
const noSearch = calls => calls.some(u => u.startsWith('https://api.tavily.com/search')) === false;
const geminiProfile = JSON.stringify({ category: 'هدايا وتوزيعات', market: 'السعودية', evidence: ['شحن لكل مدن السعودية'] });
const geminiYes = JSON.stringify({ isStore: true, sameCategory: true, sameMarket: true, evidence: ['توزيعات مواليد، شحن سعودي'] });
function geminiReply(payload) {
  return Response.json({ candidates: [{ content: { parts: [{ text: payload }] } }] });
}

test('rejects wrong origin, non-POST, invalid url', async () => {
  const r1 = await discover(new Request('https://w/discover', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' }), envWith());
  assert.equal(r1.status, 403);
  const r2 = await discover(new Request('https://w/discover', { method: 'GET', headers: { Origin: ORIGIN } }), envWith());
  assert.equal(r2.status, 405);
  const r3 = await discover(req({ storeUrl: 'http://insecure.com', turnstileToken: 't' }), envWith());
  assert.equal(r3.status, 400);
});

test('turnstile failure rejects before any page read', async (t) => {
  const calls = mockFetch(t, [['https://challenges.cloudflare.com', () => Response.json({ success: false })]]);
  const r = await discover(req(), envWith());
  assert.equal(r.status, 403);
  assert.deepEqual(calls.filter(u => !u.startsWith('https://challenges')), []);
});

test('under-construction store returns gap and never calls Tavily or gate', async (t) => {
  let reserved = false;
  const gate = { idFromName: () => 'g', get: () => ({ fetch: async (u) => { if (String(u).includes('/reserve')) reserved = true; return Response.json({ ok: true }); } }) };
  const calls = mockFetch(t, [okTurnstile, failExtract, ['https://r.jina.ai/', () => new Response('ترقَّب إطلاق المتجر')]]);
  const r = await discover(req(), envWith(gate));
  assert.equal(r.status, 422);
  assert.equal((await r.json()).error, 'under_construction');
  assert.equal(reserved, false, 'no quota reserved');
  assert.equal(noSearch(calls), true);
});

test('cached discovery is served without page reads or search', async (t) => {
  const payload = JSON.stringify({ storeUrl: 'https://salla.sa/myshop', profile: { category: 'هدايا', market: 'السعودية', evidence: ['x'] }, competitors: [], partial: true, source: 'Tavily', checkedAt: '2026-12-01T00:00:00.000Z', notice: 'n' });
  const gate = { idFromName: () => 'g', get: () => ({ fetch: async (u) => String(u).includes('/cache-get') ? Response.json({ hit: true, payload }) : Response.json({ ok: true }) }) };
  const calls = mockFetch(t, [okTurnstile]);
  const r = await discover(req(), envWith(gate));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).cached, true);
  assert.deepEqual(calls.filter(u => !u.startsWith('https://challenges')), []);
});

test('monthly cap reached returns 429 before Tavily', async (t) => {
  const gate = { idFromName: () => 'g', get: () => ({ fetch: async () => Response.json({ ok: false, reason: 'monthly_cap' }, { status: 429 }) }) };
  const calls = mockFetch(t, [
    okTurnstile,
    failExtract,
    ['https://r.jina.ai/', () => new Response(LONG)],
    ['https://gemini-proxy', () => geminiReply(geminiProfile)]
  ]);
  const r = await discover(req(), envWith(gate));
  assert.equal(r.status, 429);
  assert.equal(noSearch(calls), true);
});

test('happy path verifies candidates, filters social and duplicates', async (t) => {
  const tavily = { results: [
    { url: 'https://www.instagram.com/shop', title: 'social' },
    { url: 'https://salla.sa/myshop', title: 'self' },
    { url: 'https://gifts-sa.com', title: 'gifts' },
    { url: 'https://gifts-sa.com/blog/best-gift-ideas', title: 'blog guide' },
    { url: 'https://electronics-riyadh.com', title: 'electronics' }
  ]};
  const calls = mockFetch(t, [
    okTurnstile,
    ['https://r.jina.ai/https://salla.sa/myshop', () => new Response(LONG)],
    ['https://r.jina.ai/https://gifts-sa.com', () => new Response(LONG)],
    ['https://r.jina.ai/https://electronics-riyadh.com', () => new Response(LONG)],
    ['https://api.tavily.com', () => Response.json(tavily)],
    ['https://gemini-proxy', (u, opts) => {
      const body = JSON.parse(opts.body);
      const isCompare = body.contents[0].parts[0].text.includes('المرشحة');
      if (!isCompare) return geminiReply(geminiProfile);
      const candidate = body.contents[0].parts[0].text;
      return geminiReply(candidate.includes('هدايا') && candidate.length ? geminiYes : geminiYes);
    }]
  ]);
  const r = await discover(req(), envWith());
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.source, 'Tavily');
  assert.equal(j.profile.category, 'هدايا وتوزيعات');
  assert.ok(j.checkedAt);
  assert.equal(calls.some(u => u.includes('instagram.com')), false, 'social candidate never read');
  assert.equal(calls.some(u => u.includes('best-gift-ideas')), false, 'blog article candidate never read');
  assert.equal(j.competitors.length >= 1, true);
  assert.ok(j.competitors[0].evidence.length);
});

test('tavily outage returns discovery_unavailable, no invention', async (t) => {
  mockFetch(t, [
    okTurnstile,
    ['https://r.jina.ai/', () => new Response(LONG)],
    ['https://gemini-proxy', () => geminiReply(geminiProfile)],
    ['https://api.tavily.com', () => new Response('down', { status: 500 })]
  ]);
  const r = await discover(req(), envWith());
  assert.equal(r.status, 502);
  const j = await r.json();
  assert.equal(j.error, 'discovery_unavailable');
  assert.equal(j.manualInputAvailable, true);
});

test('unverifiable profile returns 422 before spending a credit', async (t) => {
  const calls = mockFetch(t, [
    okTurnstile,
    failExtract,
    ['https://r.jina.ai/', () => new Response(LONG)],
    ['https://gemini-proxy', () => geminiReply(JSON.stringify({ category: null, market: null, evidence: [] }))]
  ]);
  const r = await discover(req(), envWith());
  assert.equal(r.status, 422);
  assert.equal(noSearch(calls), true);
});
