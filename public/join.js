// The Join page (/join/<token>): opened from the family's own session in the Cradlewell app. Nothing to type: when the
// session can be joined it marks them present (server/join.mjs) and goes straight on to the meeting.
const token = decodeURIComponent(location.pathname.split('/').pop() ?? '');
const $ = (id) => document.getElementById(id);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (d) => { const x = new Date(`${d}T00:00:00Z`); return `${DAYS[x.getUTCDay()]} ${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`; };
const fmtTime = (t) => { const [h, m] = String(t).split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };

const note = (text) => { $('note').hidden = false; $('note').textContent = text; };
const showErr = (text) => { $('err').hidden = !text; $('err').textContent = text ?? ''; };

async function go() {
  showErr(''); $('go').hidden = true; note('Opening your session…');
  try {
    const r = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: token }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? 'Something went wrong. Please try again.');
    location.replace(j.url);
  } catch (x) {
    $('note').hidden = true; showErr(x.message); $('go').hidden = false;
  }
}

async function load() {
  let info;
  try {
    const r = await fetch(`/api/join/info?t=${encodeURIComponent(token)}`);
    info = await r.json();
    if (!r.ok) { $('what').textContent = info.error ?? 'This Join link is not right.'; return; }
  } catch { $('what').textContent = 'Could not load your session. Check your internet and try again.'; return; }
  $('what').textContent = `${info.title}${info.expert ? ` with ${info.expert}` : ''} · ${fmtDate(info.date)}, ${fmtTime(info.start)} – ${fmtTime(info.end)}`;
  if (info.state === 'cancelled') return note('This session was cancelled.');
  if (info.state === 'over') return note('This session has ended.');
  if (info.state === 'early') return note('You can join from 5 minutes before the session starts. Open this link again then.');
  go();
}

$('go').addEventListener('click', go);
load();
