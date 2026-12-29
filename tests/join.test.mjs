import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinToken, joinTokenId, joinTokenOk, joinWindow } from '../lib/join.mjs';

test('a Join link token: only for the same secret, session and family', () => {
  const t = joinToken('s3cret', 'CW-S-123', 'CW-C-1');
  assert.equal(joinTokenId(t), 'CW-S-123');
  assert.equal(joinTokenOk('s3cret', t, 'CW-C-1'), true);
  assert.equal(joinTokenOk('other', t, 'CW-C-1'), false);
  assert.equal(joinTokenOk('s3cret', t.replace('123', '124'), 'CW-C-1'), false);
  // The session given to another family: the old link stops working.
  assert.equal(joinTokenOk('s3cret', t, 'CW-C-2'), false);
  assert.equal(joinTokenId('CW-S-123'), null);
  assert.equal(joinTokenOk('s3cret', '', 'CW-C-1'), false);
});

test('the Join link opens 5 minutes before the start and closes at the end', () => {
  const s = { date: '2026-12-30', start: '10:00', end: '10:45' };
  assert.equal(joinWindow(s, { date: '2026-12-29', time: '10:00' }), 'early');
  assert.equal(joinWindow(s, { date: '2026-12-30', time: '09:54' }), 'early');
  assert.equal(joinWindow(s, { date: '2026-12-30', time: '09:55' }), 'open');
  assert.equal(joinWindow(s, { date: '2026-12-30', time: '10:44' }), 'open');
  assert.equal(joinWindow(s, { date: '2026-12-30', time: '10:45' }), 'over');
  assert.equal(joinWindow(s, { date: '2026-12-31', time: '08:00' }), 'over');
});
