// Meeting links for experts on the Cradlewell calendar (no Cal.com link in the admin dashboard), made in the expert's
// own Zoom or Google account (connected on their Overview, server/connect.mjs). Every minute:
//   - a booking without a link gets one: a Google Calendar event with a Meet link in the expert's calendar, the family
//     invited by email (Google sends the invite and the reminders), or a Zoom meeting (yoga). A group class gets one
//     meeting for everyone booked into it (no invites: families see the link in the app).
//   - a 1-to-1 session that was moved: its meeting moves too (the family gets Google's update).
//   - a cancelled session (or a whole class moved or cancelled): its meeting is removed.
// The link is saved in the session (sessions.data.meetUrl), where the app, this dashboard and the attendance check read
// it, and the family's app is told to load again (customers.version).
// Every 10 minutes: the times the expert is busy in their Google Calendar (their own events and invites they accepted)
// are copied to xd_busy, and the app keeps them
// free (families are not offered them).
// Cal.com bookings, and a session the expert gave a link of their own, are never touched.
import { randomUUID } from 'node:crypto';
import { db } from './db.mjs';
import { nowIST, addDays } from '../lib/time.mjs';
import { tokenFor, linkConnections } from './connect.mjs';
import { appFor, meetingKey, managed, istIso, minutesBetween, busyRows, busyOf, invitable } from '../lib/links.mjs';
import { json } from '../lib/util.mjs';

const GCAL = 'https://www.googleapis.com/calendar/v3';
const ZOOM = 'https://api.zoom.us/v2';
const AHEAD = 90; // days of bookings looked after
const BUSY_AHEAD = 60; // days of busy times copied
const BUSY_PAGES = 10; // pages of 250 events read at most (an expert's 60 days never come near)
const RETRY = 15 * 60e3; // after an error, that meeting waits this long

async function call(url, token, { method = 'GET', body } = {}) {
  const r = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20e3) });
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error(`${method} ${url.split('?')[0]}: HTTP ${r.status} ${text.slice(0, 200)}`), { status: r.status });
  return text ? JSON.parse(text) : {};
}
const gone = (e) => e.status === 404 || e.status === 410; // already removed: fine

const meetUrlOf = (ev) => ev.hangoutLink || ev.conferenceData?.entryPoints?.find((x) => x.entryPointType === 'video')?.uri || '';
const when = (m) => ({ start: { dateTime: istIso(m.date, m.start), timeZone: 'Asia/Kolkata' }, end: { dateTime: istIso(m.date, m.end), timeZone: 'Asia/Kolkata' } });
const event = (id) => `${GCAL}/calendars/primary/events/${encodeURIComponent(id)}`;

// Each app: create -> {id, url} (url '' while Google is still making the Meet link), url (look again), move, remove.
const APP = {
  meet: {
    async create(token, m) {
      const ev = await call(`${GCAL}/calendars/primary/events?conferenceDataVersion=1&sendUpdates=${m.invite.length ? 'all' : 'none'}`, token, { method: 'POST', body: {
        summary: m.summary, description: m.description, ...when(m),
        attendees: m.invite.map((email) => ({ email })),
        guestsCanInviteOthers: false, guestsCanModify: false, guestsCanSeeOtherGuests: false,
        conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
      } });
      return { id: ev.id, url: meetUrlOf(ev) };
    },
    url: async (token, id) => meetUrlOf(await call(event(id), token)),
    move: (token, id, m) => call(`${event(id)}?sendUpdates=all`, token, { method: 'PATCH', body: when(m) }),
    remove: (token, id) => call(`${event(id)}?sendUpdates=all`, token, { method: 'DELETE' }),
  },
  zoom: {
    async create(token, m) {
      const r = await call(`${ZOOM}/users/me/meetings`, token, { method: 'POST', body: {
        topic: m.summary.slice(0, 200), agenda: m.description.slice(0, 2000), type: 2,
        start_time: `${m.date}T${m.start}:00`, timezone: 'Asia/Kolkata', duration: minutesBetween(m.start, m.end),
        settings: { join_before_host: false, waiting_room: true },
      } });
      return { id: String(r.id), url: r.join_url ?? '' };
    },
    url: async (token, id) => (await call(`${ZOOM}/meetings/${encodeURIComponent(id)}`, token)).join_url ?? '',
    move: (token, id, m) => call(`${ZOOM}/meetings/${encodeURIComponent(id)}`, token, { method: 'PATCH', body: { start_time: `${m.date}T${m.start}:00`, timezone: 'Asia/Kolkata', duration: minutesBetween(m.start, m.end) } }),
    remove: (token, id) => call(`${ZOOM}/meetings/${encodeURIComponent(id)}`, token, { method: 'DELETE' }),
  },
};

const at = (date, time) => Date.parse(istIso(date, time));
const waitUntil = new Map(); // `${proId}|${mkey}` -> ms: after an error

async function saveLink(proId, mkey, l) {
  await db().query(
    `INSERT INTO xd_links (pro_id, mkey, app, remote_id, url, date, start, end, status, note, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE app = VALUES(app), remote_id = VALUES(remote_id), url = VALUES(url), date = VALUES(date), start = VALUES(start),
       end = VALUES(end), status = VALUES(status), note = VALUES(note), updated_at = VALUES(updated_at)`,
    [proId, mkey, l.app, l.remote_id, l.url, l.date, l.start, l.end, l.status, String(l.note ?? '').slice(0, 200), Date.now()]);
}

async function removeLink(l) {
  try { await APP[l.app].remove(await tokenFor(l.pro_id, l.app), l.remote_id); }
  catch (e) { if (!gone(e)) throw e; }
  await saveLink(l.pro_id, l.mkey, { ...l, status: 'deleted' });
}

// The family's app loads again on its next check (it compares customers.version).
async function tellFamilies(ids) {
  if (!ids.size) return;
  try { await db().query('UPDATE customers SET version = version + 1 WHERE id IN (?)', [[...ids]]); }
  catch (e) { console.error(`Meeting links: cannot tell the families' apps (${e.code ?? e.message}). See the README, "Database user".`); }
}

let running = false;
export async function syncLinks(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    const today = nowIST(new Date(now)).date;
    const [rows] = await db().query(
      `SELECT s.id, s.customer_id, s.pro_id, s.service_id, s.title, s.date, s.start, s.end, s.status, s.data, c.email AS client_email, p.name AS pro_name
       FROM sessions s JOIN professionals p ON p.id = s.pro_id LEFT JOIN customers c ON c.id = s.customer_id
       WHERE p.kind = 'expert' AND (p.cal_url IS NULL OR p.cal_url = '') AND s.mode = 'online' AND s.date BETWEEN ? AND ?`,
      [addDays(today, -1), addDays(today, AHEAD)]);
    const [links] = await db().query(`SELECT * FROM xd_links WHERE status <> 'deleted' OR date >= ?`, [addDays(today, -1)]);
    const linkOf = new Map(links.map((l) => [`${l.pro_id}|${l.mkey}`, l]));
    const conns = await linkConnections();
    const meetings = new Map();
    for (const r of rows) {
      const d = json(r.data);
      const s = { id: r.id, customerId: r.customer_id, serviceId: r.service_id, title: r.title, date: r.date, start: r.start, end: r.end, status: r.status,
        group: d.group === true, calUid: d.calUid, meetUrl: d.meetUrl, xdLink: d.xdLink === true, pasted: d.pasted === true, email: r.client_email, proName: r.pro_name };
      const mkey = meetingKey(s), k = `${r.pro_id}|${mkey}`;
      if (!meetings.has(k)) meetings.set(k, { proId: r.pro_id, mkey, sessions: [] });
      meetings.get(k).sessions.push(s);
    }
    // A meeting whose sessions are all gone from it (a group class moved to another time): removed.
    for (const [k, l] of linkOf) if (!meetings.has(k) && l.status !== 'deleted' && at(l.date, l.end) > now) meetings.set(k, { proId: l.pro_id, mkey: l.mkey, sessions: [] });

    const told = new Set();
    for (const [k, m] of meetings) {
      if ((waitUntil.get(k) ?? 0) > now) continue;
      let link = linkOf.get(k);
      let live = link && link.status !== 'deleted' ? link : null;
      const active = m.sessions.filter((s) => s.status !== 'cancelled' && managed(s));
      try {
        if (!active.length) { if (live) await removeLink(live); continue; }
        const first = active[0];
        if (at(first.date, first.end) <= now) continue; // over: left as it is
        const one = !first.group;
        const want = { date: first.date, start: first.start, end: first.end,
          summary: `Cradlewell: ${first.title}${one ? ` with ${first.proName}` : ''}`,
          description: one ? `Your Cradlewell session with ${first.proName}. Join at the time with the link in this invite or in the Cradlewell app.`
            : `Cradlewell group class. Everyone booked joins with this link, also in the Cradlewell app.`,
          invite: one ? [invitable(first.email)].filter(Boolean) : [] };
        // Who a 1-to-1 Google invite went to (kept in xd_links.note). The session now for another family, or the family's
        // email changed: a new meeting for them, and the old invite is cancelled (the old link stops being theirs).
        const sentTo = one ? `to:${want.invite.join(',')}` : '';
        if (live && live.app === 'meet' && sentTo && live.note !== sentTo) {
          if (live.note) { await removeLink(live); live = null; }
          else { live = { ...live, note: sentTo }; await saveLink(m.proId, m.mkey, live); } // made before this was kept
        }
        if (!live) {
          const app = appFor(first.serviceId, { zoom: conns.get(`${m.proId}|zoom`)?.link, meet: conns.get(`${m.proId}|meet`)?.link });
          if (!app) continue; // nothing connected yet: the expert sees "Connect" on their Overview
          const made = await APP[app].create(await tokenFor(m.proId, app), want);
          link = { pro_id: m.proId, mkey: m.mkey, app, remote_id: made.id, url: made.url, date: want.date, start: want.start, end: want.end, status: made.url ? 'ok' : 'pending', note: app === 'meet' ? sentTo : '' };
          await saveLink(m.proId, m.mkey, link);
        } else {
          link = live;
          if (link.status === 'pending') {
            const url = await APP[link.app].url(await tokenFor(m.proId, link.app), link.remote_id);
            if (url) { link = { ...link, url, status: 'ok' }; await saveLink(m.proId, m.mkey, link); }
          }
          if (link.date !== want.date || link.start !== want.start || link.end !== want.end) {
            await APP[link.app].move(await tokenFor(m.proId, link.app), link.remote_id, want);
            link = { ...link, date: want.date, start: want.start, end: want.end };
            await saveLink(m.proId, m.mkey, link);
          }
        }
        if (!link.url) continue;
        for (const s of active) {
          if (s.meetUrl === link.url && s.xdLink) continue;
          await db().query(`UPDATE sessions SET data = JSON_SET(data, '$.meetUrl', ?, '$.xdLink', CAST('true' AS JSON)) WHERE id = ?`, [link.url, s.id]);
          told.add(s.customerId);
        }
      } catch (e) {
        waitUntil.set(k, now + RETRY);
        console.error(`Meeting link (${m.proId}, ${m.mkey}): ${e.message}`);
      }
    }
    await tellFamilies(told);
  } catch (e) { console.error('Meeting links:', e.message); }
  finally { running = false; }
}

// --- busy times ----------------------------------------------------------------------------------------------------
const sigOf = (rows) => JSON.stringify(rows.map((r) => r.join('|')).sort());
export async function syncBusy(now = Date.now()) {
  try {
    const today = nowIST(new Date(now)).date;
    const conns = await linkConnections();
    const [pros] = await db().query(`SELECT id FROM professionals WHERE kind = 'expert' AND (cal_url IS NULL OR cal_url = '')`);
    const all = [];
    for (const { id } of pros) {
      if (!conns.get(`${id}|meet`)?.busy) continue;
      try {
        const token = await tokenFor(id, 'meet');
        // The events themselves, not Google's free/busy: that counts every invite in the calendar, even unanswered ones.
        const events = [];
        let page = '';
        for (let i = 0; i < BUSY_PAGES; i++) {
          const q = new URLSearchParams({ timeMin: istIso(today, '00:00'), timeMax: istIso(addDays(today, BUSY_AHEAD), '00:00'), timeZone: 'Asia/Kolkata',
            singleEvents: 'true', maxResults: '250', ...(page && { pageToken: page }),
            fields: 'nextPageToken,items(status,transparency,eventType,start,end,organizer/self,attendees(self,responseStatus))' });
          const r = await call(`${GCAL}/calendars/primary/events?${q}`, token);
          events.push(...(r.items ?? []));
          if (!(page = r.nextPageToken)) break;
        }
        const [own] = await db().query(`SELECT date, start, end FROM sessions WHERE pro_id = ? AND status <> 'cancelled' AND date >= ?`, [id, today]);
        for (const b of busyRows(busyOf(events), own)) all.push([id, b.date, b.start, b.end]);
      } catch (e) {
        console.error(`Busy times (${id}): ${e.message}`);
        // Keep what we had for this expert rather than freeing their whole calendar.
        const [had] = await db().query('SELECT pro_id, date, start, end FROM xd_busy WHERE pro_id = ?', [id]);
        for (const h of had) all.push([h.pro_id, h.date, h.start, h.end]);
      }
    }
    const [before] = await db().query('SELECT pro_id, date, start, end FROM xd_busy');
    if (sigOf(all) === sigOf(before.map((b) => [b.pro_id, b.date, b.start, b.end]))) return;
    const c = await db().getConnection();
    try {
      await c.beginTransaction();
      await c.query('DELETE FROM xd_busy');
      if (all.length) await c.query('INSERT INTO xd_busy (pro_id, date, start, end) VALUES ?', [all]);
      await c.commit();
    } catch (e) { await c.rollback(); throw e; } finally { c.release(); }
    // Families' apps load the new busy times on their next check.
    try { await db().query(`UPDATE meta SET v = v + 1 WHERE k = 'version'`); }
    catch (e) { console.error(`Busy times: cannot tell the apps (${e.code ?? e.message}). See the README, "Database user".`); }
  } catch (e) { console.error('Busy times:', e.message); }
}

export function startLinks() {
  console.log('Meeting links: made in the expert\'s own Google or Zoom for experts on the Cradlewell calendar (no Cal.com link).');
  setTimeout(() => { syncLinks(); syncBusy(); }, 20e3);
  setInterval(syncLinks, 60e3);
  setInterval(syncBusy, 10 * 60e3);
}
