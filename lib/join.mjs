// The Join link: each family's session has its own Join link (/join/<sessionId>.<sig>), shown only to that family in
// the Cradlewell app. Tapping it records the click and sends them on to the meeting (no attendance mark). The
// signature (a keyed hash of the session id and the family it is for, with XD_SECRET) stops anyone guessing another
// session's link, and a session given to another family gets a new link: the old one stops working.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { toMin, minutesUntil } from './time.mjs';

export const JOIN_BEFORE = 5; // the link opens this many minutes before the start, and closes at the end

const sig = (secret, id, family) => createHmac('sha256', `xd-join:${secret}`).update(`${id}|${family ?? ''}`).digest('base64url').slice(0, 22);

// family: the session's customer_id.
export const joinToken = (secret, id, family) => `${id}.${sig(secret, id, family)}`;

// The session id a Join link's token names (not yet checked), or null when it is not shaped like one.
export const joinTokenId = (token) => /^([A-Za-z0-9_-]{1,40})\.[A-Za-z0-9_-]{22}$/.exec(String(token ?? ''))?.[1] ?? null;

// Is the token this server's link for that session and that family?
export function joinTokenOk(secret, token, family) {
  const id = joinTokenId(token);
  if (!id) return false;
  const a = Buffer.from(String(token).slice(id.length + 1)), b = Buffer.from(sig(secret, id, family));
  return a.length === b.length && timingSafeEqual(a, b);
}

// 'early' (opens JOIN_BEFORE minutes before the start), 'open' or 'over' (the session has ended). now: {date, time} in IST.
export function joinWindow(s, now) {
  if (now.date < s.date) return 'early';
  if (now.date > s.date) return 'over';
  const n = toMin(now.time);
  if (n < toMin(s.start) - JOIN_BEFORE) return 'early';
  return n < toMin(s.end) ? 'open' : 'over';
}

// Attendance fills itself in; experts do not mark it. Join now: present. Nobody pressed it: absent (auto:nojoin) as soon
// as the session ends, since Join now closes then. Zoom or Google Meet, when connected, put in who really came over it.
export const noShowDue = (s, now) => minutesUntil(s.date, s.end, now) <= 0;
