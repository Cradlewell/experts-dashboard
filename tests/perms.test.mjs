import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultPerms, cleanPerms, level, nav, permRows } from '../lib/perms.mjs';

const both = { group: true, one: true }, groupOnly = { group: true, one: false }, oneOnly = { group: false, one: true };

test('an expert who teaches both sees Group, 1-to-1 and both client lists', () => {
  const n = nav(defaultPerms(), both);
  assert.deepEqual(n.map((t) => t.label), ['Overview', 'Group classes', '1-to-1 sessions', 'Clients']);
  assert.deepEqual(n[1].subs.map((s) => s.label), ['Today', 'Upcoming', 'Completed']);
  assert.deepEqual(n[3].subs.map((s) => s.label), ['Group', '1-to-1']);
});

test('group only: no 1-to-1 tab and only the group client list, whatever the permissions say', () => {
  const n = nav(defaultPerms(), groupOnly);
  assert.deepEqual(n.map((t) => t.label), ['Overview', 'Group classes', 'Clients']);
  assert.deepEqual(n[2].subs.map((s) => s.key), ['clients.group']);
  assert.equal(level(defaultPerms(), 'one.completed', groupOnly), 0);
});

test('1-to-1 only: no group tab', () => {
  const n = nav(defaultPerms(), oneOnly);
  assert.deepEqual(n.map((t) => t.label), ['Overview', '1-to-1 sessions', 'Clients']);
  assert.deepEqual(permRows(oneOnly).map((r) => r.key), ['overview', 'one', 'one.today', 'one.upcoming', 'one.completed', 'clients', 'clients.one']);
});

test('a parent tab turned off hides its pages', () => {
  const p = { ...defaultPerms(), group: 0 };
  assert.equal(level(p, 'group.completed', both), 0);
  assert.ok(!nav(p, both).some((t) => t.key === 'group'));
});

test('levels are clamped: Write and Edit only exist on Completed', () => {
  const p = cleanPerms({ 'group.today': 3, 'group.completed': 9, overview: -1, nonsense: 3, 'one.completed': '2' });
  assert.equal(p['group.today'], 1);
  assert.equal(p['group.completed'], 3);
  assert.equal(p.overview, 0);
  assert.equal(p['one.completed'], 2);
  assert.ok(!('nonsense' in p));
});

test('a tab with every page off is not in the menu', () => {
  const p = { ...defaultPerms(), 'one.today': 0, 'one.upcoming': 0, 'one.completed': 0 };
  assert.ok(!nav(p, both).some((t) => t.key === 'one'));
});
