import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursFromHashCal } from '../lib/hours.mjs';
import { hashLink, calLink } from '../lib/sessions.mjs';

test('a HashCal booking link is read; a Cal.com link is not one', () => {
  assert.deepEqual(hashLink('https://cal.hashboard.in/fimscliniq/30mins-pregnancy-weaning-nutrition-consultation'), { username: 'fimscliniq', slug: '30mins-pregnancy-weaning-nutrition-consultation' });
  assert.equal(hashLink('https://cal.com/meera/lactation'), null);
  assert.equal(hashLink('http://cal.hashboard.in/a/b'), null);
  assert.equal(hashLink('https://cal.hashboard.in.evil.com/a/b'), null);
  assert.equal(calLink('https://cal.hashboard.in/a/b'), null);
});

test("HashCal's weekly rows become weekly hours, back-to-back rows joined", () => {
  const rows = [
    { dayOfWeek: 2, startTime: '11:30', endTime: '12:00' }, { dayOfWeek: 2, startTime: '11:00', endTime: '11:30' }, { dayOfWeek: 2, startTime: '12:00', endTime: '12:30' },
    { dayOfWeek: 4, startTime: '09:00', endTime: '10:00' }, { dayOfWeek: 4, startTime: '15:00', endTime: '16:00' },
    { dayOfWeek: 9, startTime: '09:00', endTime: '10:00' }, { dayOfWeek: 1, startTime: 'soon', endTime: '10:00' }, { dayOfWeek: 1, startTime: '10:00', endTime: '09:00' },
  ];
  const h = hoursFromHashCal(rows);
  assert.deepEqual(h[2], [{ start: '11:00', end: '12:30' }]);
  assert.deepEqual(h[4], [{ start: '09:00', end: '10:00' }, { start: '15:00', end: '16:00' }]);
  assert.deepEqual([h[0], h[1], h[3], h[5], h[6]], [[], [], [], [], []]);
  assert.deepEqual(hoursFromHashCal(null)[2], []);
});
