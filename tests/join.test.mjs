import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinToken, readJoinToken, joinWindow } from '../lib/join.mjs';

test('a Join link token: read back with the same secret only, never changed', () => {
  const t = joinToken('s3cret', 'CW-S-123');
  assert.equal(readJoinToken('s3cret', t), 'CW-S-123');
  assert.equal(readJoinToken('other', t), null);
  assert.equal(readJoinToken('s3cret', t.replace('123', '124')), null);
  assert.equal(readJoinToken('s3cret', 'CW-S-123'), null);
  assert.equal(readJoinToken('s3cret', ''), null);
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
