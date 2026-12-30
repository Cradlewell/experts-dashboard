// The Join page (/join/<token>): opened from the family's own session in the Cradlewell app (Join session). Nothing to
// type. When the session can be joined: if the teacher has not shared the meeting link yet, it waits and looks again
// every few seconds; then it asks for the camera and microphone, and Join now marks them present (server/join.mjs)
// and opens the meeting.
const token = decodeURIComponent(location.pathname.split('/').pop() ?? '');
const $ = (id) => document.getElementById(id);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (d) => { const x = new Date(`${d}T00:00:00Z`); return `${DAYS[x.getUTCDay()]} ${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`; };
const fmtTime = (t) => { const [h, m] = String(t).split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const note = (text) => { $('note').hidden = !text; $('note').textContent = text ?? ''; };
const showErr = (text) => { $('err').hidden = !text; $('err').textContent = text ?? ''; };

let stream = null, timer = null;
const stopCam = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; };

// The camera and microphone: asked here, so the meeting opens with them allowed (in the app they stay allowed).
// Refused or no camera: they can still join, and the meeting asks again.
async function allow() {
  showErr('');
  if (!navigator.mediaDevices?.getUserMedia) { $('perm').textContent = 'This browser cannot ask here. The meeting will ask for your camera and microphone.'; $('allow').hidden = true; return; }
  $('allow').disabled = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    $('cam').srcObject = stream; $('cam').hidden = false; $('camoff').hidden = true;
    $('perm').textContent = 'Camera and microphone are on. Press Join now.';
    $('allow').hidden = true;
  } catch (x) {
    $('perm').textContent = x?.name === 'NotAllowedError'
      ? 'Camera and microphone were not allowed. You can still join; allow them in the meeting, or in your phone settings.'
      : 'No camera or microphone was found. You can still join.';
    $('allow').disabled = false; $('allow').textContent = 'Try again';
  }
}

async function go() {
  showErr(''); $('go').disabled = true; $('go').textContent = 'Joining…';
  try {
    const r = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: token }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? 'Something went wrong. Please try again.');
    stopCam(); // the meeting needs the camera itself
    location.replace(j.url);
  } catch (x) {
    showErr(x.message); $('go').disabled = false; $('go').textContent = 'Join now';
  }
}

// Looks again in a few seconds (waiting for the start, or for the meeting link).
const again = (ms) => { clearTimeout(timer); timer = setTimeout(load, ms); };

async function load() {
  let info;
  try {
    const r = await fetch(`/api/join/info?t=${encodeURIComponent(token)}`);
    info = await r.json();
    if (!r.ok) { $('what').textContent = info.error ?? 'This Join link is not right.'; return; }
  } catch { note('Could not load your session. Check your internet; trying again…'); return again(10e3); }
  $('what').textContent = `${info.title}${info.expert ? ` with ${info.expert}` : ''} · ${fmtDate(info.date)}, ${fmtTime(info.start)} – ${fmtTime(info.end)}`;
  const prep = (on) => { $('prep').hidden = !on; if (!on) stopCam(); };
  if (info.state === 'cancelled') { prep(false); return note('This session was cancelled.'); }
  if (info.state === 'over') { prep(false); return note('This session has ended.'); }
  if (info.state === 'early') {
    prep(false);
    note(`You can join from 5 minutes before the start${info.date === todayIST() ? '. Keep this page open: it opens by itself.' : '. Open this link again then.'}`);
    if (info.date === todayIST()) again(30e3);
    return;
  }
  if (!info.ready) {
    // Open, but the teacher has not shared the meeting link yet: they get ready with the camera meanwhile.
    note(`Waiting for ${info.expert || 'your teacher'} to share the meeting link. Keep this page open: Join now works as soon as it is shared.`);
    prep(true); $('go').disabled = true;
    return again(8e3);
  }
  note(''); prep(true); $('go').disabled = false;
  again(60e3); // the session can still be cancelled or end while they wait
}

$('allow').addEventListener('click', allow);
$('go').addEventListener('click', go);
addEventListener('pagehide', stopCam);
load();
