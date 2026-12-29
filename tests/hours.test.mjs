import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slotsFromHours, hoursFromSlots, guessStep, cleanHours, hoursFromFree, weekHours } from '../lib/hours.mjs';

test('hours become start times, each session ending by the range end', () => {
  assert.deepEqual(slotsFromHours([{ start: '09:00', end: '12:00' }], 60), ['09:00', '10:00', '11:00']);
  assert.deepEqual(slotsFromHours([{ start: '09:45', end: '11:00' }], 30), ['09:45', '10:15']);
  assert.deepEqual(slotsFromHours([{ start: '09:00', end: '10:00' }, { start: '14:00', end: '15:00' }], 30), ['09:00', '09:30', '14:00', '14:30']);
});

test('start times back to hours: a gap starts a new range', () => {
  assert.deepEqual(hoursFromSlots(['09:00', '10:00', '11:00', '15:00'], 60), [{ start: '09:00', end: '12:00' }, { start: '15:00', end: '16:00' }]);
  assert.deepEqual(hoursFromSlots([], 60), []);
  assert.deepEqual(weekHours({ 1: ['10:00'] }, 30)[1], [{ start: '10:00', end: '10:30' }]);
});

test('the session length is the usual gap between start times', () => {
  assert.equal(guessStep({ 1: ['09:00', '09:30', '10:00'], 2: ['11:00', '12:00'] }), 30);
  assert.equal(guessStep({ 1: ['10:00'] }), 60);
});

test('hours from the page are checked', () => {
  const ok = cleanHours({ step: 60, hours: { 1: [{ start: '14:00', end: '16:00' }, { start: '09:00', end: '11:00' }] } });
  assert.deepEqual(ok.hours[1], [{ start: '09:00', end: '11:00' }, { start: '14:00', end: '16:00' }]);
  assert.deepEqual(ok.week[1], ['09:00', '10:00', '14:00', '15:00']);
  assert.deepEqual(ok.week[0], []);
  assert.match(cleanHours({ step: 7, hours: {} }).error, /how long a session/);
  assert.match(cleanHours({ step: 60, hours: { 1: [{ start: '10:00', end: '09:00' }] } }).error, /after the start/);
  assert.match(cleanHours({ step: 60, hours: { 1: [{ start: '09:00', end: '09:30' }] } }).error, /shorter than one 60-minute session/);
  assert.match(cleanHours({ step: 60, hours: { 2: [{ start: '09:00', end: '12:00' }, { start: '11:00', end: '13:00' }] } }).error, /overlap/);
  assert.match(cleanHours({ step: 60, hours: { 1: [{ start: '9am', end: '10:00' }] } }).error, /Choose a start/);
});

test('Cal.com free times show as weekly hours: a booking one week does not hide the hour', () => {
  // Monday 28 Dec: 10:00 booked; Monday 4 Jan: 10:00 free. Tuesday: nothing.
  const { hours, step } = hoursFromFree({ '2026-12-28': ['09:30', '10:30'], '2027-01-04': ['09:30', '10:00', '10:30'] });
  assert.equal(step, 30);
  assert.deepEqual(hours[1], [{ start: '09:30', end: '11:00' }]);
  assert.deepEqual(hours[2], []);
});

import { calWeekToHours, hoursToCalWeek, calOverridesOut, overridesToCal, cleanOverrides, cleanWeekHours } from '../lib/hours.mjs';

test('Cal.com weekly hours to the page and back', () => {
  const cal = [{ days: ['Monday', 'Tuesday'], startTime: '09:45', endTime: '19:00' }, { days: ['Saturday'], startTime: '10:00:00', endTime: '13:00:00' }];
  const h = calWeekToHours(cal);
  assert.deepEqual(h[1], [{ start: '09:45', end: '19:00' }]);
  assert.deepEqual(h[6], [{ start: '10:00', end: '13:00' }]);
  assert.deepEqual(h[0], []);
  assert.deepEqual(hoursToCalWeek(h), [{ days: ['Monday', 'Tuesday'], startTime: '09:45', endTime: '19:00' }, { days: ['Saturday'], startTime: '10:00', endTime: '13:00' }]);
});

test('Cal.com date overrides: a whole day off is 00:00 to 00:00', () => {
  const out = calOverridesOut([{ date: '2027-01-05', startTime: '14:00', endTime: '16:00' }, { date: '2027-01-05', startTime: '09:00', endTime: '12:00' }, { date: '2027-01-02', startTime: '00:00', endTime: '00:00' }]);
  assert.deepEqual(out, [{ date: '2027-01-02', unavailable: true, ranges: [] }, { date: '2027-01-05', unavailable: false, ranges: [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '16:00' }] }]);
  assert.deepEqual(overridesToCal(out), [{ date: '2027-01-02', startTime: '00:00', endTime: '00:00' }, { date: '2027-01-05', startTime: '09:00', endTime: '12:00' }, { date: '2027-01-05', startTime: '14:00', endTime: '16:00' }]);
});

test('overrides and hours from the page are checked', () => {
  assert.match(cleanOverrides([{ date: '2027-02-30', unavailable: true }]).error, /Choose a date/);
  assert.match(cleanOverrides([{ date: '2027-01-05', unavailable: true }, { date: '2027-01-05', unavailable: true }]).error, /two overrides/);
  assert.match(cleanOverrides([{ date: '2027-01-05', unavailable: false, ranges: [] }]).error, /Add hours/);
  assert.equal(cleanOverrides([{ date: '2027-01-05', unavailable: false, ranges: [{ start: '09:00', end: '10:00' }] }]).overrides.length, 1);
  assert.deepEqual(cleanWeekHours({ 1: [{ start: '09:45', end: '10:00' }] }).hours[1], [{ start: '09:45', end: '10:00' }]); // no session-length rule on Cal.com
});

test('booked sessions and Cal.com hours: what would lose its time', async () => {
  const { fitsHours, lostByHours, inZone } = await import('../lib/hours.mjs');
  const mon = '2027-01-04'; // a Monday
  const week = { hours: { 1: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '23:59' }] }, overrides: [], timeZone: 'Asia/Kolkata' };
  const s = (start, end, date = mon) => ({ date, start, end });
  assert.equal(fitsHours(week, s('10:00', '11:00')), true);
  assert.equal(fitsHours(week, s('12:30', '13:30')), false, 'across the gap');
  assert.equal(fitsHours(week, s('23:00', '00:00')), true, 'to midnight, the range ends 23:59');
  assert.equal(fitsHours(week, s('10:00', '11:00', '2027-01-05')), false, 'Tuesday is off');
  assert.equal(fitsHours({ ...week, overrides: [{ date: mon, unavailable: true, ranges: [] }] }, s('10:00', '11:00')), false);
  assert.equal(fitsHours({ ...week, overrides: [{ date: '2027-01-05', unavailable: false, ranges: [{ start: '09:00', end: '12:00' }] }] }, s('10:00', '11:00', '2027-01-05')), true);
  // A schedule in London: 15:30 India time is 10:00 there in January
  assert.deepEqual(inZone(mon, '15:30', 'Europe/London'), { date: mon, time: '10:00' });
  assert.equal(fitsHours({ ...week, timeZone: 'Europe/London' }, s('15:30', '16:00')), true);
  const off = { ...week, hours: {} };
  assert.deepEqual(lostByHours([s('10:00', '11:00'), s('12:30', '13:30')], week, off), [s('10:00', '11:00')], 'only what fits now can be lost');
});
