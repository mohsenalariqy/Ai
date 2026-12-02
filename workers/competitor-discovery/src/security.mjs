// URL validation, page classification. Pure functions, unit-tested.
// Server-side only: no provider keys in client code.

export function safeUrl(input) {
  try {
    const u = new URL(input);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)) return null;
    if (/(^|\.)(localhost|local|internal|test|example|invalid)$/i.test(u.hostname)) return null;
    u.hash = '';
    return u;
  } catch { return null; }
}

// Salla path stores (salla.sa/<store>) are distinct stores on one domain.
export function storeKey(input) {
  const u = safeUrl(input);
  if (!u) return null;
  return u.hostname.replace(/^www\./, '') + (u.hostname === 'salla.sa' ? '/' + u.pathname.split('/').filter(Boolean)[0] : '');
}

export function visibleText(markdown) {
  return String(markdown || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .slice(0, 9000);
}

export function classifyPage(raw) {
  const text = visibleText(raw);
  if (/ترق[َّب\s]*ب? إطلاق المتجر|قيد الإنشاء|under construction|coming soon/i.test(text)) return { ok: false, reason: 'under_construction' };
  if (/captcha|access denied|verify you are human|enable javascript and cookies/i.test(text)) return { ok: false, reason: 'blocked' };
  return text.trim().length < 250 ? { ok: false, reason: 'insufficient_content' } : { ok: true, text };
}

const SOCIAL = /(^|\.)(facebook\.com|instagram\.com|tiktok\.com|youtube\.com|pinterest\.com|wikipedia\.org|twitter\.com|x\.com)$/i;
export function isSocial(hostname) { return SOCIAL.test(hostname); }

// Reads a public page through Jina. Never fetch a supplied URL directly from the Worker (SSRF guard).
export async function readPublic(url) {
  const safe = safeUrl(url);
  if (!safe) throw new Error('invalid_url');
  let last = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch('https://r.jina.ai/' + safe.href, { signal: AbortSignal.timeout(20000) });
    if (r.ok) return classifyPage((await r.text()).slice(0, 18000));
    last = r.status;
    // 4xx other than 429 will not heal by retrying; 429/5xx might.
    if (r.status !== 429 && r.status < 500) break;
    await new Promise(res => setTimeout(res, 1500 * (attempt + 1)));
  }
  throw new Error('page_unavailable:' + last);
}
