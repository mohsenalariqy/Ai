// Tavily basic search, server-side. auto_parameters disabled; basic depth only.
// Free Researcher plan: 1,000 credits/month, no card. Credits are capped
// upstream by the SearchGate Durable Object before any call reaches here.

const EXCLUDE = ['facebook.com', 'instagram.com', 'tiktok.com', 'youtube.com', 'pinterest.com', 'wikipedia.org', 'twitter.com', 'x.com'];

export async function search(env, query, maxResults = 6) {
  const r = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.TAVILY_API_KEY },
    body: JSON.stringify({
      query: String(query).slice(0, 200),
      search_depth: 'basic',
      auto_parameters: false,
      max_results: maxResults,
      include_answer: false,
      include_raw_content: false,
      exclude_domains: EXCLUDE
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) throw new Error('search_unavailable');
  const j = await r.json();
  return Array.isArray(j.results) ? j.results : [];
}

// URL extraction through Tavily (keyed quota, unlike Jina's shared-IP free
// tier which rate-limits Cloudflare worker egress). Costs credits: the gate
// monthly cap is sized for 1 search + up to 4 extracts per discovery.
export async function extract(env, url) {
  const r = await fetch('https://api.tavily.com/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.TAVILY_API_KEY },
    body: JSON.stringify({ urls: [String(url).slice(0, 500)], extract_depth: 'basic', format: 'markdown' }),
    signal: AbortSignal.timeout(30000)
  });
  if (!r.ok) throw new Error('extract_unavailable:' + r.status);
  const j = await r.json();
  const text = j && j.results && j.results[0] && j.results[0].raw_content;
  if (!text) throw new Error('extract_empty');
  return String(text).slice(0, 18000);
}
