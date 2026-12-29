// Join-click attendance (lib/join.mjs). Families join their online session through their own Join link, served
// here (public/join.html). They type the email Cradlewell has for them; when it matches, the click is kept in
// xd_joins, they are marked present (locked, marked_by 'auto:join') and sent on to the meeting.
// A family with no email on file still gets to the meeting, but is not marked: the expert marks them.
// Every minute the Join link of each coming online session is written into it ($.joinUrl), where the Cradlewell app
// reads it for its Join button.
import { db } from './db.mjs';
import { env } from './env.mjs';
import { nowIST, addDays } from '../lib/time.mjs';
import { meetingLink } from '../lib/sessions.mjs';
import { joinToken, readJoinToken, sameEmail, joinWindow } from '../lib/join.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
const secret = () => process.env.XD_SECRET;
const parse = (d) => (typeof d === 'string' ? (() => { try { return JSON.parse(d); } catch { return {}; } })() : d ?? {});

async function sessionOf(token) {
  const id = readJoinToken(secret(), token);
  if (!id) throw fail(404, 'This Join link is not right. Open your session in the Cradlewell app and tap Join again.');
  const [[s]] = await db().query(
    `SELECT s.id, s.pro_id, s.customer_id, s.title, s.date, s.start, s.end, s.mode, s.status, s.data, c.email, p.name AS expert
     FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN professionals p ON p.id = s.pro_id WHERE s.id = ?`, [id]);
  if (!s || s.mode !== 'online') throw fail(404, 'This session was not found. Open it in the Cradlewell app.');
  return s;
}

// For the Join page: what the session is and whether it can be joined now. Never the family's email.
export async function joinInfo(token, now = nowIST()) {
  const s = await sessionOf(token);
  const state = s.status === 'cancelled' ? 'cancelled' : joinWindow(s, now);
  return { title: s.title, expert: s.expert ?? '', date: s.date, start: s.start, end: s.end, state };
}

// Wrong emails per Join link, in memory: a few tries, then it waits.
const wrong = new Map();
const MAX_WRONG = 6;

// The family's email checked; the click kept and attendance marked; the meeting link to go to.
export async function join(token, email, now = nowIST()) {
  const s = await sessionOf(token);
  if (s.status === 'cancelled') throw fail(400, 'This session was cancelled.');
  const w = joinWindow(s, now);
  if (w === 'early') throw fail(400, 'You can join from 15 minutes before the session starts.');
  if (w === 'over') throw fail(400, 'This session has ended.');
  const link = meetingLink(parse(s.data).meetUrl);
  if (!link.ok) throw fail(503, 'The meeting link is not ready yet. Please try again in a few minutes, or ask the Cradlewell team.');
  if (s.email) {
    const k = `${s.id}`, t = wrong.get(k);
    if (t && Date.now() - t.at < 15 * 60e3 && t.n >= MAX_WRONG) throw fail(429, 'Too many tries. Please wait 15 minutes, or ask the Cradlewell team.');
    if (!sameEmail(email, s.email)) {
      wrong.set(k, { n: (t && Date.now() - t.at < 15 * 60e3 ? t.n : 0) + 1, at: t && Date.now() - t.at < 15 * 60e3 ? t.at : Date.now() });
      throw fail(403, 'This is not the email booked for this session. Use the email you gave Cradlewell.');
    }
    wrong.delete(k);
    const at = Date.now();
    await db().query(`INSERT INTO xd_joins (session_id, email, first_at, last_at, clicks) VALUES (?,?,?,?,1)
      ON DUPLICATE KEY UPDATE last_at = VALUES(last_at), clicks = clicks + 1`, [s.id, String(s.email).toLowerCase(), at, at]);
    // Present, locked. A mark from Zoom or Google Meet stays as it is.
    await db().query(`INSERT INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?,?,?,'present','auto:join',?)
      ON DUPLICATE KEY UPDATE status = IF(marked_by LIKE 'auto:%', status, 'present'), marked_at = IF(marked_by LIKE 'auto:%', marked_at, VALUES(marked_at)),
        marked_by = IF(marked_by LIKE 'auto:%', marked_by, 'auto:join')`, [s.id, s.pro_id, s.customer_id, at]);
  }
  return { url: link.url };
}

// --- the Join link in each coming online session, for the Cradlewell app ---------------------------------------------
const base = () => (env('XD_PUBLIC_URL') || `http://localhost:${env('PORT', '5180')}`).replace(/\/+$/, '');
export const joinUrlOf = (id) => `${base()}/join/${joinToken(secret(), id)}`;

export async function syncJoinLinks(now = nowIST()) {
  const [rows] = await db().query(
    `SELECT id, customer_id, JSON_UNQUOTE(JSON_EXTRACT(data, '$.joinUrl')) AS joinUrl FROM sessions
     WHERE mode = 'online' AND status = 'confirmed' AND date BETWEEN ? AND ?`, [addDays(now.date, -1), addDays(now.date, 120)]);
  const todo = rows.filter((r) => r.joinUrl !== joinUrlOf(r.id));
  for (const r of todo) await db().query(`UPDATE sessions SET data = JSON_SET(data, '$.joinUrl', ?) WHERE id = ?`, [joinUrlOf(r.id), r.id]);
  const families = [...new Set(todo.map((r) => r.customer_id))];
  if (families.length) await db().query('UPDATE customers SET version = version + 1 WHERE id IN (?)', [families]); // their app reloads
  return todo.length;
}

export function startJoinLinks() {
  if (!env('XD_PUBLIC_URL')) console.log(`Join links: ${base()} (set XD_PUBLIC_URL to the dashboard's address on the live server).`);
  const run = () => syncJoinLinks().catch((e) => console.error('Join links:', e.message));
  setTimeout(run, 5e3);
  setInterval(run, 60e3);
}
