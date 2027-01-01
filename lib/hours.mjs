// Weekly hours, like Cal.com's availability page: each day one or more ranges ({start, end}, 'HH:MM'). The Cradlewell
// app books from start times, so ranges become start times every `step` minutes, each session ending by the range's
// end (09:00–12:00 every 60 minutes: 09:00, 10:00, 11:00). Pure functions, so they are easy to test.
import { toMin } from './time.mjs';

export const STEPS = [15, 20, 30, 45, 60, 90, 120];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hhmm = (m) => (m >= 1440 ? '23:59' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);

// Start times inside the ranges, every step minutes.
export function slotsFromHours(ranges, step) {
  const out = new Set();
  for (const r of ranges ?? []) for (let m = toMin(r.start); m + step <= toMin(r.end); m += step) out.add(hhmm(m));
  return [...out].sort();
}

// The usual gap between start times (the session length the expert works in), one of STEPS; 60 when unclear.
export function guessStep(week) {
  const seen = new Map();
  for (const times of Object.values(week ?? {})) {
    const m = [...(times ?? [])].sort().map(toMin);
    for (let i = 1; i < m.length; i++) { const g = m[i] - m[i - 1]; if (STEPS.includes(g)) seen.set(g, (seen.get(g) ?? 0) + 1); }
  }
  return [...seen].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 60;
}

// Start times back to ranges: times `step` apart join one range, which ends one step after its last start.
export function hoursFromSlots(times, step) {
  const out = [];
  for (const m of [...(times ?? [])].sort().map(toMin)) {
    const last = out.at(-1);
    if (last && m === last.lastStart + step) { last.lastStart = m; last.end = m + step; } else out.push({ start: m, lastStart: m, end: m + step });
  }
  return out.map((r) => ({ start: hhmm(r.start), end: hhmm(r.end) }));
}

export const weekHours = (week, step) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, hoursFromSlots(week?.[d] ?? [], step)]));

// One day's ranges, checked and sorted: {list} or {error}. step: each range must fit one session (0: no such rule).
function cleanRanges(input, where, step = 0) {
  const list = (Array.isArray(input) ? input : []).map((r) => ({ start: String(r?.start ?? ''), end: String(r?.end ?? '') }));
  if (list.length > 10) return { error: `At most 10 ranges on ${where}.` };
  for (const r of list) {
    if (!TIME.test(r.start) || !TIME.test(r.end)) return { error: `Choose a start and an end time on ${where}.` };
    if (toMin(r.end) <= toMin(r.start)) return { error: `On ${where}, the end time must be after the start time.` };
    if (step && toMin(r.end) - toMin(r.start) < step) return { error: `On ${where}, ${r.start}–${r.end} is shorter than one ${step}-minute session.` };
  }
  list.sort((x, y) => x.start.localeCompare(y.start));
  for (let i = 1; i < list.length; i++) if (list[i].start < list[i - 1].end) return { error: `On ${where}, two ranges overlap.` };
  return { list };
}

// A week of ranges from the page: {hours} or {error}.
export function cleanWeekHours(input, step = 0) {
  const hours = {};
  for (let d = 0; d < 7; d++) {
    const r = cleanRanges(input?.[d], FULL[d], step);
    if (r.error) return r;
    hours[d] = r.list;
  }
  return { hours };
}

// Hours from the page, checked: {hours, step, week (start times)} or {error}.
export function cleanHours(b) {
  const step = Number(b?.step);
  if (!STEPS.includes(step)) return { error: 'Choose how long a session is.' };
  const h = cleanWeekHours(b?.hours, step);
  if (h.error) return h;
  return { hours: h.hours, step, week: Object.fromEntries(Object.entries(h.hours).map(([d, list]) => [d, slotsFromHours(list, step)])) };
}

// --- Cal.com schedules (server/calsched.mjs) ---------------------------------------------------------------------
// Cal.com keeps weekly hours as [{days: ['Monday', ...], startTime, endTime}] and date overrides as
// [{date, startTime, endTime}], several for one date when it has several ranges. A date the expert is not available at
// all is kept by Cal.com as one override from 00:00 to 00:00.
const DAY_IDX = new Map(FULL.map((d, i) => [d, i]));
const hm = (t) => String(t ?? '').slice(0, 5);

export function calWeekToHours(availability) {
  const out = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, []]));
  for (const a of availability ?? []) for (const day of a.days ?? []) if (DAY_IDX.has(day)) out[DAY_IDX.get(day)].push({ start: hm(a.startTime), end: hm(a.endTime) });
  for (const d of Object.keys(out)) out[d].sort((x, y) => x.start.localeCompare(y.start));
  return out;
}

export function hoursToCalWeek(hours) {
  const byRange = new Map();
  for (let d = 0; d < 7; d++) for (const r of hours?.[d] ?? []) {
    const k = `${r.start}|${r.end}`;
    (byRange.get(k) ?? byRange.set(k, []).get(k)).push(FULL[d]);
  }
  return [...byRange].map(([k, days]) => { const [startTime, endTime] = k.split('|'); return { days, startTime, endTime }; });
}

// Overrides for the page: [{date, unavailable, ranges}], by date.
export function calOverridesOut(overrides) {
  const byDate = new Map();
  for (const o of overrides ?? []) {
    const date = String(o.date ?? '').slice(0, 10), r = { start: hm(o.startTime), end: hm(o.endTime) };
    const x = byDate.get(date) ?? byDate.set(date, { date, unavailable: false, ranges: [] }).get(date);
    if (r.start === r.end) x.unavailable = true; else x.ranges.push(r);
  }
  return [...byDate.values()].map((x) => (x.unavailable ? { ...x, ranges: [] } : { ...x, ranges: x.ranges.sort((a, b) => a.start.localeCompare(b.start)) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export const overridesToCal = (list) => (list ?? []).flatMap((o) => (o.unavailable
  ? [{ date: o.date, startTime: '00:00', endTime: '00:00' }]
  : o.ranges.map((r) => ({ date: o.date, startTime: r.start, endTime: r.end }))));

// Overrides (specific dates) from the page, checked: {overrides} or {error}. step: each range must fit one session.
export function cleanOverrides(input, step = 0) {
  const list = Array.isArray(input) ? input : [];
  if (list.length > 400) return { error: 'Too many date overrides.' };
  const seen = new Set(), out = [];
  for (const o of list) {
    const date = String(o?.date ?? '');
    let real = false;
    try { real = /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date; } catch { /* not a date */ }
    if (!real) return { error: 'Choose a date for each override.' };
    if (seen.has(date)) return { error: `${date} has two overrides. Keep one.` };
    seen.add(date);
    if (o.unavailable) { out.push({ date, unavailable: true, ranges: [] }); continue; }
    const r = cleanRanges(o.ranges, date, step);
    if (r.error) return r;
    if (!r.list.length) return { error: `Add hours on ${date}, or mark it unavailable.` };
    out.push({ date, unavailable: false, ranges: r.list });
  }
  return { overrides: out.sort((a, b) => a.date.localeCompare(b.date)) };
}

// Cal.com free start times ({date: ['10:00', ...]}) -> the weekly hours they show: each weekday, every time it was
// free on any of those dates (a booking one week does not hide the hour), joined into ranges.
export function hoursFromFree(open) {
  const week = {};
  for (let d = 0; d < 7; d++) week[d] = new Set();
  for (const [date, times] of Object.entries(open ?? {})) {
    const d = new Date(`${date}T00:00:00Z`).getUTCDay();
    for (const t of times ?? []) week[d].add(t);
  }
  const lists = Object.fromEntries(Object.entries(week).map(([d, s]) => [d, [...s].sort()]));
  const step = guessStep(lists);
  return { hours: weekHours(lists, step), step };
}

// --- booked sessions and Cal.com hours ------------------------------------------------------------------------------
// A session's date and times (India time, as the app keeps them) in the schedule's time zone.
const IST = new Set(['', 'Asia/Kolkata', 'Asia/Calcutta']);
export function inZone(date, time, tz) {
  if (IST.has(tz ?? '')) return { date, time };
  const at = new Date(Date.parse(`${date}T${time}:00+05:30`));
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const endMin = (t) => (t === '23:59' ? 1440 : toMin(t));

// Does a session fit in these hours? {hours, overrides, timeZone}: a date override replaces that day's weekly hours;
// an unavailable one leaves nothing. The whole session must be inside one range.
export function fitsHours(sched, s) {
  const a = inZone(s.date, s.start, sched.timeZone), b = inZone(s.date, s.end, sched.timeZone);
  const from = toMin(a.time), to = b.date === a.date ? toMin(b.time) : 1440;
  const o = (sched.overrides ?? []).find((x) => x.date === a.date);
  const ranges = o ? (o.unavailable ? [] : o.ranges) : sched.hours?.[new Date(`${a.date}T00:00:00Z`).getUTCDay()] ?? [];
  return ranges.some((r) => toMin(r.start) <= from && to <= endMin(r.end));
}

// Booked sessions that fit the hours now but would not fit the new ones: they must be moved first.
export const lostByHours = (sessions, before, after) => sessions.filter((s) => fitsHours(before, s) && !fitsHours(after, s));

// HashCal's weekly times ([{dayOfWeek: 0 Sunday..6, startTime, endTime}], often one row per session) as weekly hours,
// back-to-back rows joined into one range: {0: [{start, end}], ...}.
export function hoursFromHashCal(rows) {
  const out = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, []]));
  const ok = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t ?? '');
  const list = (Array.isArray(rows) ? rows : []).filter((r) => out[r?.dayOfWeek] && ok(r.startTime) && ok(r.endTime) && r.endTime > r.startTime)
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));
  for (const r of list) {
    const day = out[r.dayOfWeek], last = day.at(-1);
    if (last && r.startTime <= last.end) { if (r.endTime > last.end) last.end = r.endTime; } else day.push({ start: r.startTime, end: r.endTime });
  }
  return out;
}
