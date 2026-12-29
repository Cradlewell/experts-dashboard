// An expert's weekly hours in Cal.com, read and changed with a Cal.com API key (Cal.com → Settings → Developer → API
// keys). Each expert has their own Cal.com account; the owner adds each expert's key on the owner's Experts page
// (experts cannot add or remove one). It is checked against Cal.com (the key's account must be the one in their
// booking link, https://cal.com/<username>/<event>) and kept sealed in xd_calkeys (lib/seal.mjs, with XD_SECRET). A Cradlewell key in CAL_API_KEY is used too,
// for any expert whose link is on that one account. With a key, My times shows and saves the schedule their event uses
// (or their default schedule): the same weekly hours and date overrides as Cal.com's availability page.
import { createHash } from 'node:crypto';
import { db } from './db.mjs';
import { env } from './env.mjs';
import { seal, unseal } from '../lib/seal.mjs';
import { calWeekToHours, hoursToCalWeek, calOverridesOut, overridesToCal } from '../lib/hours.mjs';
import { calLink } from '../lib/sessions.mjs';
import { fail } from '../lib/util.mjs';

const CAL_API = 'https://api.cal.com/v2';
const secret = () => process.env.XD_SECRET;

async function call(key, path, { method = 'GET', body, version } = {}) {
  let r;
  try {
    r = await fetch(`${CAL_API}${path}`, {
      method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15e3),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(version && { 'cal-api-version': version }) },
    });
  } catch { throw fail(502, 'Could not reach Cal.com. Please try again in a minute.'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 || r.status === 403) throw Object.assign(fail(400, 'Cal.com did not accept this API key. Check it, or make a new one in Cal.com.'), { refused: true });
  if (!r.ok || j.status === 'error') throw fail(502, `Cal.com: ${String(j.error?.message ?? j.message ?? `error ${r.status}`).trim()}`);
  return j.data;
}

// The key's own account ({username, defaultScheduleId, ...}), kept 10 minutes per key.
const accounts = new Map();
async function account(key) {
  const k = createHash('sha256').update(key).digest('hex');
  const hit = accounts.get(k);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.me;
  const me = await call(key, '/me');
  accounts.set(k, { at: Date.now(), me });
  return me;
}

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

// The key to use for this expert: their own, else the Cradlewell one when it is for the same account. {key, own} or null.
async function keyFor(me) {
  const [[row]] = await db().query('SELECT key_enc FROM xd_calkeys WHERE pro_id = ?', [me.id]);
  const own = row && unseal(secret(), row.key_enc);
  if (own) return { key: own, own: true };
  const shared = env('CAL_API_KEY').trim(), link = calLink(me.expert.calUrl);
  if (shared && link) {
    try { if (same((await account(shared)).username, link.username)) return { key: shared, own: false }; } catch { /* the shared key does not work: as if none */ }
  }
  return null;
}

// What My times last read from Cal.com, kept a few minutes so opening it again is instant: 'proId|link|key' ->
// {at, r}. Saving always reads Cal.com again first (so the booked-session check sees the hours as they are), and a new
// key or link is a new entry. fresh (the expert back from changing their hours in Cal.com) skips it.
const schedCache = new Map();
const SCHED_KEEP = 5 * 60e3;

// The Cal.com schedule behind the expert's booking link, or {why: 'nokey' | 'link'}.
async function scheduleOf(me, { cached = false } = {}) {
  const link = calLink(me.expert.calUrl);
  if (!link) return { why: 'link' };
  const k = await keyFor(me);
  if (!k) return { why: 'nokey' };
  const ck = `${me.id}|${me.expert.calUrl}|${createHash('sha256').update(k.key).digest('hex')}`;
  const hit = schedCache.get(ck);
  if (cached && hit && Date.now() - hit.at < SCHED_KEEP) return hit.r;
  // The account, the event and the schedules are asked for at the same time, not one after another.
  const [acc, events, list] = await Promise.all([
    account(k.key),
    call(k.key, `/event-types?${new URLSearchParams({ username: link.username, eventSlug: link.slug })}`, { version: '2026-06-12' }),
    call(k.key, '/schedules', { version: '2024-06-11' }),
  ]);
  if (!same(acc?.username, link.username)) throw fail(400, `Your Cal.com key is for the account "${acc?.username}", but your booking link is on "${link.username}". Ask the Cradlewell team to add the key of that account.`);
  const ev = (Array.isArray(events) ? events : [events]).find((e) => e?.slug === link.slug);
  if (!ev) throw fail(502, `Cal.com has no event "${link.slug}" on your account. Ask the Cradlewell team to check your Cal.com link.`);
  const id = ev.scheduleId ?? acc.defaultScheduleId ?? (await call(k.key, '/schedules/default', { version: '2024-06-11' }))?.id;
  const s = (list ?? []).find((x) => x.id === id);
  if (!s) throw fail(502, 'Could not find the Cal.com schedule your event uses.');
  const r = { schedule: s, event: ev, key: k.key, own: k.own, username: link.username, defaultScheduleId: acc.defaultScheduleId ?? null };
  for (const [key, v] of schedCache) if (Date.now() - v.at >= SCHED_KEEP) schedCache.delete(key);
  schedCache.set(ck, { at: Date.now(), r });
  return r;
}
const forget = (me) => { for (const key of schedCache.keys()) if (key.startsWith(`${me.id}|`)) schedCache.delete(key); };

// The event's session length, as My times shows it: {title, length (minutes), lengths (other lengths families may pick)}.
const eventOut = (ev) => ({ title: ev.title ?? '', length: Number(ev.lengthInMinutes) || null, lengths: (ev.lengthInMinutesOptions ?? []).map(Number).filter(Boolean) });

// For My times: {editable: true, schedule: {id, name, timeZone}, event, hours, overrides} or {editable: false, why}.
export async function calHours(me, fresh = false) {
  const r = await scheduleOf(me, { cached: !fresh });
  if (!r.schedule) return { editable: false, why: r.why };
  const s = r.schedule;
  return { editable: true, schedule: { id: s.id, name: s.name, timeZone: s.timeZone }, event: eventOut(r.event), hours: calWeekToHours(s.availability), overrides: calOverridesOut(s.overrides) };
}

// Saves weekly hours and date overrides (already checked) to the expert's Cal.com schedule: the whole lists are sent.
// check(current) runs first with the schedule as it is now ({hours, overrides, timeZone}); it may throw to stop the save.
// length (minutes, already checked): the session length of the event in their booking link, changed when it differs.
// Sessions already booked keep their times; the new length is for bookings from now on.
export async function saveCalHours(me, hours, overrides, check, length) {
  const r = await scheduleOf(me);
  forget(me); // whatever happens next, My times reads Cal.com again
  if (!r.schedule) throw fail(400, 'The Cradlewell team has not added your Cal.com key yet. Change your hours in Cal.com.');
  const s = r.schedule;
  // The shared Cradlewell key (several experts' events on one account): only a schedule no other event uses, so
  // saving here never changes another expert's hours.
  if (!r.own) {
    const all = await call(r.key, `/event-types?${new URLSearchParams({ username: r.username })}`, { version: '2026-06-12' });
    const uses = (e) => e.scheduleId ?? r.defaultScheduleId;
    if (!r.event.scheduleId || (Array.isArray(all) ? all : []).some((e) => e?.id !== r.event.id && uses(e) === s.id)) {
      throw fail(400, 'Your event shares its Cal.com schedule with other events on the Cradlewell account, so saving here would change their hours too. Ask the Cradlewell team to give your event its own schedule, or change your hours in Cal.com.');
    }
  }
  if (check) await check({ hours: calWeekToHours(s.availability), overrides: calOverridesOut(s.overrides), timeZone: s.timeZone });
  await call(r.key, `/schedules/${r.schedule.id}`, { method: 'PATCH', version: '2024-06-11', body: { availability: hoursToCalWeek(hours), overrides: overridesToCal(overrides) } });
  const ev = eventOut(r.event);
  if (length && length !== ev.length) {
    // When families can pick from several lengths, Cal.com wants the main one in that list too.
    const body = { lengthInMinutes: length, ...(ev.lengths.length && { lengthInMinutesOptions: [...new Set([...ev.lengths, length])].sort((a, b) => a - b) }) };
    try { await call(r.key, `/event-types/${r.event.id}`, { method: 'PATCH', version: '2026-06-12', body }); }
    catch (e) { throw fail(e.status ?? 502, `Your hours were saved, but not the session length. ${e.message}`); }
  }
}

// The owner adds an expert's key (expert: {id, name, calUrl} from the admin dashboard), checked with Cal.com: it must be
// for the account in their booking link. Kept sealed; never sent back to any page.
export async function setCalKey(expert, rawKey) {
  const key = String(rawKey ?? '').trim();
  if (!/^cal_[A-Za-z0-9_]{8,200}$/.test(key)) throw fail(400, 'Paste the whole API key from Cal.com. It starts with cal_');
  const link = calLink(expert.calUrl);
  if (!link) throw fail(400, `${expert.name}'s Cal.com link in the admin dashboard is not a booking link. Fix it there first.`);
  const acc = await account(key);
  if (!same(acc?.username, link.username)) throw fail(400, `This key is for the Cal.com account "${acc?.username}", but ${expert.name}'s booking link is on "${link.username}". Use the key of that account.`);
  await db().query(`INSERT INTO xd_calkeys (pro_id, key_enc, username, added_at) VALUES (?,?,?,?)
    ON DUPLICATE KEY UPDATE key_enc = VALUES(key_enc), username = VALUES(username), added_at = VALUES(added_at)`, [expert.id, seal(secret(), key), acc.username, Date.now()]);
}

export async function removeCalKey(proId) {
  forget({ id: proId });
  await db().query('DELETE FROM xd_calkeys WHERE pro_id = ?', [proId]);
}

// For the owner's Experts page: proId -> {username, addedAt} (never the key).
export async function calKeysByPro() {
  const [rows] = await db().query('SELECT pro_id, username, added_at FROM xd_calkeys');
  return new Map(rows.map((r) => [r.pro_id, { username: r.username, addedAt: Number(r.added_at) }]));
}
