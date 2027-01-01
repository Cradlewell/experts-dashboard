import { test } from 'node:test';
import assert from 'node:assert/strict';
import { YOGA, classTimes, yogaTakenAway } from '../lib/classes.mjs';

// Neha's real week: 7 to 9 every working day, 5 to 7 in the evening from Tuesday.
const week = (byDay) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, (byDay[d] ?? []).map(([start, end]) => ({ start, end }))]));
const neha = week({ 1: [['07:00', '09:00']], 2: [['07:00', '09:00'], ['17:00', '19:00']], 3: [['07:00', '09:00'], ['17:00', '19:00']], 4: [['07:00', '09:00'], ['17:00', '19:00']], 5: [['07:00', '09:00'], ['17:00', '19:00']] });
const classes = [
  { name: 'Prenatal Yoga', group: { days: [1, 2, 3, 4, 5], start: '08:00', end: '09:00', times: [{ start: '08:00', end: '09:00' }, { start: '18:30', end: '19:30' }] } },
  { name: 'Postnatal Yoga', group: { days: [2, 5], start: '07:00', end: '08:00' } },
];

test('the app\'s own yoga times, until the admin dashboard sets them', () => {
  assert.deepEqual(classTimes(YOGA['prenatal-yoga'].group).map((t) => t.start), ['08:00', '18:30']);
  assert.deepEqual(classTimes(YOGA['postnatal-yoga'].group).map((t) => t.start), ['07:00']);
});

test('hours that keep every yoga time: nothing taken away', () => {
  assert.deepEqual(yogaTakenAway(classes, neha, neha), []);
  // More hours, or other hours moved, are fine.
  assert.deepEqual(yogaTakenAway(classes, neha, { ...neha, 6: [{ start: '10:00', end: '12:00' }], 1: [{ start: '06:00', end: '10:00' }] }), []);
});

test('hours that take a yoga time away: each one named, with the day', () => {
  // Tuesday's morning range now starts at 8: postnatal yoga at 7 on Tuesdays is gone.
  const t = yogaTakenAway(classes, neha, { ...neha, 2: [{ start: '08:00', end: '09:00' }, { start: '17:00', end: '19:00' }] });
  assert.deepEqual(t.map((x) => x.text), ['Postnatal Yoga at 7 am on Tuesdays']);
  // Wednesday evening off: prenatal yoga at 6:30 pm on Wednesdays.
  assert.deepEqual(yogaTakenAway(classes, neha, { ...neha, 3: [{ start: '07:00', end: '09:00' }] }).map((x) => x.text), ['Prenatal Yoga at 6:30 pm on Wednesdays']);
});

test('hours that still hold a class start but no longer the whole class take it away', () => {
  const eve = week({ 1: [['07:00', '09:00'], ['18:30', '19:30']] });
  // 6:30-7:30 pm changed to 6-7 pm: 6:30 is still inside, but the class runs until 7:30.
  assert.deepEqual(yogaTakenAway(classes, eve, week({ 1: [['07:00', '09:00'], ['18:00', '19:00']] })).map((x) => x.text), ['Prenatal Yoga at 6:30 pm on Mondays']);
  // Split into ranges that touch: the class still fits.
  assert.deepEqual(yogaTakenAway(classes, eve, week({ 1: [['07:00', '09:00'], ['18:30', '19:00'], ['19:00', '20:00']] })), []);
});

test('a time the old hours never covered is left alone (Monday evening: no hours, the class runs anyway)', () => {
  assert.deepEqual(yogaTakenAway(classes, neha, { ...neha, 1: [{ start: '07:00', end: '09:00' }] }), []);
});

test('moving a yoga class: where it can go, the new class time, the hours on every class day', async () => {
  const { moveOptions, moveClassTime, hoursForMove, joinRanges } = await import('../lib/classes.mjs');
  const pre = { days: [1, 2, 3, 4, 5], start: '08:00', end: '09:00', times: [{ start: '08:00', end: '09:00' }, { start: '18:30', end: '19:30' }] };
  // Monday evening 6:30–7:30 changed to 7–8 pm: the 6:30 class can only go to 7 pm.
  const post = [{ start: '07:00', end: '08:00' }]; // postnatal yoga, her other class
  assert.deepEqual(moveOptions(pre, '18:30', [1], { 1: [{ start: '07:00', end: '09:00' }, { start: '19:00', end: '20:00' }] }, post), ['19:00']);
  assert.deepEqual(moveOptions(pre, '18:30', [1], { 1: [{ start: '07:00', end: '09:00' }] }, post), []); // never onto another class
  assert.deepEqual(moveOptions(pre, '18:30', [1], { 1: [{ start: '19:00', end: '20:30' }] }), ['19:00', '19:15', '19:30']);
  // With her old hours: only the hours she changed or added, not free time she already had (9–10 am).
  const was = { 1: [{ start: '07:00', end: '10:00' }, { start: '18:30', end: '19:30' }] };
  assert.deepEqual(moveOptions(pre, '18:30', [1], { 1: [{ start: '07:00', end: '10:00' }, { start: '19:00', end: '20:00' }] }, post), ['09:00', '19:00']);
  assert.deepEqual(moveOptions(pre, '18:30', [1], { 1: [{ start: '07:00', end: '10:00' }, { start: '19:00', end: '20:00' }] }, post, was), ['19:00']);
  assert.deepEqual(moveOptions(pre, '18:30', [1, 2], { 1: [{ start: '19:00', end: '20:00' }], 2: [] }), []); // must fit on every day it left
  assert.deepEqual(moveClassTime(pre, '18:30', '19:00').times, [{ start: '08:00', end: '09:00' }, { start: '19:00', end: '20:00' }]);
  assert.deepEqual(moveClassTime(pre, '08:00', '07:30'), { ...pre, start: '07:30', end: '08:30', times: [{ start: '07:30', end: '08:30' }, { start: '18:30', end: '19:30' }] });
  const h = hoursForMove({ 1: [{ start: '07:00', end: '09:00' }, { start: '19:00', end: '20:00' }], 2: [{ start: '07:00', end: '09:00' }, { start: '18:30', end: '19:30' }], 3: [{ start: '17:00', end: '19:00' }] }, [1, 2, 3], '18:30', '19:00', 60);
  assert.deepEqual(h[1], [{ start: '07:00', end: '09:00' }, { start: '19:00', end: '20:00' }]); // already there
  assert.deepEqual(h[2], [{ start: '07:00', end: '09:00' }, { start: '19:00', end: '20:00' }]); // the old class range becomes the new one
  assert.deepEqual(h[3], [{ start: '17:00', end: '20:00' }]); // added, joined with the hours before it
  assert.deepEqual(joinRanges([{ start: '10:00', end: '11:00' }, { start: '09:00', end: '10:00' }]), [{ start: '09:00', end: '11:00' }]);
});
