// Dates and times in India time (IST), the way the Cradlewell app stores them: dates as "YYYY-MM-DD", times as "HH:MM".
export function nowIST(at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

export const toMin = (t) => { const [h, m] = String(t ?? '').split(':').map(Number); return (h || 0) * 60 + (m || 0); };

// Has a session on this date that ends at this time already ended?
export const hasEnded = (date, end, now) => date < now.date || (date === now.date && toMin(end) <= toMin(now.time));

// Minutes from now until a date and time (negative once it has passed). Both are India time, so they compare as is.
export const minutesUntil = (date, time, now) => (Date.parse(`${date}T${time}:00Z`) - Date.parse(`${now.date}T${now.time}:00Z`)) / 60e3;

// A session can be changed until this many minutes before it starts.
export const CHANGE_BEFORE = 60;
export const canChange = (date, start, now) => minutesUntil(date, start, now) >= CHANGE_BEFORE;

// A real calendar date "YYYY-MM-DD" (not 2026-02-30).
export const isDate = (d) => { try { return /^\d{4}-\d{2}-\d{2}$/.test(d) && addDays(d, 0) === d; } catch { return false; } };

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
