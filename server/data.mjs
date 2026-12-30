// What the dashboard reads and writes. Every expert function takes the signed-in expert and only touches their own
// sessions. Every expert can do everything on their own dashboard: mark attendance, and change,
// cancel or add their own sessions (written to the app's sessions table, and noted in xd_changes for the owner).
import { db } from './db.mjs';
import { nowIST, addDays, hasEnded, toMin, canChange, CHANGE_BEFORE, isDate } from '../lib/time.mjs';
import { fail, json } from '../lib/util.mjs';
import { bookingApp } from './bookapp.mjs';
import { chatUnread } from './messages.mjs';
import { buildItems, groupClasses, split, clientRows, meetingLink, usedApp, clientCounts } from '../lib/sessions.mjs';
import { nav } from '../lib/tabs.mjs';
import { allExperts } from './experts.mjs';
import { connectionsOf, connectionsByPro } from './connect.mjs';
import { calKeysByPro } from './calsched.mjs';
import { dropBrowsers } from './identity.mjs';
import { appForServices } from '../lib/links.mjs';

const PAST_DAYS = 60, NEXT_DAYS = 60;

// An expert's sessions from PAST_DAYS ago to NEXT_DAYS ahead (cancelled ones left out), with each client's name only
// (never their phone number or email).
async function sessionsOf(proId, now) {
  const [rows] = await db().query(
    `SELECT s.id, s.customer_id, s.service_id, s.title, s.date, s.start, s.end, s.status, s.data, c.name AS client
     FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.pro_id = ? AND s.status <> 'cancelled' AND s.date BETWEEN ? AND ? ORDER BY s.date, s.start`,
    [proId, addDays(now.date, -PAST_DAYS), addDays(now.date, NEXT_DAYS)]);
  const ids = rows.map((r) => r.id);
  const [att] = ids.length ? await db().query('SELECT session_id, status, marked_by FROM xd_attendance WHERE session_id IN (?)', [ids]) : [[]];
  // attBy: 'zoom' or 'meet' when the mark was filled in from the meeting (server/autoatt.mjs), 'join' from the family's
  // tap on their own Join link in the app (server/join.mjs); not by a person.
  const autoBy = new Map(att.filter((a) => a.marked_by.startsWith('auto:')).map((a) => [a.session_id, a.marked_by.slice(5)]));
  // "3 of 10": counted over all the client's bookings with this expert, not only these days'.
  const clients = [...new Set(rows.map((r) => r.customer_id).filter(Boolean))];
  const [all] = clients.length ? await db().query(
    `SELECT id, customer_id, date, start, JSON_EXTRACT(data, '$.group') = true AS \`group\` FROM sessions
     WHERE pro_id = ? AND status <> 'cancelled' AND customer_id IN (?)`, [proId, clients]) : [[]];
  return buildItems(rows, now, new Map(att.map((a) => [a.session_id, a.status])), clientCounts(all.map((s) => ({ ...s, group: !!Number(s.group) }))))
    .map((x) => ({ ...x, attBy: autoBy.get(x.id) ?? null }));
}

// --- the expert's dashboard ---------------------------------------------------------------------------
export async function expertView(me, now = nowIST()) {
  const { teaches } = me.expert;
  const items = await sessionsOf(me.id, now);
  // calendar: 'own' (the Cradlewell calendar: they set their times on "My times", links are made in their account) or
  // 'cal' (Cal.com). connectApp: the account to connect: Zoom for yoga, else Google.
  const out = { me: { name: me.name, email: me.email, designation: me.expert.designation, app: usedApp(items.map((x) => x.meetUrl)), calUrl: me.expert.calUrl, teaches,
    calendar: me.expert.calUrl ? 'cal' : 'own', connectApp: appForServices(me.expert.services) }, now, nav: nav(teaches),
    unreadMessages: await chatUnread(me).catch(() => 0) };

  const groups = split(groupClasses(items), now);
  const ones = split(items.filter((x) => x.kind === 'one'), now);
  // Before a group class only the number booked is shown, not the names (names come with attendance, once it ends).
  // sessionId: one session of the class, to change or cancel the whole class with.
  // joined: how many pressed Join now on their Join link (marked present then).
  const countOnly = ({ people, counts, ...c }) => ({ ...c, booked: people.length, sessionId: people[0].sessionId, joined: people.filter((p) => p.attBy === 'join').length });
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

  // The Overview: every class and 1-to-1 session in the window (PAST_DAYS back to NEXT_DAYS ahead), oldest first. The
  // page counts them for Today, This week, This month or the dates picked. present / absent: how many were marked so.
  // people (name and mark, for the Present and Absent cards): only once it has ended; before that a group class is
  // just the number booked. clients: the ids of everyone booked (for the Total clients card; names come from the Clients tab).
  const marks = (list) => ({ present: list.filter((p) => p.att === 'present').length, absent: list.filter((p) => p.att === 'absent').length });
  out.overview = {
    sessions: [
      ...groupClasses(items).map((c) => ({ kind: 'group', title: c.title, date: c.date, start: c.start, end: c.end, ended: c.ended, booked: c.people.length, link: c.link,
        clients: c.people.map((p) => p.clientId),
        ...marks(c.people), ...(c.ended ? { people: c.people.map((p) => ({ name: p.name, att: p.att })) } : {}) })),
      ...items.filter((x) => x.kind === 'one').map((x) => ({ kind: 'one', title: x.title, date: x.date, start: x.start, end: x.end, ended: x.ended, booked: 1, who: x.client, link: x.link,
        clients: [x.clientId],
        ...marks([x]), ...(x.ended ? { people: [{ name: x.client, att: x.att }] } : {}) })),
    ].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)),
  };
  return out;
}

const COLS = 'id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data';

// One of the expert's own sessions (not cancelled), or an error.
async function ownSession(me, sessionId, q = db()) {
  const [[s]] = await q.query(`SELECT ${COLS} FROM sessions WHERE id = ? AND pro_id = ? AND status <> 'cancelled'`, [String(sessionId ?? ''), me.id]);
  if (!s) throw fail(404, 'Session not found.');
  const data = json(s.data);
  return { ...s, data, kind: data.group === true ? 'group' : 'one' };
}

// Mark someone present or absent, once: a mark is final (the expert's own too, as well as one filled in from Zoom,
// Google Meet or the Join link). Only after the session has ended.
export async function markAttendance(me, sessionId, status, now = nowIST()) {
  if (!['present', 'absent'].includes(status)) throw fail(400, 'Choose present or absent.');
  const s = await ownSession(me, sessionId);
  if (!(s.status === 'completed' || hasEnded(s.date, s.end, now))) throw fail(400, 'You can mark attendance once the session has ended.');
  const markOf = async () => (await db().query('SELECT status, marked_by FROM xd_attendance WHERE session_id = ?', [s.id]))[0][0];
  const cur = await markOf();
  if (cur) throw markedError(cur);
  // INSERT IGNORE: a mark saved a moment ago (another tab, Zoom, Google Meet) stays as it is.
  const [r] = await db().query(`INSERT IGNORE INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?,?,?,?,?,?)`,
    [s.id, me.id, s.customer_id, status, me.email, Date.now()]);
  if (!r.affectedRows) throw markedError(await markOf());
}
const markedError = (m) => fail(403, m.marked_by === 'auto:join' ? 'They joined from their Join link in the app, so it cannot be changed.'
  : m.marked_by.startsWith('auto:') ? `This was marked from ${m.marked_by === 'auto:zoom' ? 'Zoom' : 'Google Meet'}, so it cannot be changed.`
  : `Already marked ${m.status}. A mark cannot be changed.`);

// --- changing, cancelling and adding sessions -------------------------------------------------------------
// These write to the Cradlewell app's sessions table. Cancelling sets status 'cancelled', the way the app does; no row
// is ever deleted. Each change is also noted in xd_changes, so the owner can tell the client and update Cal.com.
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// The new date and time of a session: real, the end after the start, and at least an hour from now (never in the past).
function checkWhen(date, start, end, now) {
  if (!isDate(date)) throw fail(400, 'Choose a date.');
  if (!TIME.test(start ?? '') || !TIME.test(end ?? '')) throw fail(400, 'Choose a start and an end time.');
  if (toMin(end) <= toMin(start)) throw fail(400, 'The end time must be after the start time.');
  if (!canChange(date, start, now)) throw fail(400, `Choose a time at least ${CHANGE_BEFORE / 60} hour from now.`);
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
  return rows.map((r) => ({ ...r, data: json(r.data) })).filter((r) => r.data.group === true);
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
  checkWhen(date, start, end, now);
  const link = checkLink(meetUrl);
  return inTx(async (q) => {
    const rows = await targets(me, sessionId, whole, q);
    if (!canChange(rows[0].date, rows[0].start, now)) throw fail(400, `A session can be changed only until ${CHANGE_BEFORE / 60} hour before it starts.`);
    const before = slot(rows[0]), after = { date, start, end, meetUrl: link };
    if (JSON.stringify(before) === JSON.stringify(after)) return { people: rows.length, same: true };
    for (const r of rows) {
      // A link the expert typed (not the one the dashboard made) is theirs: xdLink off, so it is never replaced.
      await q.query(`UPDATE sessions SET date = ?, start = ?, end = ?, data = JSON_SET(data, '$.meetUrl', ?,
        '$.xdLink', IF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.meetUrl')) <=> ?, COALESCE(JSON_EXTRACT(data, '$.xdLink'), CAST('false' AS JSON)), CAST('false' AS JSON)))
        WHERE id = ? AND pro_id = ?`, [date, start, end, link, link, r.id, me.id]);
    }
    await note(q, me, 'change', rows, before, after);
    return { people: rows.length };
  });
}

// Share a meeting link with everyone booked into one of today's group classes: the expert pastes it a few minutes
// before the start (yoga: their own Zoom) and confirms. It is saved in each session (pasted: the dashboard never
// replaces it), and each family's app is told, so their Join link opens it. Until the class ends; again to change it.
export async function shareLink(me, { sessionId, meetUrl }, now = nowIST()) {
  const link = checkLink(meetUrl);
  if (!link) throw fail(400, 'Paste the meeting link first.');
  if (!meetingLink(link).ok) throw fail(400, 'That is a booking page, not a meeting link. Paste the Zoom or Google Meet link.');
  return inTx(async (q) => {
    const rows = await targets(me, sessionId, true, q);
    const s = rows[0];
    if (s.data.group !== true) throw fail(400, 'Only a group class link is shared here.');
    if (s.date !== now.date) throw fail(400, 'A link is shared on the day of the class.');
    if (s.status === 'completed' || hasEnded(s.date, s.end, now)) throw fail(400, 'This class has ended.');
    for (const r of rows) {
      await q.query(`UPDATE sessions SET data = JSON_SET(data, '$.meetUrl', ?, '$.xdLink', CAST('false' AS JSON), '$.pasted', CAST('true' AS JSON))
        WHERE id = ? AND pro_id = ?`, [link, r.id, me.id]);
    }
    await q.query('UPDATE customers SET version = version + 1 WHERE id IN (?)', [[...new Set(rows.map((r) => r.customer_id))]]); // their app reloads
    return { people: rows.length };
  });
}

// Cancel a session (or with whole, a whole group class). The app's own way: status 'cancelled'. Only until an hour
// before it starts, like a change.
export async function cancelSession(me, { sessionId, whole }, now = nowIST()) {
  return inTx(async (q) => {
    const rows = await targets(me, sessionId, whole, q);
    if (!canChange(rows[0].date, rows[0].start, now)) throw fail(400, `A session can be cancelled only until ${CHANGE_BEFORE / 60} hour before it starts.`);
    for (const r of rows) await q.query(`UPDATE sessions SET status = 'cancelled' WHERE id = ? AND pro_id = ?`, [r.id, me.id]);
    await note(q, me, 'cancel', rows, slot(rows[0]), null);
    return { people: rows.length };
  });
}

// --- the owner's pages ------------------------------------------------------------------------------------
export async function ownerExperts(now = nowIST()) {
  const [experts, conns, calKeys] = await Promise.all([allExperts(), connectionsByPro(), calKeysByPro()]);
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
  // connected: the Zoom or Google accounts they connected themselves ([{app, broken}]). calKey: the Cal.com API key the
  // owner added for them ({username, addedAt}, never the key itself), or null.
  // The app their booking link uses now (appFrom: 'Cal.com' or 'HashCal'): new bookings get that, whatever older
  // sessions used (a link changed from Cal.com to HashCal). Without a booking link, or when it does not say: the app
  // of their sessions' links. The booking pages are asked at the same time.
  return Promise.all(experts.map(async (e) => {
    const b = e.calUrl ? await bookingApp(e.calUrl) : { app: '', from: '' };
    const app = b.app || usedApp(urls.get(e.id) ?? []);
    return { ...e, app, appFrom: b.app ? b.from : '', connected: conns.get(e.id) ?? [], calKey: calKeys.get(e.id) ?? null, counts: counts.get(e.id) ?? { today: 0, upcoming: 0, toMark: 0, noLink: 0 } };
  }));
}

// Every expert can sign in. The owner can block one (someone who left, say) and unblock them again.
export async function setAccess(owner, proId, enabled) {
  const e = (await allExperts()).find((x) => x.id === proId);
  if (!e) throw fail(404, 'Expert not found.');
  // Blocking: token_ver goes up, so every earlier sign-in of this expert stops working now.
  await db().query(
    `INSERT INTO xd_access (pro_id, enabled, token_ver, updated_by, updated_at) VALUES (?,?,?,?,?)
     ON DUPLICATE KEY UPDATE token_ver = IF(VALUES(enabled) = 0, token_ver + 1, token_ver), enabled = VALUES(enabled),
       updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
    [proId, enabled ? 1 : 0, enabled ? 0 : 1, owner.email, Date.now()]);
  if (!enabled) await dropBrowsers(proId); // their reminders stop too (an unblocked expert turns them on again)
}

// Sessions experts changed, cancelled or added in the last 30 days (and any not yet handled), newest first.
export async function changes() {
  const [rows] = await db().query(
    `SELECT x.*, p.name AS expert FROM xd_changes x LEFT JOIN professionals p ON p.id = x.pro_id
     WHERE x.status = 'open' OR x.done_at > ? ORDER BY x.status = 'open' DESC, x.done_at DESC LIMIT 300`, [Date.now() - 30 * 864e5]);
  return rows.map((r) => ({ id: r.id, expert: r.expert ?? r.pro_id, action: r.action, title: r.title, kind: r.kind, people: r.people, client: r.client,
    before: r.before_json ? json(r.before_json) : null, after: r.after_json ? json(r.after_json) : null, by: r.done_by, at: r.done_at, status: r.status, handledBy: r.handled_by }));
}

export async function changeHandled(owner, id) {
  const [r] = await db().query(`UPDATE xd_changes SET status = 'done', handled_by = ?, handled_at = ? WHERE id = ? AND status = 'open'`, [owner.email, Date.now(), Number(id) || 0]);
  if (!r.affectedRows) throw fail(404, 'Already done.');
}
