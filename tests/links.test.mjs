import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appForServices, appFor, meetingKey, managed, istIso, busyRows, invitable, weekOf, cleanWeek, lostSessions } from '../lib/links.mjs';

test('yoga on Zoom, everything else on Google Meet; the other app when only that one is connected', () => {
  assert.equal(appForServices(['prenatal-yoga', 'postnatal-yoga']), 'zoom');
  assert.equal(appForServices(['lactation']), 'meet');
  assert.equal(appForServices([]), 'meet');
  assert.equal(appFor('prenatal-yoga', { zoom: true, meet: true }), 'zoom');
  assert.equal(appFor('lactation', { zoom: true, meet: true }), 'meet');
  assert.equal(appFor('lactation', { zoom: true }), 'zoom');
  assert.equal(appFor('lactation', {}), null);
});

test('one meeting per group class, one per 1-to-1 session (kept when it moves)', () => {
  assert.equal(meetingKey({ group: true, serviceId: 'garbha-samskar', date: '2026-12-24', start: '10:00', id: 'S1' }), 'g|garbha-samskar|2026-12-24|10:00');
  assert.equal(meetingKey({ group: false, id: 'S1', date: '2026-12-24', start: '10:00' }), 's|S1');
});

test('the dashboard looks after placeholders and its own links, never Cal.com or a link the expert gave', () => {
  assert.equal(managed({ meetUrl: 'https://meet.google.com/' }), true);
  assert.equal(managed({ meetUrl: '' }), true);
  assert.equal(managed({ meetUrl: 'https://meet.google.com/abc-defg-hij', calUid: 'u1' }), false);
  assert.equal(managed({ meetUrl: 'https://meet.google.com/abc-defg-hij' }), false);
  assert.equal(managed({ meetUrl: 'https://meet.google.com/abc-defg-hij', xdLink: true }, 'https://meet.google.com/abc-defg-hij'), true);
  assert.equal(managed({ meetUrl: 'https://zoom.us/j/12345678901', xdLink: true }, 'https://meet.google.com/abc-defg-hij'), false);
});

test('India time', () => {
  assert.equal(istIso('2026-12-24', '09:30'), '2026-12-24T09:30:00+05:30');
});

test('busy times: per India day, across midnight, own sessions left out', () => {
  const busy = [
    { start: '2026-12-24T04:30:00Z', end: '2026-12-24T05:30:00Z' }, // 10:00-11:00 IST
    { start: '2026-12-24T17:30:00Z', end: '2026-12-24T19:30:00Z' }, // 23:00 IST to 01:00 next day
    { start: '2026-12-25T09:30:00Z', end: '2026-12-25T10:30:00Z' }, // 15:00-16:00 IST: her own session
  ];
  assert.deepEqual(busyRows(busy, [{ date: '2026-12-25', start: '15:00', end: '16:00' }]), [
    { date: '2026-12-24', start: '10:00', end: '11:00' },
    { date: '2026-12-24', start: '23:00', end: '23:59' },
    { date: '2026-12-25', start: '00:00', end: '01:00' },
  ]);
  assert.deepEqual(busyRows([{ start: '2026-12-24T05:00:00Z', end: '2026-12-24T05:00:00Z' }]), []);
});

test('invites only real emails', () => {
  assert.equal(invitable('priya@gmail.com'), 'priya@gmail.com');
  assert.equal(invitable('x@example.com'), '');
  assert.equal(invitable(''), '');
  assert.equal(invitable(null), '');
});

test('a week: own times per day, or the same times on every working day (older profiles)', () => {
  assert.deepEqual(weekOf([1, 3], ['15:00', '10:00'], null), { 0: [], 1: ['10:00', '15:00'], 2: [], 3: ['10:00', '15:00'], 4: [], 5: [], 6: [] });
  assert.deepEqual(weekOf([1], ['10:00'], { 1: ['09:00'], 6: ['11:00'] })[6], ['11:00']);
  assert.deepEqual(weekOf([1], ['10:00'], { 1: ['09:00'] })[1], ['09:00']);
});

test('a week from the page is checked and tidied', () => {
  assert.deepEqual(cleanWeek({ week: { 1: ['15:00', '10:00', '10:00'], 6: ['09:00'] } }),
    { week: { 0: [], 1: ['10:00', '15:00'], 2: [], 3: [], 4: [], 5: [], 6: ['09:00'] }, workDays: [1, 6], slots: ['09:00', '10:00', '15:00'] });
  assert.equal(cleanWeek({ week: {} }).error, 'Turn on at least one day, with a start time.');
  assert.match(cleanWeek({ week: { 1: ['25:00'] } }).error, /not a time/);
  assert.match(cleanWeek({ week: { 1: ['10am'] } }).error, /not a time/);
});

test('booked sessions a change takes the time away from', () => {
  const before = { 1: ['10:00', '15:00'], 2: ['10:00'] };
  const mon = { date: '2026-12-28', start: '10:00' }, mon3 = { date: '2026-12-28', start: '15:00' }, tue = { date: '2026-12-29', start: '10:00' };
  const odd = { date: '2026-12-28', start: '12:00' }; // booked before the hours changed
  assert.deepEqual(lostSessions([mon, mon3, tue, odd], before, { 1: ['10:00', '15:00'], 2: ['10:00'] }), []);
  assert.deepEqual(lostSessions([mon, mon3, tue, odd], before, { 1: ['10:00'], 2: ['10:00'] }), [mon3]);
  assert.deepEqual(lostSessions([mon, mon3, tue, odd], before, { 2: ['10:00'] }), [mon, mon3, odd]); // Monday off
  assert.deepEqual(lostSessions([tue], before, { 1: ['10:00'], 2: ['11:00'] }), [tue]);
});
