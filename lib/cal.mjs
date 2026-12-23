// Reading an expert's free times from their Cal.com link. Pure functions (no network), so they are easy to test.

// The Cal.com event behind a booking link: https://cal.com/<username>/<event>, as the Cradlewell app books it. A link
// to a profile only (https://cal.com/<username>) names no event, so it has no free times to read.
export function calEvent(url) {
  const m = /^https:\/\/(?:app\.)?cal\.com\/([^/?#]+)\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(String(url ?? '').trim());
  return m ? { username: decodeURIComponent(m[1]), slug: decodeURIComponent(m[2]) } : null;
}

// "2026-12-24T10:00:00.000+05:30" (or any time zone) -> { date: '2026-12-24', time: '10:00' } in India time.
export function istParts(iso) {
  const d = new Date(new Date(iso).getTime() + 330 * 60000).toISOString();
  return { date: d.slice(0, 10), time: d.slice(11, 16) };
}

// Cal.com's free slots ({ day: [{start, end}] }) -> one entry per day from `from` for `days` days:
// { date, windows: [{start, end}], slots }. Slots that touch or overlap are joined into one window, so 30-minute
// slots from 11:00 to 19:00 become 11:00 to 19:00. A day with no slots has no windows.
export function freeDays(data, from, days) {
  const byDay = new Map();
  for (const list of Object.values(data ?? {})) {
    for (const s of Array.isArray(list) ? list : []) {
      if (!s?.start) continue;
      const a = istParts(s.start), b = s.end ? istParts(s.end) : a;
      const end = b.date === a.date ? b.time : '24:00';
      (byDay.get(a.date) ?? byDay.set(a.date, []).get(a.date)).push({ start: a.time, end });
    }
  }
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(`${from}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + i);
    const date = d.toISOString().slice(0, 10);
    const slots = (byDay.get(date) ?? []).sort((x, y) => x.start.localeCompare(y.start));
    const windows = [];
    for (const s of slots) {
      const last = windows.at(-1);
      if (last && s.start <= last.end) { if (s.end > last.end) last.end = s.end; } else windows.push({ ...s });
    }
    out.push({ date, windows, slots: slots.length });
  }
  return out;
}
