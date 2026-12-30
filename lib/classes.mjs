// Yoga class times and the teacher's weekly hours. A yoga class runs at the times the Cradlewell team sets in the
// admin dashboard (custom_services.group_class: {days, start, end, times?}); the teacher's weekly hours (My times) must
// not take away a time when it runs. Pure rules, no database.
import { toMin } from './time.mjs';

// Prenatal and postnatal yoga, with the timetable the app uses until the admin dashboard sets one (the app's
// src/lib/catalog.js DEFAULT_CLASS).
export const YOGA = {
  'prenatal-yoga': { name: 'Prenatal Yoga', group: { days: [1, 3], start: '08:00', end: '09:00', times: [{ start: '08:00', end: '09:00' }, { start: '18:30', end: '19:30' }] } },
  'postnatal-yoga': { name: 'Postnatal Yoga', group: { days: [2, 5], start: '07:00', end: '08:00' } },
};

// Every time the class runs: [{start, end}].
export const classTimes = (g) => (g?.times?.length ? g.times : g?.start ? [{ start: g.start, end: g.end }] : []);

const DAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const ampm = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`; };
const covers = (ranges, t) => (ranges ?? []).some((r) => toMin(r.start) <= toMin(t) && toMin(t) < toMin(r.end));

// Yoga times the new weekly hours take away: a class start on one of its days that the old hours covered and the new
// ones do not. Hours that never covered it (the teacher keeps them apart) are left alone.
// classes: [{name, group}]; hours: {0..6: [{start, end}]}. -> [{name, day, start, text}]
export function yogaTakenAway(classes, oldHours, newHours) {
  const out = [];
  for (const c of classes) for (const t of classTimes(c.group)) for (const d of c.group.days ?? []) {
    if (covers(oldHours?.[d], t.start) && !covers(newHours?.[d], t.start)) out.push({ name: c.name, day: d, start: t.start, text: `${c.name} at ${ampm(t.start)} on ${DAY_NAMES[d]}` });
  }
  return out;
}
