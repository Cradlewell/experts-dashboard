// Join-click attendance: each family's session has its own Join link (/join/<sessionId>.<sig>). The family types
// the email Cradlewell has for them; when it matches, the click is recorded, they are marked present and sent on to
// the meeting. The signature (a keyed hash of the session id, with XD_SECRET) stops anyone guessing another
// session's link.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { toMin } from './time.mjs';

export const JOIN_BEFORE = 15; // the link opens this many minutes before the start, and closes at the end

const sig = (secret, id) => createHmac('sha256', `xd-join:${secret}`).update(String(id)).digest('base64url').slice(0, 22);

export const joinToken = (secret, id) => `${id}.${sig(secret, id)}`;

// The session id of a Join link's token, or null when it is not one this server made.
export function readJoinToken(secret, token) {
  const m = /^([A-Za-z0-9_-]{1,40})\.([A-Za-z0-9_-]{22})$/.exec(String(token ?? ''));
  if (!m) return null;
  const a = Buffer.from(m[2]), b = Buffer.from(sig(secret, m[1]));
  return a.length === b.length && timingSafeEqual(a, b) ? m[1] : null;
}

// The same email, ignoring case and spaces around it. Nothing matches an empty email.
export const sameEmail = (a, b) => {
  const x = String(a ?? '').trim().toLowerCase(), y = String(b ?? '').trim().toLowerCase();
  return !!x && x === y;
};

// 'early' (opens JOIN_BEFORE minutes before the start), 'open' or 'over' (the session has ended). now: {date, time} in IST.
export function joinWindow(s, now) {
  if (now.date < s.date) return 'early';
  if (now.date > s.date) return 'over';
  const n = toMin(now.time);
  if (n < toMin(s.start) - JOIN_BEFORE) return 'early';
  return n < toMin(s.end) ? 'open' : 'over';
}
