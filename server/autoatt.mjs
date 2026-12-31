// Attendance filled in from Zoom and Google Meet. A while after a class or session ends, the server asks Zoom or
// Google who joined the meeting, matches them to the people booked (lib/autoatt.mjs), and marks them present or
// absent. It never changes a mark someone already made (only the absent put in when nobody pressed Join now).
//
// Whose Zoom or Google account it reads, first match wins:
//   1. The expert's own, when they connected it on their Overview ("Connect Zoom" / "Connect Google", server/connect.mjs).
//   2. A company account, when its keys are in .env.local (see .env.example and the README):
//   Zoom: a Server-to-Server OAuth app on the Zoom account that hosts the meetings (ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID,
//     ZOOM_CLIENT_SECRET). Zoom keeps who joined only on paid plans (Pro and up).
//   Google Meet: either a service account with domain-wide delegation in Google Workspace (GOOGLE_SERVICE_ACCOUNT_FILE;
//     it reads each expert's meetings as that expert, or as GOOGLE_MEET_AS when one account hosts them all), or one
//     Google account's OAuth refresh token (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN; see
//     scripts/google-token.mjs).
// Present: stayed at least 30 minutes of a 1-hour (or longer) class, 20 of a 45-minute one, 10 of a shorter one.
// Marks it makes are locked: nobody can change them on the dashboard.
//
// XD_AUTO_DEMO=1: made-up lists of who joined, for the demo database only (its name must end in _demo or _test).
import { readFileSync } from 'node:fs';
import { createSign, createHash } from 'node:crypto';
import { db } from './db.mjs';
import { env } from './env.mjs';
import { nowIST, addDays } from '../lib/time.mjs';
import { meetingOf, matchPeople, minutesNeeded } from '../lib/autoatt.mjs';
import { json } from '../lib/util.mjs';
import { oauthReady, liveConnections, tokenFor, MEET_SCOPE } from './connect.mjs';

export const APPS = { zoom: 'Zoom', meet: 'Google Meet' };
const WAIT = 10 * 60e3; // after a meeting ends, wait this long before the first look: Zoom and Google need a while
const TRIES = 8; // then look again 15, 30, 45 ... minutes later; after this many tries, give up (status none, or failed
// when Zoom or Google kept answering with an error)
const wantsDemo = () => env('XD_AUTO_DEMO') === '1';
export const isDemo = () => wantsDemo() && /_(demo|test)$/.test(env('MYSQL_DATABASE'));
const perRun = () => (isDemo() ? 2000 : 40);
const daysBack = () => (isDemo() ? 21 : 2);

export const providers = () => (isDemo() ? { zoom: true, meet: true } : {
  zoom: !!(env('ZOOM_ACCOUNT_ID') && env('ZOOM_CLIENT_ID') && env('ZOOM_CLIENT_SECRET')),
  meet: !!(env('GOOGLE_SERVICE_ACCOUNT_FILE') || (env('GOOGLE_CLIENT_ID') && env('GOOGLE_CLIENT_SECRET') && env('GOOGLE_REFRESH_TOKEN'))),
});

// Demo: who joined, made up but the same every time for the same session. Most people stay, some leave early,
// some never join, and now and then someone joins under a name like "iPhone".
function demoJoined(m, length) {
  const roll = (s) => createHash('sha256').update(s).digest()[0] / 256;
  const out = [{ name: m.host.name, email: m.host.email, minutes: length }];
  for (const b of m.booked) {
    const r = roll(b.sessionId), first = String(b.name).split(' ')[0];
    const name = roll(`${b.sessionId}n`) < 0.5 ? b.name : first;
    if (r < 0.65) out.push({ name, email: b.email, minutes: length - Math.floor(roll(`${b.sessionId}m`) * 8) });
    else if (r < 0.8) out.push({ name, email: b.email, minutes: 2 + Math.floor(roll(`${b.sessionId}m`) * 6) });
  }
  if (roll(`${m.mkey}x`) < 0.15) out.push({ name: 'iPhone', email: '', minutes: length - 5 });
  return out;
}

async function getJson(url, init, what) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20e3) });
  if (r.status === 404) return null;
  const text = await r.text();
  if (!r.ok) throw new Error(`${what}: HTTP ${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

// --- Zoom ---------------------------------------------------------------------------------------------------------
let zoomToken = null;
// The company account's token (Server-to-Server OAuth).
async function zoomCompanyToken() {
  if (!zoomToken || zoomToken.exp < Date.now() + 60e3) {
    const basic = Buffer.from(`${env('ZOOM_CLIENT_ID')}:${env('ZOOM_CLIENT_SECRET')}`).toString('base64');
    const t = await getJson(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(env('ZOOM_ACCOUNT_ID'))}`,
      { method: 'POST', headers: { Authorization: `Basic ${basic}` } }, 'Zoom sign-in');
    if (!t?.access_token) throw new Error('Zoom sign-in: no token. Check ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET.');
    zoomToken = { value: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1e3 };
  }
  return zoomToken.value;
}

// Who joined Zoom meeting id when it ran between from and to (ms), read with this token. null: Zoom has no record of
// it (yet).
async function zoomJoined(id, from, to, token) {
  const zoomGet = (path) => getJson(`https://api.zoom.us/v2${path}`, { headers: { Authorization: `Bearer ${token}` } }, `Zoom ${path.split('?')[0]}`);
  const inst = await zoomGet(`/past_meetings/${id}/instances`);
  const uuids = (inst?.meetings ?? []).filter((m) => { const t = Date.parse(m.start_time); return t >= from && t <= to; }).map((m) => m.uuid);
  let found = false;
  const out = [];
  for (const u of uuids) {
    // Zoom's rule: a meeting UUID that starts with / or has // in it is encoded twice.
    const enc = u.startsWith('/') || u.includes('//') ? encodeURIComponent(encodeURIComponent(u)) : encodeURIComponent(u);
    let next = '';
    do {
      const r = await zoomGet(`/report/meetings/${enc}/participants?page_size=300${next ? `&next_page_token=${encodeURIComponent(next)}` : ''}`);
      if (!r) break;
      found = true;
      for (const p of r.participants ?? []) out.push({ name: p.name, email: p.user_email, minutes: (Number(p.duration) || 0) / 60 });
      next = r.next_page_token ?? '';
    } while (next);
  }
  return found ? out : null;
}

// --- Google Meet --------------------------------------------------------------------------------------------------
const googleTokens = new Map(); // who -> {value, exp}
let serviceKey = null;

async function googleToken(who) {
  const cached = googleTokens.get(who);
  if (cached && cached.exp > Date.now() + 60e3) return cached.value;
  let body;
  if (env('GOOGLE_SERVICE_ACCOUNT_FILE')) {
    serviceKey ??= JSON.parse(readFileSync(env('GOOGLE_SERVICE_ACCOUNT_FILE'), 'utf8'));
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const iat = Math.floor(Date.now() / 1e3);
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: serviceKey.client_email, scope: MEET_SCOPE, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600, sub: who })}`;
    const sig = createSign('RSA-SHA256').update(unsigned).sign(serviceKey.private_key, 'base64url');
    body = { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` };
  } else {
    body = { grant_type: 'refresh_token', client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), refresh_token: env('GOOGLE_REFRESH_TOKEN') };
  }
  const t = await getJson('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(body) }, `Google sign-in${who ? ` as ${who}` : ''}`);
  if (!t?.access_token) throw new Error('Google sign-in: no token.');
  googleTokens.set(who, { value: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1e3 });
  return t.access_token;
}

// Who joined the Meet with this code when it ran between from and to (ms), read with this token (of the meeting's
// organizer). null: no record yet, or still going.
async function meetJoined(code, from, to, token) {
  const get = (path) => getJson(`https://meet.googleapis.com/v2/${path}`, { headers: { Authorization: `Bearer ${token}` } }, `Google Meet ${path.split('?')[0]}`);
  const iso = (ms) => new Date(ms).toISOString();
  const filter = `space.meeting_code = "${code}" AND start_time >= "${iso(from)}" AND start_time <= "${iso(to)}"`;
  const recs = (await get(`conferenceRecords?filter=${encodeURIComponent(filter)}`))?.conferenceRecords ?? [];
  if (!recs.length || recs.some((r) => !r.endTime)) return null;
  const out = [];
  for (const rec of recs) {
    let next = '';
    do {
      const r = await get(`${rec.name}/participants?pageSize=250${next ? `&pageToken=${encodeURIComponent(next)}` : ''}`);
      for (const p of r?.participants ?? []) {
        const u = p.signedinUser ?? p.anonymousUser ?? p.phoneUser ?? {};
        // From when they first joined to when they last left (Google lists each join separately; this is close enough).
        const ms = Date.parse(p.latestEndTime ?? rec.endTime) - Date.parse(p.earliestStartTime);
        out.push({ name: u.displayName, email: '', minutes: Math.max(0, ms) / 60e3 });
      }
      next = r?.nextPageToken ?? '';
    } while (next);
  }
  return out;
}

// --- the check, every few minutes -----------------------------------------------------------------------------
const at = (date, time) => Date.parse(`${date}T${time}:00+05:30`);

// The meetings that ended in the last 2 days and are due a look: one per group class (everyone booked into it with the
// same link) or per 1-to-1 session. Families in one class with different links (one given another meeting) are looked
// up each in their own meeting, never in someone else's; a family with no link is left to the expert.
// on(proId, app): whether that expert's meetings on that app can be read.
async function due(now, on) {
  const today = nowIST(new Date(now)).date;
  const [rows] = await db().query(
    `SELECT s.id, s.customer_id, s.pro_id, s.service_id, s.date, s.start, s.end, s.data, c.name AS client, c.email AS client_email,
       p.name AS pro_name, p.email AS pro_email, IF(a.marked_by = 'auto:nojoin', NULL, a.status) AS att
     FROM sessions s LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN professionals p ON p.id = s.pro_id
       LEFT JOIN xd_attendance a ON a.session_id = s.id
     WHERE s.status <> 'cancelled' AND s.date BETWEEN ? AND ?`, [addDays(today, -daysBack()), today]);
  const [seen] = await db().query('SELECT pro_id, mkey, status, tries, checked_at FROM xd_meetings WHERE checked_at > ?', [now - (daysBack() + 3) * 864e5]);
  const prev = new Map(seen.map((m) => [`${m.pro_id}|${m.mkey}`, m]));
  const meetings = new Map();
  for (const r of rows) {
    if (now < at(r.date, r.end) + WAIT) continue;
    const data = json(r.data);
    const link = meetingOf(data.meetUrl);
    const mkey = data.group === true ? `g|${r.service_id}|${r.date}|${r.start}|${link ? `${link.app}:${link.id}` : '-'}` : `s|${r.id}`;
    const k = `${r.pro_id}|${mkey}`;
    if (!meetings.has(k)) meetings.set(k, { proId: r.pro_id, mkey, meeting: link && on(r.pro_id, link.app) ? link : null, from: at(r.date, r.start) - 60 * 60e3, to: at(r.date, r.end), host: { name: r.pro_name, email: r.pro_email }, booked: [], prev: prev.get(k) });
    const m = meetings.get(k);
    m.booked.push({ sessionId: r.id, customerId: r.customer_id, name: r.client ?? '', email: r.client_email ?? '', att: r.att });
  }
  return [...meetings.values()].filter((m) => {
    if (!m.meeting) return false;
    if (!m.prev) return m.booked.some((b) => !b.att); // everyone already marked: nothing to do
    if (['done', 'none', 'failed'].includes(m.prev.status)) return false;
    return now >= Number(m.prev.checked_at) + 15 * 60e3 * m.prev.tries;
  }).slice(0, perRun());
}

async function save(m, status, tries, joined, note = '') {
  await db().query(
    `INSERT INTO xd_meetings (pro_id, mkey, app, status, tries, checked_at, joined, note) VALUES (?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE app = VALUES(app), status = VALUES(status), tries = VALUES(tries), checked_at = VALUES(checked_at), joined = VALUES(joined), note = VALUES(note)`,
    [m.proId, m.mkey, m.meeting.app, status, tries, Date.now(), joined ? JSON.stringify(joined) : null, note.slice(0, 200)]);
}

// The token to read this meeting with: the expert's own connection, else the company account.
async function tokenOf(m, own) {
  if (own.has(`${m.proId}|${m.meeting.app}`)) return tokenFor(m.proId, m.meeting.app);
  if (m.meeting.app === 'zoom') return zoomCompanyToken();
  return googleToken(env('GOOGLE_SERVICE_ACCOUNT_FILE') ? env('GOOGLE_MEET_AS') || m.host.email : '');
}

// A mark someone already made is never changed; only the absent put in when nobody pressed Join now (auto:nojoin).
// marked_by last: MySQL sets them in order, so the two before it still see the old one.
export async function autoMark(sessionId, proId, customerId, status, app) {
  await db().query(`INSERT INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE status = IF(marked_by = 'auto:nojoin', VALUES(status), status),
      marked_at = IF(marked_by = 'auto:nojoin', VALUES(marked_at), marked_at), marked_by = IF(marked_by = 'auto:nojoin', VALUES(marked_by), marked_by)`,
    [sessionId, proId, customerId, status, `auto:${app}`, Date.now()]);
}

async function checkOne(m, own) {
  const tries = (m.prev?.tries ?? 0) + 1;
  const length = Math.round((m.to - m.from) / 60e3) - 60; // from is an hour before the start
  let joined;
  try {
    if (isDemo()) joined = demoJoined(m, length);
    else {
      const token = await tokenOf(m, own);
      joined = m.meeting.app === 'zoom' ? await zoomJoined(m.meeting.id, m.from, m.to, token) : await meetJoined(m.meeting.id, m.from, m.to, token);
    }
  } catch (e) {
    console.error(`Auto attendance (${APPS[m.meeting.app]}, ${m.mkey}): ${e.message}`);
    return save(m, tries >= TRIES ? 'failed' : 'error', tries, null, e.message);
  }
  if (!joined) return save(m, tries >= TRIES ? 'none' : 'waiting', tries, null);
  const r = matchPeople(m.booked, joined, { minMinutes: minutesNeeded(length), host: m.host });
  const by = new Map(m.booked.map((b) => [b.sessionId, b]));
  const marks = [...r.present.map((id) => [id, 'present']), ...r.absent.map((id) => [id, 'absent'])];
  for (const [id, status] of marks) await autoMark(id, m.proId, by.get(id).customerId, status, m.meeting.app);
  await save(m, 'done', tries, r.joined);
}

let running = false;
export async function checkMeetings(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    const company = providers(), own = await liveConnections();
    if (!company.zoom && !company.meet && !own.size) return;
    const on = (proId, app) => company[app] || own.has(`${proId}|${app}`);
    for (const m of await due(now, on)) await checkOne(m, own);
  }
  catch (e) { console.error('Auto attendance:', e.message); }
  finally { running = false; }
}

// Runs always (it costs one small query when nobody has connected anything): an expert may connect at any time.
export function startAutoAttendance() {
  const on = providers(), ready = oauthReady();
  const names = (o) => Object.keys(APPS).filter((k) => o[k]).map((k) => APPS[k]).join(' and ');
  if (wantsDemo() && !isDemo()) console.log('XD_AUTO_DEMO is only for a database whose name ends in _demo or _test: ignored.');
  console.log(isDemo() ? 'Auto attendance: DEMO, made-up lists of who joined (XD_AUTO_DEMO).'
    : names(on) ? `Auto attendance: company account for ${names(on)}.` : 'Auto attendance: no company Zoom or Google account in .env.local.');
  console.log(names(ready) ? `Experts can connect their own ${names(ready)} on their Overview.`
    : 'Experts cannot connect their own Zoom or Google yet (no ZOOM_OAUTH_ / GOOGLE_OAUTH_ keys in .env.local).');
  setTimeout(checkMeetings, 30e3);
  setInterval(checkMeetings, 5 * 60e3);
}
