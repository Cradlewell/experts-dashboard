// Turns the Cradlewell app's session rows into what an expert's dashboard shows. Pure functions (no database), so
// they are easy to test.
import { hasEnded, canChange } from './time.mjs';

// The built-in group classes of the Cradlewell app (src/lib/catalog.js CLASS_SERVICES). Services added in the admin
// dashboard are group classes when they have class times (custom_services.group_class).
export const BUILT_IN_CLASSES = ['garbha-samskar', 'prenatal-yoga', 'postnatal-yoga'];

// A session is part of a group class when the app booked it as one (data.group). Everything else, a private yoga
// session included, is one-to-one.
export const kindOf = (data) => (data?.group === true ? 'group' : 'one');

// Which kinds an expert teaches: from the services set in the admin dashboard, and from sessions they already have.
export function teachesOf(services, groupIds, kinds = new Set()) {
  const list = Array.isArray(services) ? services : [];
  return {
    group: list.some((id) => groupIds.has(id)) || kinds.has('group'),
    one: list.some((id) => !groupIds.has(id)) || kinds.has('one'),
  };
}

// The meeting app an expert uses, from "Online (Google Meet)" / "Online (Zoom)" in the admin dashboard. The admin
// dashboard saves every expert as Google Meet, so the dashboard shows usedApp (from their real links) instead.
export const appOf = (mode) => (/zoom/i.test(mode ?? '') ? 'Zoom' : 'Google Meet');

// The meeting app most of these session links are on ('Zoom' or 'Google Meet'), or '' when none is a Zoom or Meet link.
export function usedApp(urls) {
  const n = { Zoom: 0, 'Google Meet': 0 };
  for (const u of urls) { const l = meetingLink(u); if (l.ok && l.app in n) n[l.app] += 1; }
  return n.Zoom || n['Google Meet'] ? (n.Zoom > n['Google Meet'] ? 'Zoom' : 'Google Meet') : '';
}

// A session's meeting link, checked. ok: a real Zoom or Google Meet link (or another https link). A Cal.com booking
// page means the booking has no video link (the event in Cal.com has no Zoom or Meet location); the bare
// "https://meet.google.com/" is the app's placeholder when Cal.com is not connected.
export function meetingLink(url) {
  const u = String(url ?? '').trim();
  let x;
  try { x = new URL(u); } catch { return { url: '', app: '', ok: false }; }
  if (x.protocol !== 'https:') return { url: '', app: '', ok: false };
  const host = x.hostname.toLowerCase();
  if (host === 'zoom.us' || host.endsWith('.zoom.us')) return { url: u, app: 'Zoom', ok: true };
  if (host === 'meet.google.com') return x.pathname.length > 1 ? { url: u, app: 'Google Meet', ok: true } : { url: '', app: 'Google Meet', ok: false };
  // Cal.com's own video room (app.cal.com/video/...) is a meeting; any other Cal.com page is a booking page.
  if (host === 'cal.com' || host.endsWith('.cal.com')) return /^\/video\/[\w-]+/.test(x.pathname) ? { url: u, app: 'Cal Video', ok: true } : { url: u, app: 'Cal.com', ok: false };
  return { url: u, app: 'Link', ok: true };
}

// An expert's Cal.com booking link (https://cal.com/<username>/<event>): {username, slug}, or null when it is not one.
// An expert's HashCal booking link (https://cal.hashboard.in/<username>/<page>): {username, slug}, or null. HashCal is
// another booking site; My times shows its times read only (server/times.mjs).
export const hashLink = (url) => { const m = /^https:\/\/cal\.hashboard\.in\/([^/?#]+)\/([^/?#]+)/i.exec(String(url ?? '').trim()); return m ? { username: m[1], slug: m[2] } : null; };
export const calLink = (url) => { const m = /^https:\/\/(?:app\.)?cal\.com\/([^/?#]+)\/([^/?#]+)/i.exec(String(url ?? '').trim()); return m ? { username: m[1], slug: m[2] } : null; };

// A private yoga session is booked under the prenatal or postnatal yoga service (the app's bookings.js): its name
// says which, "Private Yoga Session" -> "Private Prenatal Yoga Session".
export function sessionTitle(title, serviceId, data) {
  const type = /prenatal/.test(serviceId ?? '') ? 'Prenatal' : /postnatal/.test(serviceId ?? '') ? 'Postnatal' : '';
  if (!data?.private || !type || /prenatal|postnatal/i.test(title ?? '')) return title;
  return /yoga/i.test(title ?? '') ? title.replace(/yoga/i, `${type} Yoga`) : `${title} (${type})`;
}

const ATT = new Set(['present', 'absent']);

// Each session's place among all the client's sessions with this expert, of its kind (1-to-1 or group), counted over
// every booking: ten single bookings are 1 of 10 ... 10 of 10. all: [{id, customer_id, date, start, group}], not
// cancelled. -> Map id -> {num, total}
export function clientCounts(all) {
  const by = new Map();
  for (const s of all) {
    const k = `${s.customer_id}|${s.group ? 'group' : 'one'}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(s);
  }
  const out = new Map();
  for (const list of by.values()) {
    list.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start) || String(a.id).localeCompare(String(b.id)));
    list.forEach((s, i) => out.set(s.id, { num: i + 1, total: list.length }));
  }
  return out;
}

// rows: the expert's sessions ({id, customer_id, service_id, title, date, start, end, status, data, client}), not
// cancelled. attendance: Map sessionId -> 'present' | 'absent'.
export function buildItems(rows, now, attendance = new Map(), counts = new Map()) {
  return rows.map((r) => {
    const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data ?? {};
    const att = attendance.get(r.id);
    return {
      id: r.id, kind: kindOf(data), serviceId: r.service_id, title: sessionTitle(r.title, r.service_id, data), date: r.date, start: r.start, end: r.end,
      clientId: r.customer_id, client: r.client || 'Client',
      link: meetingLink(data.meetUrl), meetUrl: String(data.meetUrl ?? ''), seq: data.seq ?? null, of: data.of ?? null, extra: data.extra === true,
      num: counts.get(r.id)?.num ?? null, total: counts.get(r.id)?.total ?? null,
      ended: r.status === 'completed' || hasEnded(r.date, r.end, now), canChange: canChange(r.date, r.start, now),
      att: ATT.has(att) ? att : null,
    };
  });
}

// Group class sessions of the same service, day and time are one class with several people in it.
export function groupClasses(items) {
  const map = new Map();
  for (const s of items.filter((x) => x.kind === 'group')) {
    const key = `${s.serviceId}|${s.date}|${s.start}`;
    if (!map.has(key)) map.set(key, { key, serviceId: s.serviceId, title: s.title, date: s.date, start: s.start, end: s.end, ended: s.ended, canChange: s.canChange, link: s.link, meetUrl: s.meetUrl, people: [] });
    const c = map.get(key);
    if (!c.link.ok && s.link.ok) { c.link = s.link; c.meetUrl = s.meetUrl; }
    c.ended = c.ended && s.ended;
    c.people.push({ sessionId: s.id, clientId: s.clientId, name: s.client, att: s.att, attBy: s.attBy ?? null });
  }
  return [...map.values()].map((c) => ({ ...c, people: c.people.sort((a, b) => a.name.localeCompare(b.name)), counts: countAtt(c.people) }));
}

export function countAtt(list) {
  return { total: list.length, present: list.filter((p) => p.att === 'present').length, absent: list.filter((p) => p.att === 'absent').length, unmarked: list.filter((p) => !p.att).length };
}

const byTime = (a, b) => (a.date + a.start).localeCompare(b.date + b.start);

// Today (today's that have not ended yet), Upcoming (after today) and Completed (ended, today's included, newest
// first). Once something ends it is only on Completed.
export function split(list, now) {
  return {
    today: list.filter((x) => x.date === now.date && !x.ended).sort(byTime),
    upcoming: list.filter((x) => x.date > now.date && !x.ended).sort(byTime),
    completed: list.filter((x) => x.ended).sort((a, b) => byTime(b, a)),
  };
}

// One row per client: how many sessions of this kind they have with the expert (every booking), how many they came to, the next one
// (null: every booking is done), the last one that ended, and each session (newest first) with its attendance.
export function clientRows(items, kind) {
  const map = new Map();
  for (const s of items.filter((x) => x.kind === kind)) {
    if (!map.has(s.clientId)) map.set(s.clientId, { id: s.clientId, name: s.client, booked: 0, present: 0, absent: 0, unmarked: 0, next: null, last: null, sessions: [] });
    const c = map.get(s.clientId);
    c.booked = Math.max(c.booked + 1, s.total ?? 0); // every booking with this expert, not only these days'
    c.sessions.push({ id: s.id, kind: s.kind, title: s.title, date: s.date, start: s.start, end: s.end, seq: s.seq, of: s.of, num: s.num, total: s.total, extra: s.extra, ended: s.ended, canChange: s.canChange, link: s.link, meetUrl: s.meetUrl, att: s.att, attBy: s.attBy ?? null });
    if (s.ended) {
      if (s.att === 'present') c.present += 1; else if (s.att === 'absent') c.absent += 1; else c.unmarked += 1;
      if (!c.last || byTime(s, c.last) > 0) c.last = { date: s.date, start: s.start };
    }
    else if (!c.next || byTime(s, c.next) < 0) c.next = { date: s.date, start: s.start };
  }
  for (const c of map.values()) c.sessions.sort((a, b) => byTime(b, a));
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}
