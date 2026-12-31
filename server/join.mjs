// The Join link (lib/join.mjs). Each online session has its own Join link, shown only to that family in the Cradlewell
// app (the session belongs to them, with the email they registered). The Join page (public/join.html) waits for the
// meeting link (a yoga teacher shares it a few minutes before the class), asks for the camera and microphone, then
// Join now keeps the click in xd_joins, marks them present (auto:join, which nobody changes) and sends them on to
// the meeting. Those who never press it are marked absent when it ends (markNoShows), and Zoom or Google Meet, when
// connected, put in who really came (server/autoatt.mjs). Experts do not mark attendance.
// Every minute the Join link of each coming online session is written into it ($.joinUrl), where the Cradlewell app
// reads it for its Join button.
import { db } from './db.mjs';
import { env } from './env.mjs';
import { nowIST, addDays } from '../lib/time.mjs';
import { meetingLink } from '../lib/sessions.mjs';
import { joinToken, joinTokenId, joinTokenOk, joinWindow, noShowDue } from '../lib/join.mjs';
import { fail, json } from '../lib/util.mjs';

const secret = () => process.env.XD_SECRET;

const badLink = () => fail(404, 'This Join link is not right. Open your session in the Cradlewell app and tap Join again.');
async function sessionOf(token) {
  const id = joinTokenId(token);
  if (!id) throw badLink();
  const [[s]] = await db().query(
    `SELECT s.id, s.pro_id, s.customer_id, s.title, s.date, s.start, s.end, s.mode, s.status, s.data, c.email, p.name AS expert
     FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN professionals p ON p.id = s.pro_id WHERE s.id = ?`, [id]);
  // Made for this session and the family it belongs to now (a session given to another family: the old link stops).
  if (!s || !joinTokenOk(secret(), token, s.customer_id)) throw badLink();
  if (s.mode !== 'online') throw fail(404, 'This session was not found. Open it in the Cradlewell app.');
  return s;
}

// For the Join page: what the session is, whether it can be joined now, and whether its meeting link is there yet
// (ready). Never the family's email, nor the link itself (that comes with Join now).
export async function joinInfo(token, now = nowIST()) {
  const s = await sessionOf(token);
  const state = s.status === 'cancelled' ? 'cancelled' : joinWindow(s, now);
  return { title: s.title, expert: s.expert ?? '', date: s.date, start: s.start, end: s.end, state, ready: meetingLink(json(s.data).meetUrl).ok };
}

// The click kept; the meeting link to go to.
export async function join(token, now = nowIST()) {
  const s = await sessionOf(token);
  if (s.status === 'cancelled') throw fail(400, 'This session was cancelled.');
  const w = joinWindow(s, now);
  if (w === 'early') throw fail(400, 'You can join from 5 minutes before the session starts.');
  if (w === 'over') throw fail(400, 'This session has ended.');
  const link = meetingLink(json(s.data).meetUrl);
  if (!link.ok) throw fail(503, 'The meeting link is not shared yet. This page opens it as soon as it is.');
  const at = Date.now();
  await db().query(`INSERT INTO xd_joins (session_id, email, first_at, last_at, clicks) VALUES (?,?,?,?,1)
    ON DUPLICATE KEY UPDATE last_at = VALUES(last_at), clicks = clicks + 1`, [s.id, s.email ? String(s.email).toLowerCase() : null, at, at]);
  // Present, from the first Join now. INSERT IGNORE: a mark already made (the expert's, Zoom's) stays as it is.
  await db().query(`INSERT IGNORE INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?,?,?,'present','auto:join',?)`,
    [s.id, s.pro_id, s.customer_id, at]);
  return { url: link.url };
}

// --- the Join link in each coming online session, for the Cradlewell app ---------------------------------------------
const base = () => (env('XD_PUBLIC_URL') || `http://localhost:${env('PORT', '5180')}`).replace(/\/+$/, '');
export const joinUrlOf = (id, family) => `${base()}/join/${joinToken(secret(), id, family)}`;

export async function syncJoinLinks(now = nowIST()) {
  const [rows] = await db().query(
    `SELECT id, customer_id, JSON_UNQUOTE(JSON_EXTRACT(data, '$.joinUrl')) AS joinUrl FROM sessions
     WHERE mode = 'online' AND status = 'confirmed' AND date BETWEEN ? AND ?`, [addDays(now.date, -1), addDays(now.date, 120)]);
  const todo = rows.filter((r) => r.joinUrl !== joinUrlOf(r.id, r.customer_id));
  for (const r of todo) await db().query(`UPDATE sessions SET data = JSON_SET(data, '$.joinUrl', ?) WHERE id = ?`, [joinUrlOf(r.id, r.customer_id), r.id]);
  const families = [...new Set(todo.map((r) => r.customer_id))];
  if (families.length) await db().query('UPDATE customers SET version = version + 1 WHERE id IN (?)', [families]); // their app reloads
  return todo.length;
}

// Absent by itself (lib/join.mjs noShowDue): yesterday's and today's sessions that had a Join link, ended, and were
// never marked (nobody pressed Join now). INSERT IGNORE: a mark made a moment ago stays.
export async function markNoShows(now = nowIST()) {
  const [rows] = await db().query(
    `SELECT s.id, s.pro_id, s.customer_id, s.date, s.end
     FROM sessions s LEFT JOIN xd_attendance a ON a.session_id = s.id
     WHERE s.mode = 'online' AND s.status IN ('confirmed', 'completed') AND a.session_id IS NULL AND s.date BETWEEN ? AND ?
       AND JSON_EXTRACT(s.data, '$.joinUrl') IS NOT NULL`, [addDays(now.date, -1), now.date]);
  const due = rows.filter((r) => noShowDue(r, now));
  for (const r of due) await db().query(`INSERT IGNORE INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?,?,?,'absent','auto:nojoin',?)`,
    [r.id, r.pro_id, r.customer_id, Date.now()]);
  return due.length;
}

export function startJoinLinks() {
  if (!env('XD_PUBLIC_URL')) console.log(`Join links: ${base()} (set XD_PUBLIC_URL to the dashboard's address on the live server).`);
  const run = () => syncJoinLinks().then(() => markNoShows()).catch((e) => console.error('Join links:', e.message));
  setTimeout(run, 5e3);
  setInterval(run, 60e3);
}
