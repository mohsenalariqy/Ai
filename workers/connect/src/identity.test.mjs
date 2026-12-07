import { cleanIdentity } from './identity.mjs';
import assert from 'node:assert/strict';
const i = cleanIdentity({ name: 'حبّة', palette: { primary: 'red', accent: '#112233' }, logo: { shape: 'x', mark: 'حبة' }, landing: { bullets: ['a', 'b', 'c', 'd', 'e'] } });
assert.equal(i.palette.primary, '#2e7cf6', 'bad colour rejected'); assert.equal(i.palette.accent, '#112233');
assert.equal(i.logo.shape, 'rounded'); assert.equal(i.landing.bullets.length, 4);
console.log('identity ok');
