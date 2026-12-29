// "My times": an expert on the Cradlewell calendar (no Cal.com link) sets their weekly hours, like Cal.com's
// availability page (each day on or off, with one or more ranges), and days off (date overrides, kept as leave).
// The app books from start times: the ranges become start times every `step` minutes (lib/hours.mjs), and the ranges
// themselves are kept in xd_hours so the page shows them as typed. Saved where the Cradlewell app keeps them
// (professionals.day_slots, with work_days and slots; the leaves table); then the app is told to load again.
// Booked sessions come first: a change that would leave one without its time (a day turned off, a time removed, leave)
// is refused with the list of those sessions, to move first (Change), then save again.
// An expert with a Cal.com link sets all this in Cal.com: the page shows the weekly hours their Cal.com free times
// show (read only).
import { db } from './db.mjs';
import { nowIST, addDays, canChange } from '../lib/time.mjs';
import { cleanWeek, weekOf, lostSessions } from '../lib/links.mjs';
import { cleanHours, cleanWeekHours, cleanOverrides, guessStep, weekHours, slotsFromHours, hoursFromFree, lostByHours } from '../lib/hours.mjs';
import { calHours, saveCalHours } from './calsched.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
const list = (v) => { if (Array.isArray(v)) return v; try { const x = JSON.parse(v ?? '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function bump() {
  try { await db().query(`UPDATE meta SET v = v + 1 WHERE k = 'version'`); }
  catch (e) { console.error(`My times: cannot tell the app to load again (${e.code ?? e.message}). See the README, "Database user".`); }
}

const parse = (d) => (typeof d === 'string' ? JSON.parse(d) : d ?? {});
const obj = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v ?? 'null'); } catch { return null; } };

// The expert's sessions still to come (from now), as the conflict list shows them: one row per 1-to-1 session or per
// group class. where: extra SQL on s (and its values).
async function comingUp(me, now, where = '', values = []) {
  const [rows] = await db().query(
    `SELECT s.id, s.service_id, s.title, s.date, s.start, s.end, s.data, c.name AS client FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.pro_id = ? AND s.mode = 'online' AND s.status = 'confirmed' AND (s.date > ? OR (s.date = ? AND s.start > ?))${where} ORDER BY s.date, s.start`,
    [me.id, now.date, now.date, now.time, ...values]);
  const out = new Map();
  for (const r of rows) {
    const d = parse(r.data), group = d.group === true;
    const k = group ? `g|${r.service_id}|${r.date}|${r.start}` : r.id;
    if (out.has(k)) { out.get(k).people += 1; continue; }
    out.set(k, { sessionId: r.id, title: r.title, client: group ? '' : String(r.client ?? '').replace(/\.$/, ''), group, people: 1,
      date: r.date, start: r.start, end: r.end, meetUrl: d.meetUrl ?? '', canChange: canChange(r.date, r.start, now) });
  }
  return [...out.values()];
}
const blocked = (message, conflicts) => Object.assign(fail(409, message), { extra: { conflicts } });

const onCal = (me) => !!me.expert.calUrl;
function ownCalendar(me) {
  if (onCal(me)) throw fail(400, 'Your days, times and leave are set in your Cal.com account.');
}

// --- Cal.com experts: their free times, as families see them --------------------------------------------------------
// The same public Cal.com call the Cradlewell app makes (no key needed for a public event type).
// 'calUrl|from|to' -> {at, open}. Kept a minute (quick month clicks), and only 10 seconds when the page asks for fresh
// times (the expert back from changing them in Cal.com).
const calCache = new Map();
const KEEP = 60e3, FRESH = 10e3;
const calEvent = (url) => { const m = /^https:\/\/(?:app\.)?cal\.com\/([^/?#]+)\/([^/?#]+)/i.exec(url ?? ''); return m ? { username: m[1], slug: m[2] } : null; };
const istParts = (iso) => { const d = new Date(Date.parse(iso) + 330 * 60e3).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; };

// {open: {'YYYY-MM-DD': ['10:00', ...]}} from one day to another, or {error}.
async function calOpen(calUrl, from, to, fresh = false) {
  const ev = calEvent(calUrl);
  if (!ev) return { error: 'Your Cal.com link in the admin dashboard is not a booking link. Ask the Cradlewell team to check it.' };
  const key = `${calUrl}|${from}|${to}`;
  const hit = calCache.get(key);
  if (hit && Date.now() - hit.at < (fresh ? FRESH : KEEP)) return { open: hit.open };
  const qs = new URLSearchParams({ eventTypeSlug: ev.slug, username: ev.username, start: from, end: to, timeZone: 'Asia/Kolkata' });
  try {
    const r = await fetch(`https://api.cal.com/v2/slots?${qs}`, { headers: { 'cal-api-version': '2024-09-04' }, signal: AbortSignal.timeout(15e3) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.status === 'error') throw new Error(`HTTP ${r.status} ${JSON.stringify(j.error ?? j).slice(0, 200)}`);
    const open = {};
    for (const list of Object.values(j.data ?? {})) for (const x of list ?? []) { const p = istParts(x.start ?? x); (open[p.date] ??= []).push(p.time); }
    for (const d of Object.keys(open)) open[d].sort();
    for (const [k, v] of calCache) if (Date.now() - v.at >= KEEP) calCache.delete(k);
    calCache.set(key, { at: Date.now(), open });
    return { open };
  } catch (e) {
    console.error(`Cal.com free times (${calUrl}): ${e.message}`);
    return { error: 'Could not load your times from Cal.com right now. Please try again in a few minutes.' };
  }
}

const AHEAD = 365; // booked sessions are looked at a year ahead
const CAL_DAYS = 28; // Cal.com: the weekly hours are read from the next four weeks of free times

export async function timesOf(me, fresh = false, now = nowIST()) {
  const last = addDays(now.date, AHEAD);
  if (onCal(me)) {
    // With the Cal.com API key the owner added for them: their Cal.com schedule, to change here. Without: the hours
    // their free times show, read only.
    let sched = null;
    try { sched = await calHours(me); } catch (e) { console.error(`Cal.com schedule (${me.id}):`, e.message); }
    if (sched?.editable) return { calendar: 'cal', today: now.date, ...sched };
    const c = await calOpen(me.expert.calUrl, now.date, addDays(now.date, CAL_DAYS - 1), fresh);
    return { calendar: 'cal', today: now.date, editable: false, ...(c.error ? { error: c.error } : hoursFromFree(c.open)) };
  }
  const [leaves] = await db().query('SELECT id, from_date, to_date, reason FROM leaves WHERE pro_id = ? AND to_date >= ? ORDER BY from_date', [me.id, now.date]);
  const week = await savedWeek(me);
  return {
    calendar: 'own', today: now.date, now: now.time, last, week, ...(await savedHours(me, week)),
    booked: await comingUp(me, now, ' AND s.date <= ?', [last]),
    leaves: leaves.map((l) => ({ id: l.id, from: l.from_date, to: l.to_date, reason: l.reason })),
  };
}

// SELECT *: day_slots is there only once the Cradlewell app has made it (an older app: the same times every day).
async function savedWeek(me) {
  const [[p]] = await db().query('SELECT * FROM professionals WHERE id = ?', [me.id]);
  return weekOf(list(p?.work_days), list(p?.slots), obj(p?.day_slots));
}

// The ranges as the expert typed them, when they still give the start times the app has (times changed in the admin
// dashboard since: the ranges are worked out from those times instead).
async function savedHours(me, week) {
  const [[h]] = await db().query('SELECT hours, step FROM xd_hours WHERE pro_id = ?', [me.id]);
  const raw = h && obj(h.hours); // MySQL keeps JSON keys in its own order: put each range back as {start, end}
  const hours = raw && Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, (raw[d] ?? []).map((r) => ({ start: r.start, end: r.end }))]));
  if (hours && [0, 1, 2, 3, 4, 5, 6].every((d) => JSON.stringify(slotsFromHours(hours[d] ?? [], h.step)) === JSON.stringify(week[d] ?? []))) return { hours, step: h.step };
  const step = guessStep(week);
  return { hours: weekHours(week, step), step };
}

// The week: weekly hours ({hours, step}) or, as before, each day's start times ({week}; none: the day is off).
export async function saveTimes(me, body, now = nowIST()) {
  if (onCal(me)) { // weekly hours and date overrides, saved to their Cal.com schedule
    const h = cleanWeekHours(body?.hours);
    if (h.error) throw fail(400, h.error);
    const o = cleanOverrides(body?.overrides);
    if (o.error) throw fail(400, o.error);
    const length = body?.length == null ? null : Number(body.length);
    if (length !== null && !(Number.isInteger(length) && length >= 5 && length <= 480)) throw fail(400, 'Choose a session length between 5 minutes and 8 hours.');
    // Booked sessions come first here too: hours or a day off that would take one's time away are refused.
    await saveCalHours(me, h.hours, o.overrides, async (current) => {
      const lost = lostByHours((await comingUp(me, now)).filter((x) => !x.group), current, { ...current, hours: h.hours, overrides: o.overrides });
      if (lost.length) throw blocked(`${lost.length === 1 ? 'A family has' : `${lost.length} families have`} booked ${lost.length === 1 ? 'a time' : 'times'} you are taking away. Reschedule ${lost.length === 1 ? 'it' : 'them'} first, then try again.`, lost);
    }, length);
    return { hours: h.hours };
  }
  ownCalendar(me);
  const h = body?.hours ? cleanHours(body) : null;
  if (h?.error) throw fail(400, h.error);
  const t = cleanWeek(h ? { week: h.week } : body);
  if (t.error) throw fail(400, h && /at least one day/.test(t.error) ? 'Turn on at least one day, with hours.' : t.error);
  const lost = lostSessions((await comingUp(me, now)).filter((x) => !x.group), await savedWeek(me), t.week);
  if (lost.length) throw blocked(`${lost.length === 1 ? 'A family has' : `${lost.length} families have`} booked ${lost.length === 1 ? 'a time' : 'times'} you are taking away. Reschedule ${lost.length === 1 ? 'it' : 'them'} first, then try again.`, lost);
  try {
    await db().query(`UPDATE professionals SET work_days = ?, slots = ?, day_slots = ? WHERE id = ? AND kind = 'expert'`,
      [JSON.stringify(t.workDays), JSON.stringify(t.slots), JSON.stringify(t.week), me.id]);
  } catch (e) {
    if (e.code === 'ER_BAD_FIELD_ERROR') throw fail(503, 'The Cradlewell app needs updating before times can differ by day. Ask the Cradlewell team.');
    throw e;
  }
  if (h) {
    await db().query(`INSERT INTO xd_hours (pro_id, hours, step, updated_at) VALUES (?,?,?,?)
      ON DUPLICATE KEY UPDATE hours = VALUES(hours), step = VALUES(step), updated_at = VALUES(updated_at)`, [me.id, JSON.stringify(h.hours), h.step, Date.now()]);
  } else await db().query('DELETE FROM xd_hours WHERE pro_id = ?', [me.id]);
  await bump();
  return { week: t.week };
}

// Leave: no family can book these days. Booked sessions on them must be moved first (the admin dashboard's rule).
export async function addLeave(me, body, now = nowIST()) {
  ownCalendar(me);
  const from = String(body?.from ?? ''), to = String(body?.to || from), reason = String(body?.reason ?? '').trim().slice(0, 120) || 'Leave';
  if (!DATE.test(from) || !DATE.test(to) || to < from) throw fail(400, 'Choose the first and last day of your leave.');
  if (from < now.date) throw fail(400, 'Leave cannot start in the past. Choose today or a later day.');
  const [[same]] = await db().query('SELECT from_date, to_date FROM leaves WHERE pro_id = ? AND from_date <= ? AND to_date >= ? LIMIT 1', [me.id, to, from]);
  if (same) throw fail(409, `You already have leave from ${same.from_date} to ${same.to_date}. Remove it first to change the days.`);
  const lost = await comingUp(me, now, ' AND s.date BETWEEN ? AND ?', [from, to]);
  if (lost.length) throw blocked(`You have ${lost.length === 1 ? 'a session' : `${lost.length} sessions`} booked on these days. Reschedule ${lost.length === 1 ? 'it' : 'them'} first, then try again.`, lost);
  await db().query(`INSERT INTO leaves (pro_id, from_date, to_date, reason, kind) VALUES (?,?,?,?,'leave')`, [me.id, from, to, reason]);
  await bump();
}

export async function removeLeave(me, id) {
  ownCalendar(me);
  const [r] = await db().query('DELETE FROM leaves WHERE id = ? AND pro_id = ?', [Number(id) || 0, me.id]);
  if (!r.affectedRows) throw fail(404, 'Leave not found.');
  await bump();
}
