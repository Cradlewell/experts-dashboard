import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nav } from '../lib/perms.mjs';

test('every expert sees every tab, whatever they teach', () => {
  const n = nav();
  assert.deepEqual(n.map((t) => t.label), ['Overview', 'Group classes', '1-to-1 sessions', 'Clients', 'My times']);
  assert.deepEqual(n[1].subs.map((s) => s.label), ['Today', 'Upcoming', 'Completed']);
  assert.deepEqual(n[2].subs.map((s) => s.key), ['one.today', 'one.upcoming', 'one.completed']);
  assert.deepEqual(n[3].subs.map((s) => s.label), ['Group', '1-to-1']);
});
