// Yoga class times and the teacher's weekly hours. A yoga class runs at the times the Cradlewell team sets in the
// admin dashboard (custom_services.group_class: {days, start, end, times?}); the teacher's weekly hours (My times) must
// not take away a time when it runs. Pure rules, no database.
import { toMin } from './time.mjs';

// The days a yoga class can run: the app picks them by the number of classes bought (8: Tue and Thu, 12: Mon, Wed and
// Fri, 20: Monday to Friday; src/lib/catalog.js DAYS_BY_COUNT), so both yoga classes run on any weekday, whatever days
// the admin dashboard keeps with the class.
export const YOGA_DAYS = [1, 2, 3, 4, 5];

// Prenatal and postnatal yoga, with the times the app uses until the admin dashboard sets them (the app's
// src/lib/catalog.js DEFAULT_CLASS).
export const YOGA = {
  'prenatal-yoga': { name: 'Prenatal Yoga', group: { days: YOGA_DAYS, start: '08:00', end: '09:00', times: [{ start: '08:00', end: '09:00' }, { start: '18:30', end: '19:30' }] } },
  'postnatal-yoga': { name: 'Postnatal Yoga', group: { days: YOGA_DAYS, start: '07:00', end: '08:00' } },
};

// Every time the class runs: [{start, end}].
export const classTimes = (g) => (g?.times?.length ? g.times : g?.start ? [{ start: g.start, end: g.end }] : []);

const DAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const ampm = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`; };
const covers = (ranges, t) => (ranges ?? []).some((r) => toMin(r.start) <= toMin(t) && toMin(t) < toMin(r.end));

// The whole class (start to end) inside the hours, ranges that touch counted as one.
const fits = (ranges, t) => joinRanges(ranges ?? []).some((r) => toMin(r.start) <= toMin(t.start) && toMin(t.end) <= toMin(r.end));

// Yoga times the new weekly hours take away: a class on one of its days that the old hours held whole and the new ones
// do not (7:30-8:30 pm no longer holds an 8-9 pm class), or whose start the old hours covered and the new ones do not.
// Hours that never covered it (the teacher keeps them apart) are left alone.
// classes: [{name, group}]; hours: {0..6: [{start, end}]}. -> [{name, day, start, text}]
export function yogaTakenAway(classes, oldHours, newHours) {
  const out = [];
  for (const c of classes) for (const t of classTimes(c.group)) for (const d of c.group.days ?? []) {
    if (covers(oldHours?.[d], t.start) && (fits(oldHours[d], t) ? !fits(newHours?.[d], t) : !covers(newHours?.[d], t.start))) out.push({ name: c.name, day: d, start: t.start, text: `${c.name} at ${ampm(t.start)} on ${DAY_NAMES[d]}` });
  }
  return out;
}

// --- moving a yoga class to new hours ------------------------------------------------------------------------------
// The teacher changes her hours so a class time drops out (6:30 pm no longer in Monday's hours, 7 pm added): instead
// of refusing, the page asks whether to move that class to a time in the new hours. The class then runs at the new
// time on every class day, her hours on those days follow, and the classes already booked move with it.
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const classLength = (group, from) => { const t = classTimes(group).find((x) => x.start === from); return t ? toMin(t.end) - toMin(t.start) : 0; };

// Where the class at `from` can move: start times, every 15 minutes, at which the whole class fits inside the new
// hours on every day it was taken away, overlapping no other yoga class time (busy: [{start, end}] of the teacher's
// other classes; this class's other times are added here). oldHours given: only in the hours she changed or added
// (a range not there before), so the class goes where she moved it, not into free time she already had.
export function moveOptions(group, from, days, hours, busy = [], oldHours = null) {
  const len = classLength(group, from), out = [];
  if (!len || !days.length) return out;
  const others = [...busy, ...classTimes(group).filter((t) => t.start !== from)];
  const isNew = (d, r) => !oldHours || !(oldHours[d] ?? []).some((o) => o.start === r.start && o.end === r.end);
  for (let m = 0; m + len <= 24 * 60; m += 15) {
    if (others.some((t) => m < toMin(t.end) && toMin(t.start) < m + len)) continue;
    if (days.every((d) => (hours?.[d] ?? []).some((r) => isNew(d, r) && toMin(r.start) <= m && m + len <= toMin(r.end)))) out.push(hhmm(m));
  }
  return out;
}

// The class with its time `from` moved to `to` (the same length). start/end follow its first time.
export function moveClassTime(group, from, to) {
  const len = classLength(group, from);
  const times = classTimes(group).map((t) => (t.start === from ? { start: to, end: hhmm(toMin(to) + len) } : t)).sort((a, b) => a.start.localeCompare(b.start));
  return { ...group, start: times[0].start, end: times[0].end, times };
}

// Ranges sorted, the ones that touch or overlap joined.
export function joinRanges(list) {
  const out = [];
  for (const r of [...list].sort((a, b) => a.start.localeCompare(b.start))) {
    const last = out.at(-1);
    if (last && toMin(r.start) <= toMin(last.end)) { if (toMin(r.end) > toMin(last.end)) last.end = r.end; } else out.push({ ...r });
  }
  return out;
}

// The hours on every class day, made to keep the moved class: a range that was exactly the old class becomes the new
// one; a day whose hours do not hold the new time yet gets it added (joined with the hours around it).
export function hoursForMove(hours, days, from, to, len) {
  const oldEnd = hhmm(toMin(from) + len), newEnd = hhmm(toMin(to) + len), out = { ...hours };
  for (const d of days) {
    let list = (hours?.[d] ?? []).map((r) => (r.start === from && r.end === oldEnd ? { start: to, end: newEnd } : { ...r }));
    if (!covers(list, to) || !list.some((r) => toMin(r.start) <= toMin(to) && toMin(newEnd) <= toMin(r.end))) list = joinRanges([...list, { start: to, end: newEnd }]);
    out[d] = list;
  }
  return out;
}
