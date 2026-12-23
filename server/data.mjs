// What the dashboard reads and writes. Every expert function takes the signed-in expert and only touches their own
// sessions. Every expert can do everything on their own dashboard: mark attendance, ask for make-ups, and change,
// cancel or add their own sessions (written to the app's sessions table, and noted in xd_changes for the owner).
import { randomInt } from 'node:crypto';
import { db } from './db.mjs';
import { nowIST, addDays, hasEnded, toMin, canChange, CHANGE_BEFORE } from '../lib/time.mjs';
import { buildItems, groupClasses, split, clientRows, meetingLink, usedApp } from '../lib/sessions.mjs';
import { nav } from '../lib/perms.mjs';
import { allExperts } from './experts.mjs';
import { availability } from './cal.mjs';
import { connectionsOf, connectionsByPro } from './connect.mjs';
import { appForServices } from '../lib/links.mjs';

const PAST_DAYS = 60, NEXT_DAYS = 60;
const fail = (status, error) => Object.assign(new Error(error), { status, expose: true });

// An expert's sessions from PAST_DAYS ago to NEXT_DAYS ahead (cancelled ones left out), with each client's name and
// phone number (never their email).
async function sessionsOf(proId, now) {
  const [rows] = await db().query(
    `SELECT s.id, s.customer_id, s.service_id, s.title, s.date, s.start, s.end, s.status, s.data, c.name AS client, c.mobile AS phone
     FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.pro_id = ? AND s.status <> 'cancelled' AND s.date BETWEEN ? AND ? ORDER BY s.date, s.start`,
    [proId, addDays(now.date, -PAST_DAYS), addDays(now.date, NEXT_DAYS)]);
  const ids = rows.map((r) => r.id);
  const [att] = ids.length ? await db().query('SELECT session_id, status, marked_by FROM xd_attendance WHERE session_id IN (?)', [ids]) : [[]];
  const [fu] = ids.length ? await db().query('SELECT session_id, action, status FROM xd_followups WHERE session_id IN (?)', [ids]) : [[]];
  // attBy: 'zoom' or 'meet' when the mark was filled in from the meeting (server/autoatt.mjs), not by a person.
  const autoBy = new Map(att.filter((a) => a.marked_by.startsWith('auto:')).map((a) => [a.session_id, a.marked_by.slice(5)]));
  return buildItems(rows, now,
    new Map(att.map((a) => [a.session_id, a.status])),
    new Map(fu.map((f) => [f.session_id, { action: f.action, status: f.status }])))
    .map((x) => ({ ...x, attBy: autoBy.get(x.id) ?? null }));
}

// --- the expert's dashboard ---------------------------------------------------------------------------
export async function expertView(me, now = nowIST()) {
  const { teaches } = me.expert;
  const items = await sessionsOf(me.id, now);
  // calendar: 'own' (the Cradlewell calendar: they set their times on "My times", links are made in their account) or
  // 'cal' (Cal.com). connectApp: the account to connect: Zoom for yoga, else Google.
  const out = { me: { name: me.name, email: me.email, designation: me.expert.designation, app: usedApp(items.map((x) => x.meetUrl)), calUrl: me.expert.calUrl, teaches,
    calendar: me.expert.calUrl ? 'cal' : 'own', connectApp: appForServices(me.expert.services) }, now, nav: nav() };

  const groups = split(groupClasses(items), now);
  const ones = split(items.filter((x) => x.kind === 'one'), now);
  // Before a group class only the number booked is shown, not the names (names come with attendance, once it ends).
  // sessionId: one session of the class, to change or cancel the whole class with.
  const countOnly = ({ people, counts, ...c }) => ({ ...c, booked: people.length, sessionId: people[0].sessionId });
  out.groupToday = groups.today.map((c) => (c.ended ? { ...c, booked: c.people.length } : countOnly(c)));
  out.groupUpcoming = groups.upcoming.map(countOnly);
  out.groupCompleted = groups.completed;
  out.oneToday = ones.today;
  out.oneUpcoming = ones.upcoming;
  out.oneCompleted = ones.completed;
  out.clientsGroup = clientRows(items, 'group');
  out.clientsOne = clientRows(items, 'one');
  // Their own Zoom and Google connections (the Overview's "Attendance from your meetings").
  out.connections = await connectionsOf(me.id);

  const today = items.filter((x) => x.date === now.date);
  const recent = items.filter((x) => x.ended && x.date >= addDays(now.date, -14));
  out.overview = {
    groupToday: new Set(today.filter((x) => x.kind === 'group').map((x) => `${x.serviceId}|${x.start}`)).size,
    oneToday: today.filter((x) => x.kind === 'one').length,
    peopleToday: today.length,
    toMark: recent.filter((x) => !x.att).length,
    absentOpen: recent.filter((x) => x.att === 'absent' && !x.followup).length,
    noLink: items.filter((x) => !x.ended && !x.link.ok).length,
    // What is still to come (today's that have not ended, then later): the first 5.
    next: [...groupClasses(items.filter((x) => !x.ended)), ...items.filter((x) => !x.ended && x.kind === 'one')]
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, 5)
      .map((x) => ({ kind: x.people ? 'group' : 'one', title: x.title, date: x.date, start: x.start, end: x.end, ended: x.ended, who: x.people ? `${x.people.length} booked` : x.client, link: x.link })),
  };
  return out;
}

const parse = (d) => (typeof d === 'string' ? JSON.parse(d) : d ?? {});
const COLS = 'id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data';

// --- availability, from Cal.com ---------------------------------------------------------------------------
export const AVAIL_DAYS = [7, 14, 30];

// The expert's free times on Cal.com from today for `days` days, and what is already booked in the app those days.
export async function expertAvailability(me, days, now = nowIST()) {
  const n = AVAIL_DAYS.includes(Number(days)) ? Number(days) : 14;
  const last = addDays(now.date, n - 1);
  const [free, items] = await Promise.all([availability(me.expert.calUrl, now.date, n), sessionsOf(me.id, now)]);
  const inRange = items.filter((x) => x.date >= now.date && x.date <= last);
  const booked = [...groupClasses(inRange).map((c) => ({ date: c.date, start: c.start, end: c.end, title: c.title, who: `${c.people.length} booked` })),
    ...inRange.filter((x) => x.kind === 'one').map((x) => ({ date: x.date, start: x.start, end: x.end, title: x.title, who: x.client }))]
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  return { now, days: n, ...free, booked };
}

// Every active expert's free times on Cal.com for the next 7 days, for the owner.
export async function ownerAvailability(now = nowIST()) {
  const experts = (await allExperts()).filter((e) => e.active);
  const free = await Promise.all(experts.map((e) => availability(e.calUrl, now.date, 7)));
  return { now, experts: experts.map((e, i) => ({ id: e.id, name: e.name, designation: e.designation, ...free[i] })) };
}

// One of the expert's own sessions (not cancelled), or an error.
async function ownSession(me, sessionId, q = db()) {
  const [[s]] = await q.query(`SELECT ${COLS} FROM sessions WHERE id = ? AND pro_id = ? AND status <> 'cancelled'`, [String(sessionId ?? ''), me.id]);
  if (!s) throw fail(404, 'Session not found.');
  const data = parse(s.data);
  return { ...s, data, kind: data.group === true ? 'group' : 'one' };
}

// Mark someone present or absent, or change the mark. Only after the session has ended, and not a mark filled in
// from Zoom or Google Meet (server/autoatt.mjs): those are locked.
export async function markAttendance(me, sessionId, status, now = nowIST()) {
  if (!['present', 'absent'].includes(status)) throw fail(400, 'Choose present or absent.');
  const s = await ownSession(me, sessionId);
  if (!(s.status === 'completed' || hasEnded(s.date, s.end, now))) throw fail(400, 'You can mark attendance once the session has ended.');
  const [[cur]] = await db().query('SELECT status, marked_by FROM xd_attendance WHERE session_id = ?', [s.id]);
  if (cur?.marked_by.startsWith('auto:')) throw fail(403, `This was marked from ${cur.marked_by === 'auto:zoom' ? 'Zoom' : 'Google Meet'}, so it cannot be changed.`);
  if (cur?.status === status) return;
  const [[fu]] = await db().query('SELECT status FROM xd_followups WHERE session_id = ?', [s.id]);
  if (cur && fu && status === 'present') throw fail(400, 'A make-up or extension was already asked for this absence, so it stays absent.');
  await db().query(
    `INSERT INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE status = VALUES(status), marked_by = VALUES(marked_by), marked_at = VALUES(marked_at)`,
    [s.id, me.id, s.customer_id, status, me.email, Date.now()]);
}

// Ask the care team for a make-up class or one more session in the package, for someone marked absent.
export async function askFollowup(me, sessionId, action, note) {
  if (!['makeup', 'extend'].includes(action)) throw fail(400, 'Choose make-up or extend.');
  const s = await ownSession(me, sessionId);
  const [[att]] = await db().query('SELECT status FROM xd_attendance WHERE session_id = ?', [s.id]);
  if (att?.status !== 'absent') throw fail(400, 'Mark the person absent first.');
  const [r] = await db().query(
    `INSERT IGNORE INTO xd_followups (session_id, pro_id, customer_id, action, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)`,
    [s.id, me.id, s.customer_id, action, String(note ?? '').trim().slice(0, 300), me.email, Date.now()]);
  if (!r.affectedRows) throw fail(400, 'The care team was already asked about this session.');
}

// --- changing, cancelling and adding sessions -------------------------------------------------------------
// These write to the Cradlewell app's sessions table. Cancelling sets status 'cancelled', the way the app does; no row
// is ever deleted. Each change is also noted in xd_changes, so the owner can tell the client and update Cal.com.
const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
function checkWhen(date, start, end) {
  let real = false;
  try { real = DATE.test(date) && addDays(date, 0) === date; } catch { /* not a date */ }
  if (!real) throw fail(400, 'Choose a date.');
  if (!TIME.test(start ?? '') || !TIME.test(end ?? '')) throw fail(400, 'Choose a start and an end time.');
  if (toMin(end) <= toMin(start)) throw fail(400, 'The end time must be after the start time.');
}
function checkLink(url) {
  const u = String(url ?? '').trim();
  if (!u) return '';
  let x;
  try { x = new URL(u); } catch { throw fail(400, 'The meeting link is not a web address. Paste the whole link, starting with https://'); }
  if (x.protocol !== 'https:' || u.length > 500) throw fail(400, 'The meeting link must start with https://');
  return u;
}
const slot = (s) => ({ date: s.date, start: s.start, end: s.end, meetUrl: s.data.meetUrl ?? '' });

// Runs fn(connection) in one transaction. A database user that may not change the app's sessions gets a clear message.
async function inTx(fn) {
  const c = await db().getConnection();
  try {
    await c.beginTransaction();
    const r = await fn(c);
    await c.commit();
    return r;
  } catch (e) {
    await c.rollback().catch(() => {});
    if (e.code === 'ER_TABLEACCESS_DENIED_ERROR' || e.code === 'ER_COLUMNACCESS_DENIED_ERROR') {
      throw fail(503, 'This server is not allowed to change sessions yet. Ask whoever runs it to give the dashboard INSERT and UPDATE on the sessions table (see the README).');
    }
    throw e;
  } finally { c.release(); }
}

// The sessions a change is for: the one session, or with whole on a group class, everyone booked into that class.
async function targets(me, sessionId, whole, q) {
  const s = await ownSession(me, sessionId, q);
  if (!(whole && s.kind === 'group')) return [s];
  const [rows] = await q.query(
    `SELECT ${COLS} FROM sessions WHERE pro_id = ? AND service_id = ? AND date = ? AND start = ? AND status <> 'cancelled' FOR UPDATE`,
    [me.id, s.service_id, s.date, s.start]);
  return rows.map((r) => ({ ...r, data: parse(r.data) })).filter((r) => r.data.group === true);
}

async function note(q, me, action, rows, before, after) {
  const [names] = await q.query('SELECT name FROM customers WHERE id IN (?)', [[...new Set(rows.map((r) => r.customer_id))]]);
  await q.query(
    `INSERT INTO xd_changes (pro_id, action, title, kind, people, client, session_ids, before_json, after_json, done_by, done_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [me.id, action, rows[0].title, rows[0].data.group === true ? 'group' : 'one', rows.length, rows.length === 1 ? names[0]?.name ?? rows[0].customer_id : null,
      JSON.stringify(rows.map((r) => r.id)), before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, me.email, Date.now()]);
}

// Move a session (or a whole group class) to another date or time, or change its meeting link. Only until an hour
// before it starts.
export async function changeSession(me, { sessionId, whole, date, start, end, meetUrl }, now = nowIST()) {
  checkWhen(date, start, end);
  const link = checkLink(meetUrl);
  return inTx(async (q) => {
    const rows = await targets(me, sessionId, whole, q);
    if (!canChange(rows[0].date, rows[0].start, now)) throw fail(400, `A session can be changed only until ${CHANGE_BEFORE / 60} hour before it starts.`);
    const before = slot(rows[0]), after = { date, start, end, meetUrl: link };
    if (JSON.stringify(before) === JSON.stringify(after)) return { people: rows.length, same: true };
    for (const r of rows) {
      await q.query(`UPDATE sessions SET date = ?, start = ?, end = ?, data = JSON_SET(data, '$.meetUrl', ?) WHERE id = ? AND pro_id = ?`, [date, start, end, link, r.id, me.id]);
    }
    await note(q, me, 'change', rows, before, after);
    return { people: rows.length };
  });
}

// Cancel a session (or with whole, a whole group class). The app's own way: status 'cancelled'.
export async function cancelSession(me, { sessionId, whole }) {
  return inTx(async (q) => {
    const rows = await targets(me, sessionId, whole, q);
    for (const r of rows) await q.query(`UPDATE sessions SET status = 'cancelled' WHERE id = ? AND pro_id = ?`, [r.id, me.id]);
    await note(q, me, 'cancel', rows, slot(rows[0]), null);
    return { people: rows.length };
  });
}

// One more session for a client: a copy of one of their sessions (same booking, service and kind) at a new date and
// time, marked extra. For a group class it joins the class already at that time, with its meeting link.
export async function addSession(me, { sessionId, date, start, end, meetUrl }) {
  checkWhen(date, start, end);
  const link = checkLink(meetUrl);
  return inTx(async (q) => {
    const [[src]] = await q.query(`SELECT ${COLS} FROM sessions WHERE id = ? AND pro_id = ?`, [String(sessionId ?? ''), me.id]);
    if (!src) throw fail(404, 'Session not found.');
    const data = parse(src.data);
    let url = link;
    if (!url && data.group === true) {
      const [[same]] = await q.query(
        `SELECT JSON_UNQUOTE(JSON_EXTRACT(data, '$.meetUrl')) AS url FROM sessions WHERE pro_id = ? AND service_id = ? AND date = ? AND start = ? AND status <> 'cancelled' LIMIT 1`,
        [me.id, src.service_id, date, start]);
      url = same?.url ?? '';
    }
    const { seq, of, ...rest } = data;
    const row = { ...src, id: `CW-S-XD${Date.now().toString(36).toUpperCase()}${randomInt(100, 999)}`, date, start, end,
      status: ['cancelled', 'completed'].includes(src.status) ? 'confirmed' : src.status, data: { ...rest, meetUrl: url, extra: true, addedBy: 'experts-dashboard' } };
    await q.query(`INSERT INTO sessions (${COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [row.id, row.booking_id, row.customer_id, row.pro_id, row.service_id, row.title, row.date, row.start, row.end, row.mode, row.status, JSON.stringify(row.data)]);
    await note(q, me, 'add', [row], null, slot(row));
    return { id: row.id };
  });
}

// --- the owner's pages ------------------------------------------------------------------------------------
export async function ownerExperts(now = nowIST()) {
  const [experts, conns] = await Promise.all([allExperts(), connectionsByPro()]);
  const ids = experts.map((e) => e.id);
  const counts = new Map(), urls = new Map();
  if (ids.length) {
    const [rows] = await db().query(
      `SELECT s.pro_id, s.date, s.end, s.status, JSON_UNQUOTE(JSON_EXTRACT(s.data, '$.meetUrl')) AS url, a.status AS att
       FROM sessions s LEFT JOIN xd_attendance a ON a.session_id = s.id
       WHERE s.pro_id IN (?) AND s.status <> 'cancelled' AND s.date BETWEEN ? AND ?`, [ids, addDays(now.date, -14), addDays(now.date, NEXT_DAYS)]);
    for (const r of rows) {
      const c = counts.get(r.pro_id) ?? { today: 0, upcoming: 0, toMark: 0, noLink: 0 };
      const ended = r.status === 'completed' || hasEnded(r.date, r.end, now);
      if (r.date === now.date) c.today += 1;
      if (!ended) { c.upcoming += 1; if (!meetingLink(r.url).ok) c.noLink += 1; }
      if (ended && !r.att) c.toMark += 1;
      counts.set(r.pro_id, c);
      if (!urls.has(r.pro_id)) urls.set(r.pro_id, []);
      urls.get(r.pro_id).push(r.url);
    }
  }
  // app: from the expert's own session links (the admin dashboard's setting is Google Meet for everyone).
  // connected: the Zoom or Google accounts they connected themselves ([{app, broken}]).
  return experts.map((e) => ({ ...e, app: usedApp(urls.get(e.id) ?? []), connected: conns.get(e.id) ?? [], counts: counts.get(e.id) ?? { today: 0, upcoming: 0, toMark: 0, noLink: 0 } }));
}

// Every expert can sign in. The owner can block one (someone who left, say) and unblock them again.
export async function setAccess(owner, proId, enabled) {
  const e = (await allExperts()).find((x) => x.id === proId);
  if (!e) throw fail(404, 'Expert not found.');
  // Blocking: token_ver goes up, so every earlier sign-in of this expert stops working now.
  await db().query(
    `INSERT INTO xd_access (pro_id, enabled, perms, token_ver, updated_by, updated_at) VALUES (?,?,'{}',?,?,?)
     ON DUPLICATE KEY UPDATE token_ver = IF(VALUES(enabled) = 0, token_ver + 1, token_ver), enabled = VALUES(enabled),
       updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
    [proId, enabled ? 1 : 0, enabled ? 0 : 1, owner.email, Date.now()]);
}

// Sessions experts changed, cancelled or added in the last 30 days (and any not yet handled), newest first.
export async function changes() {
  const [rows] = await db().query(
    `SELECT x.*, p.name AS expert FROM xd_changes x LEFT JOIN professionals p ON p.id = x.pro_id
     WHERE x.status = 'open' OR x.done_at > ? ORDER BY x.status = 'open' DESC, x.done_at DESC LIMIT 300`, [Date.now() - 30 * 864e5]);
  return rows.map((r) => ({ id: r.id, expert: r.expert ?? r.pro_id, action: r.action, title: r.title, kind: r.kind, people: r.people, client: r.client,
    before: r.before_json ? parse(r.before_json) : null, after: r.after_json ? parse(r.after_json) : null, by: r.done_by, at: r.done_at, status: r.status, handledBy: r.handled_by }));
}

export async function changeHandled(owner, id) {
  const [r] = await db().query(`UPDATE xd_changes SET status = 'done', handled_by = ?, handled_at = ? WHERE id = ? AND status = 'open'`, [owner.email, Date.now(), Number(id) || 0]);
  if (!r.affectedRows) throw fail(404, 'Already done.');
}

export async function followups() {
  const [rows] = await db().query(
    `SELECT f.*, p.name AS expert, c.name AS client, s.title, s.date, s.start
     FROM xd_followups f LEFT JOIN professionals p ON p.id = f.pro_id LEFT JOIN customers c ON c.id = f.customer_id LEFT JOIN sessions s ON s.id = f.session_id
     WHERE f.status = 'open' OR f.done_at > ? ORDER BY f.status = 'open' DESC, f.created_at DESC LIMIT 300`, [Date.now() - 30 * 864e5]);
  return rows.map((r) => ({ id: r.id, sessionId: r.session_id, expert: r.expert ?? r.pro_id, client: r.client ?? r.customer_id, customerId: r.customer_id,
    title: r.title ?? 'Session', date: r.date, start: r.start, action: r.action, note: r.note, status: r.status, createdAt: r.created_at, doneBy: r.done_by, doneAt: r.done_at }));
}

export async function followupDone(owner, id) {
  const [r] = await db().query(`UPDATE xd_followups SET status = 'done', done_by = ?, done_at = ? WHERE id = ? AND status = 'open'`, [owner.email, Date.now(), Number(id) || 0]);
  if (!r.affectedRows) throw fail(404, 'Already done.');
}

