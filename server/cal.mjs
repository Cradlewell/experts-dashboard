// An expert's free times, read from Cal.com's public slots API (the same one the Cradlewell app books with). No API
// key is needed for a public event. Answers are kept for 5 minutes, so opening the page again does not ask Cal.com
// again; a change made in Cal.com shows within 5 minutes.
import { env } from './env.mjs';
import { calEvent, freeDays } from '../lib/cal.mjs';

const CAL_API = 'https://api.cal.com/v2';
const KEEP_MS = 5 * 60e3;
const cache = new Map();

// XD_CAL_API: another address for Cal.com (tests point it at a local stand-in).
const calApi = () => env('XD_CAL_API') || CAL_API;

// { link, ok: true, days: [{date, windows, slots}] } or { link, ok: false, why }.
export async function availability(calUrl, from, days) {
  const link = String(calUrl ?? '').trim();
  if (!link) return { link, ok: false, why: 'No Cal.com link in the admin dashboard.' };
  const ev = calEvent(link);
  if (!ev) return { link, ok: false, why: 'The Cal.com link must point to one event, like https://cal.com/name/30min, to read free times.' };
  const key = `${link}|${from}|${days}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.value;
  const value = await ask(ev, from, days).then((data) => ({ link, ok: true, days: freeDays(data, from, days) }), (e) => ({ link, ok: false, why: e.message }));
  if (value.ok) cache.set(key, { at: Date.now(), value }); // errors are not kept: the next try asks again
  if (cache.size > 500) for (const [k, v] of cache) if (Date.now() - v.at >= KEEP_MS) cache.delete(k);
  return value;
}

async function ask(ev, from, days) {
  const end = new Date(`${from}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + days);
  const qs = new URLSearchParams({ eventTypeSlug: ev.slug, username: ev.username, start: from, end: end.toISOString().slice(0, 10), timeZone: 'Asia/Kolkata', format: 'range' });
  let r;
  try {
    r = await fetch(`${calApi()}/slots?${qs}`, { headers: { 'cal-api-version': '2024-09-04' }, signal: AbortSignal.timeout(15000) });
  } catch { throw new Error('Could not reach Cal.com. Try again in a minute.'); }
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.status === 'error') {
    const msg = String(body.error?.message ?? body.message ?? `error ${r.status}`).trim();
    throw new Error(r.status === 404 ? `Cal.com does not know this link (${msg}). Check it in the admin dashboard.` : `Cal.com: ${msg}`);
  }
  return body.data;
}
