import assert from 'node:assert/strict';
import { learn, pickSlot, detect, decide, safeLink, engagement, dayKey, hourOf } from './brain.mjs';
const now = Date.parse('2026-12-10T12:00:00Z'); // 15:00 Aden
// learn: not enough data -> honest
assert.equal(learn([{ hour: 20, eng: 5 }]).enough, false);
const L = learn([{hour:20,eng:10},{hour:20,eng:14},{hour:9,eng:1},{hour:9,eng:2},{hour:12,eng:3},{hour:12,eng:4}]);
assert.equal(L.enough, true); assert.equal(L.best_hours[0], 20);
// pickSlot: future, at the best hour, respects cap
let t = pickSlot(L, now, {}); assert.ok(t > now); assert.equal(hourOf(t), 20);
const full = { [dayKey(t)]: 3 }; const t2 = pickSlot(L, now, full); assert.notEqual(dayKey(t2), dayKey(t));
assert.equal(hourOf(pickSlot({ enough: false }, now, {})), 20);
// detect: no data and not linked -> empty, no invented problems
assert.deepEqual(detect({ posts: [], linked: false, now }).problems, []);
const d1 = detect({ posts: [{ id: 'a', status: 'draft', created: 1 }], linked: false, now });
assert.ok(d1.problems.some(p => p.code === 'not_linked') && d1.problems.some(p => p.code === 'empty_calendar'));
const failed = detect({ posts: [{ id: 'a', status: 'draft', auto_note: 'publish_failed_190', updated: now - 1000 }], linked: true, now });
assert.ok(failed.problems.some(p => p.code === 'relink'));
// declining engagement
const posts = [], metrics = {};
for (let i = 0; i < 6; i++) { posts.push({ id: 'p' + i, status: 'published', published_at: i, platform: 'facebook' }); metrics['p' + i] = { likes: i < 3 ? 20 : 2, comments: 0, shares: 0 }; }
assert.ok(detect({ posts, metrics, linked: true, now }).problems.some(p => p.code === 'declining'));
// decide: only organic facebook drafts/approved without a future time; approved first; cap per day
const cand = [{ id: 'x', status: 'draft', platform: 'facebook', text: 't', created: 1 }, { id: 'y', status: 'approved', platform: 'facebook', text: 't', created: 2 }, { id: 'z', status: 'draft', platform: 'instagram', text: 't', created: 3 }, { id: 'w', status: 'draft', platform: 'facebook', text: 't', created: 4, kind: 'paid' }, { id: 'v', status: 'pending', platform: 'facebook', text: 't', created: 5 }];
const dec = decide(cand, L, now); assert.deepEqual(dec.map(d => d.id), ['y', 'x']); assert.ok(dec.every(d => d.when > now));
const six = Array.from({ length: 7 }, (_, i) => ({ id: 'q' + i, status: 'draft', platform: 'facebook', text: 't', created: i }));
const dd = decide(six, L, now, 10); const perDay = {}; dd.forEach(x => perDay[dayKey(x.when)] = (perDay[dayKey(x.when)] || 0) + 1); assert.ok(Object.values(perDay).every(n => n <= 3));
// safe links
assert.ok(safeLink('https://wa.me/966500000000')); assert.equal(safeLink('https://evil.example/x'), null); assert.equal(safeLink('http://wa.me/1'), null); assert.equal(safeLink('javascript:alert(1)'), null);
assert.equal(engagement({ likes: 1, comments: 1, shares: 1 }), 6);
console.log('brain tests ok');
