import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingOf, sameName, byPerson, matchPeople, minutesNeeded } from '../lib/autoatt.mjs';

test('meeting IDs and codes from links', () => {
  assert.deepEqual(meetingOf('https://us02web.zoom.us/j/85012345678?pwd=abc'), { app: 'zoom', id: '85012345678' });
  assert.deepEqual(meetingOf('https://zoom.us/wc/join/85012345678'), { app: 'zoom', id: '85012345678' });
  assert.deepEqual(meetingOf('https://meet.google.com/ABC-defg-hij'), { app: 'meet', id: 'abc-defg-hij' });
  assert.equal(meetingOf('https://zoom.us/my/neha.yoga'), null);
  assert.equal(meetingOf('https://meet.google.com/'), null);
  assert.equal(meetingOf('https://app.cal.com/booking/x'), null);
  assert.equal(meetingOf('not a link'), null);
});

test('names match on first name and the start of the second', () => {
  assert.ok(sameName('Divya S.', 'Divya Sharma'));
  assert.ok(sameName('Divya Sharma', 'divya'));
  assert.ok(sameName('Priya M.', 'Dr. Priya M'));
  assert.ok(!sameName('Divya S.', 'Divya Kumar'));
  assert.ok(!sameName('Divya S.', 'Kavya S.'));
  assert.ok(!sameName('Divya', "iPhone"));
});

test('rejoins are added up per person', () => {
  const p = byPerson([{ name: 'Asha K', email: '', minutes: 20 }, { name: 'asha k.', email: '', minutes: 15.4 }, { name: 'Ravi', email: 'r@x.co', minutes: 5 }]);
  assert.deepEqual(p.map((x) => [x.name, x.minutes]), [['Asha K', 35], ['Ravi', 5]]);
});

const booked = [
  { sessionId: 's1', name: 'Divya S.', email: 'divya@x.co' },
  { sessionId: 's2', name: 'Fatima N.', email: '' },
  { sessionId: 's3', name: 'Lakshmi R.', email: '' },
];
const host = { name: 'Neha R.', email: 'neha@x.co' };

test('present by email or name, the expert left out, short visits left to the expert', () => {
  const r = matchPeople(booked, [
    { name: 'D', email: 'Divya@x.co', minutes: 50 },
    { name: 'Fatima Noor', email: '', minutes: 4 },
    { name: 'Neha R', email: 'neha@x.co', minutes: 60 },
  ], { host });
  assert.deepEqual(r.present, ['s1']);
  // Fatima left after 4 minutes and Lakshmi did not join: both absent.
  assert.deepEqual(r.absent, ['s2', 's3']);
  assert.deepEqual(r.joined, [{ name: 'D', minutes: 50, sessionId: 's1', short: false }, { name: 'Fatima Noor', minutes: 4, sessionId: 's2', short: true }]);
});

test('an unknown name does not stop the others being marked absent', () => {
  const r = matchPeople(booked, [{ name: 'Divya Sharma', minutes: 40 }, { name: 'iPhone', minutes: 45 }], { host });
  assert.deepEqual(r.present, ['s1']);
  assert.deepEqual(r.absent, ['s2', 's3']);
  assert.equal(r.joined.find((p) => p.name === 'iPhone').sessionId, null);
});

test('two people who fit the same name: neither is matched', () => {
  const two = [{ sessionId: 'a', name: 'Priya M.' }, { sessionId: 'b', name: 'Priya K.' }];
  const r = matchPeople(two, [{ name: 'Priya', minutes: 40 }]);
  assert.deepEqual(r.present, []);
  assert.deepEqual(r.absent, ['a', 'b']);
});

test('a family who shares the expert\'s first name is not left out as the expert', () => {
  const nehaFamily = [{ sessionId: 'n1', name: 'Neha Reddy', email: 'nreddy@x.co' }];
  // By email: always that family, whatever the name.
  assert.deepEqual(matchPeople(nehaFamily, [{ name: 'Neha', email: 'nreddy@x.co', minutes: 50 }], { host }).present, ['n1']);
  // By name (Google Meet has no emails): the expert joined by email, the family by name.
  assert.deepEqual(matchPeople(nehaFamily, [{ name: 'Neha R', email: 'neha@x.co', minutes: 60 }, { name: 'Neha Reddy', minutes: 50 }], { host }).present, ['n1']);
  // A name that fits nobody booked but fits the expert is still left out.
  assert.equal(matchPeople(booked, [{ name: 'Neha R', minutes: 60 }], { host }).joined.length, 0);
});

test('nobody joined: everyone booked is absent', () => {
  assert.deepEqual(matchPeople(booked, [{ name: 'Neha', email: 'neha@x.co', minutes: 30 }], { host }).absent, ['s1', 's2', 's3']);
});

test('how long someone must stay depends on the length', () => {
  assert.equal(minutesNeeded(60), 30);
  assert.equal(minutesNeeded(90), 30);
  assert.equal(minutesNeeded(45), 20);
  assert.equal(minutesNeeded(30), 10);
  assert.equal(minutesNeeded(20), 10);
});
