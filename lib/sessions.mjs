// Turns the Cradlewell app's session rows into what an expert's dashboard shows. Pure functions (no database), so
// they are easy to test.
import { hasEnded } from './time.mjs';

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

// The meeting app an expert uses, from "Online (Google Meet)" / "Online (Zoom)" in the admin dashboard.
export const appOf = (mode) => (/zoom/i.test(mode ?? '') ? 'Zoom' : 'Google Meet');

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
  if (host === 'cal.com' || host.endsWith('.cal.com')) return { url: u, app: 'Cal.com', ok: false };
  return { url: u, app: 'Link', ok: true };
}

const ATT = new Set(['present', 'absent']);

// rows: the expert's sessions ({id, customer_id, service_id, title, date, start, end, status, data, client}), not
// cancelled. attendance: Map sessionId -> 'present' | 'absent'. followups: Map sessionId -> {action, status}.
export function buildItems(rows, now, attendance = new Map(), followups = new Map()) {
  return rows.map((r) => {
    const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data ?? {};
    const att = attendance.get(r.id);
    return {
      id: r.id, kind: kindOf(data), serviceId: r.service_id, title: r.title, date: r.date, start: r.start, end: r.end,
      clientId: r.customer_id, client: r.client || 'Client',
      link: meetingLink(data.meetUrl), seq: data.seq ?? null, of: data.of ?? null,
      ended: r.status === 'completed' || hasEnded(r.date, r.end, now),
      att: ATT.has(att) ? att : null, followup: followups.get(r.id) ?? null,
    };
  });
}

// Group class sessions of the same service, day and time are one class with several people in it.
export function groupClasses(items) {
  const map = new Map();
  for (const s of items.filter((x) => x.kind === 'group')) {
    const key = `${s.serviceId}|${s.date}|${s.start}`;
    if (!map.has(key)) map.set(key, { key, serviceId: s.serviceId, title: s.title, date: s.date, start: s.start, end: s.end, ended: s.ended, link: s.link, people: [] });
    const c = map.get(key);
    if (!c.link.ok && s.link.ok) c.link = s.link;
    c.ended = c.ended && s.ended;
    c.people.push({ sessionId: s.id, clientId: s.clientId, name: s.client, att: s.att, followup: s.followup });
  }
  return [...map.values()].map((c) => ({ ...c, people: c.people.sort((a, b) => a.name.localeCompare(b.name)), counts: countAtt(c.people) }));
}

export function countAtt(list) {
  return { total: list.length, present: list.filter((p) => p.att === 'present').length, absent: list.filter((p) => p.att === 'absent').length, unmarked: list.filter((p) => !p.att).length };
}

const byTime = (a, b) => (a.date + a.start).localeCompare(b.date + b.start);

// Today (today's, not ended yet), Upcoming (after today) and Completed (ended, today's included, newest first).
export function split(list, now) {
  return {
    today: list.filter((x) => x.date === now.date && !x.ended).sort(byTime),
    upcoming: list.filter((x) => x.date > now.date && !x.ended).sort(byTime),
    completed: list.filter((x) => x.ended).sort((a, b) => byTime(b, a)),
  };
}

// One row per client: how many sessions of this kind they have with the expert, how many they came to, and the next one.
export function clientRows(items, kind) {
  const map = new Map();
  for (const s of items.filter((x) => x.kind === kind)) {
    if (!map.has(s.clientId)) map.set(s.clientId, { id: s.clientId, name: s.client, booked: 0, present: 0, absent: 0, unmarked: 0, next: null });
    const c = map.get(s.clientId);
    c.booked += 1;
    if (s.ended) { if (s.att === 'present') c.present += 1; else if (s.att === 'absent') c.absent += 1; else c.unmarked += 1; }
    else if (!c.next || byTime(s, c.next) < 0) c.next = { date: s.date, start: s.start };
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}
