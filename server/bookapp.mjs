// The meeting app an expert's booking link uses (Google Meet, Zoom, Cal Video…), read from Cal.com's or HashCal's
// public details of that booking page (no key). Shown when the expert has no booked session with a link yet (the
// owner's Meeting column, and the expert's own page). '' when it cannot be told. Kept 30 minutes per link.
import { calLink, hashLink } from '../lib/sessions.mjs';

const CAL_APPS = { 'google-meet': 'Google Meet', zoom: 'Zoom', 'cal-video': 'Cal Video', 'daily-video': 'Cal Video', msteams: 'Microsoft Teams', 'office365-video': 'Microsoft Teams', whereby: 'Whereby', jitsi: 'Jitsi' };
const HASH_APPS = { zoom: 'Zoom', google_meet: 'Google Meet', 'google-meet': 'Google Meet', meet: 'Google Meet', teams: 'Microsoft Teams' };
const KEEP = 30 * 60e3;
const cache = new Map();

async function look(url) {
  const c = calLink(url), h = hashLink(url);
  if (c) {
    const r = await fetch(`https://api.cal.com/v2/event-types?${new URLSearchParams({ username: c.username, eventSlug: c.slug })}`, { headers: { 'cal-api-version': '2024-06-14' }, signal: AbortSignal.timeout(8e3) });
    const j = await r.json().catch(() => ({}));
    const ev = Array.isArray(j.data) ? j.data.find((e) => e?.slug === c.slug) ?? j.data[0] : j.data;
    const loc = (ev?.locations ?? [])[0];
    return { app: CAL_APPS[loc?.integration] ?? '', from: 'Cal.com' };
  }
  if (h) {
    const r = await fetch(`https://calapi.hashboard.in/api/v1/public/${encodeURIComponent(h.username)}/${encodeURIComponent(h.slug)}`, { signal: AbortSignal.timeout(8e3) });
    const j = await r.json().catch(() => ({}));
    return { app: HASH_APPS[String(j.locationType ?? '').toLowerCase()] ?? '', from: 'HashCal' };
  }
  return { app: '', from: '' };
}

// {app, from} for one booking link.
export async function bookingApp(url) {
  if (!url) return { app: '', from: '' };
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < KEEP) return hit.v;
  let v;
  try { v = await look(url); } catch (e) { console.error(`Meeting app of ${url}: ${e.message}`); v = { app: '', from: '' }; }
  for (const [k, x] of cache) if (Date.now() - x.at >= KEEP) cache.delete(k);
  cache.set(url, { at: Date.now(), v });
  return v;
}
