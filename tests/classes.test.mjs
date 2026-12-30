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

test('a time the old hours never covered is left alone (Monday evening: no hours, the class runs anyway)', () => {
  assert.deepEqual(yogaTakenAway(classes, neha, { ...neha, 1: [{ start: '07:00', end: '09:00' }] }), []);
});
