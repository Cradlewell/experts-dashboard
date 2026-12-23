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
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Every class and session card starts with its time, like a timetable: the day, the start time large, the end time.
const Slot = ({ x, today }) => html`<div class="slot"><span>${x.date === today ? 'Today' : fmtDate(x.date)}</span><b>${fmtTime(x.start)}</b><span>to ${fmtTime(x.end)}</span></div>`;

async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/me' && !path.startsWith('/api/auth/')) location.reload(); // signed out (or access removed)
  if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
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
      <p class="muted">No email? Check your spam folder. If it still does not come, ask the owner to give you access.</p>
      <div class="row"><button class="btn2" onClick=${() => { setStep('email'); setErr(''); }}>Use a different email</button><button class="btn2" disabled=${busy} onClick=${ask}>Send a new code</button></div>`}
  </section></div>`;
}

// ---------- layout ----------
function Shell({ me, line, nav, page, go, title, hint, note, signOut, children }) {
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
        <div><h1>${title}</h1>${hint && html`<p>${hint}</p>`}</div>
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
  overview: ['Overview', 'Your day at a glance'],
  'group.today': ['Group classes', "Today's classes still to come. Once a class ends it moves to Completed."],
  'group.upcoming': ['Group classes', 'Classes coming up, and how many people booked'],
  'group.completed': ['Group classes', 'Classes that have ended, today\'s too. Mark who came.'],
  'one.today': ['1-to-1 sessions', "Today's sessions still to come. Once one ends, it moves to Completed."],
  'one.upcoming': ['1-to-1 sessions', 'Sessions coming up'],
  'one.completed': ['1-to-1 sessions', 'Sessions that have ended. Mark if the client came.'],
  'clients.group': ['Clients', 'Families in your group classes. Names only.'],
  'clients.one': ['Clients', 'Families in your 1-to-1 sessions. Names only.'],
};
const ACCESS_TEXT = ['', 'Read: you can look, not change anything here.', 'Write: you can mark attendance and ask for a make-up.', 'Edit: you can also change a mark and ask to extend a package.'];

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
  const [hash, go] = useHash();
  const nav = data?.nav ?? me.nav ?? [];
  const pages = nav.flatMap((t) => (t.subs.length ? t.subs.map((s) => s.key) : [t.key]));
  const page = pages.includes(hash) ? hash : pages[0];
  const tab = nav.find((t) => t.subs.some((s) => s.key === page));
  const [title, hint] = page ? TITLES[page] : ['Welcome', ''];
  const note = 'You see only your own classes, sessions and clients. The Cradlewell owner sets which tabs you have.';
  const shell = (children) => html`<${Shell} me=${me} line=${data?.me?.designation || 'Experts dashboard'} nav=${nav} page=${page} go=${go} title=${title} hint=${hint} note=${note} signOut=${signOut}>${children}</${Shell}>`;
  if (!data) return shell(err ? html`<p class="err" role="alert">${err}</p>` : html`<p class="muted">Loading…</p>`);
  if (!page) return shell(html`<p class="empty">The owner has not given you any tabs yet.</p>`);
  const today = data.now.date;
  const lv = data.levels[page] ?? 0;
  let body = null;
  if (page === 'overview') body = html`<${Overview} data=${data} go=${go} pages=${pages} />`;
  else if (page === 'group.today') body = html`<${ClassList} list=${data.groupToday} today=${today} empty="No more group classes today." />`;
  else if (page === 'group.upcoming') body = html`<${ClassList} list=${data.groupUpcoming} today=${today} empty="No group classes coming up in the next 60 days." />`;
  else if (page === 'group.completed') body = html`<${ClassesDone} list=${data.groupCompleted} today=${today} level=${lv} reload=${reload} />`;
  else if (page === 'one.today') body = html`<${OneList} list=${data.oneToday} today=${today} empty="No more 1-to-1 sessions today." />`;
  else if (page === 'one.upcoming') body = html`<${OneList} list=${data.oneUpcoming} today=${today} empty="No 1-to-1 sessions coming up in the next 60 days." />`;
  else if (page === 'one.completed') body = html`<${OnesDone} list=${data.oneCompleted} today=${today} level=${lv} reload=${reload} />`;
  else if (page === 'clients.group') body = html`<${Clients} list=${data.clientsGroup} today=${today} what="group classes" />`;
  else if (page === 'clients.one') body = html`<${Clients} list=${data.clientsOne} today=${today} what="1-to-1 sessions" />`;
  return shell(html`
    <${SubTabs} tab=${tab} page=${page} go=${go} />
    ${page.endsWith('.completed') && html`<p class=${lv >= 2 ? 'muted' : 'warn'}>Your access here: ${ACCESS_TEXT[lv]}</p>`}
    ${err && html`<p class="err" role="alert">${err}</p>`}
    ${body}`);
}

function Overview({ data, go, pages }) {
  const o = data.overview, t = data.me.teaches, today = data.now.date;
  const todayTiles = [
    t.group && [o.groupToday, 'Group classes'],
    t.one && [o.oneToday, '1-to-1 sessions'],
    [o.peopleToday, 'People booked'],
  ].filter(Boolean);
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
    ${!o.next.length && html`<p class="empty">Nothing booked in the next 60 days.</p>`}
    <div class="stack">${o.next.map((x) => html`<div class="card item timed"><${Slot} x=${x} today=${today} /><div class="body row">
      <div class="grow"><b>${x.title}</b><div class="muted">${x.kind === 'one' ? `1-to-1 with ${x.who}` : `Group class · ${x.who}`}</div></div>
      <${LinkButtons} link=${x.link} /></div></div>`)}</div>`;
}

function ClassList({ list, today, empty }) {
  if (!list?.length) return html`<p class="empty">${empty}</p>`;
  return html`<div class="stack">${list.map((c) => html`<div class="card item timed"><${Slot} x=${c} today=${today} /><div class="body row">
    <div class="grow"><b>${c.title}</b><div class="muted">${plural(c.booked, 'person', 'people')} booked</div></div>
    <${LinkButtons} link=${c.link} ended=${c.ended} /></div></div>`)}</div>`;
}

function OneList({ list, today, empty }) {
  if (!list?.length) return html`<p class="empty">${empty}</p>`;
  return html`<div class="stack">${list.map((s) => html`<div class="card item timed"><${Slot} x=${s} today=${today} /><div class="body row">
    <div class="grow"><b>${s.client}</b><div class="muted">${s.title}${s.seq && s.of ? ` · session ${s.seq} of ${s.of}` : ''}</div></div>
    <${LinkButtons} link=${s.link} ended=${s.ended} /></div></div>`)}</div>`;
}

// Present / absent for one person, and what happens after an absence.
function Attendance({ p, level, reload }) {
  const [asking, setAsking] = useState(null); // 'makeup' | 'extend'
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const can = p.att ? level >= 3 : level >= 2;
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
  return html`<div class="stack">
    <div class="row">
      <div class="seg" role="group" aria-label=${`Attendance for ${p.name}`}>
        <button class=${p.att === 'present' ? 'in-on' : ''} aria-pressed=${p.att === 'present'} disabled=${!can || busy || !!fu} onClick=${() => mark('present')}>Present</button>
        <button class=${p.att === 'absent' ? 'out-on' : ''} aria-pressed=${p.att === 'absent'} disabled=${!can || busy} onClick=${() => mark('absent')}>Absent</button>
      </div>
      ${!p.att && html`<span class="muted">${level >= 2 ? 'Not marked' : 'Not marked · view only'}</span>`}
      ${p.att && !fu && level === 2 && html`<span class="muted">Changing a mark needs Edit access</span>`}
      ${p.att === 'absent' && fu && html`<span class=${`chip ${fu.status === 'done' ? 'green' : 'grey'}`}>${fu.action === 'extend' ? 'Extension' : 'Make-up'} ${fu.status === 'done' ? 'done by the care team' : 'asked · waiting for the care team'}</span>`}
      ${p.att === 'absent' && !fu && !asking && html`
        <button class="btn2" disabled=${level < 2} onClick=${() => setAsking('makeup')}>Ask for a make-up</button>
        ${level >= 3 && html`<button class="btn2" onClick=${() => setAsking('extend')}>Ask to extend package</button>`}`}
    </div>
    ${asking && html`<div class="card item">
      <label class="lab">${asking === 'extend' ? 'Ask the care team to add one more session to the package' : 'Ask the care team for a make-up class'} (note, optional)
        <textarea class="in" maxlength="300" value=${note} onInput=${(e) => setNote(e.target.value)} placeholder="For example: she was unwell, prefers an evening class" /></label>
      <div class="row"><button class="btn" disabled=${busy} onClick=${ask}>Send to care team</button><button class="btn2" onClick=${() => setAsking(null)}>Cancel</button></div>
    </div>`}
  </div>`;
}

function OpenFilter({ only, set, n }) {
  return html`<div class="subtabs small" role="group" aria-label="Show"><button class=${only ? 'on' : ''} aria-pressed=${only} onClick=${() => set(true)}>Still to mark <span class="n">${n}</span></button><button class=${only ? '' : 'on'} aria-pressed=${!only} onClick=${() => set(false)}>All</button></div>`;
}

function ClassesDone({ list, today, level, reload }) {
  const [only, setOnly] = useState(false);
  if (!list?.length) return html`<p class="empty">No group classes have ended in the last 60 days.</p>`;
  const open = list.filter((c) => c.counts.unmarked > 0);
  const shown = only ? open : list;
  return html`<${OpenFilter} only=${only} set=${setOnly} n=${open.length} />${!shown.length && html`<p class="good">Every class is marked.</p>`}<div class="stack">${shown.map((c) => html`<section class="card item timed" aria-label=${`${c.title}, ${when(c, today)}`}><${Slot} x=${c} today=${today} />
    <div class="body stack">
      <div class="row"><div class="grow"><b>${c.title}</b>
        <div class="muted num">${c.counts.present} present · ${c.counts.absent} absent · ${c.counts.unmarked} not marked</div></div>
        ${c.counts.unmarked > 0 && html`<span class="chip red">${plural(c.counts.unmarked, 'person', 'people')} to mark</span>`}</div>
      <div class="scroll"><table class="t att"><thead><tr><th scope="col">Name</th><th scope="col">Came?</th></tr></thead>
        <tbody>${c.people.map((p) => html`<tr><td><b>${p.name}</b></td><td><${Attendance} p=${p} level=${level} reload=${reload} /></td></tr>`)}</tbody></table></div>
    </div>
  </section>`)}</div>`;
}

function OnesDone({ list, today, level, reload }) {
  const [only, setOnly] = useState(false);
  if (!list?.length) return html`<p class="empty">No 1-to-1 sessions have ended in the last 60 days.</p>`;
  const open = list.filter((s) => !s.att);
  const shown = only ? open : list;
  return html`<${OpenFilter} only=${only} set=${setOnly} n=${open.length} />${!shown.length && html`<p class="good">Every session is marked.</p>`}<div class="stack">${shown.map((s) => html`<div class="card item timed"><${Slot} x=${s} today=${today} />
    <div class="body stack">
      <div><b>${s.client}</b><div class="muted">${s.title}${s.seq && s.of ? ` · session ${s.seq} of ${s.of}` : ''}</div></div>
      <${Attendance} p=${{ sessionId: s.id, name: s.client, att: s.att, followup: s.followup }} level=${level} reload=${reload} />
    </div>
  </div>`)}</div>`;
}

function Clients({ list, today, what }) {
  if (!list?.length) return html`<p class="empty">No clients in your ${what} yet.</p>`;
  return html`<div class="scroll"><table class="t"><thead><tr><th scope="col">Client</th><th scope="col">Booked</th><th scope="col">Came</th><th scope="col">Missed</th><th scope="col">Not marked</th><th scope="col">Next</th></tr></thead>
    <tbody>${list.map((c) => html`<tr><td><b>${c.name}</b></td><td class="num">${c.booked}</td><td class="num">${c.present}</td><td class="num">${c.absent}</td><td class="num">${c.unmarked}</td><td>${c.next ? `${fmtDate(c.next.date, today)}, ${fmtTime(c.next.start)}` : '—'}</td></tr>`)}</tbody></table></div>`;
}

// ---------- the owner's pages ----------
const OWNER_NAV = [
  { key: 'experts', label: 'Experts', subs: [] },
  { key: 'permissions', label: 'Permissions', subs: [] },
  { key: 'followups', label: 'Follow-ups', subs: [] },
];
const OWNER_TITLES = {
  experts: ['Experts', 'From your admin dashboard. Give dashboard access to the ones who should sign in.'],
  permissions: ['Permissions', 'Which tabs each expert sees, and what they can do there'],
  followups: ['Follow-ups', 'Make-ups and extensions experts asked for. Do them in the admin dashboard, then mark them done here.'],
};
const teachLabel = (t) => (t.group && t.one ? 'Group and 1-to-1' : t.group ? 'Group' : t.one ? '1-to-1' : 'Nothing yet');

function Owner({ me, signOut }) {
  const [hash, go] = useHash();
  const [page, selFromHash] = hash.split(':');
  const cur = OWNER_NAV.some((t) => t.key === page) ? page : 'experts';
  const [data, setData] = useState(null);
  const [fus, setFus] = useState(null);
  const [err, setErr] = useState('');
  const reload = useCallback(() => Promise.all([api('/api/owner/experts').then(setData), api('/api/owner/followups').then((d) => setFus(d.followups))]).then(() => setErr(''), (x) => setErr(x.message)), []);
  useEffect(() => { reload(); }, []);
  const [title, hint] = OWNER_TITLES[cur];
  const openCount = fus?.filter((f) => f.status === 'open').length ?? 0;
  const nav = OWNER_NAV.map((t) => (t.key === 'followups' && openCount ? { ...t, label: `Follow-ups (${openCount})` } : t));
  let body = html`<p class="muted">Loading…</p>`;
  if (data && fus) {
    if (cur === 'experts') body = html`<${OwnerExperts} data=${data} reload=${reload} go=${go} />`;
    else if (cur === 'permissions') body = html`<${OwnerPerms} data=${data} sel=${selFromHash} go=${go} reload=${reload} />`;
    else body = html`<${OwnerFollowups} list=${fus} reload=${reload} />`;
  }
  return html`<${Shell} me=${me} line="Owner" nav=${nav} page=${cur} go=${go} title=${title} hint=${hint} signOut=${signOut}
    note="Only you see these pages. Experts never see the expert list, permissions or follow-ups.">
    ${err && html`<p class="err" role="alert">${err}</p>`}${body}</${Shell}>`;
}

function OwnerExperts({ data, reload, go }) {
  const [busy, setBusy] = useState('');
  const [removing, setRemoving] = useState(null);
  const setAccess = async (e, enabled) => {
    setRemoving(null);
    setBusy(e.id);
    try {
      await api('/api/owner/access', { proId: e.id, enabled });
      toast(enabled ? `${e.name} can now sign in with ${e.email}. Choose their tabs.` : `Access removed for ${e.name}.`);
      await reload();
      if (enabled) go(`permissions:${e.id}`);
    } catch (x) { toast(x.message, true); }
    setBusy('');
  };
  if (!data.experts.length) return html`<p class="empty">No experts in the admin dashboard yet.</p>`;
  return html`${removing && html`<${Ask} title=${`Remove access for ${removing.name}?`} text="They are signed out at once. Their profile in the admin dashboard stays, and you can give access again later."
      no="Keep access" yes="Remove access" onYes=${() => setAccess(removing, false)} onNo=${() => setRemoving(null)} />`}
  <p class="muted">Names, emails, services and Cal.com links come from the admin dashboard. To add or change an expert, do it there.</p>
  <div class="scroll"><table class="t"><thead><tr><th scope="col">Expert</th><th scope="col">Teaches</th><th scope="col">Meeting app</th><th scope="col">Today</th><th scope="col">To mark</th><th scope="col">No link</th><th scope="col">Dashboard</th></tr></thead>
  <tbody>${data.experts.map((e) => { const tl = teachLabel(e.teaches); return html`<tr>
    <td><b>${e.name}</b><span class="hint">${e.designation}${e.active ? '' : ' · not active'}</span><span class="hint">${e.email || 'No email in admin'}</span></td>
    <td class="nw">${tl}</td>
    <td class="nw">${e.app}${e.calUrl && html`<span class="hint link" title=${e.calUrl}>${e.calUrl.replace(/^https?:\/\//, '')}</span>`}</td>
    <td class="num">${e.counts.today}</td><td class="num">${e.counts.toMark}</td><td class="num">${e.counts.noLink ? html`<span class="nolink">${e.counts.noLink}</span>` : 0}</td>
    <td>${e.access
      ? html`<div class="row nowrap"><button class="btn2" onClick=${() => go(`permissions:${e.id}`)}>Permissions</button><button class="btn2 danger" disabled=${busy === e.id} onClick=${() => setRemoving(e)}>Remove</button></div>`
      : e.email && e.active ? html`<button class="btn" disabled=${busy === e.id} onClick=${() => setAccess(e, true)}>Give access</button>`
        : html`<span class="muted">${e.email ? 'Not active in admin' : 'Add an email in admin first'}</span>`}</td>
  </tr>`; })}</tbody></table></div>`;
}

function OwnerPerms({ data, sel, go, reload }) {
  const team = data.experts.filter((e) => e.access);
  const e = team.find((x) => x.id === sel) ?? team[0];
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(e ? { ...e.perms } : null); }, [e?.id, JSON.stringify(e?.perms)]);
  if (!team.length) return html`<p class="empty">Nobody has dashboard access yet. Give access on the Experts page.</p>`;
  if (!draft) return null;
  const changed = JSON.stringify(draft) !== JSON.stringify(e.perms);
  const save = async () => {
    setBusy(true);
    try { await api('/api/owner/perms', { proId: e.id, perms: draft }); toast(`Saved. ${e.name} sees the change next time a page opens.`); await reload(); } catch (x) { toast(x.message, true); }
    setBusy(false);
  };
  const tl = teachLabel(e.teaches);
  return html`<div class="cols">
    <section class="left stack" aria-label="Experts with access">
      ${team.map((x) => html`<button class=${`pick${x.id === e.id ? ' on' : ''}`} aria-pressed=${x.id === e.id} onClick=${() => go(`permissions:${x.id}`)}><b>${x.name}</b><span class="muted">${x.email}</span></button>`)}
    </section>
    <section class="right stack">
      <div class="row"><h2 class="h2 grow">What ${e.name} can do</h2><span class="chip">${tl}</span><span class="chip">${e.app}</span></div>
      <p class="muted">Tabs follow what ${e.name} teaches in the admin dashboard: ${e.teaches.group && e.teaches.one ? 'group classes and 1-to-1 sessions' : e.teaches.group ? 'group classes only, so there is no 1-to-1 tab' : e.teaches.one ? '1-to-1 sessions only, so there is no group tab' : 'nothing yet'}. Write and Edit only matter on Completed.</p>
      <div class="scroll"><table class="t"><thead><tr><th scope="col">Tab</th>${data.levels.map((l) => html`<th scope="col">${l}</th>`)}</tr></thead>
        <tbody>${e.rows.map((r) => {
          const off = r.parent && !(draft[r.parent] > 0);
          const cur = off ? 0 : Math.min(draft[r.key] ?? 0, r.max);
          return html`<tr class=${r.parent ? 'sub' : ''}><th scope="row">${r.label}<span class="hint">${off ? 'Hidden: the tab above is off' : r.hint}</span></th>
            ${data.levels.map((l, n) => html`<td><button class=${`lv${cur === n ? ` on${n === 0 ? ' zero' : ''}` : ''}`} role="radio" aria-checked=${cur === n} aria-label=${`${r.label}: ${l}`}
              disabled=${off || n > r.max} title=${n > r.max ? 'Not used on this tab' : ''} onClick=${() => setDraft({ ...draft, [r.key]: n })}>${l}</button></td>`)}</tr>`;
        })}</tbody></table></div>
      <div class="row"><span class="grow muted">${changed ? 'Not saved yet.' : 'Saved.'}</span>
        <button class="btn2" disabled=${!changed || busy} onClick=${() => setDraft({ ...e.perms })}>Undo changes</button>
        <button class="btn" disabled=${!changed || busy} onClick=${save}>Save permissions</button></div>
    </section>
  </div>`;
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
