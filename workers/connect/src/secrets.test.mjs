import { encrypt, decrypt } from './secrets.mjs';
import assert from 'node:assert/strict';
const key = 'ab'.repeat(32), e = await encrypt('sk-test-123456789', key);
assert.ok(!JSON.stringify(e).includes('sk-test'));
assert.equal(await decrypt(e, key), 'sk-test-123456789');
await assert.rejects(decrypt(e, 'cd'.repeat(32)));
console.log('secrets crypto ok');
