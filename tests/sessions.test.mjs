import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildItems, groupClasses, split, clientRows, meetingLink, teachesOf, kindOf } from '../lib/sessions.mjs';
import { hasEnded } from '../lib/time.mjs';

const now = { date: '2026-12-23', time: '12:00' };
const row = (id, cust, date, start, end, data, client = cust) => ({ id, customer_id: cust, service_id: data.group ? 'prenatal-yoga' : 'lactation', title: 'T', date, start, end, status: 'confirmed', data, client });

test('group sessions at the same time are one class with its people', () => {
  const items = buildItems([
    row('a', 'c1', '2026-12-23', '08:00', '09:00', { group: true, meetUrl: 'https://zoom.us/j/1' }, 'Zara'),
    row('b', 'c2', '2026-12-23', '08:00', '09:00', { group: true, meetUrl: 'https://zoom.us/j/1' }, 'Asha'),
    row('c', 'c3', '2026-12-24', '08:00', '09:00', { group: true }, 'Bina'),
  ], now, new Map([['a', 'present'], ['b', 'absent']]));
  const classes = groupClasses(items);
  assert.equal(classes.length, 2);
  assert.deepEqual(classes[0].people.map((p) => p.name), ['Asha', 'Zara']);
  assert.deepEqual(classes[0].counts, { total: 2, present: 1, absent: 1, unmarked: 0 });
  assert.equal(classes[0].ended, true);
  const s = split(classes, now);
  // Today's 08:00 class has ended, so it is in Completed, not Today.
  assert.equal(s.today.length, 0); assert.equal(s.upcoming.length, 1); assert.equal(s.completed.length, 1);
});

test('a private yoga session is one-to-one', () => {
  assert.equal(kindOf({ private: true }), 'one');
  assert.equal(kindOf({ group: true }), 'group');
  assert.equal(kindOf(null), 'one');
});

test('meeting links: real Zoom and Meet links work; Cal.com booking pages and the bare Meet placeholder do not', () => {
  assert.deepEqual(meetingLink('https://us02web.zoom.us/j/123'), { url: 'https://us02web.zoom.us/j/123', app: 'Zoom', ok: true });
  assert.equal(meetingLink('https://meet.google.com/abc-defg-hij').ok, true);
  assert.equal(meetingLink('https://meet.google.com/').ok, false);
  assert.equal(meetingLink('https://app.cal.com/booking/xyz').ok, false);
  assert.equal(meetingLink('javascript:alert(1)').ok, false);
  assert.equal(meetingLink('http://zoom.us/j/1').ok, false);
});

test('what an expert teaches comes from their services and their sessions', () => {
  const groupIds = new Set(['prenatal-yoga', 'garbha-samskar']);
  assert.deepEqual(teachesOf(['prenatal-yoga'], groupIds), { group: true, one: false });
  assert.deepEqual(teachesOf(['prenatal-yoga'], groupIds, new Set(['one'])), { group: true, one: true });
  assert.deepEqual(teachesOf(['lactation'], groupIds), { group: false, one: true });
});

test('client rows count what each client came to', () => {
  const items = buildItems([
    row('a', 'c1', '2026-12-20', '08:00', '09:00', {}, 'Asha'),
    row('b', 'c1', '2026-12-21', '08:00', '09:00', {}, 'Asha'),
    row('c', 'c1', '2026-12-26', '08:00', '09:00', {}, 'Asha'),
  ], now, new Map([['a', 'present']]));
  assert.deepEqual(clientRows(items, 'one'), [{ id: 'c1', name: 'Asha', booked: 3, present: 1, absent: 0, unmarked: 1, next: { date: '2026-12-26', start: '08:00' } }]);
});

test('ended: by date, then by end time', () => {
  assert.equal(hasEnded('2026-12-22', '23:00', now), true);
  assert.equal(hasEnded('2026-12-23', '12:00', now), true);
  assert.equal(hasEnded('2026-12-23', '12:01', now), false);
});
