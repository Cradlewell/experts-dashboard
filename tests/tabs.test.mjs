import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nav } from '../lib/tabs.mjs';

const keys = (n) => n.map((t) => t.key);
const subs = (n, key) => n.find((t) => t.key === key).subs.map((s) => s.key);

test('an expert who teaches both sees every tab', () => {
  const n = nav({ group: true, one: true });
  assert.deepEqual(n.map((t) => t.label), ['Overview', 'Group classes', '1-to-1 sessions', 'Clients', 'Messages', 'My times']);
  assert.deepEqual(n[1].subs.map((s) => s.label), ['Today', 'Upcoming', 'Completed']);
  assert.deepEqual(subs(n, 'one'), ['one.today', 'one.upcoming', 'one.completed']);
  assert.deepEqual(subs(n, 'clients'), ['clients.group', 'clients.one']);
});

test('a group-only expert has no 1-to-1 tabs, a 1-to-1-only expert no group tabs', () => {
  const g = nav({ group: true, one: false });
  assert.deepEqual(keys(g), ['overview', 'group', 'clients', 'messages', 'times']);
  assert.deepEqual(subs(g, 'clients'), ['clients.group']);
  const o = nav({ group: false, one: true });
  assert.deepEqual(keys(o), ['overview', 'one', 'clients', 'messages', 'times']);
  assert.deepEqual(subs(o, 'clients'), ['clients.one']);
});

test('an expert who teaches nothing yet still sees both', () => {
  assert.deepEqual(keys(nav({ group: false, one: false })), ['overview', 'group', 'one', 'clients', 'messages', 'times']);
  assert.deepEqual(keys(nav()), ['overview', 'group', 'one', 'clients', 'messages', 'times']);
});
