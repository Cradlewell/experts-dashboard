// Signing in: an email address and a 6-digit code sent to it. No passwords.
// - The owner: any address in OWNER_EMAILS.
// - An expert: the email saved for them in the admin dashboard. Every active expert may, unless the owner blocked them.
// After the code, the browser keeps a signed cookie (HttpOnly, 30 days). Every request checks it again against the
// database, so blocking an expert (or making them inactive in the admin dashboard) signs them out at once.
import { randomBytes, randomInt, createHmac, timingSafeEqual } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { db } from './db.mjs';
import { env, ownerEmails, ENV_FILE } from './env.mjs';
import { sendMail } from './mail.mjs';
import { expertWithAccess } from './experts.mjs';

if (!process.env.XD_SECRET) {
  process.env.XD_SECRET = randomBytes(32).toString('base64url');
  try { appendFileSync(ENV_FILE, `\n# Secret behind sign-in cookies and codes (made by the server, not committed)\nXD_SECRET=${process.env.XD_SECRET}\n`); } catch { /* read-only folder: a new secret each start */ }
}

const DAYS = 30;
const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const CODES_PER_HOUR = 5;
const COOKIE = 'xd_session';

const sign = (kind, s) => createHmac('sha256', process.env.XD_SECRET).update(`${kind}:${s}`).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? '')); return x.length === y.length && timingSafeEqual(x, y); };
export const cleanEmail = (e) => String(e ?? '').trim().toLowerCase();
export const validEmail = (e) => e.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// --- who an email belongs to -----------------------------------------------------------------------
async function whoByEmail(email) {
  if (ownerEmails().includes(email)) return { role: 'owner', id: email, email, name: 'Owner', ver: 0 };
  const x = await expertWithAccess('email', email);
  return x ? { role: 'expert', id: x.id, email: x.email, name: x.name, ver: x.tokenVer } : null;
}

// --- codes -------------------------------------------------------------------------------------------
// XD_FIXED_CODE=112233 (demo only): every code is that one, for every email, every time. Anyone who knows an
// expert's email can then sign in as them, so leave it out on the live server.
export const fixedCode = () => (/^\d{6}$/.test(env('XD_FIXED_CODE') ?? '') ? env('XD_FIXED_CODE') : '');
// Always answers the same way, so nobody can find out which emails have access.
export async function sendCode(email) {
  const who = await whoByEmail(email);
  if (!who) return;
  const now = Date.now();
  const [[row]] = await db().query('SELECT * FROM xd_codes WHERE email = ?', [email]);
  const fresh = !row || now - row.window_start > 3600e3;
  if (row && !fresh && (row.window_count >= CODES_PER_HOUR || now - row.sent_at < 30e3)) return; // too many: wait
  const code = fixedCode() || String(randomInt(0, 1e6)).padStart(6, '0');
  await db().query(
    `INSERT INTO xd_codes (email, code_hash, tries, sent_at, expires_at, window_start, window_count) VALUES (?,?,0,?,?,?,1)
     ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), tries = 0, sent_at = VALUES(sent_at), expires_at = VALUES(expires_at),
       window_start = IF(?, VALUES(window_start), window_start), window_count = IF(?, 1, window_count + 1)`,
    [email, sign('code', `${email}:${code}`), now, now + CODE_MINUTES * 60e3, now, fresh, fresh]);
  await sendMail({
    to: email,
    subject: `Your Cradlewell sign-in code: ${code}`,
    text: `Hello ${who.name},\n\nYour code to sign in to the Cradlewell experts dashboard is ${code}.\nIt works for ${CODE_MINUTES} minutes.\n\nIf you did not ask for it, you can ignore this email.\n\nCradlewell`,
  });
}

// The signed-in person for a right code, else an error message.
export async function checkCode(email, code) {
  if (fixedCode() && same(code, fixedCode())) { // demo: the same code for everyone, no need to send one first
    const who = await whoByEmail(email);
    return who ? { who } : { error: 'That code is not right. Check the email and try again.' };
  }
  const [[row]] = await db().query('SELECT * FROM xd_codes WHERE email = ?', [email]);
  if (!row || row.expires_at < Date.now() || row.tries >= MAX_TRIES) return { error: 'This code has expired. Ask for a new one.' };
  if (!/^\d{6}$/.test(code) || !same(row.code_hash, sign('code', `${email}:${code}`))) {
    await db().query('UPDATE xd_codes SET tries = tries + 1 WHERE email = ?', [email]);
    return { error: row.tries + 1 >= MAX_TRIES ? 'Too many wrong codes. Ask for a new one.' : 'That code is not right. Check the email and try again.' };
  }
  await db().query('UPDATE xd_codes SET expires_at = 0 WHERE email = ?', [email]); // a code works once
  const who = await whoByEmail(email);
  return who ? { who } : { error: 'This email cannot sign in. Ask the Cradlewell team.' };
}

// --- the cookie --------------------------------------------------------------------------------------
export function sessionCookie(who, secure) {
  const body = Buffer.from(JSON.stringify({ r: who.role, id: who.id, e: who.email, v: who.ver, x: Date.now() + DAYS * 864e5 })).toString('base64url');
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
  if (c.r === 'owner') return ownerEmails().includes(c.e) ? { role: 'owner', id: c.e, email: c.e, name: 'Owner' } : null;
  if (c.r !== 'expert') return null;
  const x = await expertWithAccess('id', c.id);
  if (!x || x.email !== c.e || x.tokenVer !== c.v) return null;
  return { role: 'expert', id: x.id, email: x.email, name: x.name, expert: x };
}

export const isSecure = (req) => req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted || env('XD_SECURE_COOKIE') === '1';
