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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return Response.json({ ok: true, salla_configured: Boolean(env.SALLA_CLIENT_ID && env.SALLA_CLIENT_SECRET) });
    }

    if (url.pathname === '/salla/start') {
      if (!env.SALLA_CLIENT_ID || !env.SALLA_CLIENT_SECRET || !env.CONNECT_KV) {
        return html(AR_PAGE('ربط سلة قيد التفعيل', 'نستكمل تفعيل تطبيق سلة خلال ساعات. جرّب ربط جوجل الآن من صفحة الربط، ويصلك تنبيه فور جاهزية سلة.', env.PAGES_CONNECT, '← الرجوع لصفحة الربط'));
      }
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

    if (url.pathname === '/salla/callback') {
      const fail = msg => html(AR_PAGE('لم يكتمل الربط', msg + ' — حاول مرة أخرى من صفحة الربط.', env.PAGES_CONNECT, '← الرجوع لصفحة الربط'), 400);
      if (!env.SALLA_CLIENT_ID || !env.SALLA_CLIENT_SECRET || !env.CONNECT_KV || !env.TOKEN_ENC_KEY) return fail('التطبيق غير مفعّل بعد');
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state') || '';
      if (!code) return fail('لم يصل رمز التفويض');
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
