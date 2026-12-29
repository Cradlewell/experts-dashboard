import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueReminders, reminderMail } from '../lib/remind.mjs';

const row = (o) => ({ pro_id: 'E1', service_id: 'lactation', title: 'Lactation Consultation', date: '2026-12-30', start: '10:00', end: '10:45', client: 'Asha', data: { meetUrl: 'https://meet.google.com/abc-defg-hij' }, ...o });

test('a reminder from 10 minutes before the start until it starts, not before and not after', () => {
  const at = (date, time) => dueReminders([row()], { date, time }).length;
  assert.equal(at('2026-12-30', '09:49'), 0);
  assert.equal(at('2026-12-30', '09:50'), 1);
  assert.equal(at('2026-12-30', '10:00'), 1);
  assert.equal(at('2026-12-30', '10:01'), 0);
  assert.equal(at('2026-12-29', '09:55'), 0);
});

test('just after midnight: the reminder comes the evening before', () => {
  assert.equal(dueReminders([row({ date: '2026-12-31', start: '00:05' })], { date: '2026-12-30', time: '23:58' }).length, 1);
});

test('a group class is one reminder with the number booked; other experts get their own', () => {
  const g = { group: true, meetUrl: 'https://zoom.us/j/123' };
  const due = dueReminders([row({ client: 'A', data: g }), row({ client: 'B', data: { group: true } }), row({ pro_id: 'E2' })], { date: '2026-12-30', time: '09:52' });
  assert.equal(due.length, 2);
  assert.deepEqual([due[0].group, due[0].people.length, due[0].link, due[0].mins], [true, 2, 'https://zoom.us/j/123', 8]);
});

test('the email: session, who, time and the meeting link; no link yet: the dashboard', () => {
  const [x] = dueReminders([row()], { date: '2026-12-30', time: '09:50' });
  const m = reminderMail(x, 'Meera', 'https://experts.example');
  assert.equal(m.subject, 'Starts in 10 minutes: Lactation Consultation at 10:00 AM');
  assert.match(m.text, /1-to-1 with Asha/);
  assert.match(m.text, /10:00 AM – 10:45 AM/);
  assert.match(m.text, /Join: https:\/\/meet\.google\.com\/abc-defg-hij/);
  const [y] = dueReminders([row({ data: { meetUrl: 'https://meet.google.com/' } })], { date: '2026-12-30', time: '10:00' });
  const n = reminderMail(y, 'Meera', 'https://experts.example');
  assert.match(n.subject, /^Starts now:/);
  assert.match(n.text, /not ready yet\. Open your dashboard: https:\/\/experts\.example/);
});
