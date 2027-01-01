// "My times": an expert on the Cradlewell calendar (no Cal.com link) sets their weekly hours, like Cal.com's
// availability page (each day on or off, with one or more ranges), and specific dates: a date with its own hours (a
// Sunday added, a shorter day) or marked unavailable. Saved for the app as professionals.date_slots
// ({date: start times}, [] not available); the app uses a date's own times before its weekday's.
// The app books from start times: the ranges become start times every `step` minutes (lib/hours.mjs), and the ranges
// themselves are kept in xd_hours so the page shows them as typed. Saved where the Cradlewell app keeps them
// (professionals.day_slots, with work_days and slots); then the app is told to load again.
// Booked sessions come first: a change that would leave one without its time (a day turned off, a time removed)
// is refused with the list of those sessions, to move first (Change), then save again.
// An expert with a Cal.com link sets all this in Cal.com: the page shows the weekly hours their Cal.com free times
// show (read only).
import { db } from './db.mjs';
import { nowIST, addDays, canChange } from '../lib/time.mjs';
import { fail, json, list } from '../lib/util.mjs';
import { calLink, hashLink } from '../lib/sessions.mjs';
import { cleanWeek, weekOf, lostSessions, dowOf } from '../lib/links.mjs';
import { cleanHours, cleanWeekHours, cleanOverrides, guessStep, weekHours, slotsFromHours, hoursFromSlots, hoursFromFree, lostByHours, hoursFromHashCal } from '../lib/hours.mjs';
import { calHours, saveCalHours } from './calsched.mjs';
import { YOGA, YOGA_DAYS, yogaTakenAway, classTimes, classLength, moveOptions, moveClassTime, hoursForMove } from '../lib/classes.mjs';
import { changeSession } from './data.mjs';


async function bump() {
  try { await db().query(`UPDATE meta SET v = v + 1 WHERE k = 'version'`); }
  catch (e) { console.error(`My times: cannot tell the app to load again (${e.code ?? e.message}). See the README, "Database user".`); }
}


// The expert's sessions still to come (from now), as the conflict list shows them: one row per 1-to-1 session or per
// group class. where: extra SQL on s (and its values).
async function comingUp(me, now, where = '', values = []) {
  const [rows] = await db().query(
    `SELECT s.id, s.service_id, s.title, s.date, s.start, s.end, s.data, c.name AS client FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.pro_id = ? AND s.mode = 'online' AND s.status = 'confirmed' AND (s.date > ? OR (s.date = ? AND s.start > ?))${where} ORDER BY s.date, s.start`,
    [me.id, now.date, now.date, now.time, ...values]);
  const out = new Map();
  for (const r of rows) {
    const d = json(r.data), group = d.group === true;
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
// 'calUrl|from|to' -> {at, open}. Kept 5 minutes (opening My times again is instant), and only 10 seconds when the page asks for fresh
// times (the expert back from changing them in Cal.com).
const calCache = new Map();
const KEEP = 5 * 60e3, FRESH = 10e3;
const istParts = (iso) => { const d = new Date(Date.parse(iso) + 330 * 60e3).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; };

// {open: {'YYYY-MM-DD': ['10:00', ...]}} from one day to another, or {error}.
async function calOpen(calUrl, from, to, fresh = false) {
  const ev = calLink(calUrl);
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

// --- HashCal experts (https://cal.hashboard.in/<username>/<page>): the weekly times of their booking page, from the
// same public HashCal call its booking page makes (no key), read only. Kept 5 minutes like the Cal.com free times.
const hashCache = new Map();
async function hashTimes(calUrl, fresh = false) {
  const l = hashLink(calUrl);
  const hit = hashCache.get(calUrl);
  if (hit && Date.now() - hit.at < (fresh ? FRESH : KEEP)) return hit.r;
  try {
    const r = await fetch(`https://calapi.hashboard.in/api/v1/public/${encodeURIComponent(l.username)}/${encodeURIComponent(l.slug)}`, { signal: AbortSignal.timeout(15e3) });
    if (r.status === 404) return { error: 'HashCal has no booking page at your link. Ask the Cradlewell team to check it.' };
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !Array.isArray(j.availability)) throw new Error(`HTTP ${r.status}`);
    const out = { hours: hoursFromHashCal(j.availability), length: Number(j.duration) || null, timeZone: String(j.timezone ?? ''),
      daysOff: (Array.isArray(j.blockedDates) ? j.blockedDates : []).map((b) => String(b?.date ?? b ?? '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort() };
    for (const [k, v] of hashCache) if (Date.now() - v.at >= KEEP) hashCache.delete(k);
    hashCache.set(calUrl, { at: Date.now(), r: out });
    return out;
  } catch (e) {
    console.error(`HashCal times (${calUrl}): ${e.message}`);
    return { error: 'Could not load your times from HashCal right now. Please try again in a few minutes.' };
  }
}

const AHEAD = 365; // booked sessions are looked at a year ahead
const CAL_DAYS = 28; // Cal.com: the weekly hours are read from the next four weeks of free times

export async function timesOf(me, fresh = false, now = nowIST()) {
  const last = addDays(now.date, AHEAD);
  if (onCal(me) && hashLink(me.expert.calUrl)) {
    const h = await hashTimes(me.expert.calUrl, fresh);
    return { calendar: 'cal', provider: 'hashcal', today: now.date, editable: false, ...h, daysOff: (h.daysOff ?? []).filter((d) => d >= now.date) };
  }
  if (onCal(me)) {
    // With the Cal.com API key saved for them in the admin dashboard (their expert profile): their Cal.com schedule, to change here. Without: the hours
    // their free times show, read only.
    let sched = null;
    try { sched = await calHours(me, fresh); } catch (e) { console.error(`Cal.com schedule (${me.id}):`, e.message); }
    if (sched?.editable) return { calendar: 'cal', today: now.date, ...sched };
    const c = await calOpen(me.expert.calUrl, now.date, addDays(now.date, CAL_DAYS - 1), fresh);
    return { calendar: 'cal', today: now.date, editable: false, ...(c.error ? { error: c.error } : hoursFromFree(c.open)) };
  }
  const week = await savedWeek(me);
  const saved = await savedHours(me, week);
  return {
    calendar: 'own', today: now.date, now: now.time, last, week, ...saved, dates: await savedDateHours(me, await savedDates(me, now), saved.step),
    booked: await comingUp(me, now, ' AND s.date <= ?', [last]),
  };
}

// --- specific dates (the Cradlewell calendar) ----------------------------------------------------------------------
const DATES_AHEAD = 365;

// The specific dates as saved for the app, from today on: {'YYYY-MM-DD': ['10:00', ...]} ([] not available).
async function savedDates(me, now) {
  const [[p]] = await db().query('SELECT * FROM professionals WHERE id = ?', [me.id]);
  const all = json(p?.date_slots, null) ?? {};
  return Object.fromEntries(Object.entries(all).filter(([d, v]) => d >= now.date && Array.isArray(v)).map(([d, v]) => [d, v.map(String).sort()]));
}

// The same dates as the page shows them ([{date, unavailable, ranges}]): as typed when they still give those times,
// else worked out from the times.
async function savedDateHours(me, dates, step) {
  const [[h]] = await db().query('SELECT dates FROM xd_hours WHERE pro_id = ?', [me.id]).catch(() => [[null]]);
  const typed = new Map((json(h?.dates, null) ?? []).map((o) => [o.date, o]));
  return Object.keys(dates).sort().map((date) => {
    const t = typed.get(date), times = dates[date];
    const ranges = t?.ranges?.map((r) => ({ start: r.start, end: r.end })) ?? [];
    if (t && JSON.stringify(t.unavailable ? [] : slotsFromHours(ranges, step)) === JSON.stringify(times)) return { date, unavailable: !!t.unavailable, ranges: t.unavailable ? [] : ranges };
    return { date, unavailable: !times.length, ranges: hoursFromSlots(times, step) };
  });
}

// 'Mon 4 Jan', as the dashboard writes dates.
const longDay = (date) => { const x = new Date(`${date}T00:00:00Z`); return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][x.getUTCDay()]} ${x.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()]}`; };

// SELECT *: day_slots is there only once the Cradlewell app has made it (an older app: the same times every day).
async function savedWeek(me) {
  const [[p]] = await db().query('SELECT * FROM professionals WHERE id = ?', [me.id]);
  return weekOf(list(p?.work_days), list(p?.slots), json(p?.day_slots, null));
}

// The ranges as the expert typed them, when they still give the start times the app has (times changed in the admin
// dashboard since: the ranges are worked out from those times instead).
async function savedHours(me, week) {
  const [[h]] = await db().query('SELECT hours, step FROM xd_hours WHERE pro_id = ?', [me.id]);
  const raw = h && json(h.hours, null); // MySQL keeps JSON keys in its own order: put each range back as {start, end}
  const hours = raw && Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, (raw[d] ?? []).map((r) => ({ start: r.start, end: r.end }))]));
  if (hours && [0, 1, 2, 3, 4, 5, 6].every((d) => JSON.stringify(slotsFromHours(hours[d] ?? [], h.step)) === JSON.stringify(week[d] ?? []))) return { hours, step: h.step };
  const step = guessStep(week);
  return { hours: weekHours(week, step), step };
}

// The week: weekly hours ({hours, step}), turned into the start times the app books.
export async function saveTimes(me, body, now = nowIST()) {
  if (hashLink(me.expert.calUrl)) throw fail(400, 'Your times are set in your HashCal account. Change them there.');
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
  const h = cleanHours(body);
  if (h.error) throw fail(400, h.error);
  // Yoga classes moved to the new hours (the teacher said yes when asked): the class time changes, her hours on every
  // class day follow, and the classes booked at the old time move too (after the save, below).
  const before = await savedWeek(me);
  const oldHours = (await savedHours(me, before)).hours;
  const classes = await yogaClassesOf(me);
  const moves = await planMoves(me, classes, oldHours, h, body?.moveClasses, now);
  const t = cleanWeek({ week: h.week });
  if (t.error) throw fail(400, /at least one day/.test(t.error) ? 'Turn on at least one day, with hours.' : t.error);
  // Specific dates (left out: the ones saved stay). Each is today or later, within a year, and fits one session.
  const datesBefore = await savedDates(me, now);
  let dates = datesBefore, typedDates = null;
  if (body?.dates !== undefined) {
    const o = cleanOverrides(body.dates, h.step);
    if (o.error) throw fail(400, o.error.replace('override', 'date'));
    const bad = o.overrides.find((x) => x.date < now.date || x.date > addDays(now.date, DATES_AHEAD));
    if (bad) throw fail(400, `${longDay(bad.date)} is ${bad.date < now.date ? 'in the past' : 'more than a year ahead'}. Choose a date from today on.`);
    typedDates = o.overrides;
    dates = Object.fromEntries(o.overrides.map((x) => [x.date, x.unavailable ? [] : slotsFromHours(x.ranges, h.step)]));
  }
  // Yoga runs at its class times: these hours may not take one away. When a time in the new hours could take the
  // class, the page asks whether to move it there (yoga: the classes, their booked classes and the times to pick).
  const yoga = yogaTakenAway(classes, oldHours, h.hours);
  if (yoga.length) {
    const list = [...new Set(yoga.map((x) => x.text))];
    throw Object.assign(fail(409, `Your yoga ${list.length === 1 ? 'class runs' : 'classes run'} then: ${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}. Keep ${list.length === 1 ? 'that time' : 'those times'} in your hours, or ask the Cradlewell team to move the class.`),
      { extra: { yoga: await moveChoices(me, classes, yoga, h.hours, oldHours, now) } });
  }
  // A specific date may not take away a yoga class the weekly hours keep on that weekday either.
  const yogaClasses = classes;
  for (const o of typedDates ?? []) {
    const d = dowOf(o.date);
    const away = yogaTakenAway(yogaClasses, { [d]: h.hours[d] }, { [d]: o.ranges });
    if (away.length) throw fail(409, `Your yoga class runs on ${longDay(o.date)}: ${away.map((x) => x.text.replace(/ on \w+$/, '')).join(', ')}. Keep ${away.length === 1 ? 'that time' : 'those times'} on that date, or ask the Cradlewell team to move the class.`);
  }
  const lost = lostSessions((await comingUp(me, now)).filter((x) => !x.group), before, t.week, datesBefore, dates);
  if (lost.length) throw blocked(`${lost.length === 1 ? 'A family has' : `${lost.length} families have`} booked ${lost.length === 1 ? 'a time' : 'times'} you are taking away. Reschedule ${lost.length === 1 ? 'it' : 'them'} first, then try again.`, lost);
  try {
    await db().query(`UPDATE professionals SET work_days = ?, slots = ?, day_slots = ? WHERE id = ? AND kind = 'expert'`,
      [JSON.stringify(t.workDays), JSON.stringify(t.slots), JSON.stringify(t.week), me.id]);
    if (typedDates) await db().query(`UPDATE professionals SET date_slots = ? WHERE id = ? AND kind = 'expert'`, [JSON.stringify(dates), me.id]);
  } catch (e) {
    if (e.code === 'ER_BAD_FIELD_ERROR') throw fail(503, 'The Cradlewell app needs updating before times can differ by day or date. Ask the Cradlewell team.');
    throw e;
  }
  await db().query(`INSERT INTO xd_hours (pro_id, hours, step, updated_at, dates) VALUES (?,?,?,?,?)
    ON DUPLICATE KEY UPDATE hours = VALUES(hours), step = VALUES(step), updated_at = VALUES(updated_at), dates = COALESCE(VALUES(dates), dates)`,
    [me.id, JSON.stringify(h.hours), h.step, Date.now(), typedDates ? JSON.stringify(typedDates) : null]);
  const movedClasses = await doMoves(me, moves, now);
  await bump();
  return { week: t.week, ...(moves.length && { moved: movedClasses }) };
}

// The classes a change takes away, for the page to ask about: [{id, name, from, end, options, booked, people}].
// options: times in the new hours it can move to (none: the hours must change first); booked: how many of its classes
// at that time are booked from now on, people: how many bookings.
async function moveChoices(me, classes, yoga, hours, oldHours, now) {
  const out = [];
  for (const k of [...new Set(yoga.map((x) => `${x.name}|${x.start}`))]) {
    const [name, from] = k.split('|'), c = classes.find((x) => x.name === name);
    const days = yoga.filter((x) => x.name === name && x.start === from).map((x) => x.day);
    const busy = classes.filter((x) => x !== c).flatMap((x) => classTimes(x.group));
    const booked = await bookedAt(me, c.id, from, now);
    out.push({ id: c.id, name, from, end: classTimes(c.group).find((x) => x.start === from).end, options: moveOptions(c.group, from, days, hours, busy, oldHours),
      booked: new Set(booked.map((r) => r.date)).size, people: booked.length });
  }
  return out;
}

// The class's sessions booked at that time from now on (not cancelled, not ended).
async function bookedAt(me, serviceId, from, now) {
  const [rows] = await db().query(
    `SELECT id, date, start, end FROM sessions WHERE pro_id = ? AND service_id = ? AND start = ? AND status = 'confirmed' AND JSON_EXTRACT(data, '$.group') = true
       AND (date > ? OR (date = ? AND end > ?)) ORDER BY date`, [me.id, serviceId, from, now.date, now.date, now.time]);
  return rows;
}

// The moves asked for ([{id, from, to}]), checked against the new hours; each changes h.hours (and h.week) and the
// class in `classes` to the new time. -> [{c, from, to, group (as stored, moved), booked}]
async function planMoves(me, classes, oldHours, h, input, now) {
  const list = Array.isArray(input) ? input.slice(0, 4) : [];
  const out = [];
  for (const mv of list) {
    const c = classes.find((x) => x.id === String(mv?.id ?? '')), from = String(mv?.from ?? ''), to = String(mv?.to ?? '');
    if (!c || !classTimes(c.group).some((x) => x.start === from)) throw fail(400, 'That class time was not found. Open My times again.');
    const days = yogaTakenAway([c], oldHours, h.hours).filter((x) => x.start === from).map((x) => x.day);
    const busy = classes.filter((x) => x !== c).flatMap((x) => classTimes(x.group));
    if (!days.length || !moveOptions(c.group, from, days, h.hours, busy, oldHours).includes(to)) throw fail(400, `Choose a time inside your new hours for ${c.name}.`);
    const booked = await bookedAt(me, c.id, from, now);
    const soon = booked.find((r) => !canChange(r.date, r.start, now) || !canChange(r.date, to, now));
    if (soon) throw fail(409, `Your ${c.name} class ${r0(soon.date, now)} at ${from} starts within an hour. Save this after it has ended.`);
    const len = classLength(c.group, from);
    h.hours = hoursForMove(h.hours, c.group.days, from, to, len);
    const [[row]] = await db().query('SELECT group_class FROM custom_services WHERE id = ?', [c.id]);
    if (!row) throw fail(409, `${c.name} has no class times saved yet. Ask the Cradlewell team to set them in the admin dashboard.`);
    const stored = json(row.group_class, null) ?? { ...YOGA[c.id].group };
    out.push({ c, from, to, group: moveClassTime(stored.start ? stored : { ...stored, ...YOGA[c.id].group, days: stored.days ?? YOGA[c.id].group.days }, from, to), booked });
    c.group = moveClassTime(c.group, from, to);
  }
  // The hours changed: the start times the app books follow.
  if (out.length) h.week = Object.fromEntries(Object.entries(h.hours).map(([d, r]) => [d, slotsFromHours(r, h.step)]));
  return out;
}
const r0 = (date, now) => (date === now.date ? 'today' : `on ${longDay(date)}`);

// After the hours are saved: each moved class gets its new time where the app reads it (custom_services.group_class),
// and its classes booked at the old time move to the new one (each class day at once, as Change does).
async function doMoves(me, moves, now) {
  const out = [];
  for (const m of moves) {
    try { await db().query('UPDATE custom_services SET group_class = ? WHERE id = ?', [JSON.stringify(m.group), m.c.id]); }
    catch (e) {
      if (e.code === 'ER_TABLEACCESS_DENIED_ERROR' || e.code === 'ER_COLUMNACCESS_DENIED_ERROR') throw fail(503, 'This server may not change class times yet. Ask whoever runs it to give the dashboard UPDATE (group_class) on custom_services (see the README).');
      throw e;
    }
    const days = [...new Map(m.booked.map((r) => [r.date, r])).values()];
    for (const r of days) await changeSession(me, { sessionId: r.id, whole: true, date: r.date, start: m.to }, now);
    const ids = m.booked.map((r) => r.id);
    if (ids.length) await db().query('UPDATE customers SET version = version + 1 WHERE id IN (SELECT customer_id FROM sessions WHERE id IN (?))', [ids]); // their app reloads
    out.push({ id: m.c.id, name: m.c.name, from: m.from, to: m.to, classes: days.length, people: ids.length });
  }
  return out;
}


// --- yoga class times: the weekly hours must keep them ------------------------------------------------------------
// A yoga class runs at the times the Cradlewell team sets in the admin dashboard (custom_services.group_class); the
// teacher's weekly hours must not take one of those times away (lib/classes.mjs yogaTakenAway).

// The yoga classes the expert teaches, with their timetable: [{id, name, group}].
async function yogaClassesOf(me) {
  const ids = me.expert.services.filter((id) => YOGA[id]);
  if (!ids.length) return [];
  const [rows] = await db().query('SELECT id, name, group_class FROM custom_services WHERE id IN (?)', [ids]);
  return ids.map((id) => {
    const r = rows.find((x) => x.id === id), g = json(r?.group_class, null);
    // The times set in the admin dashboard; the days the app runs yoga on (YOGA_DAYS), as the app does.
    return { id, name: r?.name ?? YOGA[id].name, group: { ...(g?.start ? g : YOGA[id].group), days: YOGA_DAYS } };
  });
}
