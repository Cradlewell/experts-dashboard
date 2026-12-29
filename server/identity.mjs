// What belongs to a person, not to a profile row. The admin dashboard can give an expert profile (professionals.id) a
// new email, for example when it goes to someone else. The password, the connected Zoom/Google account and the
// browsers getting reminders were the previous person's: when the email changes they stop. The new person sets a
// password with "Forgot password" (the default one does not open it) and connects their own accounts.
import { db } from './db.mjs';

export const RESET_NEEDED = '!reset'; // an xd_passwords hash no password matches: only Forgot password opens it

// The browsers getting this expert's reminders stop (a new password, a block, a new email). The expert's own browser
// subscribes again on their next visit.
export async function dropBrowsers(proId) {
  try { await db().query('DELETE FROM xd_push_subs WHERE pro_id = ?', [proId]); } catch { /* no notifications table */ }
}

async function revoke(proId) {
  const now = Date.now();
  await db().query('UPDATE xd_passwords SET hash = ?, changed_at = ? WHERE who = ?', [RESET_NEEDED, now, `expert:${proId}`]);
  try { await db().query('DELETE FROM xd_connections WHERE pro_id = ?', [proId]); } catch { /* no connections table */ }
  await dropBrowsers(proId);
  await db().query(`INSERT INTO xd_access (pro_id, enabled, token_ver, updated_by, updated_at) VALUES (?, 1, 1, 'email changed', ?)
    ON DUPLICATE KEY UPDATE token_ver = token_ver + 1, updated_at = VALUES(updated_at)`, [proId, now]);
}

let on = false; // false: the xd_identity table could not be made (see the README, "Database user")
export const setIdentityOn = (v) => { on = v; };

// Each expert's email as last seen (proId: just that one, before a sign-in or a password reset, so a new person's
// first password is never taken for the old one's). First sight: only noted. Returns how many profiles changed hands.
export async function checkIdentities(proId = null) {
  if (!on) return 0;
  const [rows] = await db().query(
    `SELECT p.id, LOWER(TRIM(COALESCE(p.email, ''))) AS email, i.email AS seen FROM professionals p
     LEFT JOIN xd_identity i ON i.pro_id = p.id WHERE p.kind = 'expert'${proId ? ' AND p.id = ?' : ''}`, proId ? [proId] : []);
  let changed = 0;
  for (const r of rows) {
    if (r.seen === r.email) continue;
    if (r.seen !== null) { await revoke(r.id); changed += 1; console.log(`Expert ${r.id}: email changed, their password, connections and reminder browsers were reset.`); }
    await db().query('INSERT INTO xd_identity (pro_id, email, seen_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE email = VALUES(email), seen_at = VALUES(seen_at)', [r.id, r.email, Date.now()]);
  }
  return changed;
}

export function startIdentity() {
  if (!on) return;
  const run = () => checkIdentities().catch((e) => console.error('Email check:', e.message));
  run();
  setInterval(run, 60e3);
}
