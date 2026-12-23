import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seal, unseal, signed, readSigned } from '../lib/seal.mjs';

test('seal and unseal: round trip, a new box every time, wrong secret or altered box gives null', () => {
  const a = seal('s1', 'token-123'), b = seal('s1', 'token-123');
  assert.notEqual(a, b);
  assert.equal(unseal('s1', a), 'token-123');
  assert.equal(unseal('s2', a), null);
  const parts = a.split('.');
  parts[3] = Buffer.from('other').toString('base64url');
  assert.equal(unseal('s1', parts.join('.')), null);
  assert.equal(unseal('s1', ''), null);
  assert.equal(unseal('s1', 'v1.x'), null);
});

test('signed state: reads back, but not with another secret or kind, altered, or expired', () => {
  const now = 1_000_000;
  const s = signed('k', 'oauth', { p: 'pro1', a: 'zoom', x: now + 60e3 });
  assert.deepEqual(readSigned('k', 'oauth', s, now), { p: 'pro1', a: 'zoom', x: now + 60e3 });
  assert.equal(readSigned('other', 'oauth', s, now), null);
  assert.equal(readSigned('k', 'session', s, now), null);
  assert.equal(readSigned('k', 'oauth', s, now + 61e3), null);
  const [body, sig] = s.split('.');
  const forged = Buffer.from(JSON.stringify({ p: 'pro2', a: 'zoom', x: now + 60e3 })).toString('base64url');
  assert.equal(readSigned('k', 'oauth', `${forged}.${sig}`, now), null);
  assert.equal(readSigned('k', 'oauth', body, now), null);
  assert.equal(readSigned('k', 'oauth', null, now), null);
});
