import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, list, fail } from '../lib/util.mjs';
import { isDate } from '../lib/time.mjs';
import { calLink } from '../lib/sessions.mjs';

test('a JSON column: object, string, empty or broken', () => {
  assert.deepEqual(json({ a: 1 }), { a: 1 });
  assert.deepEqual(json('{"a":1}'), { a: 1 });
  assert.deepEqual(json(null), {});
  assert.deepEqual(json('not json'), {});
  assert.equal(json(undefined, null), null);
  assert.deepEqual(list('[1,2]'), [1, 2]);
  assert.deepEqual(list('{"a":1}'), []);
  assert.deepEqual(list(null), []);
});

test('an error the page may show', () => {
  const e = fail(409, 'Busy.');
  assert.equal(e.message, 'Busy.'); assert.equal(e.status, 409); assert.equal(e.expose, true);
});

test('a real date: not 30 February, not a made-up shape', () => {
  assert.ok(isDate('2027-02-28'));
  assert.ok(isDate('2028-02-29')); // leap year
  assert.ok(!isDate('2027-02-29'));
  assert.ok(!isDate('2027-02-30'));
  assert.ok(!isDate('2027-13-01'));
  assert.ok(!isDate('27-02-01'));
  assert.ok(!isDate(undefined));
});

test('a Cal.com booking link, spaces around it forgiven', () => {
  assert.deepEqual(calLink('https://cal.com/ritu/consultation'), { username: 'ritu', slug: 'consultation' });
  assert.deepEqual(calLink(' https://app.cal.com/ritu/consultation?x=1 '), { username: 'ritu', slug: 'consultation' });
  assert.equal(calLink('https://cal.com/ritu'), null);
  assert.equal(calLink('http://cal.com/ritu/consultation'), null);
  assert.equal(calLink(''), null);
});
