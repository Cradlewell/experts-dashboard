// What the dashboard reads and writes. Every expert function takes the signed-in expert and only touches their own
// sessions; what they get back depends on their permissions (a tab they may not open is never sent).
import { db } from './db.mjs';
import { nowIST, addDays, hasEnded } from '../lib/time.mjs';
import { buildItems, groupClasses, split, clientRows, meetingLink } from '../lib/sessions.mjs';
import { level, nav, cleanPerms, defaultPerms } from '../lib/perms.mjs';
import { allExperts } from './experts.mjs';

const PAST_DAYS = 60, NEXT_DAYS = 60;
const fail = (status, error) => Object.assign(new Error(error), { status, expose: true });

// An expert's sessions from PAST_DAYS ago to NEXT_DAYS ahead (cancelled ones left out), with each client's name only.
async function sessionsOf(proId, now) {
  const [rows] = await db().query(
    `SELECT s.id, s.customer_id, s.service_id, s.title, s.date, s.start, s.end, s.status, s.data, c.name AS client
     FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.pro_id = ? AND s.status <> 'cancelled' AND s.date BETWEEN ? AND ? ORDER BY s.date, s.start`,
    [proId, addDays(now.date, -PAST_DAYS), addDays(now.date, NEXT_DAYS)]);
  const ids = rows.map((r) => r.id);
  const [att] = ids.length ? await db().query('SELECT session_id, status FROM xd_attendance WHERE session_id IN (?)', [ids]) : [[]];
  const [fu] = ids.length ? await db().query('SELECT session_id, action, status FROM xd_followups WHERE session_id IN (?)', [ids]) : [[]];
  return buildItems(rows, now,
    new Map(att.map((a) => [a.session_id, a.status])),
    new Map(fu.map((f) => [f.session_id, { action: f.action, status: f.status }])));
}

// --- the expert's dashboard ---------------------------------------------------------------------------
export async function expertView(me, now = nowIST()) {
  const { perms, teaches } = me.expert;
  const L = (k) => level(perms, k, teaches);
  const items = await sessionsOf(me.id, now);
  const out = { me: { name: me.name, email: me.email, designation: me.expert.designation, app: me.expert.app, calUrl: me.expert.calUrl, teaches }, now, nav: nav(perms, teaches), levels: {} };
  for (const k of ['overview', 'group.today', 'group.upcoming', 'group.completed', 'one.today', 'one.upcoming', 'one.completed', 'clients.group', 'clients.one']) out.levels[k] = L(k);

  const groups = split(groupClasses(items), now);
  const ones = split(items.filter((x) => x.kind === 'one'), now);
  // Before a group class only the number booked is shown, not the names (names come with attendance, after it).
  const countOnly = ({ people, counts, ...c }) => ({ ...c, booked: people.length });
  if (L('group.today')) out.groupToday = groups.today.map(countOnly);
  if (L('group.upcoming')) out.groupUpcoming = groups.upcoming.map(countOnly);
  if (L('group.completed')) out.groupCompleted = groups.completed;
  if (L('one.today')) out.oneToday = ones.today;
  if (L('one.upcoming')) out.oneUpcoming = ones.upcoming;
  if (L('one.completed')) out.oneCompleted = ones.completed;
  if (L('clients.group')) out.clientsGroup = clientRows(items, 'group');
  if (L('clients.one')) out.clientsOne = clientRows(items, 'one');

  if (L('overview')) {
    // Only what the expert may also see in the other tabs.
    const seen = items.filter((x) => (x.kind === 'group' ? L('group.today') || L('group.upcoming') || L('group.completed') : L('one.today') || L('one.upcoming') || L('one.completed')));
    const today = seen.filter((x) => x.date === now.date);
    const recent = seen.filter((x) => x.ended && x.date >= addDays(now.date, -14) && L(`${x.kind}.completed`));
    out.overview = {
      groupToday: new Set(today.filter((x) => x.kind === 'group').map((x) => `${x.serviceId}|${x.start}`)).size,
      oneToday: today.filter((x) => x.kind === 'one').length,
      peopleToday: today.length,
      toMark: recent.filter((x) => !x.att).length,
      absentOpen: recent.filter((x) => x.att === 'absent' && !x.followup).length,
      noLink: seen.filter((x) => !x.ended && !x.link.ok).length,
      next: [...groupClasses(seen.filter((x) => !x.ended)), ...seen.filter((x) => !x.ended && x.kind === 'one')]
        .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, 5)
        .map((x) => ({ kind: x.people ? 'group' : 'one', title: x.title, date: x.date, start: x.start, end: x.end, who: x.people ? `${x.people.length} booked` : x.client, link: x.link })),
    };
  }
  return out;
}

// One of the expert's own sessions (not cancelled), or an error.
async function ownSession(me, sessionId) {
  const [[s]] = await db().query(`SELECT id, customer_id, date, end, status, data FROM sessions WHERE id = ? AND pro_id = ? AND status <> 'cancelled'`, [String(sessionId ?? ''), me.id]);
  if (!s) throw fail(404, 'Session not found.');
  const data = typeof s.data === 'string' ? JSON.parse(s.data) : s.data ?? {};
  return { ...s, kind: data.group === true ? 'group' : 'one' };
}

// Mark someone present or absent. Write: the first mark. Edit: changing a mark. Only after the session has ended.
export async function markAttendance(me, sessionId, status, now = nowIST()) {
  if (!['present', 'absent'].includes(status)) throw fail(400, 'Choose present or absent.');
  const s = await ownSession(me, sessionId);
  if (!(s.status === 'completed' || hasEnded(s.date, s.end, now))) throw fail(400, 'You can mark attendance once the session has ended.');
  const L = level(me.expert.perms, `${s.kind}.completed`, me.expert.teaches);
  const [[cur]] = await db().query('SELECT status FROM xd_attendance WHERE session_id = ?', [s.id]);
  if (cur?.status === status) return;
  if (L < (cur ? 3 : 2)) throw fail(403, cur ? 'Changing a mark needs Edit access. Ask the owner.' : 'Marking attendance needs Write access. Ask the owner.');
  const [[fu]] = await db().query('SELECT status FROM xd_followups WHERE session_id = ?', [s.id]);
  if (cur && fu && status === 'present') throw fail(400, 'A make-up or extension was already asked for this absence, so it stays absent.');
  await db().query(
    `INSERT INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE status = VALUES(status), marked_by = VALUES(marked_by), marked_at = VALUES(marked_at)`,
    [s.id, me.id, s.customer_id, status, me.email, Date.now()]);
}

// Ask the care team for a make-up class (Write) or one more session in the package (Edit), for someone marked absent.
export async function askFollowup(me, sessionId, action, note) {
  if (!['makeup', 'extend'].includes(action)) throw fail(400, 'Choose make-up or extend.');
  const s = await ownSession(me, sessionId);
  const L = level(me.expert.perms, `${s.kind}.completed`, me.expert.teaches);
  if (L < (action === 'extend' ? 3 : 2)) throw fail(403, action === 'extend' ? 'Asking to extend a package needs Edit access. Ask the owner.' : 'Asking for a make-up needs Write access. Ask the owner.');
  const [[att]] = await db().query('SELECT status FROM xd_attendance WHERE session_id = ?', [s.id]);
  if (att?.status !== 'absent') throw fail(400, 'Mark the person absent first.');
  const [r] = await db().query(
    `INSERT IGNORE INTO xd_followups (session_id, pro_id, customer_id, action, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)`,
    [s.id, me.id, s.customer_id, action, String(note ?? '').trim().slice(0, 300), me.email, Date.now()]);
  if (!r.affectedRows) throw fail(400, 'The care team was already asked about this session.');
}

// --- the owner's pages ------------------------------------------------------------------------------------
export async function ownerExperts(now = nowIST()) {
  const experts = await allExperts();
  const ids = experts.map((e) => e.id);
  const counts = new Map();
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
    }
  }
  return experts.map((e) => ({ ...e, perms: e.perms ? cleanPerms(e.perms) : null, counts: counts.get(e.id) ?? { today: 0, upcoming: 0, toMark: 0, noLink: 0 } }));
}

// Give an expert dashboard access (with the default tabs the first time), or take it away.
export async function setAccess(owner, proId, enabled) {
  const e = (await allExperts()).find((x) => x.id === proId);
  if (!e) throw fail(404, 'Expert not found.');
  if (enabled && !e.email) throw fail(400, `${e.name} has no email in the admin dashboard. Add one there first.`);
  if (enabled && !e.active) throw fail(400, `${e.name} is not active in the admin dashboard.`);
  if (enabled) {
    await db().query(
      `INSERT INTO xd_access (pro_id, enabled, perms, token_ver, updated_by, updated_at) VALUES (?,1,?,0,?,?)
       ON DUPLICATE KEY UPDATE enabled = 1, updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
      [proId, JSON.stringify(defaultPerms()), owner.email, Date.now()]);
  } else {
    // token_ver goes up: every earlier sign-in of this expert stops working now.
    await db().query('UPDATE xd_access SET enabled = 0, token_ver = token_ver + 1, updated_by = ?, updated_at = ? WHERE pro_id = ?', [owner.email, Date.now(), proId]);
  }
}

export async function setPerms(owner, proId, perms) {
  const [r] = await db().query('UPDATE xd_access SET perms = ?, updated_by = ?, updated_at = ? WHERE pro_id = ? AND enabled = 1',
    [JSON.stringify(cleanPerms(perms)), owner.email, Date.now(), proId]);
  if (!r.affectedRows) throw fail(404, 'Give this expert access first.');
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

