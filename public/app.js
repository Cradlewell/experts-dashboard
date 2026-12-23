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
const sessNo = (x) => (x.extra ? 'Extra' : x.seq && x.of > 1 ? `${x.seq} of ${x.of}` : '—');
const SessCell = ({ x }) => html`<td class="nw"><span class="m-in">Session </span>${sessNo(x)}</td>`;
// What kind of session: Prenatal or Postnatal for yoga, otherwise the service ("Lactation Consultation").
const typeOf = (title) => (/prenatal/i.test(title ?? '') ? 'Prenatal' : /postnatal/i.test(title ?? '') ? 'Postnatal' : title);
// A session can be changed until 1 hour before it starts (the server checks it too). After that the Change button is
// greyed out; an open form can still be closed.
const lockedChange = (x, open) => (x.canChange === false && !open ? { disabled: true, title: 'A session can be changed only until 1 hour before it starts.' } : {});
// A client's phone number: tap to call. Inside a row that opens, the tap only calls.
const Phone = ({ n }) => (n ? html`<a class="tel" href=${`tel:${n.replace(/[^\d+]/g, '')}`} onClick=${(e) => e.stopPropagation()}>${n}</a>` : html`<span class="muted">—</span>`);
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
  if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong. Please try again.'), { conflicts: j.conflicts });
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

// ---------- app ----------
function App() {
  const [me, setMe] = useState(undefined); // undefined: loading; null: signed out
  const load = useCallback(() => api('/api/me').then(setMe, () => setMe(null)), []);
  useEffect(() => { load(); }, []);
  const signOut = async () => { try { await api('/api/auth/logout', {}); } catch { /* signed out anyway */ } location.hash = ''; setMe(null); };
  let body;
  if (me === undefined) body = html`<div class="center"><p class="muted">Loading…</p></div>`;
  else if (!me) body = html`<${SignIn} onIn=${load} />`;
  else body = me.role === 'owner' ? html`<${Owner} me=${me} signOut=${signOut} />` : html`<${Expert} me=${me} signOut=${signOut} />`;
  return html`${body}<${Toast} />`;
}

const Brand = ({ line }) => html`<div class="brand"><img src="/logo.webp" alt="" /><div><b>Cradlewell</b><span>${line}</span></div></div>`;

// ---------- signing in ----------
function SignIn({ onIn }) {
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ask = async (e) => {
    e?.preventDefault(); setErr(''); setBusy(true);
    try { await api('/api/auth/code', { email }); if (step === 'code') toast('A new code is on its way.'); setStep('code'); setCode(''); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const verify = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await api('/api/auth/verify', { email, code }); onIn(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  return html`<div class="center"><section class="card signin" aria-labelledby="signin">
    <${Brand} line="Experts dashboard" />
    ${step === 'email' ? html`
      <div><h1 id="signin">Sign in</h1><p class="muted">Use the email the Cradlewell team has for you. We send a 6-digit code to it.</p></div>
      <form class="stack" onSubmit=${ask}>
        <label class="lab">Email<input class="in" type="email" autocomplete="email" required value=${email} onInput=${(e) => setEmail(e.target.value)} /></label>
        ${err && html`<p class="err" role="alert">${err}</p>`}
        <button class="btn" disabled=${busy}>${busy ? 'Sending…' : 'Send code'}</button>
      </form>` : html`
      <div><h1 id="signin">Check your email</h1><p class="muted">If <b>${email}</b> has access, a 6-digit code is on its way. It works for 10 minutes.</p></div>
      <form class="stack" onSubmit=${verify}>
        <label class="lab">6-digit code<input class="in code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required value=${code} onInput=${(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} /></label>
        ${err && html`<p class="err" role="alert">${err}</p>`}
        <button class="btn" disabled=${busy || code.length !== 6}>${busy ? 'Checking…' : 'Sign in'}</button>
      </form>
      <p class="muted">No email? Check your spam folder. If it still does not come, ask the Cradlewell team to check the email they have for you.</p>
      <div class="row"><button class="btn2" onClick=${() => { setStep('email'); setErr(''); }}>Use a different email</button><button class="btn2" disabled=${busy} onClick=${ask}>Send a new code</button></div>`}
  </section></div>`;
}

// ---------- layout ----------
function Shell({ me, line, nav, page, go, title, note, signOut, children }) {
  const [asking, setAsking] = useState(false);
  return html`<div class="shell">
    <aside class="side">
      <${Brand} line=${line} />
      <nav class="nav" aria-label="Main">
        ${nav.map((t) => html`
          <button class=${`nb${(t.subs.length ? t.subs.some((s) => s.key === page) : t.key === page) ? ' on' : ''}`} aria-current=${!t.subs.length && t.key === page ? 'page' : undefined} onClick=${() => go(t.subs.length ? t.subs[0].key : t.key)}>${t.label}</button>`)}
      </nav>
      <div class="sidefoot">
        ${note && html`<p class="sidenote">${note}</p>`}
        <div class="who"><b>${me.name}</b><span>${me.email}</span></div>
        <button class="nb out" onClick=${() => setAsking(true)}>Sign out</button>
      </div>
    </aside>
    <main class="main">
      <header class="top">
        <div><h1>${title}</h1></div>
      </header>
      ${children}
    </main>
    ${asking && html`<${Ask} title="Sign out?" text="To sign in again you will need a new code sent to your email." no="Stay signed in" yes="Sign out" onYes=${signOut} onNo=${() => setAsking(false)} />`}
  </div>`;
}

// "Are you sure?" as a real dialog: Esc or the first button closes it.
function Ask({ title, text, no, yes, onYes, onNo }) {
  const ref = useRef();
  const [busy, setBusy] = useState(false);
  useEffect(() => { ref.current.showModal(); }, []);
  return html`<dialog class="ask" ref=${ref} aria-labelledby="ask-t" onCancel=${(e) => { e.preventDefault(); onNo(); }}>
    <h2 id="ask-t">${title}</h2>
    <p>${text}</p>
    <div class="row end">
      <button class="btn2" onClick=${onNo}>${no}</button>
      <button class="btn bad" disabled=${busy} onClick=${async () => { setBusy(true); await onYes(); }}>${yes}</button>
    </div>
  </dialog>`;
}

function SubTabs({ tab, page, go }) {
  if (!tab || tab.subs.length < 2) return null;
  return html`<div class="subtabs" role="group" aria-label=${tab.label}>${tab.subs.map((s) => html`<button class=${s.key === page ? 'on' : ''} aria-pressed=${s.key === page} onClick=${() => go(s.key)}>${s.label}</button>`)}</div>`;
}

// Start / copy a meeting link, or say why there is none.
function LinkButtons({ link, ended }) {
  if (ended) return null;
  if (link?.ok) {
    const copy = async () => { try { await navigator.clipboard.writeText(link.url); toast('Link copied'); } catch { toast('Could not copy. Open the link instead.', true); } };
    return html`<div class="row"><button class="btn2" onClick=${copy}>Copy link</button><a class="btn" href=${link.url} target="_blank" rel="noopener noreferrer">${link.app === 'Link' ? 'Open link' : `Start on ${link.app}`}</a></div>`;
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
  times: 'My times',
};

function Expert({ me, signOut }) {
  const [data, setData] = useState(null);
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
  const nav = data?.nav ?? me.nav ?? [];
  const pages = nav.flatMap((t) => (t.subs.length ? t.subs.map((s) => s.key) : [t.key]));
  const page = pages.includes(hash) ? hash : pages[0];
  const tab = nav.find((t) => t.subs.some((s) => s.key === page));
  const title = page ? TITLES[page] : 'Welcome';
  // The From / To dates of Upcoming and Completed, in the bar next to the sub-tabs. Another page: no dates.
  const [range, setRange] = useState({ from: '', to: '' });
  useEffect(() => { setRange({ from: '', to: '' }); }, [page]);
  const shell = (children) => html`<${Shell} me=${me} line=${data?.me?.designation || 'Experts dashboard'} nav=${nav} page=${page} go=${go} title=${title} signOut=${signOut}>${children}</${Shell}>`;
  if (!data) return shell(err ? html`<p class="err" role="alert">${err}</p>` : html`<p class="muted">Loading…</p>`);
  if (!page) return shell(html`<p class="empty">You have no group classes or 1-to-1 sessions in the admin dashboard yet.</p>`);
  const today = data.now.date;
  let body = null;
  if (page === 'overview') body = html`<${Overview} data=${data} go=${go} pages=${pages} reload=${reload} />`;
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
  else if (page === 'clients.one') body = html`<${Clients} key=${page} list=${data.clientsOne} today=${today} reload=${reload} what="1-to-1 sessions" tabs=${html`<${SubTabs} tab=${tab} page=${page} go=${go} />`} />`;
  return shell(html`
    ${!page.startsWith('clients.') && page !== 'times' && html`<div class="toolbar">
      <${SubTabs} tab=${tab} page=${page} go=${go} />
      ${dated && html`<${Dates} ...${bounds} from=${from} to=${to} set=${setRange} shown=${list.length} total=${all.length} />`}
    </div>`}
    ${err && html`<p class="err" role="alert">${err}</p>`}
    ${body}`);
}

function Overview({ data, go, pages, reload }) {
  const o = data.overview, today = data.now.date;
  const todayTiles = [[o.groupToday, 'Group classes'], [o.oneToday, '1-to-1 sessions'], [o.peopleToday, 'People booked']];
  const todoTiles = [
    [o.toMark, 'Still to mark', 'Last 14 days'],
    [o.absentOpen, 'Absent, no make-up asked', 'Last 14 days'],
    [o.noLink, 'No meeting link', 'Upcoming bookings'],
  ];
  const done = pages.find((p) => p.endsWith('.completed'));
  const tile = ([n, label, note], alert) => html`<div class="card tile"><span class="muted">${label}</span><b class=${alert && n > 0 ? 'alert' : ''}>${n}</b>${note && html`<span class="muted small">${note}</span>`}</div>`;
  return html`
    <h2 class="h2">Today</h2>
    <div class="tiles">${todayTiles.map((x) => tile(x, false))}</div>
    <div class="row"><h2 class="h2 grow">To do</h2>${o.toMark > 0 && done && html`<button class="btn2" onClick=${() => go(done)}>Mark attendance</button>`}</div>
    <div class="tiles">${todoTiles.map((x) => tile(x, true))}</div>
    <h2 class="h2">Coming up</h2>
    ${!o.next.length && html`<p class="empty">Nothing coming up in the next 60 days.</p>`}
    <div class="stack">${o.next.map((x) => html`<div class="card item timed"><${Slot} x=${x} today=${today} /><div class="body row">
      <div class="grow"><b>${x.title}</b><div class="muted">${x.ended ? 'Ended · ' : ''}${x.kind === 'one' ? `1-to-1 with ${x.who}` : `Group class · ${x.who}`}</div></div>
      <${LinkButtons} link=${x.link} ended=${x.ended} /></div></div>`)}</div>
    <${Connections} conns=${data.connections} me=${data.me} reload=${reload} />`;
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

// "My times", laid out like a Cal.com booking page: the month on the left, the chosen day's times on the right.
const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const FULL_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dowOf = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const nth = (n) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const calTime = (t, h24) => (h24 ? t : fmtTime(t).replace(' ', '').toLowerCase());
const addMonth = (m, n) => { const x = new Date(`${m}-01T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 7); };

// One month. kind(date): 'open' (families can book), 'off', 'leave' or 'past'; marked(date): sessions booked then.
function MonthCal({ today, last, month, setMonth, picked, pick, kind, marked = () => false }) {
  const [y, m] = month.split('-').map(Number);
  const lead = dowOf(`${month}-01`), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dates = Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  return html`<div class="mon">
    <div class="mhead">
      <h3><b>${LONG_MONTHS[m - 1]}</b> <span class="muted">${y}</span></h3>
      <div class="mnav">
        <button aria-label="Previous month" disabled=${month <= today.slice(0, 7)} onClick=${() => setMonth(addMonth(month, -1))}>‹</button>
        <button aria-label="Next month" disabled=${month >= last.slice(0, 7)} onClick=${() => setMonth(addMonth(month, 1))}>›</button>
      </div>
    </div>
    <div class="mgrid" role="grid">
      ${DAYS.map((d) => html`<div class="dow" aria-hidden="true">${d.toUpperCase()}</div>`)}
      ${Array.from({ length: lead }, () => html`<div></div>`)}
      ${dates.map((d) => { const k = d > last ? 'past' : kind(d); return html`<button class=${`cday ${k}${d === today ? ' today' : ''}`} aria-pressed=${d === picked}
        disabled=${k === 'past'} aria-label=${`${fmtDate(d)}${k === 'open' ? ', open' : k === 'leave' ? ', on leave' : k === 'off' ? ', not available' : ''}${marked(d) ? ', sessions booked' : ''}`}
        onClick=${() => pick(d)}>${Number(d.slice(8))}${marked(d) && html`<span class="bk" aria-hidden="true"></span>`}</button>`; })}
    </div>
  </div>`;
}

// A booked session in the day's list: the time, who, and Reschedule (the Change form, under it).
function BookedSlot({ x, h24, onMoved }) {
  const [open, setOpen] = useState(false);
  return html`<div class="tslot booked">
    <div class="row nowrap">
      <span class="dot bk" aria-hidden="true"></span><b>${calTime(x.start, h24)}</b>
      <span class="tw">${x.group ? `Group class · ${plural(x.people, 'person', 'people')}` : x.client || x.title}</span>
      <button class="btn2 sm" ...${lockedChange(x, open)} aria-expanded=${open} onClick=${() => setOpen(!open)}>${open ? 'Close' : 'Reschedule'}</button>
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

function Times() {
  const [t, setT] = useState(null);
  const [err, setErr] = useState('');
  const [month, setMonth] = useState('');
  const [picked, setPicked] = useState('');
  const [h24, setH24] = useState(false);
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const [clash, setClash] = useState(null); // {message, list}
  const [lv, setLv] = useState({ from: '', to: '', reason: '' });
  const [removing, setRemoving] = useState(null);
  const [calMonths, setCalMonths] = useState({}); // On Cal.com: month -> {open} or {error}, loaded as the expert moves
  const load = () => api('/api/expert/times').then((x) => {
    setT(x); setErr('');
    if (x.calendar === 'cal') setCalMonths((c) => ({ ...c, [x.month]: x }));
    setPicked((p) => p || (x.calendar === 'cal' ? Object.keys(x.open ?? {}).sort()[0] : null) || x.today);
    setMonth((m) => m || x.today.slice(0, 7));
  }, (x) => setErr(x.message));
  useEffect(() => { load(); }, []);
  // On Cal.com: the month's free times, asked for again each time the month is shown and whenever the expert comes
  // back to this page (e.g. from changing them in Cal.com), so changes show at once. What was loaded stays meanwhile.
  const calLoad = (m, fresh) => {
    setCalMonths((c) => (c[m]?.open ? c : { ...c, [m]: { loading: true } }));
    api(`/api/expert/times?month=${m}${fresh ? '&fresh=1' : ''}`).then((x) => setCalMonths((c) => ({ ...c, [m]: x })),
      (x) => setCalMonths((c) => (c[m]?.open ? c : { ...c, [m]: { error: x.message } })));
  };
  useEffect(() => { if (t?.calendar === 'cal' && month && month !== t.month) calLoad(month, false); }, [t, month]);
  useEffect(() => {
    if (t?.calendar !== 'cal') return;
    const back = () => { if (document.visibilityState === 'visible') calLoad(month, true); };
    document.addEventListener('visibilitychange', back); window.addEventListener('focus', back);
    return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, [t, month]);
  const goMonth = (m) => {
    setMonth(m);
    const first = Object.keys(calMonths[m]?.open ?? {}).sort()[0];
    setPicked(first ?? (m === t.today.slice(0, 7) ? t.today : `${m}-01`)); setClash(null);
  };
  useEffect(() => { // a month just loaded while the expert is on it: choose its first free day
    const c = calMonths[month];
    if (t?.calendar === 'cal' && c?.open && picked.slice(0, 7) === month && !(c.open[picked] ?? []).length) {
      const first = Object.keys(c.open).sort()[0];
      if (first) setPicked(first);
    }
  }, [calMonths]);
  if (!t) return err ? html`<p class="err" role="alert">${err}</p>` : html`<p class="muted">Loading…</p>`;
  const pick = (d) => { setPicked(d); setClash(null); setAdding(''); };
  const last = t.last;
  const head = html`<div class="tph">
    <h3><b>${DAYS[dowOf(picked)]}</b> <span class="muted">${nth(Number(picked.slice(8)))}</span></h3>
    <div class="seg" role="group" aria-label="Time format">
      <button aria-pressed=${!h24} class=${h24 ? '' : 'on'} onClick=${() => setH24(false)}>12h</button>
      <button aria-pressed=${h24} class=${h24 ? 'on' : ''} onClick=${() => setH24(true)}>24h</button>
    </div>
  </div>`;

  // On Cal.com: the free times from Cal.com, read only.
  if (t.calendar === 'cal') {
    const c = calMonths[month] ?? { loading: true };
    const open = c.open ?? {};
    return html`
      <div class="card tcal">
        <${MonthCal} today=${t.today} last=${last} month=${month} setMonth=${goMonth} picked=${picked} pick=${pick}
          kind=${(d) => (d < t.today ? 'past' : (open[d] ?? []).length ? 'open' : 'off')} />
        <div class="tpanel">
          ${head}
          ${c.loading ? html`<p class="muted">Loading your Cal.com times…</p>` : c.error ? html`<p class="err" role="alert">${c.error}</p>` : (open[picked] ?? []).length
            ? html`<div class="tslots">${open[picked].map((x) => html`<div class="tslot center"><span class="dot" aria-hidden="true"></span><b>${calTime(x, h24)}</b></div>`)}</div>`
            : html`<p class="muted">No free times on this day.</p>`}
        </div>
      </div>`;
  }

  const day = dowOf(picked), dayName = FULL_DAYS[day];
  const times = t.week[day] ?? [];
  const leaveOn = (d) => t.leaves.find((l) => d >= l.from && d <= l.to);
  const leave = leaveOn(picked);
  const booked = t.booked.filter((x) => x.date === picked);
  const kind = (d) => (d < t.today ? 'past' : leaveOn(d) ? 'leave' : (t.week[dowOf(d)] ?? []).length ? 'open' : 'off');
  const isPast = (time) => picked === t.today && time <= (t.now ?? '');
  // The day's list: its weekly times, with what is booked in place (a session at another time is listed too).
  const rows = [...new Set([...(leave ? [] : times), ...booked.map((x) => x.start)])].sort()
    .map((time) => ({ time, session: booked.find((x) => x.start === time) }));
  const failed = (x) => { if (x.conflicts) setClash({ message: x.message, list: x.conflicts }); else toast(x.message, true); };
  const run = async (fn, done) => {
    setBusy(true); setClash(null);
    try { await fn(); toast(done); await load(); } catch (x) { failed(x); }
    setBusy(false);
  };
  const saveDay = (list) => run(() => api('/api/expert/times', { week: { ...t.week, [day]: list } }),
    list.length ? `Saved. Families can book these times every ${dayName}.` : `${dayName}s are off now. Families cannot book you then.`);
  const addTime = () => { if (adding && !times.includes(adding)) saveDay([...times, adding].sort()); setAdding(''); };
  const dayOff = () => run(() => api('/api/expert/leave', { from: picked, to: picked, reason: 'Day off' }), `${fmtDate(picked, t.today)} is off. Families cannot book you that day.`);
  const moved = async (id) => { setClash((c) => (c && c.list.length > 1 ? { ...c, list: c.list.filter((x) => x.sessionId !== id) } : null)); await load(); };
  const addLeave = (e) => {
    e.preventDefault();
    run(async () => { await api('/api/expert/leave', lv); setLv({ from: '', to: '', reason: '' }); }, 'Leave added. Families cannot book you on these days.');
  };
  const removeLeave = async () => {
    await run(() => api('/api/expert/leave/remove', { id: removing.id }), 'Leave removed. Families can book you on these days again.');
    setRemoving(null);
  };
  const range = (l) => (l.from === l.to ? fmtDate(l.from, t.today) : `${fmtDate(l.from, t.today)} – ${fmtDate(l.to, t.today)}`);
  return html`
    <div class="card tcal">
      <div>
        <${MonthCal} today=${t.today} last=${last} month=${month} setMonth=${setMonth} picked=${picked} pick=${pick} kind=${kind}
          marked=${(d) => t.booked.some((x) => x.date === d)} />
        <div class="legend" aria-hidden="true"><span><i class="lg open"></i>Open</span><span><i class="lg leave"></i>Leave</span><span><i class="lg dotbk"></i>Sessions booked</span><span><i class="lg off"></i>Not available</span></div>
      </div>
      <div class="tpanel">
        ${head}
        ${leave ? html`<div class="tnote leave"><div class="grow"><b>On leave</b><div class="small">${range(leave)}${leave.reason ? ` · ${leave.reason}` : ''}</div></div>
            <button class="btn2 sm" disabled=${busy} onClick=${() => setRemoving(leave)}>Remove leave</button></div>`
          : html`<label class="switch"><input type="checkbox" checked=${times.length > 0} disabled=${busy}
              onChange=${(e) => saveDay(e.target.checked ? [...(Object.values(t.week).find((x) => x.length) ?? ['10:00'])] : [])} /><span class="knob" aria-hidden="true"></span><b>Available on ${dayName}s</b></label>`}
        ${rows.length ? html`<div class="tslots">${rows.map((r) => (r.session
            ? html`<${BookedSlot} key=${r.session.sessionId} x=${r.session} h24=${h24} onMoved=${moved} />`
            : html`<div class=${`tslot${isPast(r.time) ? ' gone' : ''}`}><span class="dot" aria-hidden="true"></span><b>${calTime(r.time, h24)}</b><span class="tw">${isPast(r.time) ? 'Passed' : 'Open'}</span>
                <button class="x" disabled=${busy} aria-label=${`Remove ${calTime(r.time, h24)} on ${dayName}s`} title=${`Remove from every ${dayName}`} onClick=${() => saveDay(times.filter((y) => y !== r.time))}>×</button></div>`))}</div>`
          : html`<p class="muted">${leave ? 'Families cannot book you on this day.' : `Not available on ${dayName}s.`}</p>`}
        ${clash && html`<${MoveFirst} list=${clash.list} message=${clash.message} h24=${h24} onMoved=${moved} />`}
        ${!leave && times.length > 0 && html`<div class="tadd">
          <input class="in tin" type="time" aria-label=${`New start time on ${dayName}s`} value=${adding} onInput=${(e) => setAdding(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') addTime(); }} />
          <button class="btn2" disabled=${!adding || busy} onClick=${addTime}>Add time</button>
        </div>
        <p class="muted small">Times repeat every ${dayName}. A session lasts as long as the service booked.</p>
        ${picked >= t.today && html`<button class="btn2" disabled=${busy} onClick=${dayOff}>Take ${fmtDate(picked, t.today)} off</button>`}`}
      </div>
    </div>
    <h2 class="h2">Leave for more days</h2>
    <div class="card times">
      ${t.leaves.length ? html`<div class="stack">${t.leaves.map((l) => html`<div class="conn"><div class="grow"><b>${range(l)}</b><div class="muted">${l.reason}</div></div>
        <button class="btn2 danger" onClick=${() => setRemoving(l)}>Remove</button></div>`)}</div>` : html`<p class="muted">No leave coming up.</p>`}
      <form class="fields" onSubmit=${addLeave}>
        <label class="lab">From<input class="in" type="date" required min=${t.today} value=${lv.from} onInput=${(e) => setLv({ ...lv, from: e.target.value, to: lv.to && lv.to >= e.target.value ? lv.to : e.target.value })} /></label>
        <label class="lab">To<input class="in" type="date" required min=${lv.from || t.today} value=${lv.to} onInput=${(e) => setLv({ ...lv, to: e.target.value })} /></label>
        <label class="lab grow">Reason (optional)<input class="in" maxlength="120" value=${lv.reason} onInput=${(e) => setLv({ ...lv, reason: e.target.value })} /></label>
        <button class="btn" disabled=${busy}>Add leave</button>
      </form>
    </div>
    ${removing && html`<${Ask} title="Remove this leave?" text=${`Families can book you on ${range(removing)} again.`} no="Keep leave" yes="Remove" onYes=${removeLeave} onNo=${() => setRemoving(null)} />`}`;
}

const counts = (c) => `${c.present} came · ${c.absent} absent`;

// The meeting apps attendance can be filled in from (server/autoatt.mjs).
const APPS = { zoom: 'Zoom', meet: 'Google Meet' };

// A group class on Today. Before it ends: how many booked and the meeting link. Once it has ended (Today
// only): the counts, and a button that opens everyone who booked, to mark present or absent.
function ClassList({ list, today, reload, empty }) {
  const [isOpen_, toggle] = useOpen();
  const [editing, flipEdit] = useOpen();
  if (!list?.length) return html`<p class="empty">${empty}</p>`;
  return html`<div class="stack">${list.map((c) => {
    const booked = c.booked ?? c.people?.length ?? 0;
    if (!(c.ended && c.people)) return html`<div class="card item timed"><${Slot} x=${c} today=${today} /><div class="body stack">
      <div class="row"><div class="grow"><b>${c.title}</b><div class="muted">${plural(booked, 'person', 'people')} booked</div></div>
        <${LinkButtons} link=${c.link} ended=${c.ended} />
        ${c.sessionId && html`<button class="btn2" ...${lockedChange(c, editing(c.key))} aria-expanded=${editing(c.key)} onClick=${() => flipEdit(c.key)}>${editing(c.key) ? 'Close' : 'Change'}</button>`}</div>
      ${editing(c.key) && html`<${SessionEdit} x=${c} sessionId=${c.sessionId} whole people=${booked} what="class" reload=${reload} onClose=${() => flipEdit(c.key)} />`}</div></div>`;
    const isOpen = isOpen_(c.key), toMark = c.counts.unmarked > 0;
    return html`<section class="card item timed" aria-label=${`${c.title}, ${when(c, today)}`}><${Slot} x=${c} today=${today} /><div class="body stack">
      <div class="row"><div class="grow"><b>${c.title}</b><div class="stats"><span class="chip grey">Ended</span>
          <span><b>${booked}</b> booked</span><span class="came"><b>${c.counts.present}</b> present</span>
          <span class="miss"><b>${c.counts.absent}</b> absent</span></div></div>
        ${toMark && html`<span class="chip red">${plural(c.counts.unmarked, 'person', 'people')} to mark</span>`}
        <button class=${toMark && !isOpen ? 'btn' : 'btn2'} aria-expanded=${isOpen} onClick=${() => toggle(c.key)}>${isOpen ? 'Hide' : toMark ? 'Mark attendance' : 'See who came'}</button></div>
      ${isOpen && html`<${People} people=${c.people} reload=${reload} simple />`}
    </div></section>`;
  })}</div>`;
}

function OneList({ list, today, reload, empty }) {
  const [editing, flipEdit] = useOpen();
  if (!list?.length) return html`<p class="empty">${empty}</p>`;
  // One line of labelled fields after the time: name, phone, type, session, then whether they came (or, before the
  // session ends, the meeting link).
  const field = (label, value) => html`<div class="field"><span class="flabel">${label}</span><span class="fvalue">${value}</span></div>`;
  return html`<div class="stack">${list.map((s) => html`<div class="card item timed"><${Slot} x=${s} today=${today} /><div class="body stack">
    <div class="fields1">
      ${field('Name', html`<b>${s.client}</b>`)}
      ${field('Phone', html`<${Phone} n=${s.phone} />`)}
      ${field('Class', typeOf(s.title))}
      ${field('Session', sessNo(s))}
      ${s.ended
        ? field('Came?', html`<${Attendance} p=${{ sessionId: s.id, name: s.client, att: s.att, attBy: s.attBy, followup: s.followup }} reload=${reload} simple />`)
        : field('Meeting', html`<div class="row"><${LinkButtons} link=${s.link} ended=${s.ended} /><button class="btn2" ...${lockedChange(s, editing(s.id))} aria-expanded=${editing(s.id)} onClick=${() => flipEdit(s.id)}>${editing(s.id) ? 'Close' : 'Change'}</button></div>`)}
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
    <thead><tr><th scope="col">Date</th><th scope="col" class="d-only">Time</th><th scope="col">${group ? 'Class' : 'Client'}</th>${group ? html`<th scope="col" class="num">Booked</th>` : html`<th scope="col">Phone</th><th scope="col">Class</th><th scope="col">Session</th>`}<th scope="col" class=${group ? 'gapl' : ''}>Meeting</th><th scope="col"><span class="sr">Change</span></th></tr></thead>
    <tbody>${pager.rows.map((x) => {
      const k = group ? x.key : x.id, booked = x.booked ?? x.people?.length ?? 0, on = editing(k);
      return html`<tr class=${on ? 'open' : ''}>
        <${DateTime} x=${x} date=${html`<b>${fmtDate(x.date)}</b>`} />
        ${group
          ? html`<td><b>${x.title}</b><span class="hint m-only">${plural(booked, 'person', 'people')} booked</span></td><td class="num d-only">${booked}</td>`
          : html`<td class="nw"><b>${x.client}</b></td><td class="nw"><${Phone} n=${x.phone} /></td><td>${typeOf(x.title)}</td><${SessCell} x=${x} />`}
        <td class=${group ? 'gapl' : ''}><${LinkSmall} link=${x.link} /></td>
        <td class="nw end"><button class="btn2 sm" ...${lockedChange(x, on)} aria-expanded=${on} onClick=${() => flipEdit(k)}>${on ? 'Close' : 'Change'}</button></td>
      </tr>
      ${on && html`<tr class="detail"><td colspan=${group ? 6 : 8}>
        <${SessionEdit} x=${x} sessionId=${group ? x.sessionId : x.id} whole=${group} people=${booked} what=${group ? 'class' : 'session'} reload=${reload} onClose=${() => flipEdit(k)} /></td></tr>`}`;
    })}</tbody></table></div>${pager.bar}`;
}

// Change a session's date, time or meeting link. whole: a group class, for everyone booked into it. It is closed
// with the button that opened it (Change / Close).
// The change goes into the Cradlewell app; the owner sees it on their Changes page.
function SessionEdit({ x, sessionId, whole = false, people = 1, what, reload, onClose }) {
  const [f, setF] = useState({ date: x.date, start: x.start, end: x.end, meetUrl: x.meetUrl ?? '' });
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
      <${WhenFields} f=${f} set=${set}><button class="btn" disabled=${busy}>${busy ? 'Saving…' : 'Save changes'}</button></${WhenFields}>
      ${err && html`<p class="err" role="alert">${err}</p>`}
    </form>`;
}

// Date, start, end and meeting link, for changing or adding a session.
// children: a button at the end of the same line (Save changes).
const WhenFields = ({ f, set, linkHint, children }) => html`<div class="fields">
  <label class="lab">Date<input class="in" type="date" required value=${f.date} onInput=${set('date')} /></label>
  <label class="lab">Starts<input class="in" type="time" required value=${f.start} onInput=${set('start')} /></label>
  <label class="lab">Ends<input class="in" type="time" required value=${f.end} onInput=${set('end')} /></label>
  <label class="lab grow">Meeting link${linkHint && html`<span class="muted small">${linkHint}</span>`}<input class="in" type="url" placeholder="https://zoom.us/j/…" value=${f.meetUrl} onInput=${set('meetUrl')} /></label>
  ${children}
</div>`;

// One more session for a client: same booking and service as their sessions, at a new date and time.
function SessionAdd({ c, group, reload, onClose }) {
  const src = c.sessions[0];
  const [f, setF] = useState({ date: '', start: src.start, end: src.end, meetUrl: group ? '' : src.meetUrl ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const add = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await api('/api/expert/session/add', { sessionId: src.id, ...f }); toast(`Session added for ${c.name.replace(/\.$/, '')}.`); onClose(); await reload(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  return html`<form class="edit stack" onSubmit=${add}>
    <b>Add a session for ${c.name}</b><span class="muted">${src.title}. It is added to the Cradlewell app as an extra session, and the owner sees it.</span>
    <${WhenFields} f=${f} set=${set} linkHint=${group ? 'Leave empty to use the link of your class at that time' : ''} />
    ${err && html`<p class="err" role="alert">${err}</p>`}
    <div class="row"><button class="btn" disabled=${busy}>${busy ? 'Adding…' : 'Add session'}</button><button type="button" class="btn2" onClick=${onClose}>Close</button></div>
  </form>`;
}

// A meeting link in a table row: copy it or open it, or say there is none.
function LinkSmall({ link }) {
  if (link?.ok) {
    const copy = async () => { try { await navigator.clipboard.writeText(link.url); toast('Link copied'); } catch { toast('Could not copy. Open the link instead.', true); } };
    return html`<div class="row nowrap"><button class="btn2 sm" onClick=${copy}>Copy link</button><a class="btn sm" href=${link.url} target="_blank" rel="noopener noreferrer">${link.app === 'Link' ? 'Open link' : `Open ${link.app}`}</a></div>`;
  }
  return html`<div class="row"><span class="nolink">${link?.url ? 'No video link in the Cal.com booking' : 'No meeting link yet'}</span>
    ${link?.url && html`<a class="btn2 sm" href=${link.url} target="_blank" rel="noopener noreferrer">Open booking</a>`}</div>`;
}

// Present / absent for one person. Not simple (Completed): for someone absent, also ask the care team for a make-up
// class or one more session in the package.
function Attendance({ p, reload, simple }) {
  const [asking, setAsking] = useState(null); // 'makeup' | 'extend'
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const mark = async (status) => {
    if (p.att === status) return;
    setBusy(true);
    try { await api('/api/expert/attendance', { sessionId: p.sessionId, status }); toast(`${p.name} marked ${status}`); await reload(); } catch (x) { toast(x.message, true); }
    setBusy(false);
  };
  const ask = async () => {
    setBusy(true);
    try { await api('/api/expert/followup', { sessionId: p.sessionId, action: asking, note }); toast('Sent to the care team'); setAsking(null); setNote(''); await reload(); } catch (x) { toast(x.message, true); }
    setBusy(false);
  };
  const fu = p.followup;
  // Filled in from Zoom or Google Meet: locked, nobody can change it here.
  const locked = !!(p.att && p.attBy), lockNote = locked ? `Marked from ${APPS[p.attBy] ?? p.attBy}. It cannot be changed.` : '';
  return html`<div class="stack">
    <div class="row">
      <div class="seg" role="group" aria-label=${`Attendance for ${p.name}`}>
        <button class=${p.att === 'present' ? 'in-on' : ''} aria-pressed=${p.att === 'present'} disabled=${busy || !!fu || locked} title=${locked ? lockNote : fu ? 'A make-up or extra session was asked for, so this stays absent' : ''} onClick=${() => mark('present')}>Present</button>
        <button class=${p.att === 'absent' ? 'out-on' : ''} aria-pressed=${p.att === 'absent'} disabled=${busy || locked} title=${locked ? lockNote : ''} onClick=${() => mark('absent')}>Absent</button>
      </div>
      ${!p.att && html`<span class="muted">Not marked</span>`}
      ${p.att === 'absent' && fu && html`<span class=${`chip ${fu.status === 'done' ? 'green' : 'grey'}`}>${fu.action === 'extend' ? 'Extra session' : 'Make-up'} ${fu.status === 'done' ? 'done by the care team' : 'asked · waiting for the care team'}</span>`}
      ${!simple && p.att === 'absent' && !fu && !asking && html`
        <button class="btn2" onClick=${() => setAsking('makeup')}>Ask for a make-up</button>
        <button class="btn2" onClick=${() => setAsking('extend')}>Extend package</button>`}
    </div>
    ${asking && html`<div class="card item">
      <label class="lab">${asking === 'extend' ? 'Ask the care team to add one more session to the package' : 'Ask the care team for a make-up class'} (note, optional)
        <textarea class="in" maxlength="300" value=${note} onInput=${(e) => setNote(e.target.value)} placeholder="For example: she was unwell, prefers an evening class" /></label>
      <div class="row"><button class="btn" disabled=${busy} onClick=${ask}>Send to care team</button><button class="btn2" onClick=${() => setAsking(null)}>Cancel</button></div>
    </div>`}
  </div>`;
}

// Everyone who booked a group class, each with their attendance.
function People({ people, reload, simple }) {
  return html`<div class="scroll"><table class="t att"><thead><tr><th scope="col">Name</th><th scope="col">Phone</th><th scope="col">Came?</th></tr></thead>
    <tbody>${people.map((p) => html`<tr><td><b>${p.name}</b></td><td class="nw"><${Phone} n=${p.phone} /></td><td><${Attendance} p=${p} reload=${reload} simple=${simple} /></td></tr>`)}</tbody></table></div>`;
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
            <td class="nw end d-only"><span class="btn2 sm" aria-hidden="true">${isOpen ? 'Hide' : 'See people'}</span></td>
          </tr>
          ${isOpen && html`<tr class="detail"><td colspan="7"><${People} people=${c.people} reload=${reload} /></td></tr>`}`;
      })}</tbody></table></div>${pager.bar}`;
}

// Completed 1-to-1 sessions as a table, attendance in each row.
function OnesDone({ list, today, reload, empty, reset }) {
  const pager = usePager(list ?? [], reset);
  if (!list?.length) return html`<p class="empty">${empty || 'No 1-to-1 sessions have ended in the last 60 days.'}</p>`;
  return html`<div class="scroll"><table class="t done stackm">
      <thead><tr><th scope="col">Date</th><th scope="col" class="d-only">Time</th><th scope="col">Client</th><th scope="col">Phone</th><th scope="col">Class</th><th scope="col">Session</th><th scope="col">Came?</th></tr></thead>
      <tbody>${pager.rows.map((s) => html`<tr>
        <${DateTime} x=${s} date=${fmtDate(s.date)} />
        <td><b>${s.client}</b></td>
        <td class="nw"><${Phone} n=${s.phone} /></td>
        <td>${typeOf(s.title)}</td>
        <${SessCell} x=${s} />
        <td><${Attendance} p=${{ sessionId: s.id, name: s.client, att: s.att, attBy: s.attBy, followup: s.followup }} reload=${reload} /></td>
      </tr>`)}</tbody></table></div>${pager.bar}`;
}

// Active: clients with a session still to come. Completed: every booking done. Active first.
// Clicking a client opens their sessions: when they came, when they were absent, and what is still to come.
function Clients({ list, today, reload, what, tabs }) {
  const [done, setDone] = useState(false);
  const [q, setQ] = useState('');
  const [isOpen_, toggle] = useOpen();
  if (!list?.length) return html`<div class="toolbar">${tabs}</div><p class="empty">No clients in your ${what} yet.</p>`;
  // Search: by name (anywhere in it, capitals ignored) or phone number (digits only, so "98450 102" finds
  // "+91 98450 10203"). The Active / Completed counts follow it.
  const words = q.trim().toLowerCase(), digits = q.replace(/\D/g, '');
  const found = words ? list.filter((c) => c.name.toLowerCase().includes(words) || (digits.length >= 3 && c.phone.replace(/\D/g, '').includes(digits))) : list;
  const active = found.filter((c) => c.next), finished = found.filter((c) => !c.next);
  const shown = done ? finished : active;
  const at = (x) => (x ? `${fmtDate(x.date, today)}, ${fmtTime(x.start)}` : '—');
  // Group / 1-to-1 on the left, Active / Completed on the right; the search sits on top of the table, in its box.
  return html`<div class="toolbar">${tabs}<div class="subtabs" role="group" aria-label="Show clients">
      <button class=${done ? '' : 'on'} aria-pressed=${!done} onClick=${() => setDone(false)}>Active <span class="n plain-n">${active.length}</span></button>
      <button class=${done ? 'on' : ''} aria-pressed=${done} onClick=${() => setDone(true)}>Completed <span class="n plain-n">${finished.length}</span></button>
    </div></div>
    <div class="tablebox"><div class="tablebar">
      <input type="search" class="in search" placeholder="Search by name or phone number" aria-label="Search clients by name or phone number" value=${q} onInput=${(e) => setQ(e.target.value)} /></div>
    ${!shown.length ? html`<p class="boxempty">${words ? `No ${done ? 'completed' : 'active'} client matches “${q.trim()}”.` : done ? `No clients have finished all their ${what} yet.` : `No clients with ${what} coming up.`}</p>` : html`<div class="scroll"><table class="t">
      <thead><tr><th scope="col">Client</th><th scope="col" class="d-only">Phone</th><th scope="col" class="num d-only">Booked</th><th scope="col" class="num d-only">Came</th><th scope="col" class="num d-only">Missed</th><th scope="col" class="gapl d-only">${done ? 'Last session' : 'Next'}</th><th scope="col"><span class="sr">Sessions</span></th></tr></thead>
      <tbody>${shown.map((c) => {
        const isOpen = isOpen_(c.id);
        return html`<tr class=${`click${isOpen ? ' open' : ''}`} onClick=${() => toggle(c.id)}>
            <td><button class="plain" aria-expanded=${isOpen}>${c.name}</button>
              ${c.phone && html`<span class="hint m-only"><${Phone} n=${c.phone} /></span>`}
              <span class="hint m-only">${c.booked} booked · ${c.present} came · ${c.absent} missed</span>
              <span class="hint m-only">${done ? 'Last' : 'Next'}: ${at(done ? c.last : c.next)}</span></td>
            <td class="nw d-only"><${Phone} n=${c.phone} /></td>
            <td class="num d-only">${c.booked}</td><td class="num d-only">${c.present > 0 ? html`<span class="pos">${c.present}</span>` : 0}</td><td class="num d-only">${c.absent > 0 ? html`<span class="neg">${c.absent}</span>` : 0}</td>
            <td class="gapl nw d-only">${at(done ? c.last : c.next)}</td>
            <td class="nw end"><span class="btn2 sm" aria-hidden="true">${isOpen ? 'Hide' : 'Sessions'}</span></td>
          </tr>
          ${isOpen && html`<tr class="detail"><td colspan="7"><${ClientSessions} c=${c} today=${today} reload=${reload} group=${what === 'group classes'} /></td></tr>`}`;
      })}</tbody></table></div>`}</div>`;
}

// One client's sessions: first the ones that ended (newest first) with whether they came, to mark or change; then
// what is still to come.
function ClientSessions({ c, today, reload, group }) {
  const [editing, flipEdit] = useOpen();
  const [adding, setAdding] = useState(false);
  // A server still running older code sends no session list: say so instead of breaking the page.
  if (!Array.isArray(c.sessions)) return html`<p class="muted">Couldn't load this client's sessions. Reload the page; if it still shows this, the dashboard server needs a restart.</p>`;
  const past = c.sessions.filter((s) => s.ended), next = c.sessions.filter((s) => !s.ended).reverse();
  return html`<div class="stack">
    ${past.length ? html`<div class="scroll"><table class="t done stackm">
      <thead><tr><th scope="col">Date</th><th scope="col" class="d-only">Time</th><th scope="col">Session</th><th scope="col">Came?</th></tr></thead>
      <tbody>${past.map((s) => html`<tr>
        <${DateTime} x=${s} date=${fmtDate(s.date)} />
        <td>${s.title}${sessOf(s) && html`<span class="hint">${sessOf(s).slice(3)}</span>`}</td>
        <td><${Attendance} p=${{ sessionId: s.id, name: c.name, att: s.att, attBy: s.attBy, followup: s.followup }} reload=${reload} /></td>
      </tr>`)}</tbody></table></div>` : html`<p class="muted">No sessions have happened yet.</p>`}
    ${next.length > 0 && html`<div class="scroll"><table class="t done stackm">
      <thead><tr><th scope="col">Coming up</th><th scope="col" class="d-only">Time</th><th scope="col">Session</th><th scope="col"><span class="sr">Change</span></th></tr></thead>
      <tbody>${next.map((s) => html`<tr class=${editing(s.id) ? 'open' : ''}>
        <${DateTime} x=${s} date=${fmtDate(s.date)} />
        <td>${s.title}${sessOf(s) && html`<span class="hint">${sessOf(s).slice(3)}</span>`}</td>
        <td class="nw end"><button class="btn2 sm" ...${lockedChange(s, editing(s.id))} aria-expanded=${editing(s.id)} onClick=${() => flipEdit(s.id)}>${editing(s.id) ? 'Close' : 'Change'}</button></td>
      </tr>
      ${editing(s.id) && html`<tr class="detail"><td colspan="4">
        ${group && html`<p class="muted">Only for ${c.name}: moving it moves her into the class at that time, if there is one.</p>`}
        <${SessionEdit} x=${s} sessionId=${s.id} what="session" reload=${reload} onClose=${() => flipEdit(s.id)} /></td></tr>`}`)}</tbody></table></div>`}
    ${adding ? html`<${SessionAdd} c=${c} group=${group} reload=${reload} onClose=${() => setAdding(false)} />`
      : c.sessions.length > 0 && html`<div><button class="btn2" onClick=${() => setAdding(true)}>Add a session</button></div>`}
  </div>`;
}

// ---------- the owner's pages ----------
const OWNER_NAV = [
  { key: 'experts', label: 'Experts', subs: [] },
  { key: 'followups', label: 'Follow-ups', subs: [] },
  { key: 'changes', label: 'Changes', subs: [] },
];
const OWNER_TITLES = {
  experts: 'Experts',
  followups: 'Follow-ups',
  changes: 'Changes',
};
const teachLabel = (t) => (t.group && t.one ? 'Group and 1-to-1' : t.group ? 'Group' : t.one ? '1-to-1' : 'Nothing yet');

function Owner({ me, signOut }) {
  const [hash, go] = useHash();
  const cur = OWNER_NAV.some((t) => t.key === hash) ? hash : 'experts';
  const [data, setData] = useState(null);
  const [fus, setFus] = useState(null);
  const [chg, setChg] = useState(null);
  const [err, setErr] = useState('');
  const reload = useCallback(() => Promise.all([api('/api/owner/experts').then(setData), api('/api/owner/followups').then((d) => setFus(d.followups)), api('/api/owner/changes').then((d) => setChg(d.changes))])
    .then(() => setErr(''), (x) => setErr(x.message)), []);
  useEffect(() => { reload(); }, []);
  const title = OWNER_TITLES[cur];
  const openFus = fus?.filter((f) => f.status === 'open').length ?? 0, openChg = chg?.filter((x) => x.status === 'open').length ?? 0;
  const nav = OWNER_NAV.map((t) => (t.key === 'followups' && openFus ? { ...t, label: `Follow-ups (${openFus})` } : t.key === 'changes' && openChg ? { ...t, label: `Changes (${openChg})` } : t));
  let body = html`<p class="muted">Loading…</p>`;
  if (data && fus && chg) {
    if (cur === 'experts') body = html`<${OwnerExperts} data=${data} reload=${reload} />`;
    else if (cur === 'changes') body = html`<${OwnerChanges} list=${chg} reload=${reload} />`;
    else body = html`<${OwnerFollowups} list=${fus} reload=${reload} />`;
  }
  return html`<${Shell} me=${me} line="Owner" nav=${nav} page=${cur} go=${go} title=${title} signOut=${signOut}
    note="Only you see these pages. Every expert can sign in and do everything on their own dashboard.">
    ${err && html`<p class="err" role="alert">${err}</p>`}${body}</${Shell}>`;
}

function OwnerExperts({ data, reload }) {
  const [busy, setBusy] = useState('');
  const [removing, setRemoving] = useState(null);
  const setAccess = async (e, enabled) => {
    setRemoving(null);
    setBusy(e.id);
    try {
      await api('/api/owner/access', { proId: e.id, enabled });
      toast(enabled ? `${e.name} can sign in again with ${e.email}.` : `${e.name} is blocked and signed out.`);
      await reload();
    } catch (x) { toast(x.message, true); }
    setBusy('');
  };
  if (!data.experts.length) return html`<p class="empty">No experts in the admin dashboard yet.</p>`;
  return html`${removing && html`<${Ask} title=${`Block ${removing.name}?`} text="They are signed out at once and cannot sign in. Their profile in the admin dashboard stays, and you can unblock them later."
      no="Don't block" yes="Block" onYes=${() => setAccess(removing, false)} onNo=${() => setRemoving(null)} />`}
  <p class="muted">Names, emails, services and Cal.com links come from the admin dashboard. To add or change an expert, do it there.</p>
  <div class="scroll"><table class="t"><thead><tr><th scope="col">Expert</th><th scope="col">Teaches</th><th scope="col">Meeting app</th><th scope="col" class="num">Today</th><th scope="col" class="num">To mark</th><th scope="col" class="num">No link</th><th scope="col" class="gapl">Dashboard</th></tr></thead>
  <tbody>${data.experts.map((e) => { const tl = teachLabel(e.teaches); return html`<tr>
    <td><b>${e.name}</b><span class="hint">${e.designation}${e.active ? '' : ' · not active'}</span><span class="hint">${e.email || 'No email in admin'}</span></td>
    <td class="nw">${tl}</td>
    <td class="nw">${e.app || html`<span class="muted" title="No Zoom or Google Meet links in their sessions yet">—</span>`}${e.calUrl && html`<span class="hint link" title=${e.calUrl}>${e.calUrl.replace(/^https?:\/\//, '')}</span>`}
      ${e.connected.map((c) => html`<span class=${`hint${c.broken ? ' nolink' : ''}`}>${APPS[c.app]} ${c.broken ? 'stopped working' : 'connected'}</span>`)}
      ${!e.connected.length && (data.connectReady?.zoom || data.connectReady?.meet) && html`<span class="hint">Not connected</span>`}</td>
    <td class="num">${e.counts.today}</td><td class="num">${e.counts.toMark}</td><td class="num">${e.counts.noLink ? html`<span class="nolink">${e.counts.noLink}</span>` : 0}</td>
    <td class="gapl">${e.blocked
      ? html`<div class="row nowrap"><span class="chip red">Blocked</span><button class="btn2" disabled=${busy === e.id} onClick=${() => setAccess(e, true)}>Unblock</button></div>`
      : e.access ? html`<div class="row nowrap"><span class="chip green">Can sign in</span><button class="btn2 danger" disabled=${busy === e.id} onClick=${() => setRemoving(e)}>Block</button></div>`
        : html`<span class="muted">${e.email ? 'Not active in admin' : 'Add an email in admin first'}</span>`}</td>
  </tr>`; })}</tbody></table></div>`;
}

// What experts changed in the app's sessions. Each needs the client told (and maybe Cal.com updated), then Mark done.
const ACTION = { change: 'Moved or changed', cancel: 'Cancelled', add: 'Added' };
const slotText = (x) => (x ? `${fmtDate(x.date)}, ${fmtTime(x.start)} – ${fmtTime(x.end)}` : '—');
function OwnerChanges({ list, reload }) {
  const [busy, setBusy] = useState(0);
  const done = async (x) => {
    setBusy(x.id);
    try { await api('/api/owner/changes/done', { id: x.id }); toast('Marked done.'); await reload(); } catch (e) { toast(e.message, true); }
    setBusy(0);
  };
  const linkNote = (x) => x.before && x.after && x.before.meetUrl !== x.after.meetUrl ? html`<span class="hint">New link: ${x.after.meetUrl || 'none'}</span>` : null;
  const open = list.filter((x) => x.status === 'open'), closed = list.filter((x) => x.status !== 'open');
  const table = (rows, isOpen) => html`<div class="scroll"><table class="t"><thead><tr><th scope="col">When</th><th scope="col">Expert</th><th scope="col">What</th><th scope="col">Session</th><th scope="col">Was</th><th scope="col">Now</th><th scope="col"><span class="sr">Action</span></th></tr></thead>
    <tbody>${rows.map((x) => html`<tr>
      <td class="nw">${new Date(x.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}<span class="hint">${new Date(x.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span></td>
      <td>${x.expert}</td>
      <td class="nw">${ACTION[x.action] ?? x.action}</td>
      <td><b>${x.title}</b><span class="hint">${x.client ? x.client : plural(x.people, 'person', 'people')}${x.kind === 'group' ? ' · group class' : ''}</span></td>
      <td class="nw">${slotText(x.before)}</td>
      <td class="nw">${x.action === 'cancel' ? html`<span class="neg">Cancelled</span>` : slotText(x.after)}${linkNote(x)}</td>
      <td>${isOpen ? html`<button class="btn2" disabled=${busy === x.id} onClick=${() => done(x)}>Mark done</button>` : html`<span class="chip green">Done</span>`}</td></tr>`)}</tbody></table></div>`;
  return html`
    ${open.length ? table(open, true) : html`<p class="good">Nothing waiting.</p>`}
    ${closed.length > 0 && html`<h2 class="h2">Done in the last 30 days</h2>${table(closed, false)}`}`;
}

function OwnerFollowups({ list, reload }) {
  const [busy, setBusy] = useState(0);
  const done = async (f) => {
    setBusy(f.id);
    try { await api('/api/owner/followups/done', { id: f.id }); toast('Marked done. The expert sees it.'); await reload(); } catch (x) { toast(x.message, true); }
    setBusy(0);
  };
  const open = list.filter((f) => f.status === 'open'), closed = list.filter((f) => f.status !== 'open');
  const table = (rows, isOpen) => html`<div class="scroll"><table class="t"><thead><tr><th scope="col">Asked</th><th scope="col">Expert</th><th scope="col">Client</th><th scope="col">Missed</th><th scope="col">Asked for</th><th scope="col">Note</th><th scope="col"><span class="sr">Action</span></th></tr></thead>
    <tbody>${rows.map((f) => html`<tr>
      <td>${new Date(f.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</td><td>${f.expert}</td><td><b>${f.client}</b><span class="hint muted">${f.customerId}</span></td>
      <td>${f.title}${f.date ? `, ${fmtDate(f.date)} ${fmtTime(f.start)}` : ''}</td>
      <td>${f.action === 'extend' ? 'One more session in the package' : 'A make-up class'}</td><td>${f.note || '—'}</td>
      <td>${isOpen ? html`<button class="btn2" disabled=${busy === f.id} onClick=${() => done(f)}>Mark done</button>` : html`<span class="chip green">Done</span>`}</td></tr>`)}</tbody></table></div>`;
  return html`
    ${open.length ? table(open, true) : html`<p class="good">Nothing waiting.</p>`}
    ${closed.length > 0 && html`<h2 class="h2">Done in the last 30 days</h2>${table(closed, false)}`}`;
}

render(html`<${App} />`, document.getElementById('root'));
