// Attendance from Zoom and Google Meet: which meeting a link is, and who of the people booked into it joined.
// Pure functions (no network, no database), so they are easy to test. server/autoatt.mjs does the fetching.

// The Zoom meeting ID or Google Meet code in a meeting link, or null (a personal Zoom link like zoom.us/my/name,
// a Cal.com page, or anything else: those cannot be looked up).
export function meetingOf(url) {
  let x;
  try { x = new URL(String(url ?? '').trim()); } catch { return null; }
  const host = x.hostname.toLowerCase();
  if (host === 'zoom.us' || host.endsWith('.zoom.us')) {
    const m = /^\/(?:j|s|w|wc(?:\/join)?)\/(\d{9,12})\b/.exec(x.pathname);
    return m ? { app: 'zoom', id: m[1] } : null;
  }
  if (host === 'meet.google.com') {
    const m = /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i.exec(x.pathname);
    return m ? { app: 'meet', id: m[1].toLowerCase() } : null;
  }
  return null;
}

// How long someone must stay to count as present, from how long the class or session is (minutes):
// 1 hour or more: 30, 45 minutes or more: 20, shorter: 10.
export const minutesNeeded = (length) => (length >= 60 ? 30 : length >= 45 ? 20 : 10);

// "Dr. Priya  Sharma-Rao" -> ['priya', 'sharma', 'rao']
const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'miss']);
export const words = (name) => String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w && !TITLES.has(w));

// Is the name someone joined with the booked person's name? The first names must be the same; when both have a
// second name, one must start with the other ("Divya S." joins as "Divya Sharma").
export function sameName(booked, joined) {
  const b = words(booked), j = words(joined);
  if (!b.length || !j.length || b[0] !== j[0]) return false;
  return b.length < 2 || j.length < 2 || j[1].startsWith(b[1]) || b[1].startsWith(j[1]);
}

// Everyone who joined, one entry per person: Zoom lists each time someone (re)joins, so the minutes are added up.
// joined: [{name, email, minutes}]
export function byPerson(joined) {
  const map = new Map();
  for (const p of joined) {
    const email = String(p.email ?? '').trim().toLowerCase();
    const key = email || `name:${words(p.name).join(' ')}`;
    const cur = map.get(key);
    if (cur) cur.minutes += p.minutes;
    else map.set(key, { name: String(p.name ?? '').trim() || 'Someone', email, minutes: p.minutes });
  }
  return [...map.values()].map((p) => ({ ...p, minutes: Math.round(p.minutes) }));
}

// Who of the people booked came, from who joined the meeting.
//   booked: [{sessionId, name, email}]   joined: [{name, email, minutes}]   host: {name, email} (the expert, left out)
// Matches by email first, then by name, and only when the name fits exactly one person each way (two Priyas booked
// and one "Priya" joined: neither is matched).
// present: matched and stayed at least minMinutes. absent: everyone else booked (left early, or not matched to
// anyone who joined, even when an unknown name like "iPhone" joined). joined: everyone who joined, with the session
// they were matched to (or null), for the page.
export function matchPeople(booked, joined, { minMinutes = 10, host = {} } = {}) {
  const hostEmail = String(host.email ?? '').trim().toLowerCase();
  const bookedEmail = (p) => p.email && booked.some((b) => String(b.email ?? '').trim().toLowerCase() === p.email);
  // Left out as the expert: their email, or their name when it fits nobody booked (a family can share the expert's
  // first name, and a booked family's email always counts as that family).
  const isHost = (p) => (hostEmail && p.email === hostEmail) || (host.name && sameName(host.name, p.name) && !bookedEmail(p) && !booked.some((b) => sameName(b.name, p.name)));
  const people = byPerson(joined).filter((p) => !isHost(p));
  const match = new Map(); // index in people -> booked person
  const taken = new Set();
  for (const [i, p] of people.entries()) {
    const b = p.email && booked.find((x) => !taken.has(x.sessionId) && String(x.email ?? '').trim().toLowerCase() === p.email);
    if (b) { match.set(i, b); taken.add(b.sessionId); }
  }
  const free = people.map((p, i) => i).filter((i) => !match.has(i));
  for (const i of free) {
    const fits = booked.filter((b) => !taken.has(b.sessionId) && sameName(b.name, people[i].name));
    if (fits.length !== 1) continue;
    const others = free.filter((k) => k !== i && !match.has(k) && sameName(fits[0].name, people[k].name));
    if (others.length) continue;
    match.set(i, fits[0]); taken.add(fits[0].sessionId);
  }
  const minutesOf = new Map();
  for (const [i, b] of match) minutesOf.set(b.sessionId, people[i].minutes);
  const present = [], absent = [];
  for (const b of booked) (minutesOf.get(b.sessionId) >= minMinutes ? present : absent).push(b.sessionId);
  return { present, absent, joined: people.map((p, i) => {
    const sessionId = match.get(i)?.sessionId ?? null;
    return { name: p.name, minutes: p.minutes, sessionId, short: !!sessionId && p.minutes < minMinutes };
  }) };
}
