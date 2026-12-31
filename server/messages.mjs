// Messages: an expert and the families they have sessions with chat, in the Cradlewell app's own chat table
// (chat_messages: customer_id, nurse_id = the expert's id, sender 'expert' or 'family'). The family reads and answers in
// the Cradlewell app (Appointment details → Message), the expert on the dashboard's Messages tab. The Cradlewell server
// deletes chat messages 48 hours after they were sent, as for nurse chats.
// Text, photos (JPG, PNG, WebP), PDFs and Word files (up to 10 MB, in the Cradlewell app's chat_files table, so the
// family opens them in the app too).
import { db } from './db.mjs';
import { env } from './env.mjs';
import { nowIST } from '../lib/time.mjs';
import { fail } from '../lib/util.mjs';

let on = null; // the chat table is there (the Cradlewell server makes it): asked once
async function chatOn() {
  if (on !== null) return on;
  const [[r]] = await db().query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'chat_messages'");
  on = Number(r.n) > 0;
  return on;
}

// A family the expert may chat with: they have (or had) a session with them that is not cancelled.
const isClient = async (me, customerId) => (await db().query(
  "SELECT 1 FROM sessions WHERE pro_id = ? AND customer_id = ? AND status <> 'cancelled' LIMIT 1", [me.id, String(customerId ?? '')]))[0].length > 0;

const preview = (r) => (r.deleted_ms != null ? 'This message was deleted' : r.file_name ? `${/^image\//.test(r.file_type ?? '') ? 'Photo' : 'File'}: ${r.file_name}` : r.body);

// The families with a session with this expert today (India time), not cancelled.
const TODAY_CLIENTS = "SELECT customer_id FROM sessions WHERE pro_id = ? AND date = ? AND status <> 'cancelled'";

// The Messages list: only the clients with a session today, with today's session (the next one still to come, else
// the day's first), the last message and how many of the family's messages are unread. Opening the list marks the
// family's waiting messages delivered (their two ticks).
// also: a client opened from the message button on one of their sessions (Today, Upcoming): listed too, even when their
// session is another day, with their next session.
export async function chatList(me, now = nowIST(), also = null) {
  if (!(await chatOn())) return { on: false, clients: [] };
  const [rows] = await db().query(
    `SELECT c.id, c.name, COALESCE(MIN(CASE WHEN s.end > ? THEN s.start END), MIN(s.start)) AS start
     FROM sessions s JOIN customers c ON c.id = s.customer_id
     WHERE s.pro_id = ? AND s.date = ? AND s.status <> 'cancelled'
     GROUP BY c.id, c.name`, [now.time, me.id, now.date]);
  if (also && !rows.some((r) => r.id === String(also)) && await isClient(me, also)) {
    const [[r]] = await db().query(
      `SELECT c.id, c.name, s.date, s.start FROM customers c LEFT JOIN sessions s ON s.customer_id = c.id AND s.pro_id = ? AND s.status <> 'cancelled'
         AND (s.date > ? OR (s.date = ? AND s.end > ?))
       WHERE c.id = ? ORDER BY s.date IS NULL, s.date, s.start LIMIT 1`, [me.id, now.date, now.date, now.time, String(also)]);
    if (r) rows.push({ id: r.id, name: r.name, date: r.date, start: r.start });
  }
  const [last] = await db().query(
    `SELECT m.customer_id, m.sender, m.body, m.at_ms, m.deleted_ms, f.name AS file_name, f.type AS file_type FROM chat_messages m
     LEFT JOIN chat_files f ON f.message_id = m.id
     WHERE m.id IN (SELECT MAX(id) FROM chat_messages WHERE nurse_id = ? GROUP BY customer_id)`, [me.id]).catch(async () => db().query(
    `SELECT m.customer_id, m.sender, m.body, m.at_ms, m.deleted_ms, NULL AS file_name, NULL AS file_type FROM chat_messages m
     WHERE m.id IN (SELECT MAX(id) FROM chat_messages WHERE nurse_id = ? GROUP BY customer_id)`, [me.id]));
  const [unread] = await db().query("SELECT customer_id, COUNT(*) AS n FROM chat_messages WHERE nurse_id = ? AND sender = 'family' AND read_ms IS NULL GROUP BY customer_id", [me.id]);
  await db().query(`UPDATE chat_messages SET delivered_ms = ? WHERE nurse_id = ? AND sender = 'family' AND delivered_ms IS NULL AND customer_id IN (${TODAY_CLIENTS})`,
    [Date.now(), me.id, me.id, now.date]);
  const lastOf = new Map(last.map((r) => [r.customer_id, r])), unreadOf = new Map(unread.map((r) => [r.customer_id, Number(r.n)]));
  const clients = rows.map((r) => {
    const l = lastOf.get(r.id);
    return { id: r.id, name: String(r.name ?? 'Client').replace(/\.$/, ''), next: r.start ? { date: r.date ?? now.date, start: r.start } : null,
      last: l ? { text: preview(l), atMs: Number(l.at_ms), mine: l.sender === 'expert' } : null, unread: unreadOf.get(r.id) ?? 0 };
  });
  // Newest conversation first, then the next session soonest, then by name.
  clients.sort((a, b) => (b.last?.atMs ?? 0) - (a.last?.atMs ?? 0) || (a.next ? `${a.next.date} ${a.next.start}` : '9').localeCompare(b.next ? `${b.next.date} ${b.next.start}` : '9') || a.name.localeCompare(b.name));
  return { on: true, clients };
}

// The unread messages from today's clients (the ones the Messages list shows), for the menu's badge.
export async function chatUnread(me, now = nowIST()) {
  if (!(await chatOn())) return 0;
  return Number((await db().query(`SELECT COUNT(*) AS n FROM chat_messages WHERE nurse_id = ? AND sender = 'family' AND read_ms IS NULL AND customer_id IN (${TODAY_CLIENTS})`,
    [me.id, me.id, now.date]))[0][0].n);
}

const fileOut = (r) => ({ name: r.file_name, type: r.file_type, size: Number(r.file_size ?? 0), url: `/api/expert/messages/file?id=${r.id}` });

const status = (r) => (r.read_ms != null ? 'read' : r.delivered_ms != null ? 'delivered' : 'sent');

// One conversation: the latest 200 messages (or those after id `after`), oldest first. Reading marks the family's read.
export async function chatThread(me, customerId, after = 0) {
  if (!(await chatOn())) throw fail(503, 'Messages are not available right now.');
  if (!(await isClient(me, customerId))) throw fail(404, 'This client has no sessions with you.');
  const [rows] = await db().query(
    `SELECT m.id, m.sender, m.body, m.at_ms, m.read_ms, m.delivered_ms, m.edited_ms, m.deleted_ms, f.name AS file_name, f.type AS file_type, f.size AS file_size
     FROM chat_messages m LEFT JOIN chat_files f ON f.message_id = m.id
     WHERE m.customer_id = ? AND m.nurse_id = ? AND m.id > ? ORDER BY m.id DESC LIMIT 200`, [customerId, me.id, Number(after) || 0]);
  const t = Date.now();
  await db().query("UPDATE chat_messages SET read_ms = ?, delivered_ms = COALESCE(delivered_ms, ?) WHERE customer_id = ? AND nurse_id = ? AND sender = 'family' AND read_ms IS NULL", [t, t, customerId, me.id]);
  return rows.reverse().map((r) => {
    const file = r.file_name && r.deleted_ms == null ? fileOut(r) : null;
    return { id: r.id, mine: r.sender === 'expert', text: file ? file.name : preview(r), atMs: Number(r.at_ms), deleted: r.deleted_ms != null,
      file, edited: r.edited_ms != null, status: r.sender === 'expert' ? status(r) : null };
  });
}

export async function chatSend(me, customerId, text) {
  if (!(await chatOn())) throw fail(503, 'Messages are not available right now.');
  const body = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!body) throw fail(400, 'Type a message.');
  if (body.length > 1000) throw fail(400, 'Messages can be up to 1000 characters.');
  if (!(await isClient(me, customerId))) throw fail(404, 'This client has no sessions with you.');
  const at = Date.now();
  const [r] = await db().query("INSERT INTO chat_messages (customer_id, nurse_id, sender, body, at_ms) VALUES (?,?,'expert',?,?)", [customerId, me.id, body, at]);
  return { id: r.insertId, mine: true, text: body, atMs: at, status: 'sent' };
}

// Files an expert can send, as in the Cradlewell app: the type is worked out from the file's first bytes, never taken
// from the browser, so nothing else (a web page, a script) is stored and opened from here.
export const FILE_MAX = 10 * 1024 * 1024;
const FILE_TYPES = [
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
  ['application/pdf', (b) => b.toString('latin1', 0, 5) === '%PDF-'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', (b, name) => /\.docx$/i.test(name) && b.toString('latin1', 0, 4) === 'PK\x03\x04'],
  ['application/msword', (b, name) => /\.doc$/i.test(name) && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))],
];

// Sends a file (buf) to a client. Storage: files are kept 48 hours; at most 100 MB an expert and CHAT_FILES_MAX_MB
// (default 5000, as on the Cradlewell server) for everyone in that time.
export async function chatFile(me, customerId, rawName, buf) {
  if (!(await chatOn())) throw fail(503, 'Messages are not available right now.');
  const name = String(rawName ?? '').replace(/[\\/\u0000-\u001f]/g, '').trim().slice(-160) || 'file';
  if (!buf?.length) throw fail(400, 'Choose a file.');
  if (buf.length > FILE_MAX) throw fail(400, 'Files can be up to 10 MB.');
  const type = FILE_TYPES.find(([, is]) => is(buf, name))?.[0];
  if (!type) throw fail(400, 'Send a photo (JPG, PNG, WebP), a PDF or a Word file.');
  if (!(await isClient(me, customerId))) throw fail(404, 'This client has no sessions with you.');
  const [[{ mine, total }]] = await db().query(
    "SELECT COALESCE(SUM(CASE WHEN m.nurse_id = ? AND m.sender = 'expert' THEN f.size END), 0) AS mine, COALESCE(SUM(f.size), 0) AS total FROM chat_files f JOIN chat_messages m ON m.id = f.message_id", [me.id]);
  if (Number(mine) + buf.length > 100 * 1024 * 1024) throw fail(429, 'You have sent a lot of files in the last 2 days. Please try again later.');
  if (Number(total) + buf.length > (Number(env('CHAT_FILES_MAX_MB')) || 5000) * 1024 * 1024) {
    console.error('Chat file storage is full (CHAT_FILES_MAX_MB).');
    throw fail(503, 'Files cannot be sent right now. Please try again later.');
  }
  const at = Date.now();
  const conn = await db().getConnection();
  let id;
  try {
    await conn.beginTransaction();
    const [r] = await conn.query("INSERT INTO chat_messages (customer_id, nurse_id, sender, body, at_ms) VALUES (?,?,'expert',?,?)", [String(customerId), me.id, name, at]);
    id = r.insertId;
    await conn.query('INSERT INTO chat_files (message_id, name, type, size, data) VALUES (?,?,?,?,?)', [id, name, type, buf.length, buf]);
    await conn.commit();
  } catch (e) { await conn.rollback().catch(() => {}); throw e; } finally { conn.release(); }
  return { id, mine: true, text: name, atMs: at, status: 'sent', file: fileOut({ id, file_name: name, file_type: type, file_size: buf.length }) };
}

// A file in one of this expert's chats (sent by them or by the family), or a 404.
export async function chatFileGet(me, id) {
  const [[f]] = await db().query(
    'SELECT f.name, f.type, f.data FROM chat_files f JOIN chat_messages m ON m.id = f.message_id WHERE f.message_id = ? AND m.nurse_id = ? AND m.deleted_ms IS NULL', [Number(id) || 0, me.id]);
  if (!f) throw fail(404, 'This file was deleted.');
  return { name: f.name, type: FILE_TYPES.some(([t]) => t === f.type) ? f.type : 'application/octet-stream', data: f.data };
}
