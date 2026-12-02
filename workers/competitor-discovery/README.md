# competitor-discovery worker

خدمة اكتشاف المنافسين التلقائي لـ«المسوق الذكي» (Cloudflare Worker).

- `src/index.mjs` — نقطة الدخول `/discover`: تحقق Turnstile، حد مجاني (يومي لكل IP + شهري إجمالي)، قراءة المتجر عبر Tavily Extract، بناء ملف المتجر، اكتشاف منافسين عبر Tavily Search مع التحقق (متجر قائم، نفس الفئة والسوق) والأدلة.
- أسرار التشغيل عبر `wrangler secret put` فقط، لا تُرفع للمستودع: TAVILY_API_KEY, TURNSTILE_SECRET (+ ربط خدمة SEARCH_GATE إلى gemini-proxy).
- النشر: `wrangler deploy` من هذا المجلد. الاختبارات: `node --test test/`.
