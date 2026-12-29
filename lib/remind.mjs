// Email reminders to experts before their online sessions (server/remind.mjs). Pure, so it is easy to test.
import { minutesUntil } from './time.mjs';
import { meetingLink, sessionTitle } from './sessions.mjs';
import { json } from './util.mjs';

export const REMIND_BEFORE = 10;

// rows: coming online sessions ({pro_id, service_id, title, date, start, end, data, client}). The ones starting in the
// next REMIND_BEFORE minutes, one reminder per expert and start time (a group class is one email, however many booked).
export function dueReminders(rows, now, before = REMIND_BEFORE) {
  const map = new Map();
  for (const r of rows) {
    const mins = minutesUntil(r.date, r.start, now);
    if (mins < 0 || mins > before) continue;
    const data = json(r.data), key = `${r.pro_id}|${r.date}|${r.start}`;
    if (!map.has(key)) map.set(key, { proId: r.pro_id, title: sessionTitle(r.title, r.service_id, data), date: r.date, start: r.start, end: r.end, mins, group: data.group === true, people: [], link: '' });
    const x = map.get(key);
    x.people.push(r.client || 'Client');
    const l = meetingLink(data.meetUrl);
    if (!x.link && l.ok) x.link = l.url;
  }
  return [...map.values()];
}

const time12 = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

// The email for one reminder. The expert's own meeting link, never the family's Join link (that would mark the family present).
export function reminderMail(x, name, dashboard) {
  const when = x.mins < 1 ? 'now' : `in ${x.mins} minute${x.mins === 1 ? '' : 's'}`;
  const who = x.group ? `Group class, ${x.people.length} booked` : `1-to-1 with ${x.people[0]}`;
  return {
    subject: `Starts ${when}: ${x.title} at ${time12(x.start)}`,
    text: [`Hi ${name},`, '', `Your session starts ${when}.`, '', x.title, who, `${time12(x.start)} – ${time12(x.end)}`, '',
      x.link ? `Join: ${x.link}` : `The meeting link is not ready yet. Open your dashboard: ${dashboard}`, '', 'Cradlewell'].join('\n'),
  };
}
