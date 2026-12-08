import assert from 'node:assert/strict';
import { runAutopilot } from './autopilot.mjs';
import { runDaily } from './brain.mjs';
const store = new Map();
const delay = () => new Promise(r => setTimeout(r, Math.random() * 5));
const KV = { async get(k, t) { await delay(); const v = store.get(k); return v === undefined ? null : (t === 'json' ? JSON.parse(v) : v); }, async put(k, v) { await delay(); store.set(k, v); }, async delete(k) { store.delete(k); },
  async list({ prefix = '', limit = 1000 } = {}) { const keys = [...store.keys()].filter(k => k.startsWith(prefix)).sort().slice(0, limit).map(name => ({ name })); return { keys, list_complete: true }; } };
const hex = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const b64 = u => Buffer.from(u).toString('base64');
const key = await crypto.subtle.importKey('raw', Buffer.from(hex, 'hex'), 'AES-GCM', false, ['encrypt']);
const iv = crypto.getRandomValues(new Uint8Array(12));
const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({ access_token: 'UT' })));
const env = { CONNECT_KV: KV, META_APP_ID: '1', META_APP_SECRET: 's', TOKEN_ENC_KEY: hex };
const now = Date.now();
store.set('u:U1', JSON.stringify({ created: new Date(now - 10 * 864e5).toISOString(), autopilot_consent_at: new Date(now - 9 * 864e5).toISOString(), autopilot_page_id: '123' }));
store.set('meta:U1', JSON.stringify({ iv: b64(iv), ct: b64(ct) }));
for (let i = 0; i < 3; i++) store.set('p:U1:' + i, JSON.stringify({ id: String(i), platform: 'facebook', text: 'hi' + i, status: 'scheduled', kind: 'organic', when: now - 1000, created: 1 }));
let feeds = 0; const seen = [];
globalThis.fetch = async (u, o) => { await delay(); if (String(u).includes('/feed')) { feeds++; seen.push(o.body.toString()); return new Response(JSON.stringify({ id: 'r' + feeds }), { status: 200 }); } if (String(u).includes('fields=access_token')) return new Response(JSON.stringify({ access_token: 'PT' })); return new Response('{}', { status: 400 }); };
await Promise.all([runAutopilot(env, now), runAutopilot(env, now), runAutopilot(env, now)]);
console.log('feed calls', feeds, seen);
assert.equal(new Set(seen).size, seen.length, 'no duplicate text published');
assert.ok(feeds <= 3);
// daily gate: concurrent runs -> one review
store.set('p:U1:9', JSON.stringify({ id: '9', platform: 'facebook', text: 'draft', status: 'draft', kind: 'organic', created: 5 }));
const noon = Date.parse('2026-12-10T09:00:00Z');
const rs = await Promise.all([runDaily(env, noon), runDaily(env, noon)]);
console.log(JSON.stringify(rs));
const rep = JSON.parse(store.get('rv:U1:latest')); console.log(JSON.stringify({ problems: rep.problems.map(p => p.code), decisions: rep.decisions.length, learned: rep.learned.enough }));
console.log('overlap test done');

// Safety: queued posts never send after pause, consent withdrawal or disconnect (meta record removed)
async function scenario(name, mutate) {
  store.clear();
  store.set('u:U1', JSON.stringify({ created: new Date(now - 10 * 864e5).toISOString(), autopilot_consent_at: new Date(now - 9 * 864e5).toISOString(), autopilot_page_id: '123' }));
  store.set('meta:U1', JSON.stringify({ iv: b64(iv), ct: b64(ct) }));
  store.set('p:U1:1', JSON.stringify({ id: '1', platform: 'facebook', text: 'queued', status: 'scheduled', kind: 'organic', when: now - 1000, created: 1 }));
  mutate();
  feeds = 0; await runAutopilot(env, now);
  const p = JSON.parse(store.get('p:U1:1'));
  assert.equal(feeds, 0, name + ': nothing sent'); assert.notEqual(p.status, 'published', name);
  console.log(name, 'ok ->', p.status, p.auto_note || '');
}
await scenario('paused', () => { const u = JSON.parse(store.get('u:U1')); u.autopilot_paused = true; store.set('u:U1', JSON.stringify(u)); });
await scenario('consent withdrawn', () => { const u = JSON.parse(store.get('u:U1')); u.autopilot_consent_at = null; store.set('u:U1', JSON.stringify(u)); });
await scenario('disconnected', () => { store.delete('meta:U1'); });
await scenario('account deleted', () => { store.delete('u:U1'); });
