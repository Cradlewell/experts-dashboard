// Browser notifications: 10 minutes before each of an expert's online sessions, in every browser where they turned
// reminders on (the Overview's "Turn on"), even when the dashboard is closed. Clicking it opens the meeting.
// The same sessions as the reminder emails (lib/remind.mjs: dueReminders). Checked every minute; each one is kept in
// xd_push_sent before it is sent, so it goes once. The messages are encrypted for each browser (lib/webpush.mjs).
import { createHash } from 'node:crypto';
import { db } from './db.mjs';
import { env } from './env.mjs';
import { allExperts } from './experts.mjs';
import { nowIST, addDays } from '../lib/time.mjs';
import { dueReminders } from '../lib/remind.mjs';
import { vapidKeys, pushRequest, pushHostOk, subKeysOk } from '../lib/webpush.mjs';
import { seal, unseal } from '../lib/seal.mjs';
import { fail } from '../lib/util.mjs';

let on = false;
export const pushOn = () => on;
export const setPushOn = (v) => { on = !!v; }; // startPush, or the tests
const dashboard = () => (env('XD_PUBLIC_URL') || `http://localhost:${env('PORT', '5180')}`).replace(/\/+$/, '');

// Who the push services can contact about these messages: the email the dashboard sends from.
function subject() {
  const m = /[^\s<>"]+@[^\s<>"]+/.exec(env('MAIL_FROM') || env('SMTP_USER'));
  return m ? `mailto:${m[0]}` : 'mailto:experts-dashboard@localhost';
}

// The server's key pair, made once and kept. If XD_SECRET changed the old one cannot be read: a new pair, and every
// browser turns reminders on again (their subscriptions were for the old key).
let key = null;
export async function serverKey() {
  if (key) return key;
  const read = async () => (await db().query('SELECT public_key, private_enc FROM xd_push_key WHERE id = 1'))[0][0];
  let row = await read();
  if (!row) {
    const k = vapidKeys();
    await db().query('INSERT IGNORE INTO xd_push_key (id, public_key, private_enc) VALUES (1, ?, ?)', [k.publicKey, seal(process.env.XD_SECRET, k.privateKey)]);
    row = await read();
  }
  let priv = unseal(process.env.XD_SECRET, row.private_enc);
  if (!priv) {
    console.log('Browser notifications: XD_SECRET changed, so a new key; experts turn reminders on again.');
    const k = vapidKeys();
    await db().query('UPDATE xd_push_key SET public_key = ?, private_enc = ? WHERE id = 1', [k.publicKey, seal(process.env.XD_SECRET, k.privateKey)]);
    await db().query('DELETE FROM xd_push_subs');
    row = { public_key: k.publicKey }; priv = k.privateKey;
  }
  key = { publicKey: row.public_key, privateKey: priv };
  return key;
}

const idOf = (endpoint) => createHash('sha256').update(endpoint).digest('hex');
const MAX_BROWSERS = 10;

// sub: the browser's PushSubscription ({endpoint, keys: {p256dh, auth}}). A browser another expert used before moves
// to this one (one browser, one expert's reminders).
export async function subscribe(me, sub) {
  if (!on) throw fail(503, 'Reminders are not available right now.');
  const endpoint = String(sub?.endpoint ?? '');
  if (endpoint.length > 1000 || !pushHostOk(endpoint) || !subKeysOk(sub?.keys)) throw fail(400, 'This browser cannot get reminders.');
  await db().query(`INSERT INTO xd_push_subs (id, pro_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE pro_id = VALUES(pro_id), p256dh = VALUES(p256dh), auth = VALUES(auth), created_at = VALUES(created_at)`,
  [idOf(endpoint), me.id, endpoint, sub.keys.p256dh, sub.keys.auth, Date.now()]);
  // At most MAX_BROWSERS each: the oldest go.
  const [rows] = await db().query('SELECT id FROM xd_push_subs WHERE pro_id = ? ORDER BY created_at DESC', [me.id]);
  const old = rows.slice(MAX_BROWSERS).map((r) => r.id);
  if (old.length) await db().query('DELETE FROM xd_push_subs WHERE id IN (?)', [old]);
}

// This browser stops getting this expert's reminders (turned off, or signing out).
export async function unsubscribe(me, endpoint) {
  if (!on) return;
  await db().query('DELETE FROM xd_push_subs WHERE id = ? AND pro_id = ?', [idOf(String(endpoint ?? '')), me.id]);
}

const time12 = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const appOfLink = (url) => (/zoom\.us/i.test(url) ? 'Zoom' : /meet\.google\.com/i.test(url) ? 'Google Meet' : 'the meeting');

// The notification for one reminder (x from dueReminders): the expert's own meeting link, never a family's Join link.
export function reminderNote(x, dash = dashboard()) {
  const mins = Math.round(x.mins);
  const when = mins < 1 ? 'starts now' : `starts in ${mins} minute${mins === 1 ? '' : 's'}`;
  const who = x.group ? `Group class · ${time12(x.start)} · ${x.people.length} booked` : `1-to-1 with ${x.people[0]} · ${time12(x.start)}`;
  return {
    title: `${x.title} ${when}`,
    body: `${who}\n${x.link ? `Click to join on ${appOfLink(x.link)}` : 'No meeting link yet: open your dashboard'}`,
    url: x.link || `${dash}/#${x.group ? 'group' : 'one'}.today`,
    join: !!x.link,
    tag: `${x.date}|${x.start}`,
  };
}

async function sendOne(s, note, vapid) {
  const { url, init } = pushRequest({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, note, vapid, subject());
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(10e3) });
    if (r.ok) return 'ok';
    if (r.status === 404 || r.status === 410) return 'gone'; // the browser turned it off or the subscription ended
    console.error(`Browser notification: ${new URL(url).hostname} said ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
    return 'failed';
  } catch (e) { console.error(`Browser notification: ${e.message}`); return 'failed'; }
}

export async function sendPushReminders(now = nowIST()) {
  const [subs] = await db().query('SELECT id, pro_id, endpoint, p256dh, auth FROM xd_push_subs');
  if (!subs.length) return 0;
  const pros = [...new Set(subs.map((s) => s.pro_id))];
  const [rows] = await db().query(
    `SELECT s.pro_id, s.service_id, s.title, s.date, s.start, s.end, s.data, c.name AS client
     FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.mode = 'online' AND s.status = 'confirmed' AND s.date IN (?, ?) AND s.pro_id IN (?)`, [now.date, addDays(now.date, 1), pros]);
  const due = dueReminders(rows, now);
  if (!due.length) return 0;
  const experts = new Map((await allExperts()).filter((e) => e.access).map((e) => [e.id, e]));
  const vapid = await serverKey();
  let sent = 0;
  for (const x of due) {
    if (!experts.has(x.proId)) continue; // blocked
    const k = [x.proId, x.date, x.start];
    const [r] = await db().query('INSERT IGNORE INTO xd_push_sent (pro_id, date, start, sent_at) VALUES (?,?,?,?)', [...k, Date.now()]);
    if (!r.affectedRows) continue; // already sent
    const mine = subs.filter((s) => s.pro_id === x.proId), note = reminderNote(x);
    const results = await Promise.all(mine.map((s) => sendOne(s, note, vapid)));
    const gone = mine.filter((_, i) => results[i] === 'gone').map((s) => s.id);
    if (gone.length) await db().query('DELETE FROM xd_push_subs WHERE id IN (?)', [gone]);
    if (results.includes('ok')) sent += 1;
    else if (results.includes('failed')) await db().query('DELETE FROM xd_push_sent WHERE pro_id = ? AND date = ? AND start = ?', k); // tried again next minute
  }
  return sent;
}

export function startPush(ok) {
  setPushOn(ok);
  if (!on) return;
  const run = async () => {
    try { await sendPushReminders(); await db().query('DELETE FROM xd_push_sent WHERE date < ?', [addDays(nowIST().date, -7)]); }
    catch (e) { console.error('Browser notifications:', e.message); }
  };
  setInterval(run, 60e3);
  setTimeout(run, 5e3);
}
