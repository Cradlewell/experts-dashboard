import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildItems, groupClasses, split, clientRows, meetingLink, teachesOf, kindOf, sessionTitle, usedApp, clientCounts } from '../lib/sessions.mjs';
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
  // Today's 08:00 class has ended: it is only on Completed, no longer on Today.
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
  assert.deepEqual(meetingLink('https://app.cal.com/video/82YVZPoysWnav7f2YPUXnp'), { url: 'https://app.cal.com/video/82YVZPoysWnav7f2YPUXnp', app: 'Cal Video', ok: true });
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
  const [c] = clientRows(items, 'one');
  assert.deepEqual({ ...c, sessions: undefined }, { id: 'c1', name: 'Asha', booked: 3, present: 1, absent: 0, unmarked: 1, next: { date: '2026-12-26', start: '08:00' }, last: { date: '2026-12-21', start: '08:00' }, sessions: undefined });
  // Each session, newest first, with whether she came.
  assert.deepEqual(c.sessions.map((s) => [s.date, s.ended, s.att]), [['2026-12-26', false, null], ['2026-12-21', true, null], ['2026-12-20', true, 'present']]);
});

test('ended: by date, then by end time', () => {
  assert.equal(hasEnded('2026-12-22', '23:00', now), true);
  assert.equal(hasEnded('2026-12-23', '12:00', now), true);
  assert.equal(hasEnded('2026-12-23', '12:01', now), false);
});

test('a private yoga session says prenatal or postnatal', () => {
  assert.equal(sessionTitle('Private Yoga Session', 'prenatal-yoga', { private: true }), 'Private Prenatal Yoga Session');
  assert.equal(sessionTitle('Private Yoga Session', 'postnatal-yoga', { private: true }), 'Private Postnatal Yoga Session');
  assert.equal(sessionTitle('Prenatal Yoga Class', 'prenatal-yoga', { group: true }), 'Prenatal Yoga Class');
  assert.equal(sessionTitle('Lactation Consultation', 'lactation', {}), 'Lactation Consultation');
});

test('a session can be changed until 1 hour before it starts', async () => {
  const { canChange } = await import('../lib/time.mjs');
  const at = { date: '2026-12-23', time: '22:30' };
  assert.ok(canChange('2026-12-23', '23:30', at));
  assert.ok(!canChange('2026-12-23', '23:00', at));
  assert.ok(!canChange('2026-12-23', '22:00', at));
  // Across midnight: 00:15 is 45 minutes after 23:30, too late; 00:30 is just in time.
  assert.ok(!canChange('2026-12-24', '00:15', { date: '2026-12-23', time: '23:30' }));
  assert.ok(canChange('2026-12-24', '00:30', { date: '2026-12-23', time: '23:30' }));
});

test('the meeting app comes from the links the expert really uses', () => {
  assert.equal(usedApp(['https://zoom.us/j/85012345678', 'https://zoom.us/j/85012345679', 'https://meet.google.com/abc-defg-hij']), 'Zoom');
  assert.equal(usedApp(['https://meet.google.com/abc-defg-hij', 'https://app.cal.com/booking/x']), 'Google Meet');
  assert.equal(usedApp(['https://app.cal.com/booking/x', '', null]), '');
});

test('client counts: ten single bookings are 1 of 10 ... 10 of 10, by time; group classes counted apart', () => {
  const all = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `S${i}`, customer_id: 'C1', date: `2026-12-${String(20 - i).padStart(2, '0')}`, start: '10:00', group: false })),
    { id: 'G1', customer_id: 'C1', date: '2026-12-01', start: '09:00', group: true },
    { id: 'X1', customer_id: 'C2', date: '2026-12-05', start: '09:00', group: false },
  ];
  const c = clientCounts(all);
  assert.deepEqual(c.get('S9'), { num: 1, total: 10 }); // the earliest
  assert.deepEqual(c.get('S0'), { num: 10, total: 10 });
  assert.deepEqual(c.get('G1'), { num: 1, total: 1 });
  assert.deepEqual(c.get('X1'), { num: 1, total: 1 });
});
