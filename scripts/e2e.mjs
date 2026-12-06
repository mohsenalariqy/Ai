// Integration test against the live Worker with a throwaway account. No secrets needed.
// Usage: node scripts/e2e.mjs [baseUrl]   (Node 18+). The account is deleted at the end.
import assert from 'node:assert/strict';
const H = process.argv[2] || 'https://connect.itmamsa3.workers.dev', O = 'https://mohsenalariqy.github.io';
const email = `e2e-${Date.now()}@example.com`, password = 'test-pass-123';
let T = '';
const call = async (path, body, method) => { const r = await fetch(H + path, { method: method || (body ? 'POST' : 'GET'), headers: { Origin: O, 'Content-Type': 'application/json', ...(T ? { Authorization: 'Bearer ' + T } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }); let j = null; try { j = await r.json(); } catch (e) {} return { s: r.status, j }; };
const step = async (n, f) => { await f(); console.log('ok  ' + n); };
try {
  await step('signup', async () => { const r = await call('/auth/signup', { email, password, consent: true }); assert.equal(r.s, 200); T = r.j.token; });
  await step('new account starts at zero', async () => { const r = await call('/api/stats'); assert.equal(r.j.total.designs + r.j.total.content_runs + r.j.total.landing_pages + r.j.total.published, 0); });
  let id;
  await step('create draft', async () => { const r = await call('/api/posts/create', { platform: 'facebook', text: 'test' }); assert.equal(r.j.post.status, 'draft'); id = r.j.post.id; });
  await step('draft cannot be approved directly', async () => assert.equal((await call('/api/posts/action', { id, action: 'approve' })).s, 409));
  await step('submit -> pending', async () => assert.equal((await call('/api/posts/action', { id, action: 'submit' })).j.post.status, 'pending'));
  await step('approve -> approved', async () => assert.equal((await call('/api/posts/action', { id, action: 'approve' })).j.post.status, 'approved'));
  await step('publish refused when Meta not linked', async () => assert.equal((await call('/api/meta/publish', { id })).j.error, 'not_linked'));
  await step('finish with a bogus code is refused', async () => assert.equal((await call('/api/meta/finish', { c: 'nope' })).s, 403));
  await step('edit after approval resets to draft', async () => assert.equal((await call('/api/posts/update', { id, text: 'changed' })).j.post.status, 'draft'));
  await step('secret box stores and never returns the value', async () => { await call('/api/secrets/put', { provider: 'x', value: 'dummy-secret-value-1234' }); const l = await call('/api/secrets/list'); assert.equal(l.j.items[0].provider, 'x'); assert.ok(!JSON.stringify(l.j).includes('dummy-secret')); });
  await step('deauthorize with bad signature -> 400', async () => { const r = await fetch(H + '/meta/deauthorize', { method: 'POST', body: new URLSearchParams({ signed_request: 'bad.bad' }) }); assert.equal(r.status, 400); });
  await step('delete account', async () => assert.equal((await call('/auth/delete', { password })).s, 200));
  await step('data gone after delete (401)', async () => assert.equal((await call('/api/posts')).s, 401));
  console.log('ALL PASSED');
} catch (e) { console.error('FAILED:', e.message); if (T) await call('/auth/delete', { password }); process.exit(1); }
