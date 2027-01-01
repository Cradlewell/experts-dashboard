// Cradlewell experts dashboard (Preact + htm, no build step). Everything comes from the API in server/api.mjs; the
// server decides what each person may see and do, the page only shows it.
import { html, render, useState, useEffect, useCallback, useRef } from './vendor/preact-htm.js';

// ---------- small helpers ----------
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (d, today) => {
  if (!d) return '';
  const x = new Date(`${d}T00:00:00Z`);
  const label = `${DAYS[x.getUTCDay()]} ${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`;
  return d === today ? `Today, ${label}` : label;
};
const fmtTime = (t) => { const [h, m] = String(t ?? '0:0').split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
const when = (x, today) => `${fmtDate(x.date, today)}, ${fmtTime(x.start)} to ${fmtTime(x.end)}`;
// " · session 3 of 6" for a package, " · extra session" for one an expert added; nothing for a single class.
const sessOf = (x) => (x.extra ? ' · extra\u00a0session' : x.seq && x.of > 1 ? ` · session\u00a0${x.seq}\u00a0of\u00a0${x.of}` : '');
// A 1-to-1 session's place in the package, for the Session column: "4 of 6", "Extra", or a dash.
// Which of the client's sessions with this expert: "3 of 10", over all their bookings (ten single ones too).
const sessNo = (x) => (x.num ? `${x.num} of ${x.total}` : x.extra ? 'Extra' : `${x.seq || 1} of ${x.of || 1}`);
const SessCell = ({ x }) => html`<td class="nw"><span class="m-in">Session </span>${sessNo(x)}</td>`;
// A session can be changed until 1 hour before it starts (the server checks it too). After that the Change button is
// greyed out; an open form can still be closed.
const lockedChange = (x, open) => (x.canChange === false && !open ? { disabled: true, title: 'A session can be changed only until 1 hour before it starts.' } : {});
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
// Rows or cards that open and close: open(k) says if k is open, flip(k) opens or closes it. Several can be open.
function useOpen() {
  const [set, setSet] = useState(() => new Set());
  return [(k) => set.has(k), (k) => setSet((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; })];
}
// Start, "to", end, the two times the same size. Today: in the accent colour. Other days: the date above them.
const Slot = ({ x, today }) => x.date === today
  ? html`<div class="slot now"><b>${fmtTime(x.start)}</b><span>to</span><b>${fmtTime(x.end)}</b></div>`
  : html`<div class="slot later"><span>${fmtDate(x.date)}</span><b>${fmtTime(x.start)}</b><span>to</span><b>${fmtTime(x.end)}</b></div>`;

async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/me' && !path.startsWith('/api/auth/')) location.reload(); // signed out (or access removed)
  if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong. Please try again.'), { conflicts: j.conflicts, yoga: j.yoga });
  return j;
}

let showToast = () => {};
const toast = (text, bad = false) => showToast({ text, bad, at: Date.now() });
function Toast() {
  const [t, setT] = useState(null);
  showToast = setT;
  useEffect(() => { if (!t) return undefined; const id = setTimeout(() => setT(null), 3500); return () => clearTimeout(id); }, [t]);
  return t ? html`<div class=${`toast${t.bad ? ' bad' : ''}`} role="status">${t.text}</div>` : null;
}

// The page shown is kept in the address (#group.today), so the back button and reloading work.
function useHash() {
  const [hash, setHash] = useState(() => decodeURIComponent(location.hash.slice(1)));
  useEffect(() => { const f = () => setHash(decodeURIComponent(location.hash.slice(1))); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return [hash, (k) => { location.hash = k; }];
}

// ---------- session reminders (browser notifications) ----------
// The server sends them 10 minutes before each online session (server/push.mjs); public/sw.js shows them, even when the
// dashboard is closed. iPhones: only when the dashboard was added to the home screen.
const pushCan = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && isSecureContext;
const swReg = () => navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready);
const keyBytes = (k) => Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function pushSubscribe() {
  const { key } = await api('/api/expert/push/key');
  if (!key) throw new Error('Reminders are not available right now.');
  const reg = await swReg();
  let sub = await reg.pushManager.getSubscription();
  // Made with another key (the server's key changed): made again.
  if (sub && sub.options?.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key) { await sub.unsubscribe(); sub = null; }
  // Some browsers never answer (no connection to their push service): said so after 20 seconds.
  sub ??= await Promise.race([reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }),
    new Promise((_, no) => setTimeout(() => no(new Error('This browser did not answer. Try again, or use Chrome, Edge or Firefox.')), 20e3))]);
  await api('/api/expert/push/subscribe', sub.toJSON());
}
// Signing out: this browser stops getting this expert's reminders.
async function pushOff() {
  try {
    if (!pushCan()) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await api('/api/expert/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  } catch { /* signed out anyway */ }
}
// 'none' (this browser cannot), 'off' (not turned on yet), 'on', 'blocked' (the expert said Block). Already allowed:
// subscribed again on each visit, so the server always has this browser.
function useReminders() {
  const [state, setState] = useState(() => (!pushCan() ? 'none' : Notification.permission === 'denied' ? 'blocked' : 'off'));
  useEffect(() => {
    if (!pushCan() || Notification.permission !== 'granted') return;
    pushSubscribe().then(() => setState('on'), () => setState('off'));
  }, []);
  const [busy, setBusy] = useState(false);
  const turnOn = async () => {
    setBusy(true);
    try {
      const p = await Notification.requestPermission();
      if (p !== 'granted') { setState(p === 'denied' ? 'blocked' : 'off'); return; }
      await pushSubscribe();
      setState('on');
      toast('Reminders are on. You will get one 10 minutes before each session.');
    } catch (e) { toast(e.message || 'Could not turn reminders on in this browser.', true); }
    finally { setBusy(false); }
  };
  return { state, turnOn, busy };
}
const BELL = html`<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" /></svg>`;
// Turn on: our own box first, saying what comes next; the browser's own "Show notifications" box only after Allow.
function RemindCard({ turnOn, busy }) {
  const [asking, setAsking] = useState(false);
  return html`<div class="remind" role="region" aria-label="Session reminders">
    <span class="bell">${BELL}</span>
    <div class="grow"><b>Get a reminder before each session</b><span>A notification 10 minutes before it starts, with the Join link.</span></div>
    <button class="btn" disabled=${busy} onClick=${() => setAsking(true)}>${busy ? 'Turning on…' : 'Turn on'}</button>
    ${asking && html`<${Ask} good icon=${BELL} title="Session reminders" no="Not now" yes="Allow"
      text="A notification 10 minutes before each session, with the Join link. Next, your browser asks too: click Allow there."
      onNo=${() => setAsking(false)} onYes=${() => { setAsking(false); return turnOn(); }} />`}
  </div>`;
}

// The bar at the top of the open dashboard: a session starting in the next 10 minutes (checked every 20 seconds).
const istNow = () => { const d = new Date(Date.now() + 330 * 60e3).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; };
const minsTo = (date, time, now) => (Date.parse(`${date}T${time}:00Z`) - Date.parse(`${now.date}T${now.time}:00Z`)) / 60e3;
function SoonBar({ sessions }) {
  const [now, setNow] = useState(istNow);
  useEffect(() => { const t = setInterval(() => setNow(istNow()), 20e3); return () => clearInterval(t); }, []);
  const soon = (sessions ?? []).filter((x) => !x.ended && x.date === now.date && minsTo(x.date, x.start, now) >= 0 && minsTo(x.date, x.start, now) <= 10)
    .sort((a, b) => a.start.localeCompare(b.start))[0];
  if (!soon) return null;
  const m = Math.round(minsTo(soon.date, soon.start, now));
  const who = soon.kind === 'group' ? `Group class · ${fmtTime(soon.start)} · ${soon.booked} booked` : `1-to-1 with ${soon.who} · ${fmtTime(soon.start)}`;
  return html`<div class="soon" role="status">
    <span class="bell">${BELL}</span>
    <div class="grow"><b>${soon.title} ${m < 1 ? 'starts now' : `starts in ${m} minute${m === 1 ? '' : 's'}`}</b><span>${who}</span></div>
    ${soon.link?.ok ? html`<a class="btn" href=${soon.link.url} target="_blank" rel="noopener noreferrer">Join</a>` : html`<span class="nolink">No meeting link yet</span>`}
  </div>`;
}

// ---------- app ----------
function App() {
  const [me, setMe] = useState(undefined); // undefined: loading; null: signed out
  const [hash] = useHash();
  const load = useCallback(() => api('/api/me').then(setMe, () => setMe(null)), []);
  useEffect(() => { load(); }, []);
  const signOut = async () => { if (me?.role === 'expert') await pushOff(); try { await api('/api/auth/logout', {}); } catch { /* signed out anyway */ } location.hash = ''; setMe(null); };
  let body;
  if (hash.startsWith('reset=')) body = html`<${ResetPassword} token=${hash.slice(6)} />`;
  else if (me === undefined) body = html`<div class="center"><p class="muted">Loading…</p></div>`;
  else if (!me) body = html`<${SignIn} onIn=${load} />`;
  else body = html`<${Expert} me=${me} signOut=${signOut} />`;
  return html`${body}<${Toast} />`;
}

const Brand = ({ line }) => html`<div class="brand"><img src="/logo.webp" alt="" /><div><b>Cradlewell</b>${line && html`<span>${line}</span>`}</div></div>`;

// ---------- signing in ----------
const Eye = ({ off }) => html`<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />${off && html`<path d="M3 3l18 18" />`}</svg>`;
// A password box with an eye button to see what was typed.
function Password({ label, value, set, auto = 'current-password', id }) {
  const [shown, setShown] = useState(false);
  return html`<label class="lab">${label}<span class="pw">
    <input class="in" id=${id} type=${shown ? 'text' : 'password'} autocomplete=${auto} required maxlength="200" value=${value} onInput=${(e) => set(e.target.value)} />
    <button type="button" class="eye" aria-label=${shown ? 'Hide password' : 'Show password'} aria-pressed=${shown} onClick=${() => setShown(!shown)}><${Eye} off=${shown} /></button>
  </span></label>`;
}
// New password twice. Says what is wrong before sending; the server checks it too.
const newPasswordProblem = (pw, again) => (pw.length < 8 ? 'Use at least 8 characters.' : pw !== again ? 'The two passwords are not the same.' : '');

function SignIn({ onIn }) {
  const [step, setStep] = useState('in'); // in, forgot, sent
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = (s) => { setStep(s); setErr(''); };
  const signIn = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await api('/api/auth/login', { email, password }); onIn(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  const forgot = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await api('/api/auth/forgot', { email }); go('sent'); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const emailBox = html`<label class="lab">Email<input class="in" type="email" autocomplete="email" required value=${email} onInput=${(e) => setEmail(e.target.value)} /></label>`;
  let body;
  if (step === 'in') body = html`
    <h1 id="signin">Sign in</h1>
    <form class="stack" onSubmit=${signIn}>
      ${emailBox}
      <${Password} label="Password" value=${password} set=${setPassword} />
      ${err && html`<p class="err" role="alert">${err}</p>`}
      <button class="btn" disabled=${busy}>${busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
    <button class="linkbtn" onClick=${() => go('forgot')}>Forgot password?</button>`;
  else if (step === 'forgot') body = html`
    <div><h1 id="signin">Forgot password</h1><p class="muted">Type your email. We send you a link to choose a new password.</p></div>
    <form class="stack" onSubmit=${forgot}>
      ${emailBox}
      ${err && html`<p class="err" role="alert">${err}</p>`}
      <button class="btn" disabled=${busy}>${busy ? 'Sending…' : 'Send link'}</button>
    </form>
    <button class="linkbtn" onClick=${() => go('in')}>Back to sign in</button>`;
  else body = html`
    <div><h1 id="signin">Check your email</h1><p class="muted">If <b>${email}</b> can sign in here, a link to choose a new password is on its way. It works for 1 hour.</p></div>
    <p class="muted">No email? Check your spam folder. If it still does not come, ask the Cradlewell team to check the email they have for you.</p>
    <button class="btn2" onClick=${() => go('in')}>Back to sign in</button>`;
  return html`<div class="center"><section class="card signin" aria-labelledby="signin"><${Brand} line="Experts dashboard" />${body}</section></div>`;
}

// The page a "Forgot password" email links to: /#reset=<token>.
function ResetPassword({ token }) {
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const toSignIn = () => { history.replaceState(null, '', '/'); location.reload(); };
  const save = async (e) => {
    e.preventDefault();
    const bad = newPasswordProblem(pw, again);
    if (bad) { setErr(bad); return; }
    setErr(''); setBusy(true);
    try { await api('/api/auth/reset', { token, password: pw }); setDone(true); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  return html`<div class="center"><section class="card signin" aria-labelledby="reset"><${Brand} line="Experts dashboard" />
    ${done ? html`
      <div><h1 id="reset">Password changed</h1><p class="muted">Sign in with your email and your new password.</p></div>
      <button class="btn" onClick=${toSignIn}>Go to sign in</button>` : html`
      <div><h1 id="reset">Choose a new password</h1><p class="muted">At least 8 characters.</p></div>
      <form class="stack" onSubmit=${save}>
        <${Password} label="New password" value=${pw} set=${setPw} auto="new-password" />
        <${Password} label="Confirm new password" value=${again} set=${setAgain} auto="new-password" />
        ${err && html`<p class="err" role="alert">${err}</p>`}
        <button class="btn" disabled=${busy}>${busy ? 'Saving…' : 'Save password'}</button>
      </form>
      <button class="linkbtn" onClick=${toSignIn}>Back to sign in</button>`}
  </section></div>`;
}

// Change password while signed in: the current one, then the new one twice.
function ChangePassword({ onDone, onClose }) {
  const ref = useRef();
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { ref.current.showModal(); }, []);
  const save = async (e) => {
    e.preventDefault();
    const bad = newPasswordProblem(pw, again);
    if (bad) { setErr(bad); return; }
    setErr(''); setBusy(true);
    try { await api('/api/me/password', { current: cur, next: pw }); toast('Password changed. Use it next time you sign in.'); onDone(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  return html`<dialog class="ask" ref=${ref} aria-labelledby="pw-t" onCancel=${(e) => { e.preventDefault(); onClose(); }}>
    <h2 id="pw-t">Change password</h2>
    <form class="stack" onSubmit=${save}>
      <${Password} label="Current password" value=${cur} set=${setCur} />
      <${Password} label="New password" value=${pw} set=${setPw} auto="new-password" />
      <${Password} label="Confirm new password" value=${again} set=${setAgain} auto="new-password" />
      ${err && html`<p class="err" role="alert">${err}</p>`}
      <div class="row end">
        <button type="button" class="btn2" onClick=${onClose}>Cancel</button>
        <button class="btn" disabled=${busy}>${busy ? 'Saving…' : 'Save password'}</button>
      </div>
    </form>
  </dialog>`;
}

// ---------- layout ----------
const initials = (name) => String(name ?? '').replace(/\./g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const Ico = ({ d }) => html`<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
// A row's open/close button: a soft pill with a chevron that turns over when open. A span when the whole row is the
// button (the row takes the click), else a button of its own.
const Tog = ({ open, label, shut = 'Hide', button, ...rest }) => {
  const inner = html`${open ? shut : label}<${Ico} d=${ICONS.up} />`;
  return button ? html`<button type="button" class=${`tog${open ? ' open' : ''}`} aria-expanded=${open} ...${rest}>${inner}</button>`
    : html`<span class=${`tog${open ? ' open' : ''}`} aria-hidden="true">${inner}</span>`;
};
const ICONS = {
  clip: html`<path d="m21.4 11.1-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8" />`,
  msg: html`<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z" />`,
  doc: html`<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" />`,
  lock: html`<rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /><path d="M12 15v2" />`,
  out: html`<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 17l-5-5 5-5" /><path d="M5 12h11" />`,
  up: html`<path d="M7 14l5-5 5 5" />`,
};

// The person at the bottom of the sidebar: name and what they do. Click: Change password, Sign out.
function Me({ me, onPick }) {
  const [open, setOpen] = useState(false);
  const ref = useRef();
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') { setOpen(false); ref.current?.querySelector('.mebtn')?.focus(); } };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const pick = (k) => { setOpen(false); onPick(k); };
  return html`<div class="me" ref=${ref}>
    ${open && html`<div class="memenu" role="menu" aria-label="Your account">
      <div class="mehead"><span class="av">${initials(me.name)}</span><div><b>${me.name}</b><span>${me.designation}</span><span>${me.email}</span></div></div>
      <button role="menuitem" onClick=${() => pick('password')}><${Ico} d=${ICONS.lock} />Change Password</button>
      <hr />
      <button role="menuitem" class="bad" onClick=${() => pick('out')}><${Ico} d=${ICONS.out} />Sign Out</button>
    </div>`}
    <button class="mebtn" aria-haspopup="menu" aria-expanded=${open} onClick=${() => setOpen(!open)}>
      <span class="av">${initials(me.name)}</span>
      <span class="mename"><b>${me.name}</b><span>${me.designation}</span></span>
      <span class=${`chev${open ? ' open' : ''}`}><${Ico} d=${ICONS.up} /></span>
    </button>
  </div>`;
}

function Shell({ me, nav, page, go, title, signOut, children }) {
  const [asking, setAsking] = useState(false);
  const [changing, setChanging] = useState(false);
  const [dflt, setDflt] = useState(!!me.defaultPassword);
  const onPick = (k) => (k === 'password' ? setChanging(true) : setAsking(true));
  return html`<div class="shell">
    <aside class="side">
      <${Brand} />
      <nav class="nav" aria-label="Main">
        ${nav.map((t) => html`
          <button class=${`nb${(t.subs.length ? t.subs.some((s) => s.key === page) : t.key === page) ? ' on' : ''}`} aria-current=${!t.subs.length && t.key === page ? 'page' : undefined} onClick=${() => go(t.subs.length ? t.subs[0].key : t.key)}>${t.label}${t.badge > 0 && html`<span class="badge" aria-label=${`${t.badge} unread`}>${t.badge > 99 ? '99+' : t.badge}</span>`}</button>`)}
      </nav>
      <div class="sidefoot">
        <${Me} me=${me} onPick=${onPick} />
      </div>
    </aside>
    <main class="main">
      ${dflt && html`<div class="warn pwwarn" role="status"><span>You are still using the default password. Change it so only you can sign in.</span><button class="btn" onClick=${() => setChanging(true)}>Change password</button></div>`}
      <header class="top">
        <div><h1>${title}</h1></div>
      </header>
      ${children}
    </main>
    ${asking && html`<${Ask} title="Sign out?" text="To sign in again you will need your email and password." no="Stay signed in" yes="Sign out" onYes=${signOut} onNo=${() => setAsking(false)} />`}
    ${changing && html`<${ChangePassword} onDone=${() => { setChanging(false); setDflt(false); }} onClose=${() => setChanging(false)} />`}
  </div>`;
}

// "Are you sure?" as a real dialog: Esc or the first button closes it. Red Yes unless good (then blue).
function Ask({ title, text, no, yes, onYes, onNo, good, icon }) {
  const ref = useRef();
  const [busy, setBusy] = useState(false);
  useEffect(() => { ref.current.showModal(); }, []);
  return html`<dialog class="ask" ref=${ref} aria-labelledby="ask-t" onCancel=${(e) => { e.preventDefault(); onNo(); }}>
    ${icon && html`<span class="askico">${icon}</span>`}
    <h2 id="ask-t">${title}</h2>
    <p>${text}</p>
    <div class="row end">
      <button class="btn2" onClick=${onNo}>${no}</button>
      <button class=${good ? 'btn' : 'btn bad'} disabled=${busy} onClick=${async () => { setBusy(true); await onYes(); }}>${yes}</button>
    </div>
  </dialog>`;
}

function SubTabs({ tab, page, go }) {
  if (!tab || tab.subs.length < 2) return null;
  return html`<div class="subtabs" role="group" aria-label=${tab.label}>${tab.subs.map((s) => html`<button class=${s.key === page ? 'on' : ''} aria-pressed=${s.key === page} onClick=${() => go(s.key)}>${s.label}</button>`)}</div>`;
}

// Start a meeting, or say why there is no link.
function LinkButtons({ link, ended }) {
  if (ended) return null;
  if (link?.ok) {
    return html`<div class="row"><a class="btn" href=${link.url} target="_blank" rel="noopener noreferrer">${link.app === 'Link' ? 'Open link' : `Start on ${link.app}`}</a></div>`;
  }
  return html`<div class="row"><span class="nolink">${link?.url ? 'No video link in this Cal.com booking' : 'No meeting link yet'}</span>
    ${link?.url && html`<a class="btn2" href=${link.url} target="_blank" rel="noopener noreferrer">Open booking</a>`}</div>`;
}

// ---------- an expert's dashboard ----------
const TITLES = {
  overview: 'Overview',
  'group.today': 'Group classes',
  'group.upcoming': 'Group classes',
  'group.completed': 'Group classes',
  'one.today': '1-to-1 sessions',
  'one.upcoming': '1-to-1 sessions',
  'one.completed': '1-to-1 sessions',
  'clients.group': 'Clients',
  'clients.one': 'Clients',
  messages: 'Messages',
  times: 'My times',
};

function Expert({ me, signOut }) {
  const [data, setData] = useState(null);
  const reminders = useReminders();
  const [err, setErr] = useState('');
  const reload = useCallback(() => api('/api/expert').then((d) => { setData(d); setErr(''); }, (x) => setErr(x.message)), []);
  useEffect(() => {
    reload();
    const t = setInterval(reload, 60e3);
    const f = () => { if (document.visibilityState === 'visible') reload(); };
    document.addEventListener('visibilitychange', f);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', f); };
  }, []);
  // Back from Zoom or Google (server/connect.mjs): ?connect=zoom-ok and so on. Say how it went, then tidy the address.
  useEffect(() => {
    const q = new URLSearchParams(location.search).get('connect');
    if (!q) return;
    history.replaceState(null, '', `/${location.hash}`);
    const [app, result] = q.split('-');
    if (APPS[app] && CONNECTED[result]) toast(CONNECTED[result](APPS[app]), result !== 'ok');
  }, []);
  const [hash, go] = useHash();
  const unreadMsgs = data?.unreadMessages ?? 0;
  const nav = (data?.nav ?? me.nav ?? []).map((t) => (t.key === 'messages' && unreadMsgs ? { ...t, badge: unreadMsgs } : t)); // a blue badge: unread messages
  const pages = nav.flatMap((t) => (t.subs.length ? t.subs.map((s) => s.key) : [t.key]));
  // #overview/present and so on: a card of the Overview opened on its own screen.
  const [base, sub] = hash.split('/');
  const page = pages.includes(base) ? base : pages[0];
  const card = page === 'overview' && sub in LIST_TITLE ? sub : null;
  const tab = nav.find((t) => t.subs.some((s) => s.key === page));
  const title = card ? LIST_TITLE[card] : page ? TITLES[page] : 'Welcome';
  // The From / To dates of Upcoming and Completed, in the bar next to the sub-tabs. Another page: no dates.
  const [range, setRange] = useState({ from: '', to: '' });
  useEffect(() => { setRange({ from: '', to: '' }); }, [page]);
  const shell = (children) => html`<${Shell} me=${me} nav=${nav} page=${page} go=${go} title=${title} signOut=${signOut}>${children}</${Shell}>`;
  if (!data) return shell(err ? html`<p class="err" role="alert">${err}</p>` : html`<p class="muted">Loading…</p>`);
  if (!page) return shell(html`<p class="empty">You have no group classes or 1-to-1 sessions in the admin dashboard yet.</p>`);
  const today = data.now.date;
  let body = null;
  if (page === 'overview') body = card && cardsFor(nav).some(([k]) => k === card) ? html`<${CardScreen} key=${card} data=${data} card=${card} go=${go} />` : html`<${Overview} data=${data} go=${go} reload=${reload} />`;
  else if (page === 'group.today') body = html`<${ClassList} list=${data.groupToday} today=${today} reload=${reload} empty="No more group classes today." />`;
  // Upcoming and Completed have a date filter. The server sends 60 days ahead and 60 days back, so the calendar
  // offers just those days.
  const DATED = { 'group.upcoming': data.groupUpcoming, 'group.completed': data.groupCompleted, 'one.upcoming': data.oneUpcoming, 'one.completed': data.oneCompleted };
  const dated = page in DATED;
  const all = DATED[page] ?? [];
  const { from, to } = range, on = !!(from || to), reset = `${from}|${to}`;
  const list = all.filter((x) => (!from || x.date >= from) && (!to || x.date <= to));
  const bounds = page.endsWith('.upcoming') ? { min: addDays(today, 1), max: addDays(today, 60) } : { min: addDays(today, -60), max: today };
  const noneThen = (what) => `No ${what} on these dates.`;
  if (page === 'group.upcoming') body = html`<${Upcoming} kind="group" list=${list} today=${today} reload=${reload} reset=${reset} empty=${on ? noneThen('group classes') : 'No group classes coming up in the next 60 days.'} />`;
  else if (page === 'group.completed') body = html`<${ClassesDone} list=${list} today=${today} reload=${reload} reset=${reset} empty=${on ? noneThen('group classes') : ''} />`;
  else if (page === 'one.today') body = html`<${OneList} list=${data.oneToday} today=${today} reload=${reload} empty="No more 1-to-1 sessions today." />`;
  else if (page === 'one.upcoming') body = html`<${Upcoming} kind="one" list=${list} today=${today} reload=${reload} reset=${reset} empty=${on ? noneThen('1-to-1 sessions') : 'No 1-to-1 sessions coming up in the next 60 days.'} />`;
  else if (page === 'one.completed') body = html`<${OnesDone} list=${list} today=${today} reload=${reload} reset=${reset} empty=${on ? noneThen('1-to-1 sessions') : ''} />`;
  else if (page === 'clients.group') body = html`<${Clients} key=${page} list=${data.clientsGroup} today=${today} reload=${reload} what="group classes" tabs=${html`<${SubTabs} tab=${tab} page=${page} go=${go} />`} />`;
  else if (page === 'times') body = html`<${Times} />`;
  else if (page === 'messages') body = html`<${Messages} key=${sub ?? ''} pick=${sub} reloadCount=${reload} />`;
  else if (page === 'clients.one') body = html`<${Clients} key=${page} list=${data.clientsOne} today=${today} reload=${reload} what="1-to-1 sessions" tabs=${html`<${SubTabs} tab=${tab} page=${page} go=${go} />`} />`;
  return shell(html`
    <${SoonBar} sessions=${data.overview?.sessions} />
    ${!page.startsWith('clients.') && page !== 'times' && page !== 'messages' && html`<div class="toolbar">
      <${SubTabs} tab=${tab} page=${page} go=${go} />
      ${dated && html`<${Dates} ...${bounds} from=${from} to=${to} set=${setRange} shown=${list.length} total=${all.length} />`}
    </div>`}
    ${err && html`<p class="err" role="alert">${err}</p>`}
    ${page === 'overview' && !card && reminders.state === 'off' && html`<${RemindCard} turnOn=${reminders.turnOn} busy=${reminders.busy} />`}
    ${body}`);
}

// The Overview: Today, This week (Monday to Sunday), This month or dates picked. Six counts (each opens its own
// screen), then every class and session in that time. The server sends 60 days back and 60 ahead.
const PERIODS = [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['custom', 'Custom range']];
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const monthEnd = (d) => { const x = new Date(`${d.slice(0, 8)}01T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return x.toISOString().slice(0, 10); };
function periodOf(kind, today, custom) {
  if (kind === 'week') { const from = addDays(today, -((dow(today) + 6) % 7)); return { from, to: addDays(from, 6) }; }
  if (kind === 'month') return { from: `${today.slice(0, 8)}01`, to: monthEnd(today) };
  if (kind === 'custom') return { from: custom.from || addDays(today, -60), to: custom.to || addDays(today, 60) };
  return { from: today, to: today };
}
const shortDate = (d) => { const x = new Date(`${d}T00:00:00Z`); return `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`; };
const longDate = (d) => `${shortDate(d)} ${d.slice(0, 4)}`;
const batchOf = (t) => { const h = Number(String(t).slice(0, 2)); return h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening'; };
const STAT_ICONS = {
  group: html`<circle cx="9" cy="8" r="3" /><path d="M3 19c.8-3 3.2-4.5 6-4.5s5.2 1.5 6 4.5" /><circle cx="17" cy="9" r="2.5" /><path d="M16.5 14.5c2.2.2 3.8 1.6 4.5 4" />`,
  one: html`<rect x="3" y="6" width="13" height="12" rx="2.5" /><path d="M16 10.5l5-3v9l-5-3" />`,
  clients: html`<circle cx="12" cy="8" r="3.5" /><path d="M5 20c.9-3.8 3.7-5.8 7-5.8s6.1 2 7 5.8" />`,
  done: html`<circle cx="12" cy="12" r="8.5" /><path d="M8.5 12.2l2.4 2.4 4.6-4.8" />`,
  present: html`<circle cx="10" cy="8" r="3.5" /><path d="M3.5 20c.8-3.6 3.4-5.5 6.5-5.5 1.3 0 2.5.3 3.5.9" /><path d="M15 18l2 2 4-4.5" />`,
  absent: html`<circle cx="10" cy="8" r="3.5" /><path d="M3.5 20c.8-3.6 3.4-5.5 6.5-5.5 1.3 0 2.5.3 3.5.9" /><path d="M16 15.5l4 4M20 15.5l-4 4" />`,
  cal: html`<rect x="4" y="5" width="16" height="16" rx="2.5" /><path d="M8 3v4M16 3v4M4 10h16" />`,
};
const StatIcon = ({ name, size = 22 }) => html`<span class=${`sico ${name}`}><svg viewBox="0 0 24 24" width=${size} height=${size} aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${STAT_ICONS[name]}</svg></span>`;

// The Overview's cards. Clicking one opens its own screen (#overview/<key>): the sessions of that kind, or (Present,
// Absent) each person marked so.
const CARDS = [
  ['group', 'Group classes', (l) => l.filter((x) => x.kind === 'group').length],
  ['one', '1-to-1 sessions', (l) => l.filter((x) => x.kind === 'one').length],
  ['clients', 'Total clients', (l) => clientsIn(l).length],
  ['done', 'Completed sessions', (l) => l.filter((x) => x.ended).length],
  ['present', 'Present', (l) => l.reduce((n, x) => n + (x.present ?? 0), 0)],
  ['absent', 'Absent', (l) => l.reduce((n, x) => n + (x.absent ?? 0), 0)],
];
// Everyone booked into these sessions, each once: how many of the sessions, and the first and last date. names: id →
// name, from the Clients tab's lists.
function clientsIn(list, names = new Map()) {
  const map = new Map();
  for (const x of list) for (const id of x.clients ?? []) {
    if (!map.has(id)) map.set(id, { id, name: names.get(id) ?? 'Client', n: 0, first: x.date, last: x.date });
    const m = map.get(id); m.n += 1; m.last = x.date;
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// The cards for what the expert teaches: no Group classes card without the Group classes tab, and so on. 1-to-1 only:
// no Total clients card either (kept to four cards in one row, as before).
const cardsFor = (nav) => {
  const has = (k) => (nav ?? []).some((t) => t.key === k);
  return CARDS.filter(([k]) => (k === 'group' || k === 'one' ? has(k) : k === 'clients' ? has('group') : true));
};
const LIST_TITLE = { group: 'Group classes', one: '1-to-1 sessions', clients: 'Total clients', done: 'Completed sessions', present: 'Present', absent: 'Absent' };

// The period (Today, This week, This month, Custom range), the same on the Overview and a card's screen, kept for
// this tab of the browser.
const keep = (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const kept = (k, v) => { try { return JSON.parse(sessionStorage.getItem(k)) ?? v; } catch { return v; } };
function usePeriod(today) {
  const [kind, setKind] = useState(() => { const k = kept('xd.period2', 'today'); return PERIODS.some(([p]) => p === k) ? k : 'today'; });
  const [custom, setCustom] = useState(() => kept('xd.custom', { from: '', to: '' }));
  const pick = (k) => { setKind(k); keep('xd.period2', k); };
  const setDates = (c) => { setCustom(c); keep('xd.custom', c); };
  const { from, to } = periodOf(kind, today, custom);
  const words = kind === 'today' ? 'today' : kind === 'week' ? 'this week' : kind === 'month' ? 'this month' : 'on these dates';
  const bar = html`<div class="periods">
    <div class="ptabs" role="group" aria-label="Period">${PERIODS.map(([k, label]) => html`<button class=${k === kind ? 'on' : ''} aria-pressed=${k === kind} onClick=${() => pick(k)}>${label}</button>`)}</div>
    ${kind === 'custom' ? html`<div class="filters" role="group" aria-label="Dates">
        <label class="datein">From<input class="in" type="date" min=${addDays(today, -60)} max=${custom.to || addDays(today, 60)} value=${custom.from} onInput=${(e) => setDates({ ...custom, from: e.target.value })} /></label>
        <label class="datein">To<input class="in" type="date" min=${custom.from || addDays(today, -60)} max=${addDays(today, 60)} value=${custom.to} onInput=${(e) => setDates({ ...custom, to: e.target.value })} /></label>
      </div>`
      : html`<p class="pdate"><${StatIcon} name="cal" size=${16} />${from === to ? longDate(from) : `${shortDate(from)} – ${longDate(to)}`}</p>`}
  </div>`;
  return { from, to, words, bar };
}

// Rows of sessions, or with person set (the Present and Absent screens) one row per person.
function SessionRows({ list, today, nowT, person, reset }) {
  const { rows, bar } = usePager(list, reset);
  const status = (x) => (person ? html`<span class=${`chip ${person === 'present' ? 'green' : 'red'}`}>${person === 'present' ? 'Present' : 'Absent'}</span>`
    : x.ended ? html`<span class="chip green">Completed</span>`
      : x.date === today && x.start <= nowT ? html`<span class="chip live">Live now</span>` : null);
  const sub = (x) => {
    if (person) return x.kind === 'group' ? `${x.title} · ${batchOf(x.start)} batch` : ''; // 1-to-1: the name and date are enough
    return ''; // the class or client name, then the date and time; a class's clients are in the middle
  };
  // A group class: how many clients are booked into it, in the middle of the row (once it has ended, who came too).
  const clients = (x) => html`<div class="smid">${!person && x.kind === 'group' && html`<b>${x.booked}</b><span class="muted">${x.booked === 1 ? 'client' : 'clients'}</span>
    ${x.ended && (x.present || x.absent) ? html`<span class="muted small">${x.present} present · ${x.absent} absent</span>` : null}`}</div>`;
  return html`<div class="card slist">${rows.map((x) => html`<div class="srow">
      <${StatIcon} name=${x.kind === 'group' ? 'group' : 'one'} />
      <div class="grow">
        <b>${person ? x.person : x.kind === 'group' ? x.title : x.who}</b>
        ${sub(x) && html`<div class="muted">${sub(x)}</div>`}
        <div class="muted">${shortDate(x.date)} · ${fmtTime(x.start)}</div>
      </div>
      ${!person && clients(x)}
      <div class="sright">${status(x)}${!person && !x.ended && x.date === today && html`<${LinkButtons} link=${x.link} ended=${x.ended} />`}</div>
    </div>`)}</div>${bar}`;
}

function Overview({ data, go, reload }) {
  const today = data.now.date, all = data.overview?.sessions ?? [];
  const { from, to, words, bar } = usePeriod(today);
  const list = all.filter((x) => x.date >= from && x.date <= to);
  const coming = list.filter((x) => !x.ended); // still to come or live now; finished ones are under Completed sessions
  return html`
    ${bar}
    <div class=${`ocards n${cardsFor(data.nav).length}`}>${cardsFor(data.nav).map(([k, label, count]) => html`<button class="card stat" onClick=${() => go(`overview/${k}`)}><${StatIcon} name=${k} /><span>${label}</span><b>${count(list)}</b></button>`)}</div>
    <div class="row"><h2 class="h2 grow">Upcoming sessions</h2><span class="muted">${coming.length} ${coming.length === 1 ? 'session' : 'sessions'}</span></div>
    ${coming.length ? html`<${SessionRows} list=${coming} today=${today} nowT=${data.now.time} reset=${`${from}|${to}`} />` : html`<p class="empty">No upcoming sessions ${words}.</p>`}
    <${Connections} conns=${data.connections} me=${data.me} reload=${reload} />`;
}

// One card of the Overview on its own screen, for the same period (which can be changed here too).
function CardScreen({ data, card, go }) {
  useEffect(() => { scrollTo({ top: 0 }); }, []); // a new screen starts at the top
  const today = data.now.date, all = data.overview?.sessions ?? [];
  const { from, to, words, bar } = usePeriod(today);
  const inPeriod = all.filter((x) => x.date >= from && x.date <= to);
  if (card === 'clients') return html`<${ClientsScreen} data=${data} go=${go} />`;
  const person = card === 'present' || card === 'absent' ? card : null;
  const list = person
    ? inPeriod.flatMap((x) => (x.people ?? []).filter((p) => p.att === card).map((p) => ({ ...x, person: p.name })))
    : card === 'group' || card === 'one' ? inPeriod.filter((x) => x.kind === card)
      : card === 'done' ? inPeriod.filter((x) => x.ended) : inPeriod;
  const count = CARDS.find(([k]) => k === card)[2](inPeriod);
  return html`
    <button class="back" onClick=${() => go('overview')}>‹ Overview</button>
    ${bar}
    <div class="row"><${StatIcon} name=${card} /><div class="grow"><b class="cnum">${count}</b><span class="muted"> ${LIST_TITLE[card].toLowerCase()} ${words}</span></div>
</div>
    ${list.length ? html`<${SessionRows} list=${list} today=${today} nowT=${data.now.time} person=${person} reset=${`${from}|${to}`} />`
      : html`<p class="empty">${person ? `No one marked ${card} ${words}.` : `No ${LIST_TITLE[card].toLowerCase()} ${words}.`}</p>`}`;
}

// The Total clients card on its own screen: each client booked in the period once, with how many sessions.
function ClientsScreen({ data, go }) {
  useEffect(() => { scrollTo({ top: 0 }); }, []);
  const today = data.now.date, all = data.overview?.sessions ?? [];
  const { from, to, words, bar } = usePeriod(today);
  const names = new Map([...(data.clientsGroup ?? []), ...(data.clientsOne ?? [])].map((c) => [c.id, c.name]));
  const list = clientsIn(all.filter((x) => x.date >= from && x.date <= to), names);
  const { rows, bar: pager } = usePager(list, `${from}|${to}`);
  return html`
    <button class="back" onClick=${() => go('overview')}>‹ Overview</button>
    ${bar}
    <div class="row"><${StatIcon} name="clients" /><div class="grow"><b class="cnum">${list.length}</b><span class="muted"> ${list.length === 1 ? 'client' : 'clients'} ${words}</span></div></div>
    ${list.length ? html`<div class="card slist">${rows.map((c) => html`<div class="srow">
        <${StatIcon} name="clients" />
        <div class="grow"><b>${c.name}</b>
          <div class="muted">${c.n} ${c.n === 1 ? 'session' : 'sessions'} · ${c.first === c.last ? shortDate(c.first) : `${shortDate(c.first)} – ${shortDate(c.last)}`}</div></div>
      </div>`)}</div>${pager}` : html`<p class="empty">No clients ${words}.</p>`}`;
}

const CONNECTED = {
  ok: (a) => `${a} connected. Attendance will be filled in from your ${a} meetings.`,
  denied: (a) => `${a} was not connected: access was not allowed.`,
  scope: (a) => `${a} was not connected. When Google asks, tick the box to let Cradlewell see your Google Meet meetings.`,
  expired: (a) => `That took too long. Please connect ${a} again.`,
  failed: (a) => `${a} could not be connected. Please try again.`,
  off: (a) => `Connecting ${a} is not turned on yet. Ask the Cradlewell team.`,
};

// The expert's own Zoom or Google account (server/connect.mjs). On the Cradlewell calendar, the meeting link of every
// booking is made in it (and the family invited); on Cal.com, Cal.com makes the links there. Either way attendance is
// filled in from it. Only the app their meetings are on: Zoom for yoga, Google Meet for everything else. An app they
// already connected stays listed, so they can disconnect it.
function Connections({ conns, me, reload }) {
  const [leaving, setLeaving] = useState(null);
  if (!conns) return null;
  const own = me.calendar === 'own';
  const mine = own ? me.connectApp : me.app === APPS.zoom ? 'zoom' : me.app === APPS.meet ? 'meet' : me.connectApp;
  const apps = Object.keys(APPS).filter((a) => conns[a].connected || (a === mine && conns[a].ready))
    .sort((a, b) => (b === mine) - (a === mine));
  if (!apps.length) return null;
  const leave = async () => {
    try { await api('/api/expert/disconnect', { app: leaving }); toast(`${APPS[leaving]} disconnected.`); await reload(); } catch (x) { toast(x.message, true); }
    setLeaving(null);
  };
  const button = (a) => (a === 'meet' ? 'Google' : APPS[a]);
  return html`
    <h2 class="h2">${own ? 'Your meetings' : 'Attendance from your meetings'}</h2>
    <div class="card conns">
      <p class="muted">${own
        ? `Connect your ${mine === 'zoom' ? 'Zoom account' : 'Google account (Gmail)'}. When a family books you, we make the ${mine === 'zoom' ? 'Zoom meeting' : 'Google Meet link'} in it${mine === 'meet' ? ', send the family a calendar invite, and keep your busy times in Google Calendar free' : ''}. After each class we see who joined and mark attendance for you. Families get a meeting link only once you connect.`
        : `Connect the ${mine === 'zoom' ? 'Zoom account' : 'Google account (Gmail)'} your Cal.com uses: that is where your meeting links are made. After each class we see who joined and mark attendance for you. Read-only: we never start, change or record a meeting.`}</p>
      ${apps.map((a) => { const c = conns[a]; return html`<div class="conn">
        <div class="grow"><b>${APPS[a]}</b>
          <div class=${c.broken || (own && c.connected && !c.links) ? 'nolink' : 'muted'}>${c.broken ? 'Stopped working. Please connect again.'
            : own && c.connected && !c.links ? 'Connect again to let us make your meeting links.'
            : c.connected ? `Connected${c.account ? ` as ${c.account}` : ''}` : c.ready ? 'Not connected' : 'Not turned on yet'}</div></div>
        <div class="row nowrap">
          ${c.connected && html`<button class="btn2 danger" onClick=${() => setLeaving(a)}>Disconnect</button>`}
          ${c.ready && (!c.connected || c.broken || (own && !c.links)) && html`<a class="btn" href=${`/api/expert/connect/${a}`}>${c.connected ? 'Connect again' : `Connect ${button(a)}`}</a>`}
        </div>
      </div>`; })}
    </div>
    ${leaving && html`<${Ask} title=${`Disconnect ${APPS[leaving]}?`} text=${own
      ? `New bookings will get no meeting link, and attendance will no longer be filled in. Links already made and marks already made stay.`
      : `Attendance will no longer be filled in from your ${APPS[leaving]} meetings. Marks already made stay.`}
      no="Keep connected" yes="Disconnect" onYes=${leave} onNo=${() => setLeaving(null)} />`}`;
}

// "My times", laid out like Cal.com's availability page: Weekly hours (each day on or off, with one or more ranges)
// and Save. Days off are set by the Cradlewell team in the admin dashboard. On Cal.com: the same hours.
const FULL_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const calTime = (t, h24) => (h24 ? t : fmtTime(t).replace(' ', '').toLowerCase());
const STEPS = [15, 20, 30, 45, 60, 90, 120];
const mins = (n) => (n < 60 ? `${n} minutes` : n % 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : n === 60 ? '1 hour' : `${n / 60} hours`);
// Cal.com session lengths to pick from (and the one set now, if it is another).
const CAL_LENGTHS = [15, 20, 30, 45, 50, 60, 75, 90, 120];
const toM = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toT = (m) => (m >= 1440 ? '23:59' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const WEEK = [0, 1, 2, 3, 4, 5, 6];
// A time picker like Cal.com's: every 15 minutes, shown as 9:45am (a saved time off the quarter hours is offered too).
const QUARTERS = Array.from({ length: 96 }, (_, i) => toT(i * 15)).concat('23:59');
const TimePick = ({ value, label, onChange }) => html`<select class="in tin" aria-label=${label} value=${value} onChange=${(e) => onChange(e.target.value)}>
  ${(QUARTERS.includes(value) ? QUARTERS : [...QUARTERS, value].sort()).map((x) => html`<option value=${x}>${calTime(x)}</option>`)}</select>`;
const Plus = () => html`<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
const Copy = () => html`<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`;
const Cross = () => html`<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
const sameHours = (a, b) => JSON.stringify(WEEK.map((d) => a?.[d] ?? [])) === JSON.stringify(WEEK.map((d) => b?.[d] ?? []));

// A booked session in the day's list: the time, who, and Reschedule (the Change form, under it).
function BookedSlot({ x, h24, onMoved }) {
  const [open, setOpen] = useState(false);
  return html`<div class="tslot booked">
    <div class="row nowrap">
      <span class="dot bk" aria-hidden="true"></span><b>${calTime(x.start, h24)}</b>
      <span class="tw">${x.group ? `Group class · ${plural(x.people, 'person', 'people')}` : x.client || x.title}</span>
      <${Tog} button open=${open} label="Reschedule" shut="Close" ...${lockedChange(x, open)} onClick=${() => setOpen(!open)} />
    </div>
    ${open && html`<${SessionEdit} x=${x} sessionId=${x.sessionId} whole=${x.group} people=${x.people} what=${x.group ? 'class' : 'session'}
      reload=${() => onMoved(x.sessionId)} onClose=${() => setOpen(false)} />`}
  </div>`;
}

// Booked sessions a change would take the time away from (server/times.mjs answers 409 with them), each with
// Reschedule. A rescheduled one leaves the list; then the expert tries again.
function MoveFirst({ list, message, h24, onMoved }) {
  return html`<div class="movefirst" role="alert">
    <p><b>${message}</b></p>
    <div class="stack">${list.map((x) => html`<div><div class="muted small">${fmtDate(x.date)}</div><${BookedSlot} key=${x.sessionId} x=${x} h24=${h24} onMoved=${onMoved} /></div>`)}</div>
  </div>`;
}

// The Weekly hours rows. edit: {set(d, list), turn(d, on), addRange(d), editRange(d, i, k, v), copying, setCopying,
// applyCopy}; without edit the rows are read only.
function WeekRows({ hours, edit }) {
  return WEEK.map((d) => {
    const r = hours[d] ?? [], on = r.length > 0;
    if (!edit) return html`<div class="wkrow">
      <span class="switch"><input type="checkbox" checked=${on} disabled aria-label=${`${FULL_DAYS[d]}: ${on ? 'available' : 'unavailable'}`} /><span class="knob" aria-hidden="true"></span><b class="wkday">${FULL_DAYS[d]}</b></span>
      <div class="wkranges">${on ? r.map((x) => html`<div class="wkr"><span class="in ro tin">${calTime(x.start)}</span><span class="dash" aria-hidden="true">–</span><span class="in ro tin">${calTime(x.end)}</span></div>`) : html`<span class="muted wkoff">Unavailable</span>`}</div>
    </div>`;
    const { copying, setCopying } = edit;
    return html`<div class="wkrow">
      <label class="switch"><input type="checkbox" checked=${on} onChange=${(e) => edit.turn(d, e.target.checked)} /><span class="knob" aria-hidden="true"></span><b class="wkday">${FULL_DAYS[d]}</b></label>
      <div class="wkranges">${on ? r.map((x, i) => html`<div class="wkr">
          <${TimePick} label=${`${FULL_DAYS[d]} from`} value=${x.start} onChange=${(v) => edit.editRange(d, i, 'start', v)} />
          <span class="dash" aria-hidden="true">–</span>
          <${TimePick} label=${`${FULL_DAYS[d]} until`} value=${x.end} onChange=${(v) => edit.editRange(d, i, 'end', v)} />
          <button class="ib" aria-label=${`Remove ${calTime(x.start)} to ${calTime(x.end)} on ${FULL_DAYS[d]}`} onClick=${() => edit.set(d, r.filter((_, j) => j !== i))}><${Cross} /></button>
        </div>`) : html`<span class="muted wkoff">Unavailable</span>`}</div>
      <div class="wkact">
        <button class="ib box" aria-label=${`Add hours on ${FULL_DAYS[d]}`} title="Add hours" onClick=${() => edit.addRange(d)}><${Plus} /></button>
        <button class="ib box" aria-label=${`Copy ${FULL_DAYS[d]}'s hours to other days`} title="Copy to other days" aria-expanded=${copying?.from === d} onClick=${() => setCopying(copying?.from === d ? null : { from: d, to: new Set() })}><${Copy} /></button>
      </div>
      ${copying?.from === d && html`<div class="wkcopy" role="group" aria-label=${`Copy ${FULL_DAYS[d]}'s hours to`}>
        <b class="small">Copy times to</b>
        ${WEEK.filter((x) => x !== d).map((x) => html`<label class="ck"><input type="checkbox" checked=${copying.to.has(x)} onChange=${(e) => { const to = new Set(copying.to); if (e.target.checked) to.add(x); else to.delete(x); setCopying({ ...copying, to }); }} />${FULL_DAYS[x]}</label>`)}
        <div class="row"><button class="btn2 sm" onClick=${() => setCopying({ ...copying, to: new Set(WEEK.filter((x) => x !== d)) })}>Select all</button><span class="grow"></span>
          <button class="btn2 sm" onClick=${() => setCopying(null)}>Cancel</button><button class="btn sm" disabled=${!copying.to.size} onClick=${edit.applyCopy}>Apply</button></div>
      </div>`}
    </div>`;
  });
}

// The editing helpers for WeekRows, over a hours state.
function useWeekEdit(hours, setHours, onChange = () => {}) {
  const [copying, setCopying] = useState(null); // {from, to: Set}
  if (!hours) return null;
  const set = (d, list) => { setHours({ ...hours, [d]: list }); onChange(); };
  return {
    copying, setCopying, set,
    turn: (d, on) => set(d, on ? (WEEK.map((x) => hours[x]).find((x) => x?.length) ?? [{ start: '09:00', end: '17:00' }]).map((x) => ({ ...x })) : []),
    addRange: (d) => {
      const r = hours[d] ?? [], last = r.at(-1);
      const st = last ? Math.min(toM(last.end) + 60, 1380) : 540;
      set(d, [...r, { start: toT(st), end: toT(Math.min(st + 60, 1439)) }]);
    },
    editRange: (d, i, k, v) => set(d, (hours[d] ?? []).map((x, j) => (j === i ? { ...x, [k]: v } : x))),
    applyCopy: () => { const src = hours[copying.from] ?? []; const next = { ...hours }; for (const d of copying.to) next[d] = src.map((x) => ({ ...x })); setHours(next); setCopying(null); onChange(); },
  };
}

// Date overrides (the Cradlewell calendar), laid out like Cal.com's: each date with its own hours, or unavailable all
// day; it replaces that day's weekly hours. "Add an override" opens a month calendar to pick one or more dates and the
// hours for them. dates: [{date, unavailable, ranges}], sorted; hours: the weekly hours (new dates start with theirs).
const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const Pencil = () => html`<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M10.8 2.7a1.6 1.6 0 0 1 2.3 2.3L5.6 12.5 2.5 13.5l1-3.1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
const Bin = () => html`<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 8.5h6.6l.7-8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ovDate = (d) => { const x = new Date(`${d}T00:00:00Z`); return `${DAYS[x.getUTCDay()]}, ${x.getUTCDate()} ${FULL_MONTHS[x.getUTCMonth()]}`; };
const addDaysTo = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function DatesCard({ dates, setDates, hours, today }) {
  const [open, setOpen] = useState(null); // the dialog: {picked: [dates], unavailable, ranges}
  const rangesFor = (d) => { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return (hours?.[w]?.length ? hours[w] : [{ start: '09:00', end: '17:00' }]).map((x) => ({ ...x })); };
  const save = (o) => {
    const picked = new Set(o.picked);
    setDates([...dates.filter((x) => !picked.has(x.date)), ...o.picked.map((date) => ({ date, unavailable: o.unavailable, ranges: o.unavailable ? [] : o.ranges.map((x) => ({ ...x })) }))]
      .sort((a, b) => a.date.localeCompare(b.date)));
    setOpen(null);
  };
  return html`<section class="card wk" aria-labelledby="dt-h">
    <header class="wkhead row"><div class="grow"><h2 id="dt-h">Date overrides</h2><p class="muted">Add dates when your availability changes from your daily hours.</p></div></header>
    ${dates.map((o) => html`<div class="ovrow" key=${o.date}>
      <div class="grow"><b>${ovDate(o.date)}</b><div class="muted small">${o.unavailable ? 'Unavailable all day' : o.ranges.map((r) => `${calTime(r.start)} – ${calTime(r.end)}`).join(', ')}</div></div>
      <button class="ib box" aria-label=${`Change ${ovDate(o.date)}`} title="Edit" onClick=${() => setOpen({ picked: [o.date], unavailable: o.unavailable, ranges: o.unavailable ? rangesFor(o.date) : o.ranges.map((x) => ({ ...x })), editing: true })}><${Pencil} /></button>
      <button class="ib box del" aria-label=${`Delete ${ovDate(o.date)}`} title="Delete" onClick=${() => setDates(dates.filter((x) => x.date !== o.date))}><${Bin} /></button>
    </div>`)}
    <div class="wkpad"><button class="btn2" onClick=${() => setOpen({ picked: [], unavailable: false, ranges: [{ start: '09:00', end: '17:00' }] })}><${Plus} /> Add an override</button></div>
    ${open && html`<${OverrideDialog} init=${open} today=${today} taken=${dates.map((x) => x.date)} rangesFor=${rangesFor} onSave=${save} onClose=${() => setOpen(null)} />`}
  </section>`;
}

// The Add an override dialog: a month calendar (pick one or more dates) and "Which hours are you free?".
function OverrideDialog({ init, today, taken, rangesFor, onSave, onClose }) {
  const ref = useRef();
  const [o, setO] = useState(init);
  const [ym, setYm] = useState((init.picked[0] ?? today).slice(0, 7));
  useEffect(() => { ref.current.showModal(); }, []);
  const last = addDaysTo(today, 365);
  const [y, m] = ym.split('-').map(Number);
  const first = `${ym}-01`, startDow = new Date(`${first}T00:00:00Z`).getUTCDay();
  const inMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [...Array(startDow).fill(null), ...Array.from({ length: inMonth }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`)];
  const move = (n) => { const x = new Date(Date.UTC(y, m - 1 + n, 1)); setYm(x.toISOString().slice(0, 7)); };
  const toggle = (d) => {
    const picked = o.picked.includes(d) ? o.picked.filter((x) => x !== d) : [...o.picked, d].sort();
    // The first date picked brings its weekday's hours, as Cal.com does.
    setO({ ...o, picked, ...(!o.picked.length && picked.length && !o.editing && { ranges: rangesFor(d) }) });
  };
  const setRange = (i, k, v) => setO({ ...o, ranges: o.ranges.map((x, j) => (j === i ? { ...x, [k]: v } : x)) });
  const addRange = () => { const l = o.ranges.at(-1), st = l ? Math.min(toM(l.end) + 60, 1380) : 540; setO({ ...o, ranges: [...o.ranges, { start: toT(st), end: toT(Math.min(st + 60, 1439)) }] }); };
  const bad = !o.unavailable && (!o.ranges.length || o.ranges.some((r) => toM(r.end) <= toM(r.start)));
  return html`<dialog class="ask ovdlg" ref=${ref} aria-labelledby="ovd-t" onCancel=${(e) => { e.preventDefault(); onClose(); }}>
    <h2 id="ovd-t">Select the dates to override</h2>
    <div class="ovbody">
      <div class="ovcal">
        <div class="row ovmonth"><b class="grow">${FULL_MONTHS[m - 1]} <span class="muted">${y}</span></b>
          <button class="ib box" aria-label="Previous month" disabled=${ym <= today.slice(0, 7)} onClick=${() => move(-1)}>‹</button>
          <button class="ib box" aria-label="Next month" disabled=${ym >= last.slice(0, 7)} onClick=${() => move(1)}>›</button></div>
        <div class="ovgrid" role="group" aria-label=${`${FULL_MONTHS[m - 1]} ${y}`}>
          ${DAYS.map((d) => html`<span class="ovwd">${d.toUpperCase()}</span>`)}
          ${cells.map((d) => (!d ? html`<span></span>` : html`<button class=${`ovday${o.picked.includes(d) ? ' on' : ''}${taken.includes(d) && !o.picked.includes(d) ? ' has' : ''}`}
            disabled=${d < today || d > last} aria-pressed=${o.picked.includes(d)} aria-label=${ovDate(d)} onClick=${() => toggle(d)}>${Number(d.slice(8))}</button>`))}
        </div>
      </div>
      ${o.picked.length > 0 && html`<div class="ovhours">
        <b>Which hours are you free?</b>
        ${!o.unavailable ? html`<div class="wkranges">${o.ranges.map((r, i) => html`<div class="wkr">
            <${TimePick} label="From" value=${r.start} onChange=${(v) => setRange(i, 'start', v)} />
            <span class="dash" aria-hidden="true">–</span>
            <${TimePick} label="Until" value=${r.end} onChange=${(v) => setRange(i, 'end', v)} />
            ${o.ranges.length > 1 ? html`<button class="ib" aria-label=${`Remove ${calTime(r.start)} to ${calTime(r.end)}`} onClick=${() => setO({ ...o, ranges: o.ranges.filter((_, j) => j !== i) })}><${Cross} /></button>`
              : html`<button class="ib box" aria-label="Add hours" title="Add hours" onClick=${addRange}><${Plus} /></button>`}
          </div>`)}${o.ranges.length > 1 && html`<div><button class="ib box" aria-label="Add hours" title="Add hours" onClick=${addRange}><${Plus} /></button></div>`}</div>`
          : html`<p class="muted small">You will not be available on ${o.picked.length === 1 ? 'this date' : 'these dates'}.</p>`}
        <label class="switch"><input type="checkbox" checked=${o.unavailable} onChange=${(e) => setO({ ...o, unavailable: e.target.checked })} /><span class="knob" aria-hidden="true"></span>Mark unavailable (All day)</label>
      </div>`}
    </div>
    <div class="row end">
      <button class="btn2" onClick=${onClose}>Close</button>
      <button class="btn" disabled=${!o.picked.length || bad} onClick=${() => onSave(o)}>${o.editing ? 'Save override' : o.picked.length > 1 ? `Add ${o.picked.length} overrides` : 'Add override'}</button>
    </div>
  </dialog>`;
}

// A yoga class the new hours take a time from (6:30 pm no longer in Monday's hours): move it to a time in the new
// hours? The class then runs at that time on every class day, her hours on those days follow, and the classes booked
// at the old time move too. list: [{id, name, from, options, booked, people}].
function MoveClassAsk({ list, busy, onNo, onYes }) {
  const ref = useRef();
  const [pick, setPick] = useState(() => Object.fromEntries(list.map((c) => [`${c.id}|${c.from}`, c.options[0]])));
  useEffect(() => { ref.current.showModal(); }, []);
  return html`<dialog class="ask mvask" ref=${ref} aria-labelledby="mv-t" onCancel=${(e) => { e.preventDefault(); onNo(); }}>
    <h2 id="mv-t">${list.length === 1 ? `Move your ${list[0].name} class?` : 'Move your yoga classes?'}</h2>
    ${list.map((c) => { const k = `${c.id}|${c.from}`; return html`<div class="mvone">
      <p><b>${c.name}</b> at ${fmtTime(c.from)} is no longer in your hours.</p>
      <label class="lab">Move it to
        <select class="in" value=${pick[k]} onChange=${(e) => setPick({ ...pick, [k]: e.target.value })}>${c.options.map((o) => html`<option value=${o}>${fmtTime(o)}</option>`)}</select></label>
      ${c.people > 0 && html`<p class="small">${plural(c.booked, 'booked class', 'booked classes')} (${plural(c.people, 'booking')}) at ${fmtTime(c.from)} move to ${fmtTime(pick[k])} too. Families see the new time in the app.</p>`}
    </div>`; })}
    <p class="muted small">The class moves on every class day (Monday to Friday), and your hours on those days are changed to match.</p>
    <div class="row end">
      <button class="btn2" onClick=${onNo}>Keep my hours</button>
      <button class="btn" disabled=${busy} onClick=${() => onYes(list.map((c) => ({ id: c.id, from: c.from, to: pick[`${c.id}|${c.from}`] })))}>${busy ? 'Moving…' : list.length === 1 ? 'Move class and save' : 'Move classes and save'}</button>
    </div>
  </dialog>`;
}

const weekCard = (rows, sub) => html`<section class="card wk" aria-labelledby="wk-h">
  <header class="wkhead"><h2 id="wk-h">Weekly hours</h2><p class="muted">${sub}</p></header>${rows}</section>`;

// ---------- Messages: chat with active clients (server/messages.mjs) ----------
// The client list (a name search on top; unread counts) and the chat with the one picked. On a phone, one at a time.
// The list is read again every 15 seconds and the open chat every 4, so the family's answers show without reloading.
const hhmm = (ms) => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).toUpperCase();
const istDay = (ms) => new Date(ms + 330 * 60e3).toISOString().slice(0, 10);
// pick: a client opened from the message button on one of their sessions (#messages/<client id>): opened at once, and
// listed even when their session is another day.
function Messages({ reloadCount, pick }) {
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(pick || null); // the client picked
  const loadList = useCallback(() => api(`/api/expert/messages${pick ? `?c=${encodeURIComponent(pick)}` : ''}`)
    .then((d) => { setList(d); setErr(''); }, (x) => setErr(x.message)), []);
  useEffect(() => {
    loadList();
    const t = setInterval(() => { if (document.visibilityState === 'visible') loadList(); }, 15e3);
    return () => clearInterval(t);
  }, []);
  if (!list) return err ? html`<p class="err" role="alert">${err}</p>` : html`<p class="muted">Loading…</p>`;
  if (!list.on) return html`<p class="empty">Messages are not available yet: the Cradlewell server has not set up chat in the database.</p>`;
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = list.clients.filter((c) => words.every((w) => c.name.toLowerCase().includes(w)));
  const cur = open && list.clients.find((c) => c.id === open);
  const today = istDay(Date.now());
  const when = (c) => (c.last ? (istDay(c.last.atMs) === today ? hhmm(c.last.atMs) : shortDate(istDay(c.last.atMs))) : '');
  return html`<div class=${`msgs${cur ? ' picked' : ''}`}>
    <aside class="card mlist" aria-label="Clients">
      <div class="msearch"><input class="in" type="search" placeholder="Search by name" aria-label="Search clients by name" value=${q} onInput=${(e) => setQ(e.target.value)} /></div>
      ${!list.clients.length ? html`<p class="empty mpad">No clients with a session today. They show here on the day of their session.</p>`
        : !shown.length ? html`<p class="empty mpad">No client named "${q.trim()}".</p>`
          : html`<ul role="list">${shown.map((c) => html`<li><button class=${`mrow${c.id === open ? ' on' : ''}`} aria-current=${c.id === open ? 'true' : undefined} onClick=${() => setOpen(c.id)}>
            <span class="av">${initials(c.name)}</span>
            <span class="mtext"><span class="mtop"><b>${c.name}</b><span class="mwhen">${when(c)}</span>
              ${c.unread > 0 && html`<span class="badge" aria-label=${`${c.unread} unread`}>${c.unread > 99 ? '99+' : c.unread}</span>`}</span>
              ${c.last && html`<span class=${`mprev${c.unread > 0 ? ' new' : ''}`}>${c.last.mine ? 'You: ' : ''}${c.last.text}</span>`}</span>
          </button></li>`)}</ul>`}
    </aside>
    ${cur ? html`<${Chat} key=${cur.id} c=${cur} back=${() => setOpen(null)} onRead=${() => { loadList(); reloadCount(); }} />`
      : html`<section class="card mthread mnone"><p class="muted">Pick a client to see your messages.</p></section>`}
  </div>`;
}

// The ticks on the expert's own messages, as in the Cradlewell app: one grey tick sent (the family's app is not open),
// two grey ticks delivered (it reached their app), two green ticks seen (they opened the chat).
const TICKS = {
  sent: [html`<path d="M20 6 9 17l-5-5" />`, 'Sent'],
  delivered: [html`<path d="M18 6 7 17l-5-5" /><path d="m22 10-7.5 7.5L13 16" />`, 'Delivered'],
  read: [html`<path d="M18 6 7 17l-5-5" /><path d="m22 10-7.5 7.5L13 16" />`, 'Seen'],
};
const Ticks = ({ status }) => {
  const [d, label] = TICKS[status] ?? TICKS.sent;
  return html`<span class=${`tick ${status}`} role="img" aria-label=${label} title=${label}><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round">${d}</svg></span>`;
};

const FILE_MAX = 10 * 1024 * 1024;
const fileSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
// A photo shows in the chat (click: full size in a new tab); a PDF or Word file as its name and size.
const FileBit = ({ f }) => (f.type.startsWith('image/')
  ? html`<a class="bimg" href=${f.url} target="_blank" rel="noopener"><img src=${f.url} alt=${f.name} loading="lazy" /></a>`
  : html`<a class="bfile" href=${f.url} target="_blank" rel="noopener"><span class="fico"><${Ico} d=${ICONS.doc} /></span>
    <span class="fname"><b>${f.name}</b><span>${f.type === 'application/pdf' ? 'PDF' : 'Word'} · ${fileSize(f.size)}</span></span></a>`);

function Chat({ c, back, onRead }) {
  const [msgs, setMsgs] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const end = useRef(null);
  const last = useRef(0);
  const load = useCallback(async () => {
    try {
      const d = await api(`/api/expert/messages/thread?c=${encodeURIComponent(c.id)}`);
      setMsgs(d.messages); setErr('');
      const top = d.messages.at(-1)?.id ?? 0;
      if (top !== last.current) { last.current = top; requestAnimationFrame(() => end.current?.scrollIntoView({ block: 'end' })); }
    } catch (x) { setErr(x.message); }
  }, [c.id]);
  useEffect(() => {
    load().then(() => { if (c.unread) onRead(); });
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 4e3);
    return () => clearInterval(t);
  }, [c.id]);
  const sendIt = async (e) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try { await api('/api/expert/messages/send', { customerId: c.id, text: body }); setText(''); await load(); onRead(); } catch (x) { toast(x.message, true); }
    setBusy(false);
  };
  const keys = (e) => { if (e.key === 'Enter' && !e.shiftKey) sendIt(e); };
  // Attach: a photo, PDF or Word file, sent as it is (the server checks what it really is).
  const picker = useRef(null);
  const attach = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy) return;
    if (file.size > FILE_MAX) return toast('Files can be up to 10 MB.', true);
    setBusy(true);
    try {
      const r = await fetch(`/api/expert/messages/file?c=${encodeURIComponent(c.id)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) location.reload();
      if (!r.ok) throw new Error(j.error || 'The file could not be sent. Please try again.');
      await load(); onRead();
    } catch (x) { toast(x.message, true); }
    setBusy(false);
  };
  let day = '';
  return html`<section class="card mthread" aria-label=${`Messages with ${c.name}`}>
    <header class="mhead">
      <button class="ib mback" aria-label="Back to clients" onClick=${back}>‹</button>
      <span class="av">${initials(c.name)}</span>
      <div class="grow"><b>${c.name}</b>${c.next && html`<span class="muted">${c.next.date === istDay(Date.now()) ? 'Session today' : `Next session ${shortDate(c.next.date)}`} · ${fmtTime(c.next.start)}</span>`}</div>
    </header>
    <div class="mbody" aria-live="polite">
      ${err && html`<p class="err" role="alert">${err}</p>`}
      ${!msgs ? html`<p class="muted">Loading…</p>` : !msgs.length ? html`<p class="empty">No messages yet. Say hello to ${c.name.split(' ')[0]}.</p>`
        : msgs.map((m) => {
          const d = istDay(m.atMs), divider = d !== day && html`<div class="mday">${d === istDay(Date.now()) ? 'Today' : longDate(d)}</div>`;
          day = d;
          return html`${divider}<div class=${`bub${m.mine ? ' mine' : ''}${m.deleted ? ' gone' : ''}${m.file?.type.startsWith('image/') ? ' pic' : ''}`}>
            ${m.file ? html`<${FileBit} f=${m.file} />` : html`<span class="btext">${m.text}</span>`}
            <span class="bmeta">${m.edited && !m.deleted ? 'Edited · ' : ''}${hhmm(m.atMs)}${m.mine && !m.deleted && html`<${Ticks} status=${m.status} />`}</span>
          </div>`;
        })}
      <div ref=${end}></div>
    </div>
    <form class="msend" onSubmit=${sendIt}>
      <input ref=${picker} type="file" hidden accept=".jpg,.jpeg,.png,.webp,.pdf,.doc,.docx,image/jpeg,image/png,image/webp,application/pdf" onChange=${attach} />
      <button type="button" class="ib box" aria-label="Attach a photo or document" title="Attach a photo, PDF or Word file (up to 10 MB)" disabled=${busy} onClick=${() => picker.current?.click()}><${Ico} d=${ICONS.clip} /></button>
      <textarea class="in" rows="1" maxlength="1000" placeholder=${`Message ${c.name.split(' ')[0]}`} aria-label="Message" value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${keys}></textarea>
      <button class="btn" disabled=${busy || !text.trim()}>${busy ? 'Sending…' : 'Send'}</button>
    </form>
    <p class="mnote small muted">Photos, PDF or Word files up to 10 MB. Everything is deleted after 48 hours.</p>
  </section>`;
}

function Times() {
  const [t, setT] = useState(null);
  const [err, setErr] = useState('');
  const [hours, setHours] = useState(null); // the page's copy, saved with Save
  const [step, setStep] = useState(60);
  const [ovs, setOvs] = useState([]); // Cal.com date overrides: not shown, sent back as they are so a save keeps them
  const [dates, setDates] = useState([]); // specific dates (the Cradlewell calendar), the page's copy
  const [len, setLen] = useState(null); // Cal.com session length (minutes), the page's copy
  const [busy, setBusy] = useState(false);
  const [clash, setClash] = useState(null); // {message, list}
  const [moveAsk, setMoveAsk] = useState(null); // yoga classes the new hours take a time from: [{id, name, from, options, booked, people}]
  const load = (fresh) => api(`/api/expert/times${fresh ? '?fresh=1' : ''}`).then((x) => {
    setT(x); setHours(x.hours ?? null); setStep(x.step ?? 60); setOvs(x.overrides ?? []); setDates(x.dates ?? []); setLen(x.event?.length ?? null); setErr('');
  }, (x) => setErr(x.message));
  useEffect(() => { load(); }, []);
  useEffect(() => { // On Cal.com: back from changing the hours there, read them again
    if (t?.calendar !== 'cal') return undefined;
    const back = () => { if (document.visibilityState === 'visible') load(true); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [t?.calendar]);
  const edit = useWeekEdit(hours, setHours, () => setClash(null));
  if (!t) return err ? html`<p class="err" role="alert">${err}</p>` : html`<p class="muted">Loading…</p>`;
  const run = async (fn, done) => {
    setBusy(true); setClash(null);
    try { const r = await fn(); toast(typeof done === 'function' ? done(r) : done); setMoveAsk(null); await load(); }
    catch (x) {
      if (x.yoga?.length && x.yoga.every((y) => y.options.length)) setMoveAsk(x.yoga); // ask where to move the class
      else if (x.conflicts) setClash({ message: x.message, list: x.conflicts }); else toast(x.message, true);
    }
    setBusy(false);
  };
  const saveBar = (dirty, onSave, onUndo, left) => html`<div class="wkbar"><span class="muted">${dirty ? 'Unsaved changes' : left}</span>
    ${dirty && html`<button class="btn2" disabled=${busy} onClick=${onUndo}>Undo</button>`}
    <button class="btn" disabled=${!dirty || busy} onClick=${onSave}>${busy ? 'Saving…' : 'Save'}</button></div>`;
  // Booked sessions in the way of a save: each one moved drops off the list.
  const moved = async (id) => { setClash((c) => (c && c.list.length > 1 ? { ...c, list: c.list.filter((x) => x.sessionId !== id) } : null)); await load(); };
  const clashList = clash && html`<${MoveFirst} list=${clash.list} message=${clash.message} h24=${false} onMoved=${moved} />`;

  // On HashCal: the weekly times of their booking page, read only (changed in HashCal).
  if (t.provider === 'hashcal') {
    return html`<div class="wkbar"><span class="muted">From your HashCal booking page${t.length ? ` · ${t.length}-minute sessions` : ''}</span><a class="btn2" href="https://cal.hashboard.in/" target="_blank" rel="noopener noreferrer">Edit in HashCal</a></div>
      <div class="wkpage one"><div class="stack">
        ${weekCard(t.error ? html`<p class="err wkpad" role="alert">${t.error}</p>` : html`<${WeekRows} hours=${t.hours} />`, 'The times you are available each day')}
      </div></div>`;
  }

  // On Cal.com without a key (the Cradlewell team saves each expert's key in the admin dashboard): the hours their free times show, read only.
  if (t.calendar === 'cal' && !t.editable) {
    return html`<div class="wkbar"><span class="muted">From your Cal.com account</span><a class="btn2" href="https://app.cal.com/availability" target="_blank" rel="noopener noreferrer">Edit in Cal.com</a></div>
      <div class="wkpage one"><div class="stack">
        ${weekCard(t.error ? html`<p class="err wkpad" role="alert">${t.error}</p>` : html`<${WeekRows} hours=${t.hours} />`, 'The times you are available each day')}
      </div></div>`;
  }

  // On Cal.com with a key: their Cal.com schedule, changed here and saved to Cal.com.
  if (t.calendar === 'cal') {
    const dirty = !sameHours(hours, t.hours) || JSON.stringify(ovs) !== JSON.stringify(t.overrides) || len !== (t.event?.length ?? null);
    const save = () => run(() => api('/api/expert/times', { hours, overrides: ovs, ...(len && { length: len }) }), 'Saved to Cal.com. Families can book you in these hours.');
    const lengths = [...new Set([...CAL_LENGTHS, ...(t.event?.length ? [t.event.length] : [])])].sort((a, b) => a - b);
    return html`${saveBar(dirty, save, () => { setHours(t.hours); setOvs(t.overrides); setLen(t.event?.length ?? null); setClash(null); }, '')}
      ${clashList}
      <div class=${`wkpage${len ? '' : ' one'}`}><div class="stack">
        ${weekCard(html`<${WeekRows} hours=${hours} edit=${edit} />`, 'Set the times you are available each day')}
      </div>
      ${len && html`<aside class="wkside"><label class="lab">Session length
          <select class="in" value=${len} onChange=${(e) => setLen(Number(e.target.value))}>${lengths.map((n) => html`<option value=${n}>${mins(n)}</option>`)}</select></label></aside>`}</div>`;
  }

  // The Cradlewell calendar: weekly hours and specific dates become start times.
  const dirty = !sameHours(hours, t.hours) || step !== t.step || JSON.stringify(dates) !== JSON.stringify(t.dates ?? []);
  const saved = (r) => (r?.moved?.length ? `Saved. ${r.moved.map((m) => `${m.name} now at ${fmtTime(m.to)}${m.people ? ` (${plural(m.people, 'booking')} moved)` : ''}`).join('; ')}.` : 'Saved. Families can book you in these hours.');
  const save = (moveClasses) => run(() => api('/api/expert/times', { hours, step, dates, ...(moveClasses && { moveClasses }) }), saved);
  return html`
    ${saveBar(dirty, () => save(), () => { setHours(t.hours); setStep(t.step); setDates(t.dates ?? []); setClash(null); }, '')}
    ${clashList}
    ${moveAsk && html`<${MoveClassAsk} list=${moveAsk} busy=${busy} onNo=${() => setMoveAsk(null)} onYes=${(moves) => save(moves)} />`}
    <div class="wkpage">
      <div class="stack">
        ${weekCard(html`<${WeekRows} hours=${hours} edit=${edit} />`, 'Set the times you are available each day')}
        <${DatesCard} dates=${dates} setDates=${(d) => { setDates(d); setClash(null); }} hours=${hours} today=${t.today} />
      </div>
      <aside class="wkside">
        <label class="lab">Session length
          <select class="in" value=${step} onChange=${(e) => setStep(Number(e.target.value))}>${STEPS.map((n) => html`<option value=${n}>${n < 60 ? `${n} minutes` : n === 60 ? '1 hour' : `${n / 60} hours`}</option>`)}</select>
          <span class="muted small">Families can start a session every ${step} minutes within your hours.</span></label>
      </aside>
    </div>
`;
}

const counts = (c) => `${c.present} came · ${c.absent} absent`;

// The meeting apps attendance can be filled in from (server/autoatt.mjs).
const APPS = { zoom: 'Zoom', meet: 'Google Meet' };

// A group class on Today. Before it ends: how many booked and the meeting link. Once it has ended (Today
// only): the counts, and a button that opens everyone who booked, with who came.
function ClassList({ list, today, reload, empty }) {
  const [isOpen_, toggle] = useOpen();
  const [editing, flipEdit] = useOpen();
  if (!list?.length) return html`<p class="empty">${empty}</p>`;
  return html`<div class="stack">${list.map((c) => {
    const booked = c.booked ?? c.people?.length ?? 0;
    if (!(c.ended && c.people)) return html`<div class="card item timed"><${Slot} x=${c} today=${today} /><div class="body stack">
      <div class="row crow"><div class="grow"><b>${c.title}</b></div>
        <div class="smid"><b>${booked}</b><span class="muted">${booked === 1 ? 'client' : 'clients'}</span></div>
        <div class="row cact"><${LinkButtons} link=${c.link} ended=${c.ended} />
        ${c.sessionId && html`<button class="btn2" ...${lockedChange(c, editing(c.key))} aria-expanded=${editing(c.key)} onClick=${() => flipEdit(c.key)}>${editing(c.key) ? 'Close' : 'Reschedule'}</button>`}</div></div>
      ${c.date === today && c.sessionId && html`<${ShareLink} key=${c.key} c=${c} booked=${booked} reload=${reload} />`}
      ${editing(c.key) && html`<${SessionEdit} x=${c} sessionId=${c.sessionId} whole people=${booked} what="class" reload=${reload} onClose=${() => flipEdit(c.key)} />`}</div></div>`;
    const isOpen = isOpen_(c.key);
    return html`<section class="card item timed" aria-label=${`${c.title}, ${when(c, today)}`}><${Slot} x=${c} today=${today} /><div class="body stack">
      <div class="row"><div class="grow"><b>${c.title}</b><div class="stats"><span class="chip grey">Ended</span>
          <span><b>${booked}</b> booked</span><span class="came"><b>${c.counts.present}</b> present</span>
          <span class="miss"><b>${c.counts.absent}</b> absent</span></div></div>
        <button class="btn2" aria-expanded=${isOpen} onClick=${() => toggle(c.key)}>${isOpen ? 'Hide' : 'See who came'}</button></div>
      ${isOpen && html`<${People} people=${c.people} reload=${reload} simple />`}
    </div></section>`;
  })}</div>`;
}

// Today's group class: the expert pastes the meeting link (a few minutes before the start: yoga on their own Zoom),
// confirms, and it goes to everyone booked. Their Join session in the Cradlewell app then opens it, and Join now
// there marks them present (joined: how many so far). Shared already: Change link.
function ShareLink({ c, booked, reload }) {
  const [open, setOpen] = useState(!c.link?.ok);
  const [url, setUrl] = useState('');
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState('');
  const people = plural(booked, 'person', 'people');
  const check = (e) => {
    e.preventDefault(); setErr('');
    if (!/^https:\/\/\S+$/.test(url.trim())) return setErr('Paste the whole meeting link, starting with https://');
    setAsking(true);
  };
  const share = async () => {
    try {
      await api('/api/expert/class/link', { sessionId: c.sessionId, meetUrl: url.trim() });
      toast(`Link shared with ${people}.`);
      setAsking(false); setOpen(false); setUrl(''); await reload();
    } catch (x) { setAsking(false); setErr(x.message); }
  };
  if (c.link?.ok && !open) {
    return html`<div class="row sharebox"><span class="chip green">Link shared</span>
      <span class="muted grow">${c.joined ?? 0} of ${booked} joined</span>
      <button class="btn2 sm" onClick=${() => setOpen(true)}>Change link</button></div>`;
  }
  return html`<form class="sharebox stack" onSubmit=${check}>
    <div class="row">
      <label class="lab grow">Meeting link for everyone booked
        <input class="in" type="url" inputmode="url" autocomplete="off" placeholder="Paste the Zoom or Google Meet link" value=${url} onInput=${(e) => setUrl(e.target.value)} /></label>
      <div class="row sharebtns"><button class="btn">Share link</button>${c.link?.ok && html`<button class="btn2" type="button" onClick=${() => { setOpen(false); setErr(''); }}>Cancel</button>`}</div>
    </div>
    ${err && html`<p class="err" role="alert">${err}</p>`}
    ${asking && html`<${Ask} title=${`Share this link with ${people}?`} good no="Not yet" yes="Share link" onNo=${() => setAsking(false)} onYes=${share}
      text=${html`<span class="sharelink">${url.trim()}</span>Everyone booked into ${c.title} can join with it from the Cradlewell app.`} />`}
  </form>`;
}

// The message button next to a 1-to-1 client's name (Today, Upcoming): opens the chat with them on the Messages tab.
const MsgBtn = ({ x }) => x.clientId && html`<button class="msgbtn" aria-label=${`Message ${x.client}`} title=${`Message ${x.client}`}
  onClick=${() => { location.hash = `messages/${x.clientId}`; }}><${Ico} d=${ICONS.msg} /></button>`;

function OneList({ list, today, reload, empty }) {
  const [editing, flipEdit] = useOpen();
  if (!list?.length) return html`<p class="empty">${empty}</p>`;
  // One line of labelled fields after the time: name, session, then whether they came (or, before the session ends,
  // the meeting link).
  const field = (label, value) => html`<div class="field"><span class="flabel">${label}</span><span class="fvalue">${value}</span></div>`;
  return html`<div class="stack">${list.map((s) => html`<div class="card item timed"><${Slot} x=${s} today=${today} /><div class="body stack">
    <div class="fields1">
      ${field('Name', html`<span class="namemsg"><b>${s.client}</b><${MsgBtn} x=${s} /></span>`)}
      ${field('Session', sessNo(s))}
      ${s.ended
        ? field('Came?', html`<${Attendance} p=${{ sessionId: s.id, name: s.client, att: s.att, attBy: s.attBy }} reload=${reload} simple />`)
        : field('Meeting', html`<div class="row"><${LinkButtons} link=${s.link} ended=${s.ended} /><button class="btn2" ...${lockedChange(s, editing(s.id))} aria-expanded=${editing(s.id)} onClick=${() => flipEdit(s.id)}>${editing(s.id) ? 'Close' : 'Reschedule'}</button></div>`)}
    </div>
    ${editing(s.id) && html`<${SessionEdit} x=${s} sessionId=${s.id} what="session" reload=${reload} onClose=${() => flipEdit(s.id)} />`}</div></div>`)}</div>`;
}

// Upcoming classes or 1-to-1 sessions as a table: when (and how soon), what, how many booked, and the meeting link.
// Date and time in their own columns; on a phone the time goes back under the date.
const DateTime = ({ x, date }) => html`<td class="nw">${date}<span class="hint m-only">${fmtTime(x.start)} – ${fmtTime(x.end)}</span></td><td class="nw d-only">${fmtTime(x.start)} – ${fmtTime(x.end)}</td>`;
function Upcoming({ kind, list, today, reload, reset, empty }) {
  const pager = usePager(list ?? [], reset);
  const [editing, flipEdit] = useOpen();
  if (!list?.length) return html`<p class="empty">${empty}</p>`;
  const group = kind === 'group';
  return html`<div class="scroll"><table class=${`t done stackm${group ? '' : ' tight'}`}>
    <thead><tr><th scope="col">Date</th><th scope="col" class="d-only">Time</th><th scope="col">${group ? 'Class' : 'Client'}</th>${group ? html`<th scope="col" class="num">Booked</th>` : html`<th scope="col">Session</th>`}<th scope="col" class=${group ? 'gapl' : ''}>Meeting</th><th scope="col"><span class="sr">Reschedule</span></th></tr></thead>
    <tbody>${pager.rows.map((x) => {
      const k = group ? x.key : x.id, booked = x.booked ?? x.people?.length ?? 0, on = editing(k);
      return html`<tr class=${on ? 'open' : ''}>
        <${DateTime} x=${x} date=${html`<b>${fmtDate(x.date)}</b>`} />
        ${group
          ? html`<td><b>${x.title}</b><span class="hint m-only">${plural(booked, 'person', 'people')} booked</span></td><td class="num d-only">${booked}</td>`
          : html`<td class="nw"><span class="namemsg"><b>${x.client}</b><${MsgBtn} x=${x} /></span></td><${SessCell} x=${x} />`}
        <td class=${group ? 'gapl' : ''}><${LinkSmall} link=${x.link} /></td>
        <td class="nw end"><${Tog} button open=${on} label="Reschedule" shut="Close" ...${lockedChange(x, on)} onClick=${() => flipEdit(k)} /></td>
      </tr>
      ${on && html`<tr class="detail"><td colspan="6">
        <${SessionEdit} x=${x} sessionId=${group ? x.sessionId : x.id} whole=${group} people=${booked} what=${group ? 'class' : 'session'} reload=${reload} onClose=${() => flipEdit(k)} /></td></tr>`}`;
    })}</tbody></table></div>${pager.bar}`;
}

// Move a session to another date or start time. whole: a group class, for everyone booked into it. The end follows
// from the session's own length (the server works it out too) and the meeting link stays. It is closed with the
// button that opened it (Reschedule / Close).
// The change goes into the Cradlewell app; the Cradlewell team sees it in the admin dashboard (Expert changes).
function SessionEdit({ x, sessionId, whole = false, people = 1, what, reload, onClose }) {
  const [f, setF] = useState({ date: x.date, start: x.start });
  const mins = Math.max(toM(x.end) - toM(x.start), 15), endM = f.start ? toM(f.start) + mins : 0;
  const ends = !f.start ? '' : endM >= 24 * 60 ? 'Too late: it would end after midnight.' : `Ends at ${fmtTime(toT(endM))} (${mins} min).`;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const forAll = whole && people > 1 ? ` for ${people} people` : '';
  const Cap = what[0].toUpperCase() + what.slice(1);
  const save = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const r = await api('/api/expert/session/change', { sessionId, whole, ...f });
      toast(r.same ? 'Nothing to change.' : `${Cap} changed${forAll}.`);
      onClose(); await reload();
    } catch (x2) { setErr(x2.message); setBusy(false); }
  };
  return html`<form class="edit stack" onSubmit=${save}>
      ${forAll && html`<p class="muted">What you change here is for all ${people} people booked into this class.</p>`}
      <div class="fields">
        <label class="lab">Date<input class="in" type="date" required value=${f.date} onInput=${set('date')} /></label>
        <label class="lab">Starts<input class="in" type="time" required value=${f.start} onInput=${set('start')} /></label>
        <button class="btn" disabled=${busy}>${busy ? 'Saving…' : 'Save changes'}</button>
      </div>
      ${ends && html`<p class="muted small">${ends}</p>`}
      ${err && html`<p class="err" role="alert">${err}</p>`}
    </form>`;
}


// A meeting link in a table row: open it, or say there is none.
function LinkSmall({ link }) {
  if (link?.ok) {
    return html`<div class="row nowrap"><a class="btn sm" href=${link.url} target="_blank" rel="noopener noreferrer">${link.app === 'Link' ? 'Open link' : `Open ${link.app}`}</a></div>`;
  }
  return html`<div class="row"><span class="nolink">${link?.url ? 'No video link in the Cal.com booking' : 'No meeting link yet'}</span>
    ${link?.url && html`<a class="btn2 sm" href=${link.url} target="_blank" rel="noopener noreferrer">Open booking</a>`}</div>`;
}

// Present / absent for one person, as it was filled in: Join now in the app (present), nobody joined (absent, once
// it ended), Zoom or Google Meet. Experts do not mark it. Older marks an expert made show as they are.
const ATT_FROM = { join: 'Joined from the app', nojoin: "Didn't join", zoom: 'From Zoom', meet: 'From Google Meet' };
function Attendance({ p }) {
  return html`<div class="row">
    ${p.att === 'present' ? html`<span class="chip green">Present</span>` : p.att === 'absent' ? html`<span class="chip red">Absent</span>` : html`<span class="chip grey">Not marked</span>`}
    ${p.att && ATT_FROM[p.attBy] && html`<span class="muted small">${ATT_FROM[p.attBy]}</span>`}
  </div>`;
}

// Everyone who booked a group class, each with their attendance.
function People({ people, reload, simple }) {
  return html`<div class="scroll"><table class="t att"><thead><tr><th scope="col">Name</th><th scope="col">Came?</th></tr></thead>
    <tbody>${people.map((p) => html`<tr><td><b>${p.name}</b></td><td><${Attendance} p=${p} reload=${reload} simple=${simple} /></td></tr>`)}</tbody></table></div>`;
}

// From / To dates (the browser's calendar). Only one date set: from it on, or up to it.
function Dates({ min, max, from, to, set, shown, total }) {
  const on = !!(from || to);
  const day = from && from === to ? fmtDate(from) : '';
  return html`<div class="filters" role="group" aria-label="Dates">
    ${on && html`<span class="muted num">${day ? `${day}: ` : ''}${shown} of ${total}</span>`}
    ${on && html`<button class="btn2 sm" onClick=${() => set({ from: '', to: '' })}>Clear dates</button>`}
    <label class="datein">From<input class="in" type="date" min=${min} max=${to || max} value=${from} onInput=${(e) => set({ from: e.target.value, to })} /></label>
    <label class="datein">To<input class="in" type="date" min=${from || min} max=${max} value=${to} onInput=${(e) => set({ from, to: e.target.value })} /></label>
  </div>`;
}

// Pages for a long list: how many rows a page shows (remembered in this browser) and page numbers.
// reset: when it changes (other dates, another filter), back to page 1.
const SIZES = [10, 15, 50, 75, 100];
function usePager(list, reset) {
  const [size, setSize] = useState(() => { const n = Number(localStorage.getItem('xd.pageSize')); return SIZES.includes(n) ? n : SIZES[0]; });
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [reset]);
  const total = list.length, pages = Math.max(1, Math.ceil(total / size)), cur = Math.min(page, pages);
  const rows = list.slice((cur - 1) * size, cur * size);
  if (total <= SIZES[0]) return { rows, bar: null };
  const resize = (n) => { setSize(n); setPage(1); try { localStorage.setItem('xd.pageSize', String(n)); } catch { /* private mode */ } };
  const go = (n) => { setPage(n); scrollTo({ top: 0 }); };
  // 1 … 4 5 6 … 12: the first, the last, and the pages next to this one.
  const nums = [];
  for (let n = 1; n <= pages; n += 1) {
    if (n === 1 || n === pages || Math.abs(n - cur) <= 1 || (pages <= 7)) nums.push(n);
    else if (nums.at(-1) !== '…') nums.push('…');
  }
  const bar = html`<nav class="pager" aria-label="Pages">
    <span class="muted num">Showing ${(cur - 1) * size + 1}–${Math.min(cur * size, total)} of ${total}</span>
    <label class="datein">Rows per page
      <select class="in" value=${size} onChange=${(e) => resize(Number(e.target.value))}>${SIZES.map((n) => html`<option value=${n}>${n}</option>`)}</select></label>
    ${pages > 1 && html`<div class="pages">
      <button class="pg" disabled=${cur === 1} onClick=${() => go(cur - 1)}>‹ Previous</button>
      ${nums.map((n) => (n === '…' ? html`<span class="gap" aria-hidden="true">…</span>`
        : html`<button class=${`pg${n === cur ? ' on' : ''}`} aria-current=${n === cur ? 'page' : undefined} aria-label=${`Page ${n}`} onClick=${() => go(n)}>${n}</button>`))}
      <button class="pg" disabled=${cur === pages} onClick=${() => go(cur + 1)}>Next ›</button>
    </div>`}
  </nav>`;
  return { rows, bar };
}

// Completed group classes as a table, one row per class. Clicking a row opens everyone who booked it.
function ClassesDone({ list, today, reload, empty, reset }) {
  const [isOpen_, toggle] = useOpen();
  const pager = usePager(list ?? [], reset);
  if (!list?.length) return html`<p class="empty">${empty || 'No group classes have ended in the last 60 days.'}</p>`;
  const cell = (n, cls) => html`<td class="num d-only">${n > 0 ? html`<span class=${cls}>${n}</span>` : n}</td>`;
  return html`<div class="scroll"><table class="t done">
      <thead><tr><th scope="col">Date</th><th scope="col" class="d-only">Time</th><th scope="col">Class</th><th scope="col" class="num d-only">Booked</th><th scope="col" class="num d-only">Came</th><th scope="col" class="num d-only">Absent</th><th scope="col" class="d-only"><span class="sr">People</span></th></tr></thead>
      <tbody>${pager.rows.map((c) => {
        const isOpen = isOpen_(c.key);
        return html`<tr class=${`click${isOpen ? ' open' : ''}`} onClick=${() => toggle(c.key)}>
            <${DateTime} x=${c} date=${fmtDate(c.date)} />
            <td><button class="plain" aria-expanded=${isOpen}>${c.title}</button><span class="hint m-only">${c.counts.total} booked · ${counts(c.counts)}</span></td>
            <td class="num d-only">${c.counts.total}</td>
            ${cell(c.counts.present, 'pos')}${cell(c.counts.absent, 'neg')}
            <td class="nw end d-only"><${Tog} open=${isOpen} label="See people" /></td>
          </tr>
          ${isOpen && html`<tr class="detail"><td colspan="7"><${People} people=${c.people} reload=${reload} /></td></tr>`}`;
      })}</tbody></table></div>${pager.bar}`;
}

// Completed 1-to-1 sessions as a table, attendance in each row.
function OnesDone({ list, today, reload, empty, reset }) {
  const pager = usePager(list ?? [], reset);
  if (!list?.length) return html`<p class="empty">${empty || 'No 1-to-1 sessions have ended in the last 60 days.'}</p>`;
  return html`<div class="scroll"><table class="t done stackm">
      <thead><tr><th scope="col">Date</th><th scope="col" class="d-only">Time</th><th scope="col">Client</th><th scope="col">Session</th><th scope="col">Came?</th></tr></thead>
      <tbody>${pager.rows.map((s) => html`<tr>
        <${DateTime} x=${s} date=${fmtDate(s.date)} />
        <td><b>${s.client}</b></td>
        <${SessCell} x=${s} />
        <td><${Attendance} p=${{ sessionId: s.id, name: s.client, att: s.att, attBy: s.attBy }} reload=${reload} /></td>
      </tr>`)}</tbody></table></div>${pager.bar}`;
}

// Active: clients with a session still to come. Completed: every booking done. Active first.
// Clicking a client opens their sessions: when they came, when they were absent, and what is still to come.
function Clients({ list, today, reload, what, tabs }) {
  const [done, setDone] = useState(false);
  const [q, setQ] = useState('');
  const [isOpen_, toggle] = useOpen();
  if (!list?.length) return html`<div class="toolbar">${tabs}</div><p class="empty">No clients in your ${what} yet.</p>`;
  // Search: by name (anywhere in it, capitals ignored). The Active / Completed counts follow it.
  const words = q.trim().toLowerCase();
  const found = words ? list.filter((c) => c.name.toLowerCase().includes(words)) : list;
  const active = found.filter((c) => c.next), finished = found.filter((c) => !c.next);
  const shown = done ? finished : active;
  const at = (x) => (x ? `${fmtDate(x.date, today)}, ${fmtTime(x.start)}` : '—');
  // Group classes (yoga and the like): the class or classes each client is in, from their sessions.
  const group = what === 'group classes';
  const classOf = (c) => [...new Set((c.sessions ?? []).map((x) => x.title).filter(Boolean))].join(', ') || '—';
  // Group / 1-to-1 on the left, Active / Completed on the right; the search sits on top of the table, in its box.
  return html`<div class="toolbar">${tabs}<div class="subtabs" role="group" aria-label="Show clients">
      <button class=${done ? '' : 'on'} aria-pressed=${!done} onClick=${() => setDone(false)}>Active <span class="n plain-n">${active.length}</span></button>
      <button class=${done ? 'on' : ''} aria-pressed=${done} onClick=${() => setDone(true)}>Completed <span class="n plain-n">${finished.length}</span></button>
    </div></div>
    <div class="tablebox"><div class="tablebar">
      <input type="search" class="in search" placeholder="Search by name" aria-label="Search clients by name" value=${q} onInput=${(e) => setQ(e.target.value)} /></div>
    ${!shown.length ? html`<p class="boxempty">${words ? `No ${done ? 'completed' : 'active'} client matches “${q.trim()}”.` : done ? `No clients have finished all their ${what} yet.` : `No clients with ${what} coming up.`}</p>` : html`<div class="scroll"><table class="t">
      <thead><tr><th scope="col">Client</th>${group && html`<th scope="col" class="d-only">Class</th>`}<th scope="col" class="num d-only">Booked</th><th scope="col" class="num d-only">Came</th><th scope="col" class="num d-only">Missed</th><th scope="col" class="gapl d-only">${done ? 'Last session' : 'Next'}</th><th scope="col"><span class="sr">Sessions</span></th></tr></thead>
      <tbody>${shown.map((c) => {
        const isOpen = isOpen_(c.id);
        return html`<tr class=${`click${isOpen ? ' open' : ''}`} onClick=${() => toggle(c.id)}>
            <td><button class="plain" aria-expanded=${isOpen}>${c.name}</button>
              ${group && html`<span class="hint m-only">${classOf(c)}</span>`}
              <span class="hint m-only">${c.booked} booked · ${c.present} came · ${c.absent} missed</span>
              <span class="hint m-only">${done ? 'Last' : 'Next'}: ${at(done ? c.last : c.next)}</span></td>
            ${group && html`<td class="d-only">${classOf(c)}</td>`}
            <td class="num d-only">${c.booked}</td><td class="num d-only">${c.present > 0 ? html`<span class="pos">${c.present}</span>` : 0}</td><td class="num d-only">${c.absent > 0 ? html`<span class="neg">${c.absent}</span>` : 0}</td>
            <td class="gapl nw d-only">${at(done ? c.last : c.next)}</td>
            <td class="nw end"><${Tog} open=${isOpen} label="Sessions" /></td>
          </tr>
          ${isOpen && html`<tr class="detail"><td colspan=${group ? 7 : 6}><${ClientSessions} c=${c} today=${today} reload=${reload} group=${what === 'group classes'} /></td></tr>`}`;
      })}</tbody></table></div>`}</div>`;
}

// One client's sessions: first the ones that ended (newest first) with whether they came; then
// what is still to come.
function ClientSessions({ c, today, reload, group }) {
  const [editing, flipEdit] = useOpen();
  // A server still running older code sends no session list: say so instead of breaking the page.
  if (!Array.isArray(c.sessions)) return html`<p class="muted">Couldn't load this client's sessions. Reload the page; if it still shows this, the dashboard server needs a restart.</p>`;
  const past = c.sessions.filter((s) => s.ended), next = c.sessions.filter((s) => !s.ended).reverse();
  return html`<div class="stack">
    ${past.length ? html`<div class="scroll"><table class="t done stackm">
      <thead><tr><th scope="col">Date</th><th scope="col" class="d-only">Time</th>${group && html`<th scope="col">Class</th>`}<th scope="col">Came?</th></tr></thead>
      <tbody>${past.map((s) => html`<tr>
        <${DateTime} x=${s} date=${fmtDate(s.date)} />
        ${group && html`<td>${s.title}${sessOf(s) && html`<span class="hint">${sessOf(s).slice(3)}</span>`}</td>`}
        <td><${Attendance} p=${{ sessionId: s.id, name: c.name, att: s.att, attBy: s.attBy }} reload=${reload} /></td>
      </tr>`)}</tbody></table></div>` : html`<p class="muted">No sessions have happened yet.</p>`}
    ${next.length > 0 && html`<div class="scroll"><table class="t done stackm">
      <thead><tr><th scope="col">Coming up</th><th scope="col" class="d-only">Time</th>${group && html`<th scope="col">Class</th>`}<th scope="col"><span class="sr">Reschedule</span></th></tr></thead>
      <tbody>${next.map((s) => html`<tr class=${editing(s.id) ? 'open' : ''}>
        <${DateTime} x=${s} date=${fmtDate(s.date)} />
        ${group && html`<td>${s.title}${sessOf(s) && html`<span class="hint">${sessOf(s).slice(3)}</span>`}</td>`}
        <td class="nw end"><${Tog} button open=${editing(s.id)} label="Reschedule" shut="Close" ...${lockedChange(s, editing(s.id))} onClick=${() => flipEdit(s.id)} /></td>
      </tr>
      ${editing(s.id) && html`<tr class="detail"><td colspan=${group ? 4 : 3}>
        ${group && html`<p class="muted">Only for ${c.name}: moving it moves her into the class at that time, if there is one.</p>`}
        <${SessionEdit} x=${s} sessionId=${s.id} what="session" reload=${reload} onClose=${() => flipEdit(s.id)} /></td></tr>`}`)}</tbody></table></div>`}
  </div>`;
}

render(html`<${App} />`, document.getElementById('root'));
