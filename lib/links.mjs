// Meeting links made by the dashboard (server/links.mjs) for experts on the Cradlewell calendar (no Cal.com link):
// pure rules, no network and no database, so they are easy to test.
import { meetingOf } from './autoatt.mjs';

// Which app an expert's meetings are on: Zoom for yoga, Google Meet for everything else.
export const appForServices = (services) => ((services ?? []).some((id) => /yoga/i.test(String(id))) ? 'zoom' : 'meet');

// The app to make this meeting on, from what the expert connected ({zoom, meet}: true when it can make links):
// the usual one for the service, else the other one, else null (nothing connected: no link yet).
export function appFor(serviceId, can) {
  const want = appForServices([serviceId]);
  const other = want === 'zoom' ? 'meet' : 'zoom';
  return can[want] ? want : can[other] ? other : null;
}

// One meeting per group class (everyone booked into it) or per 1-to-1 session. A 1-to-1 session keeps its key when it
// is moved (the meeting moves with it); a moved group class is a new class (a new meeting; the old one is removed).
export const meetingKey = (s) => (s.group ? `g|${s.serviceId}|${s.date}|${s.start}` : `s|${s.id}`);

// Whether the dashboard looks after this session's link: not a Cal.com booking (Cal.com made its link), and either no
// real link yet (none, or the app's placeholder https://meet.google.com/) or a link the dashboard made (xdLink), even
// one of a meeting it has since removed (a moved class, a session given to another expert): that gets a new meeting.
// A link the expert typed clears xdLink (server/data.mjs), so it is never replaced; one they shared on today's card
// (pasted, any kind of link, a personal Zoom room too) is never replaced either.
export const managed = (s) => !s.calUid && !s.pasted && (!meetingOf(s.meetUrl) || !!s.xdLink);

// India date and time -> "2026-12-24T10:00:00+05:30".
export const istIso = (date, time) => `${date}T${time}:00+05:30`;
export const minutesBetween = (start, end) => {
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return m(end) - m(start);
};

// A time (ms) -> { date, time } in India time.
export function istParts(ms) {
  const d = new Date(ms + 330 * 60e3).toISOString();
  return { date: d.slice(0, 10), time: d.slice(11, 16) };
}

// The expert's Google Calendar events -> the times they are really busy ([{start, end}] ISO): their own events and
// invites they said yes to. An invite they never answered or turned down does not count (anyone can put one in their
// calendar and so close their times to families), nor an event marked "free", a cancelled one, or a working location.
// An all-day event takes the whole India day (its end date is the day after).
export function busyOf(events) {
  const out = [];
  for (const e of events) {
    if (e.status === 'cancelled' || e.transparency === 'transparent' || ['workingLocation', 'birthday'].includes(e.eventType)) continue;
    const me = (e.attendees ?? []).find((a) => a.self);
    if (!(e.organizer?.self || me?.responseStatus === 'accepted' || !e.attendees?.length)) continue;
    const at = (x) => x?.dateTime ?? (x?.date ? `${x.date}T00:00:00+05:30` : null);
    const start = at(e.start), end = at(e.end);
    if (start && end) out.push({ start, end });
  }
  return out;
}

// Busy times from Google ([{start, end}] ISO) -> one row per India day: [{date, start, end}] ("24:00" never: a busy time
// up to midnight ends at 23:59). Times that are the expert's own Cradlewell sessions are left out (sessions:
// [{date, start, end}]): those are already booked, and the family moving her own session must not be blocked by it.
export function busyRows(busy, sessions = []) {
  const own = new Set(sessions.map((s) => `${s.date}|${s.start}|${s.end}`));
  const out = [];
  for (const b of busy) {
    let from = Date.parse(b.start);
    const to = Date.parse(b.end);
    if (!(to > from)) continue;
    while (from < to) {
      const a = istParts(from);
      const dayEnd = Date.parse(`${a.date}T00:00:00+05:30`) + 864e5;
      const until = Math.min(to, dayEnd);
      const z = until === dayEnd ? { date: a.date, time: '23:59' } : istParts(until);
      if (z.time > a.time && !own.has(`${a.date}|${a.time}|${z.time}`)) out.push({ date: a.date, start: a.time, end: z.time });
      from = until;
    }
  }
  return out;
}

// A family's email that Google can invite (the app's sample addresses never).
export const invitable = (email) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email ?? '') && !/@example\.(com|org)$/i.test(email) ? String(email).trim() : '');

// --- the expert's own times (the "My times" page) ------------------------------------------------------------------
// A week: start times for each day, {0: [...Sunday], 1: [...Monday], ... 6: [...]}; a day with none is off. Kept in the
// app as day_slots, with work_days (the days that have times) and slots (every time, any day) for older readers.
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const dowOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

// The week as saved: day_slots when there is one, else the same slots on every working day.
export function weekOf(workDays, slots, daySlots) {
  const out = {};
  for (let d = 0; d < 7; d++) {
    const own = daySlots && typeof daySlots === 'object' ? daySlots[d] ?? daySlots[String(d)] : undefined;
    out[d] = Array.isArray(own) ? [...own].map(String).sort() : (workDays ?? []).map(Number).includes(d) ? [...(slots ?? [])].map(String).sort() : [];
  }
  return out;
}

// A week from the page, checked and tidied: {week, workDays, slots} or {error}.
export function cleanWeek(b) {
  const week = {};
  for (let d = 0; d < 7; d++) {
    const list = [...new Set((Array.isArray(b?.week?.[d]) ? b.week[d] : []).map((x) => String(x).trim()))].sort();
    const bad = list.find((x) => !TIME.test(x));
    if (bad) return { error: `"${bad}" is not a time. Use the time picker, e.g. 10:00.` };
    if (list.length > 96) return { error: `At most 96 start times on ${DAYS[d]}.` };
    week[d] = list;
  }
  const workDays = Object.keys(week).map(Number).filter((d) => week[d].length);
  if (!workDays.length) return { error: 'Turn on at least one day, with a start time.' };
  return { week, workDays, slots: [...new Set(workDays.flatMap((d) => week[d]))].sort() };
}

// The start times on a date: its own (a specific date, [] not available) when it has them, else its weekday's.
export const timesOnDate = (week, dates, date) => (Array.isArray(dates?.[date]) ? dates[date] : week?.[dowOf(date)] ?? []);

// Booked 1-to-1 sessions the new week (and specific dates) leave without a time: on before (the time was open, or the
// day was on) and not now. They must be moved first. sessions: [{date, start, ...}] still to come.
export function lostSessions(sessions, before, after, beforeDates = null, afterDates = null) {
  return sessions.filter((s) => {
    const b = timesOnDate(before, beforeDates, s.date), a = timesOnDate(after, afterDates, s.date);
    if (a.includes(s.start)) return false;
    return b.includes(s.start) || (b.length > 0 && !a.length);
  });
}
