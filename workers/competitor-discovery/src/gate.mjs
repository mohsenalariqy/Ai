// SearchGate Durable Object (SQLite storage backend — the only backend on Workers Free).
// Atomic quotas: a global monthly Tavily credit cap and a per-IP daily cap.
// A Durable Object processes one request at a time, so read-then-write inside
// fetch is atomic. Fail closed: any storage error rejects the reservation.

export function decide({ monthlyUsed, ipUsed, units, monthlyCap, ipDailyCap }) {
  if (!Number.isFinite(units) || units < 1) return { ok: false, reason: 'bad_units' };
  if (monthlyUsed + units > monthlyCap) return { ok: false, reason: 'monthly_cap', monthlyUsed };
  if (ipUsed + units > ipDailyCap) return { ok: false, reason: 'ip_daily_cap' };
  return { ok: true };
}

export class SearchGate {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS usage (k TEXT PRIMARY KEY, v INTEGER)');
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, payload TEXT, ts INTEGER)');
    });
  }

  #get(k) {
    const rows = [...this.ctx.storage.sql.exec('SELECT v FROM usage WHERE k = ?', k)];
    return rows.length ? Number(rows[0].v) || 0 : 0;
  }

  #set(k, v) {
    this.ctx.storage.sql.exec('INSERT INTO usage (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, v);
  }

  async fetch(req) {
    try {
      if (req.method !== 'POST') return Response.json({ ok: false, reason: 'method' }, { status: 405 });
      const path = new URL(req.url).pathname;

      // 24h per-store result cache: repeat discoveries cost no credits.
      if (path === '/cache-get') {
        const { key } = await req.json();
        if (!key || typeof key !== 'string') return Response.json({ hit: false }, { status: 400 });
        const rows = [...this.ctx.storage.sql.exec('SELECT payload, ts FROM cache WHERE k = ?', key.slice(0, 200))];
        const fresh = rows.length && (Date.now() - Number(rows[0].ts)) < 24 * 3600 * 1000;
        return Response.json(fresh ? { hit: true, payload: rows[0].payload } : { hit: false });
      }
      if (path === '/cache-put') {
        const { key, payload } = await req.json();
        if (!key || typeof key !== 'string' || typeof payload !== 'string' || payload.length > 60000)
          return Response.json({ ok: false, reason: 'bad_cache_write' }, { status: 400 });
        this.ctx.storage.sql.exec('INSERT INTO cache (k, payload, ts) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET payload = excluded.payload, ts = excluded.ts', key.slice(0, 200), payload, Date.now());
        return Response.json({ ok: true });
      }

      const { ip, units = 1 } = await req.json();
      if (!ip || typeof ip !== 'string') return Response.json({ ok: false, reason: 'bad_ip' }, { status: 400 });
      const now = new Date().toISOString();
      const monthKey = 'm:' + now.slice(0, 7);              // UTC month
      const ipKey = 'ip:' + ip.slice(0, 64) + ':' + now.slice(0, 10); // UTC day
      const monthlyCap = Number(this.env.TAVILY_MONTHLY_CAP) || 150;
      const ipDailyCap = Number(this.env.IP_DAILY_CAP) || 5;
      const monthlyUsed = this.#get(monthKey), ipUsed = this.#get(ipKey);
      const d = decide({ monthlyUsed, ipUsed, units, monthlyCap, ipDailyCap });
      if (!d.ok) return Response.json({ ...d, monthlyUsed, monthlyCap }, { status: 429 });
      this.#set(monthKey, monthlyUsed + units);
      this.#set(ipKey, ipUsed + units);
      return Response.json({ ok: true, monthlyUsed: monthlyUsed + units });
    } catch {
      return Response.json({ ok: false, reason: 'gate_error' }, { status: 500 });
    }
  }
}
