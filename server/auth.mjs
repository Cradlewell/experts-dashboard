// Signing in: an email address and a password. Forgot it: a link sent to the email to choose a new one.
// - The owner: any address in OWNER_EMAILS.
// - An expert: the email saved for them in the admin dashboard. Every active expert may, unless the owner blocked them.
// After that, the browser keeps a signed cookie (HttpOnly, 30 days). Every request checks it again against the
// database, so blocking an expert (or making them inactive in the admin dashboard) signs them out at once.
import { randomBytes, createHmac, timingSafeEqual, scrypt } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { db } from './db.mjs';
import { env, ownerEmails, ENV_FILE } from './env.mjs';
import { sendMail } from './mail.mjs';
import { expertWithAccess } from './experts.mjs';
import { checkIdentities, dropBrowsers, RESET_NEEDED } from './identity.mjs';

if (!process.env.XD_SECRET) {
  process.env.XD_SECRET = randomBytes(32).toString('base64url');
  try { appendFileSync(ENV_FILE, `\n# Secret behind sign-in cookies and codes (made by the server, not committed)\nXD_SECRET=${process.env.XD_SECRET}\n`); } catch { /* read-only folder: a new secret each start */ }
}

const DAYS = 30;
const COOKIE = 'xd_session';

const sign = (kind, s) => createHmac('sha256', process.env.XD_SECRET).update(`${kind}:${s}`).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? '')); return x.length === y.length && timingSafeEqual(x, y); };
export const cleanEmail = (e) => String(e ?? '').trim().toLowerCase();
export const validEmail = (e) => e.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// --- who an email belongs to -----------------------------------------------------------------------
async function whoByEmail(email) {
  if (ownerEmails().includes(email)) return { role: 'owner', id: email, email, name: 'Owner', ver: 0 };
  let x = await expertWithAccess('email', email);
  if (x && await checkIdentities(x.id)) x = await expertWithAccess('email', email); // the profile just changed hands
  return x ? { role: 'expert', id: x.id, email: x.email, name: x.name, ver: x.tokenVer } : null;
}

// --- passwords --------------------------------------------------------------------------------------
// Only a salted scrypt hash is kept (xd_passwords). Someone with no row yet signs in with the default password
// (XD_DEFAULT_PASSWORD, else expert@123) and is asked to change it. A changed password signs out their other browsers.
const DEFAULT_PASSWORD = () => env('XD_DEFAULT_PASSWORD') || 'expert@123';
const RESET_MINUTES = 60;
const LINKS_PER_HOUR = 3;
const MAX_FAILS = 8; // wrong passwords for one email in 15 minutes, then it waits
const scryptAsync = (pw, salt) => new Promise((ok, no) => scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? no(e) : ok(k))));
const keyOf = (who) => `${who.role}:${who.id}`;

async function hashPassword(pw) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${(await scryptAsync(pw, salt)).toString('base64url')}`;
}
async function samePassword(pw, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const k = await scryptAsync(pw, Buffer.from(salt, 'base64url'));
  const h = Buffer.from(hash, 'base64url');
  return h.length === k.length && timingSafeEqual(h, k);
}
async function passwordRow(who) {
  const [[row]] = await db().query('SELECT hash, changed_at FROM xd_passwords WHERE who = ?', [keyOf(who)]);
  return row ?? null;
}
// Which password a cookie was made for (when it was set; 0 while on the default one). A new password: old cookies stop.
const pwVersion = async (who) => Number((await passwordRow(who))?.changed_at ?? 0);
export const usesDefault = async (who) => !(await passwordRow(who));
const exactPassword = async (pw, row) => pw.length <= 200 && (row ? samePassword(pw, row.hash) : same(pw, DEFAULT_PASSWORD()));
// Spaces typed by mistake before or after a password (a paste, a phone keyboard) are forgiven: the exact password first,
// then without them. New passwords are saved without them (see newPassword).
const rightPassword = async (pw, row) => (await exactPassword(pw, row)) || (pw.trim() !== pw && exactPassword(pw.trim(), row));
const newPassword = (pw) => (typeof pw === 'string' ? pw.trim() : pw);

export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Use at least 8 characters.';
  if (pw.length > 200) return 'That password is too long.';
  if (pw === DEFAULT_PASSWORD()) return 'Choose a password that is not the default one.';
  return '';
}
async function setPassword(who, pw) {
  const at = Date.now();
  await db().query('INSERT INTO xd_passwords (who, hash, changed_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE hash = VALUES(hash), changed_at = VALUES(changed_at)',
    [keyOf(who), await hashPassword(pw), at]);
  if (who.role === 'expert') await dropBrowsers(who.id); // other browsers' reminders stop; this one subscribes again
  return at;
}

// Wrong passwords per email, in memory (enough for one server).
const fails = new Map();
const failsOf = (email) => { const f = fails.get(email); return f && Date.now() - f.start < 15 * 60e3 ? f : null; };
function failed(email) {
  const f = failsOf(email);
  if (f) f.n += 1; else fails.set(email, { start: Date.now(), n: 1 });
  if (fails.size > 5000) for (const [k, v] of fails) if (Date.now() - v.start > 15 * 60e3) fails.delete(k);
}

// The signed-in person for a right email and password, else an error message. The same message for an unknown
// email and a wrong password, so nobody can find out which emails have access.
export async function login(email, password) {
  if ((failsOf(email)?.n ?? 0) >= MAX_FAILS) return { error: 'Too many wrong passwords. Wait 15 minutes, or use Forgot password.' };
  const pw = String(password ?? '');
  const who = await whoByEmail(email);
  const row = who ? await passwordRow(who) : null;
  if (!who) await scryptAsync(pw.slice(0, 200), 'x'); // the same work as a real check
  if (!who || !(await rightPassword(pw, row))) {
    failed(email);
    return { error: row?.hash === RESET_NEEDED ? 'Please choose a new password: tap "Forgot password".' : 'That email or password is not right.' };
  }
  fails.delete(email);
  return { who: { ...who, pv: Number(row?.changed_at ?? 0) } };
}

// Change a password while signed in: the current one first. Returns the new password version, or an error.
export async function changePassword(me, current, next) {
  const who = { role: me.role, id: me.id };
  if (!(await rightPassword(String(current ?? ''), await passwordRow(who)))) return { error: 'Your current password is not right.' };
  next = newPassword(next);
  const bad = passwordProblem(next);
  if (bad) return { error: bad };
  return { pv: await setPassword(who, next) };
}

// --- forgot password: a link sent by email --------------------------------------------------------
// The link is XD_PUBLIC_URL (this site's address, e.g. https://experts.cradlewell.com) + /#reset=<token>. Never the
// Host header: anyone can fake that and make the email point to their own site. Only a keyed hash of the token is kept;
// it works once, for an hour. Always answers the same way, so nobody can find out which emails have access.
const siteUrl = () => (env('XD_PUBLIC_URL') || `http://localhost:${env('PORT', '5180')}`).replace(/\/+$/, '');
export async function sendReset(email) {
  const who = await whoByEmail(email);
  if (!who) return;
  const now = Date.now();
  const [[{ n }]] = await db().query('SELECT COUNT(*) AS n FROM xd_resets WHERE email = ? AND created_at > ?', [email, now - 3600e3]);
  if (n >= LINKS_PER_HOUR) return; // too many: the links already sent still work
  const token = randomBytes(32).toString('base64url');
  await db().query('INSERT INTO xd_resets (token_hash, who, email, created_at, expires_at, used_at) VALUES (?,?,?,?,?,0)',
    [sign('reset', token), keyOf(who), email, now, now + RESET_MINUTES * 60e3]);
  await sendMail({
    to: email,
    subject: 'Reset your Cradlewell password',
    text: `Hello ${who.name},\n\nTo choose a new password for the Cradlewell experts dashboard, open this link:\n${siteUrl()}/#reset=${token}\n\nIt works once, for ${RESET_MINUTES} minutes.\nIf you did not ask for it, you can ignore this email: your password stays the same.\n\nCradlewell`,
  });
}

// A new password from a reset link. Then they sign in with it.
export async function resetPassword(token, next) {
  const t = String(token ?? '');
  const [[row]] = /^[\w-]{20,100}$/.test(t) ? await db().query('SELECT * FROM xd_resets WHERE token_hash = ?', [sign('reset', t)]) : [[null]];
  if (!row || row.used_at || row.expires_at < Date.now()) return { error: 'This link has expired or was already used. Ask for a new one.' };
  next = newPassword(next);
  const bad = passwordProblem(next);
  if (bad) return { error: bad };
  const who = await whoByEmail(row.email);
  if (!who || keyOf(who) !== row.who) return { error: 'This email cannot sign in. Ask the Cradlewell team.' };
  await setPassword(who, next);
  await db().query('UPDATE xd_resets SET used_at = ? WHERE who = ? AND used_at = 0', [Date.now(), row.who]); // every link sent so far
  fails.delete(row.email);
  return { ok: true };
}

// --- the cookie --------------------------------------------------------------------------------------
export function sessionCookie(who, secure) {
  const body = Buffer.from(JSON.stringify({ r: who.role, id: who.id, e: who.email, v: who.ver, p: who.pv ?? 0, x: Date.now() + DAYS * 864e5 })).toString('base64url');
  return `${COOKIE}=${body}.${sign('session', body)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAYS * 86400}${secure ? '; Secure' : ''}`;
}
export const clearCookie = (secure) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;

function readCookie(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)\\.([\\w-]+)`).exec(req.headers.cookie ?? '');
  if (!m || !same(m[2], sign('session', m[1]))) return null;
  try { const v = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); return v.x > Date.now() ? v : null; } catch { return null; }
}

// The signed-in person ({role, id, email, name, expert?}), or null. Checked against the database every time.
export async function signedIn(req) {
  const c = readCookie(req);
  if (!c) return null;
  if (c.r === 'owner') {
    if (!ownerEmails().includes(c.e) || (await pwVersion({ role: 'owner', id: c.e })) !== (c.p ?? 0)) return null;
    return { role: 'owner', id: c.e, email: c.e, name: 'Owner' };
  }
  if (c.r !== 'expert') return null;
  const x = await expertWithAccess('id', c.id);
  if (!x || x.email !== c.e || x.tokenVer !== c.v || (await pwVersion({ role: 'expert', id: x.id })) !== (c.p ?? 0)) return null;
  return { role: 'expert', id: x.id, email: x.email, name: x.name, expert: x };
}

export const isSecure = (req) => req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted || env('XD_SECURE_COOKIE') === '1';
