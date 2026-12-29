// An email to each expert 10 minutes before each of their online sessions, with the meeting link (lib/remind.mjs).
// Checked every minute. Each reminder is kept in xd_reminders before it is sent, so it goes once, even with two servers.
// A session moved to a new time gets a new reminder.
import { db } from './db.mjs';
import { env } from './env.mjs';
import { mailOn, sendMail } from './mail.mjs';
import { allExperts } from './experts.mjs';
import { nowIST, addDays } from '../lib/time.mjs';
import { dueReminders, reminderMail } from '../lib/remind.mjs';

const dashboard = () => (env('XD_PUBLIC_URL') || `http://localhost:${env('PORT', '5180')}`).replace(/\/+$/, '');

export async function sendReminders(now = nowIST()) {
  const [rows] = await db().query(
    `SELECT s.pro_id, s.service_id, s.title, s.date, s.start, s.end, s.data, c.name AS client
     FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.mode = 'online' AND s.status = 'confirmed' AND s.date IN (?, ?)`, [now.date, addDays(now.date, 1)]);
  const due = dueReminders(rows, now);
  if (!due.length) return 0;
  const experts = new Map((await allExperts()).filter((e) => e.access).map((e) => [e.id, e]));
  let sent = 0;
  for (const x of due) {
    const e = experts.get(x.proId);
    if (!e) continue;
    const key = [x.proId, x.date, x.start];
    const [r] = await db().query('INSERT IGNORE INTO xd_reminders (pro_id, date, start, sent_at) VALUES (?,?,?,?)', [...key, Date.now()]);
    if (!r.affectedRows) continue; // already sent
    try { await sendMail({ to: e.email, ...reminderMail(x, e.name, dashboard()) }); sent += 1; }
    catch (err) { // tried again next minute
      await db().query('DELETE FROM xd_reminders WHERE pro_id = ? AND date = ? AND start = ?', key);
      console.error('Reminder email:', err.message);
    }
  }
  return sent;
}

export function startReminders() {
  if (!mailOn()) { console.log('Expert reminders off: email is not set up (SMTP_ settings in .env.local).'); return; }
  const run = async () => {
    try { await sendReminders(); await db().query('DELETE FROM xd_reminders WHERE date < ?', [addDays(nowIST().date, -7)]); }
    catch (e) { console.error('Reminders:', e.message); }
  };
  setInterval(run, 60e3);
  setTimeout(run, 5e3);
}
