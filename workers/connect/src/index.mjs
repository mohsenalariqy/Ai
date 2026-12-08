// connect worker — OAuth linking for المسوق الذكي (Salla first)
// Routes:
//   GET /salla/start     → 302 to Salla authorization (or a friendly "قيد التفعيل" page until the app secrets are set)
//   GET /salla/callback  → validate state, exchange code, encrypt + store tokens, read merchant info, redirect back to the connect page
//   GET /health          → tiny status JSON

const AR_PAGE = (title, body, linkUrl, linkText) => `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f4ee;font-family:system-ui,Tahoma,sans-serif;color:#1c2733}
.card{background:#fff;border:1px solid #e6e1d4;border-radius:16px;padding:28px;max-width:420px;text-align:center;line-height:1.9}
h1{color:#0b1f3a;font-size:20px;margin:0 0 10px}a{color:#b9952e;font-weight:700}</style></head>
<body><div class="card"><h1>${title}</h1><p>${body}</p>${linkUrl ? `<a href="${linkUrl}">${linkText}</a>` : ''}</div></body></html>`;

function html(s, status = 200) {
  return new Response(s, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

const hexToBytes = h => new Uint8Array(h.match(/.{2}/g).map(b => parseInt(b, 16)));
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));

async function encToken(plain, keyHex) {
  const key = await crypto.subtle.importKey('raw', hexToBytes(keyHex), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
  return { iv: b64(iv), ct: b64(ct) };
}

import { handleAuth } from './auth.mjs';
import { runAutopilot } from './autopilot.mjs';
import { runDaily, handleRedirect } from './brain.mjs';
import { metaCallback, metaHooks } from './meta.mjs';
export default {
  async scheduled(event, env, ctx) { ctx.waitUntil((async () => { await runAutopilot(env); await runDaily(env); })()); },
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/r/')) return handleRedirect(request, env, url);
    if (url.pathname.startsWith('/media/')) {
      const id = url.pathname.split('/')[2] || '';
      const safe = id.replace(/\.(png|jpe?g|webp)$/i, '');
      if (!/^[0-9a-f-]{36}$/i.test(safe)) return new Response('not found', { status: 404 });
      const got = await env.CONNECT_KV.getWithMetadata('media:' + safe, { type: 'arrayBuffer' });
      if (!got.value) return new Response('not found', { status: 404 });
      return new Response(got.value, { headers: { 'content-type': (got.metadata && got.metadata.type) || 'image/jpeg', 'cache-control': 'public, max-age=3600' } });
    }
    if (url.pathname.startsWith('/auth/') || url.pathname.startsWith('/api/')) return handleAuth(request, env, url);
    if (url.pathname === '/meta/deauthorize' || url.pathname === '/meta/data-deletion') return metaHooks(request, env, url);
    if (url.pathname === '/meta/callback') return metaCallback(request, env, url);
    if (url.pathname === '/health') {
      return Response.json({ ok: true, salla_configured: Boolean(env.SALLA_CLIENT_ID && env.SALLA_CLIENT_SECRET) });
    }

    if (url.pathname === '/salla/start') {
      if (!env.SALLA_CLIENT_ID || !env.SALLA_CLIENT_SECRET || !env.CONNECT_KV) {
        return html(AR_PAGE('ربط سلة قيد التفعيل', 'نستكمل تفعيل تطبيق سلة خلال ساعات. جرّب ربط جوجل الآن من صفحة الربط، ويصلك تنبيه فور جاهزية سلة.', env.PAGES_CONNECT, '← الرجوع لصفحة الربط'));
      }
      // Easy Mode: the official installation URL is the entry point
      if (env.SALLA_INSTALL_URL) return Response.redirect(env.SALLA_INSTALL_URL, 302);
      const state = crypto.randomUUID();
      await env.CONNECT_KV.put('state:' + state, '1', { expirationTtl: 600 });
      const q = new URLSearchParams({
        client_id: env.SALLA_CLIENT_ID,
        response_type: 'code',
        redirect_uri: env.CALLBACK_URL,
        scope: env.SALLA_SCOPES,
        state,
      });
      return Response.redirect(env.SALLA_AUTH_URL + '?' + q.toString(), 302);
    }

    // Easy Mode: Salla delivers tokens server-to-server via the app.store.authorize webhook
    if (url.pathname === '/salla/webhook' && request.method === 'POST') {
      if (!env.CONNECT_KV || !env.TOKEN_ENC_KEY) return new Response('not ready', { status: 503 });
      const strategy = request.headers.get('x-salla-security-strategy') || '';
      const presented = request.headers.get('x-salla-signature') || request.headers.get('x-salla-token') || '';
      // Pinned secret: accept it via either header (Signature or Token strategy). Without a pinned secret, require the strategy header.
      if (env.SALLA_WEBHOOK_SIGNATURE) {
        if (!presented || presented !== env.SALLA_WEBHOOK_SIGNATURE) {
          console.log('webhook rejected: strategy=' + strategy + ' sig_header=' + Boolean(request.headers.get('x-salla-signature')) + ' token_header=' + Boolean(request.headers.get('x-salla-token')) + ' matched=false');
          return new Response('bad token', { status: 401 });
        }
      } else if (!strategy) {
        return new Response('missing security headers', { status: 401 });
      }
      let evt;
      try { evt = await request.json(); } catch (e) { return new Response('bad json', { status: 400 }); }
      const merchant = String(evt.merchant || '');
      if (evt.event === 'app.store.authorize' && evt.data && evt.data.access_token && merchant) {
        const payload = JSON.stringify({
          access_token: evt.data.access_token,
          refresh_token: evt.data.refresh_token || '',
          expires_at: Number(evt.data.expires || 0) * 1000,
          scope: evt.data.scope || '',
          store: { name: '', domain: '' },
          linked_at: new Date().toISOString(),
          mode: 'easy',
        });
        const enc = await encToken(payload, env.TOKEN_ENC_KEY);
        await env.CONNECT_KV.put('salla:' + merchant, JSON.stringify(enc));
        await env.CONNECT_KV.put('salla:latest', merchant);
        return new Response('ok', { status: 200 });
      }
      if (evt.event === 'app.uninstalled' && merchant) {
        await env.CONNECT_KV.delete('salla:' + merchant);
        return new Response('ok', { status: 200 });
      }
      return new Response('ignored', { status: 200 });
    }

    if (url.pathname === '/salla/callback') {
      const fail = msg => html(AR_PAGE('لم يكتمل الربط', msg + ' — حاول مرة أخرى من صفحة الربط.', env.PAGES_CONNECT, '← الرجوع لصفحة الربط'), 400);
      if (!env.SALLA_CLIENT_ID || !env.SALLA_CLIENT_SECRET || !env.CONNECT_KV || !env.TOKEN_ENC_KEY) return fail('التطبيق غير مفعّل بعد');
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state') || '';
      if (!code) {
        // Easy Mode: the merchant lands here after installing; tokens arrive via the webhook
        const back = new URL(env.PAGES_CONNECT);
        back.searchParams.set('salla', 'ok');
        return html(AR_PAGE('تم استلام طلب الربط ✓', 'أكملنا الربط مع سلة. عُد لصفحة الربط لرؤية حالة متجرك.', back.toString(), 'فتح صفحة الربط'));
      }
      const seen = await env.CONNECT_KV.get('state:' + state);
      if (!seen) return fail('انتهت صلاحية الجلسة');
      await env.CONNECT_KV.delete('state:' + state);

      const tokResp = await fetch(env.SALLA_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'accept': 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: env.SALLA_CLIENT_ID,
          client_secret: env.SALLA_CLIENT_SECRET,
          redirect_uri: env.CALLBACK_URL,
          code,
        }),
      });
      if (!tokResp.ok) return fail('تعذر تبادل الرمز (' + tokResp.status + ')');
      const tok = await tokResp.json();
      if (!tok.access_token) return fail('استجابة غير مكتملة من سلة');

      let storeName = '', storeDomain = '', merchantId = '';
      try {
        const ui = await fetch(env.SALLA_USERINFO_URL, { headers: { authorization: 'Bearer ' + tok.access_token, 'accept': 'application/json' } });
        if (ui.ok) {
          const u = await ui.json();
          const d = u.data || u;
          merchantId = String(d.id || d.merchant_id || '');
          storeName = (d.store && (d.store.name || '')) || d.name || '';
          storeDomain = (d.store && (d.store.domain || d.store.url || '')) || '';
        }
      } catch (e) { /* store identity is nice-to-have; tokens still stored */ }
      if (!merchantId) merchantId = 'm_' + crypto.randomUUID();

      const payload = JSON.stringify({
        access_token: tok.access_token,
        refresh_token: tok.refresh_token || '',
        expires_at: Date.now() + (Number(tok.expires_in || 0) * 1000),
        scope: tok.scope || env.SALLA_SCOPES,
        store: { name: storeName, domain: storeDomain },
        linked_at: new Date().toISOString(),
      });
      const enc = await encToken(payload, env.TOKEN_ENC_KEY);
      await env.CONNECT_KV.put('salla:' + merchantId, JSON.stringify(enc));
      await env.CONNECT_KV.put('salla:latest', merchantId);

      const back = new URL(env.PAGES_CONNECT);
      back.searchParams.set('salla', 'ok');
      if (storeName) back.searchParams.set('store', storeName);
      if (merchantId) back.searchParams.set('m', merchantId);
      return Response.redirect(back.toString(), 302);
    }

    return html(AR_PAGE('المسوق الذكي — الربط', 'هذه خدمة الربط الخاصة بالمنصة.', env.PAGES_CONNECT, 'فتح صفحة الربط'), 404);
  },
};
