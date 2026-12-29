// End-to-end check of the whole dashboard against a TEST database (cradlewell_xd_test, emptied and filled with demo
// data first). Signs in like a real person (email and password; reset links are read from the test outbox) and tries what each person may and
// may not do. Usage: npm run test:e2e
process.env.XD_MAIL_TEST = '1';
process.env.MYSQL_DATABASE = 'cradlewell_xd_test';
process.env.OWNER_EMAILS = 'owner@example.com';
delete process.env.XD_DEV_CODES;
process.env.XD_DEFAULT_PASSWORD = ''; // the default password is expert@123, whatever .env.local says
// Experts connecting their own Zoom and Google: test app keys (Zoom and Google themselves are faked below), no company
// accounts and no made-up demo lists, whatever .env.local says.
Object.assign(process.env, { ZOOM_OAUTH_CLIENT_ID: 'test-zoom-id', ZOOM_OAUTH_CLIENT_SECRET: 'test-zoom-secret', GOOGLE_OAUTH_CLIENT_ID: 'test-google-id',
  GOOGLE_OAUTH_CLIENT_SECRET: 'test-google-secret', XD_PUBLIC_URL: '', XD_AUTO_DEMO: '', ZOOM_ACCOUNT_ID: '', GOOGLE_SERVICE_ACCOUNT_FILE: '', GOOGLE_REFRESH_TOKEN: '' });

const { makeDemo } = await import('./demo-db.mjs');
await makeDemo('cradlewell_xd_test', { quiet: true });
const { makeServer } = await import('../server.mjs');
const { connect, close, db } = await import('../server/db.mjs');
const { outbox } = await import('../server/mail.mjs');
const { addDays } = await import('../lib/time.mjs');
const { setConnectionsOn, tokenFor } = await import('../server/connect.mjs');
const { checkMeetings } = await import('../server/autoatt.mjs');
const { syncLinks, syncBusy } = await import('../server/links.mjs');
const { seal } = await import('../lib/seal.mjs');
const { syncJoinLinks } = await import('../server/join.mjs');
const { nowIST } = await import('../lib/time.mjs');
setConnectionsOn((await connect()).connections);
const srv = makeServer().listen(0);
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;

let failed = 0, passed = 0;
const check = (name, ok, extra = '') => { if (ok) passed += 1; else { failed += 1; console.log(`FAIL ${name} ${extra}`); } };

async function call(path, { body, cookie, type = 'application/json' } = {}) {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body !== undefined && { 'Content-Type': type }), ...(cookie && { Cookie: cookie }) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, json, text, headers: r.headers };
}
async function signIn(email, password = 'expert@123') {
  const r = await call('/api/auth/login', { body: { email, password } });
  return r.status === 200 ? r.headers.get('set-cookie').split(';')[0] : null;
}

try {
  // --- signing in: email and password ---
  const WRONG = 'That email or password is not right.';
  let n = outbox.length;
  const unknown = await call('/api/auth/login', { body: { email: 'nobody@example.com', password: 'expert@123' } });
  const wrongPw = await call('/api/auth/login', { body: { email: 'neha@example.com', password: 'not-her-password' } });
  check('unknown email and wrong password: the same answer', unknown.status === 400 && wrongPw.status === 400 && unknown.json.error === WRONG && wrongPw.json.error === WRONG);
  check('bad email refused', (await call('/api/auth/login', { body: { email: 'not-an-email', password: 'x' } })).status === 400);
  check('POST without JSON refused', (await call('/api/auth/login', { body: 'email=a@b.co', type: 'application/x-www-form-urlencoded' })).status === 415);
  let v = await call('/api/auth/login', { body: { email: 'NEHA@example.com ', password: 'expert@123' } });
  let neha = v.headers.get('set-cookie')?.split(';')[0];
  check('the default password signs in (email case and spaces ignored), HttpOnly, SameSite=Strict cookie', v.status === 200 && /HttpOnly/.test(v.headers.get('set-cookie')) && /SameSite=Strict/.test(v.headers.get('set-cookie')));
  check('spaces typed before or after the password: still signs in', (await call('/api/auth/login', { body: { email: 'neha@example.com', password: ' expert@123 ' } })).status === 200);
  check('no cookie: signed out', (await call('/api/me')).status === 401);
  check('forged cookie refused', (await call('/api/me', { cookie: neha.replace(/\.[\w-]+$/, '.AAAA') })).status === 401);
  check('she is told she is on the default password', (await call('/api/me', { cookie: neha })).json.defaultPassword === true);

  // Change password while signed in
  const change = (body, cookie = neha) => call('/api/me/password', { cookie, body });
  check('change password: the current one must be right', (await change({ current: 'wrong-one', next: 'neha-pass-1' })).status === 400);
  check('change password: at least 8 characters', (await change({ current: 'expert@123', next: 'short' })).status === 400);
  check('change password: not the default one again', (await change({ current: 'expert@123', next: 'expert@123' })).status === 400);
  const otherBrowser = neha;
  v = await change({ current: 'expert@123', next: 'neha-pass-1' });
  neha = v.headers.get('set-cookie')?.split(';')[0];
  check('change password: saved, this browser stays signed in', v.status === 200 && (await call('/api/me', { cookie: neha })).json.defaultPassword === false);
  check('change password: her other browsers are signed out', (await call('/api/me', { cookie: otherBrowser })).status === 401);
  const [[pwRow]] = await db().query("SELECT hash FROM xd_passwords WHERE who = 'expert:CW-E-101'");
  check('only a salted hash is kept, not the password', /^scrypt\$/.test(pwRow?.hash) && !pwRow.hash.includes('neha-pass-1'));
  check('the default password no longer works for her', (await call('/api/auth/login', { body: { email: 'neha@example.com', password: 'expert@123' } })).status === 400);
  check('her new password works next time', !!(await signIn('neha@example.com', 'neha-pass-1')));
  check('other experts still use the default', !!(await signIn('sowmya@example.com')));

  // Forgot password: a link by email, a new password, then sign in with it
  check('forgot, unknown email: same answer, no mail', (await call('/api/auth/forgot', { body: { email: 'nobody@example.com' } })).status === 200 && outbox.length === n);
  check('forgot: bad email refused', (await call('/api/auth/forgot', { body: { email: 'nope' } })).status === 400);
  check('forgot: Neha gets a link', (await call('/api/auth/forgot', { body: { email: 'Neha@example.com' } })).status === 200 && outbox.length === n + 1 && outbox.at(-1).to === 'neha@example.com');
  const token = /#reset=([\w-]+)/.exec(outbox.at(-1).text)?.[1];
  check('the link goes to this site (not one from the request), with a long token', /http:\/\/localhost:\d+\/#reset=/.test(outbox.at(-1).text) && token?.length >= 40);
  const [[resetRow]] = await db().query("SELECT token_hash FROM xd_resets WHERE email = 'neha@example.com'");
  check('only a hash of the token is kept', resetRow && resetRow.token_hash !== token);
  check('reset: a made-up token refused', (await call('/api/auth/reset', { body: { token: 'x'.repeat(43), password: 'neha-pass-2' } })).status === 400);
  check('reset: at least 8 characters', (await call('/api/auth/reset', { body: { token, password: 'short' } })).status === 400);
  check('reset: new password saved', (await call('/api/auth/reset', { body: { token, password: 'neha-pass-2' } })).status === 200);
  check('reset: the link works once', (await call('/api/auth/reset', { body: { token, password: 'neha-pass-3' } })).status === 400);
  check('reset: the old password stops working, her browsers are signed out', (await call('/api/auth/login', { body: { email: 'neha@example.com', password: 'neha-pass-1' } })).status === 400 && (await call('/api/me', { cookie: neha })).status === 401);
  neha = await signIn('neha@example.com', 'neha-pass-2');
  check('reset: signs in with the new password', !!neha);
  n = outbox.length;
  for (let i = 0; i < 3; i++) await call('/api/auth/forgot', { body: { email: 'neha@example.com' } });
  check('forgot: at most 3 links an hour for one email', outbox.length === n + 2, String(outbox.length - n));

  // --- Neha: teaches both ---
  const me = (await call('/api/me', { cookie: neha })).json;
  check('Neha (both): Overview, Group, 1-to-1, Clients, My times', JSON.stringify(me.nav.map((t) => t.key)) === '["overview","group","one","clients","times"]', JSON.stringify(me.nav));
  let view = (await call('/api/expert', { cookie: neha })).json;
  check('Neha has group classes today/upcoming/completed', Array.isArray(view.groupToday) && view.groupUpcoming.length > 0 && view.groupCompleted.length > 0);
  check('Neha has 1-to-1 sessions (private yoga)', view.oneCompleted.length > 0 && view.oneUpcoming.length > 0);
  check('Neha has both client lists', view.clientsGroup.length > 0 && view.clientsOne.length > 0);
  check('clients: name and phone, never email', !/@example/.test(JSON.stringify([view.clientsGroup, view.clientsOne, view.groupCompleted, view.oneCompleted, view.oneUpcoming])) && view.clientsGroup.every((c) => /^\+91 \d{5} \d{5}$/.test(c.phone)));
  check('owner pages closed to experts', (await call('/api/owner/experts', { cookie: neha })).status === 403);

  const done = view.groupCompleted[0].people[0], done2 = view.groupCompleted[0].people[1];
  check('mark present', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done.sessionId, status: 'present' } })).status === 200);
  check('change a mark', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done.sessionId, status: 'absent' } })).status === 200);
  check('and change it back', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done.sessionId, status: 'present' } })).status === 200);
  check('mark absent', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done2.sessionId, status: 'absent' } })).status === 200);
  check('upcoming group classes: a count, no names', view.groupUpcoming.every((c) => typeof c.booked === 'number' && !('people' in c)));
  check("today's classes: a count, no names", view.groupToday.every((c) => typeof c.booked === 'number' && !('people' in c)));
  check('today lists only what has not ended yet', [...view.groupToday, ...view.oneToday].every((x) => x.date === view.now.date && !x.ended));
  check('coming up on the overview: nothing that has ended', view.overview.next.every((x) => !x.ended));
  const [[future]] = await db().query("SELECT id FROM sessions WHERE pro_id = 'CW-E-101' AND date > CURDATE() LIMIT 1");
  check('cannot mark a class that has not happened', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: future.id, status: 'present' } })).status === 400);
  const [[other]] = await db().query("SELECT id FROM sessions WHERE pro_id = 'CW-E-102' AND date < CURDATE() LIMIT 1");
  // A mark filled in from Zoom is locked.
  const auto = view.groupCompleted[1].people[0];
  await db().query(`INSERT INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?, 'CW-E-101', ?, 'absent', 'auto:zoom', 0)`, [auto.sessionId, auto.clientId]);
  check('a mark from Zoom cannot be changed', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: auto.sessionId, status: 'present' } })).status === 403);
  const autoView = (await call('/api/expert', { cookie: neha })).json;
  check('the page says it came from Zoom', autoView.groupCompleted[1].people[0].attBy === 'zoom');
  check("cannot mark another expert's session", (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: other.id, status: 'present' } })).status === 404);
  check('make-up for someone present refused', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: done.sessionId, action: 'makeup' } })).status === 400);
  check('ask for a make-up', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: done2.sessionId, action: 'makeup', note: 'Was unwell' } })).status === 200);
  check('asked once only', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: done2.sessionId, action: 'makeup' } })).status === 400);
  const absentOne = view.oneCompleted[0];
  await call('/api/expert/attendance', { cookie: neha, body: { sessionId: absentOne.id, status: 'absent' } });
  check('ask to extend a package', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: absentOne.id, action: 'extend' } })).status === 200);
  view = (await call('/api/expert', { cookie: neha })).json;
  const c0 = view.groupCompleted[0];
  check('the class shows the marks and the follow-up', c0.people.find((p) => p.sessionId === done2.sessionId)?.followup?.action === 'makeup' && c0.counts.present >= 1);

  // --- changing, cancelling and adding sessions ---
  const one = view.oneUpcoming[0];
  const moveTo = addDays(view.now.date, 5);
  // Less than an hour before it starts: too late to change.
  {
    const { nowIST } = await import('../lib/time.mjs');
    const soon = new Date(Date.now() + 30 * 60e3), n = nowIST(soon);
    await db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES ('CW-S-SOON', 'CW-BK-SOON', 'CW-C-9001', 'CW-E-101', 'prenatal-yoga', 'Private Yoga Session', ?, ?, ?, 'online', 'confirmed', '{"private": true}')`,
      [n.date, n.time, nowIST(new Date(soon.getTime() + 45 * 60e3)).time]);
    check('change refused within an hour of the start', (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: 'CW-S-SOON', date: moveTo, start: '10:00', end: '11:00' } })).status === 400);
    check('the page knows it cannot be changed', [...(await call('/api/expert', { cookie: neha })).json.oneToday, ...(await call('/api/expert', { cookie: neha })).json.oneUpcoming].find((x) => x.id === 'CW-S-SOON')?.canChange === false);
    await db().query("DELETE FROM sessions WHERE id = 'CW-S-SOON'");
  }
  check('change refused: end before start', (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: one.id, date: moveTo, start: '10:00', end: '09:00' } })).status === 400);
  check('change refused: not a date', (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: one.id, date: '2026-02-31', start: '10:00', end: '11:00' } })).status === 400);
  check('change refused: a link that is not https', (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: one.id, date: moveTo, start: '10:00', end: '11:00', meetUrl: 'http://zoom.us/j/1' } })).status === 400);
  check('move a 1-to-1 session and change its link', (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: one.id, date: moveTo, start: '10:00', end: '10:45', meetUrl: 'https://zoom.us/j/999' } })).json?.people === 1);
  const [[moved]] = await db().query('SELECT date, start, end, JSON_UNQUOTE(JSON_EXTRACT(data, "$.meetUrl")) AS url FROM sessions WHERE id = ?', [one.id]);
  check('the move is in the app\'s sessions table', moved.date === moveTo && moved.start === '10:00' && moved.end === '10:45' && moved.url === 'https://zoom.us/j/999', JSON.stringify(moved));
  check("cannot change another expert's session", (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: other.id, date: moveTo, start: '10:00', end: '11:00' } })).status === 404);
  check("cannot cancel another expert's session", (await call('/api/expert/session/cancel', { cookie: neha, body: { sessionId: other.id } })).status === 404);
  check("cannot add to another expert's client", (await call('/api/expert/session/add', { cookie: neha, body: { sessionId: other.id, date: moveTo, start: '10:00', end: '11:00' } })).status === 404);

  const cls = view.groupUpcoming[0];
  const r1 = await call('/api/expert/session/change', { cookie: neha, body: { sessionId: cls.sessionId, whole: true, date: cls.date, start: '18:00', end: '19:00', meetUrl: cls.meetUrl } });
  check('move a whole group class: everyone in it moves', r1.json?.people === cls.booked, JSON.stringify(r1.json));
  view = (await call('/api/expert', { cookie: neha })).json;
  const movedCls = view.groupUpcoming.find((c) => c.date === cls.date && c.start === '18:00' && c.serviceId === cls.serviceId);
  check('the class shows at its new time with the same people', movedCls?.booked === cls.booked);
  const person = view.clientsGroup.find((c) => c.sessions.some((x) => x.id === movedCls.sessionId));
  check("cancel one person's booking in a class", (await call('/api/expert/session/cancel', { cookie: neha, body: { sessionId: movedCls.sessionId } })).json?.people === 1);
  view = (await call('/api/expert', { cookie: neha })).json;
  check('the class has one person less', view.groupUpcoming.find((c) => c.key === movedCls.key)?.booked === cls.booked - 1);
  const [[cancelled]] = await db().query('SELECT status FROM sessions WHERE id = ?', [movedCls.sessionId]);
  check('cancelled the app\'s way (status cancelled, row kept)', cancelled?.status === 'cancelled');
  const rest = view.groupUpcoming.find((c) => c.key === movedCls.key);
  check('cancel a whole class', (await call('/api/expert/session/cancel', { cookie: neha, body: { sessionId: rest.sessionId, whole: true } })).json?.people === cls.booked - 1);
  view = (await call('/api/expert', { cookie: neha })).json;
  check('the cancelled class is gone from Upcoming', !view.groupUpcoming.some((c) => c.key === movedCls.key));

  const join = view.groupUpcoming.find((c) => c.serviceId === cls.serviceId);
  const add = await call('/api/expert/session/add', { cookie: neha, body: { sessionId: person.sessions[0].id, date: join.date, start: join.start, end: join.end } });
  check('add a session for a client', add.status === 200 && !!add.json.id, add.text);
  view = (await call('/api/expert', { cookie: neha })).json;
  const joined = view.groupUpcoming.find((c) => c.key === join.key);
  const added = view.clientsGroup.find((c) => c.id === person.id)?.sessions.find((x) => x.id === add.json.id);
  check('the new session joins the class at that time, with its link, marked extra', joined?.booked === join.booked + 1 && added?.extra === true && added.meetUrl === join.meetUrl, JSON.stringify(added));

  // --- the owner ---
  const owner = await signIn('owner@example.com');
  check('owner signs in', !!owner);
  check('owner: no expert dashboard', (await call('/api/expert', { cookie: owner })).status === 403);
  const list = (await call('/api/owner/experts', { cookie: owner })).json.experts;
  // The meeting app comes from each expert's session links: Neha's are on Zoom, Sowmya's on Google Meet, Kavya has
  // only Cal.com pages (no Zoom or Meet link).
  const appOfE = (id) => list.find((e) => e.id === id)?.app;
  check('meeting app from the real links', appOfE('CW-E-101') === 'Zoom' && appOfE('CW-E-102') === 'Google Meet' && appOfE('CW-E-104') === '', JSON.stringify(list.map((e) => [e.id, e.app])));
  check('owner sees the 6 experts from the admin dashboard', list.length === 6);
  check('teaches: Sowmya group, Meera 1-to-1, Neha both', list.find((e) => e.id === 'CW-E-102').teaches.one === false && list.find((e) => e.id === 'CW-E-103').teaches.group === false && list.find((e) => e.id === 'CW-E-101').teaches.one === true);
  check('Kavya: no meeting links (Zoom not connected in Cal.com)', list.find((e) => e.id === 'CW-E-104').counts.noLink > 0);
  check('every expert with an email has access; Pooja (no email) cannot sign in', list.filter((e) => e.email).every((e) => e.access) && list.find((e) => e.id === 'CW-E-106').access === false);
  const kavya = await signIn('kavya@example.com');
  check('Kavya signs in without the owner giving access', !!kavya);
  const kme = (await call('/api/me', { cookie: kavya })).json;
  check('Kavya (1-to-1 only) sees every tab', JSON.stringify(kme?.nav.map((t) => t.key)) === '["overview","group","one","clients","times"]');
  const kview = (await call('/api/expert', { cookie: kavya })).json;
  check('Kavya: both client lists and the group lists (empty)', Array.isArray(kview.clientsGroup) && kview.clientsGroup.length === 0 && Array.isArray(kview.clientsOne) && Array.isArray(kview.groupToday));
  check('experts cannot see the change list', (await call('/api/owner/changes', { cookie: kavya })).status === 403);

  const chg = (await call('/api/owner/changes', { cookie: owner })).json.changes;
  check('owner sees every change experts made, open', chg.length === 5 && chg.every((x) => x.expert === 'Neha R.' && x.status === 'open'), JSON.stringify(chg.map((x) => x.action)));
  const wholeMove = chg.find((x) => x.action === 'change' && x.people > 1);
  check('a whole-class move is one change with before and after', wholeMove?.before?.start && wholeMove.after.start === '18:00' && wholeMove.client === null);
  check('mark a change done', (await call('/api/owner/changes/done', { cookie: owner, body: { id: chg[0].id } })).status === 200);

  check('absence with a follow-up stays absent', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done2.sessionId, status: 'present' } })).status === 400);

  const fus = (await call('/api/owner/followups', { cookie: owner })).json.followups;
  check('owner sees the 2 follow-ups with names', fus.length === 2 && fus.every((f) => f.expert === 'Neha R.' && f.client && f.status === 'open'));
  check('mark a follow-up done', (await call('/api/owner/followups/done', { cookie: owner, body: { id: fus[0].id } })).status === 200);

  // --- Neha connects her own Zoom and Google (Zoom and Google faked here) ---
  const realFetch = globalThis.fetch;
  const fake = {}, outside = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(base)) return realFetch(url, init);
    outside.push({ url: u, init });
    const f = Object.entries(fake).find(([k]) => u.startsWith(k));
    const [status, body] = f ? await f[1](u, init) : [404, {}];
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const go = (path, cookie) => realFetch(base + path, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
    const begin = async (app) => {
      const r = await go(`/api/expert/connect/${app}`, neha);
      const loc = new URL(r.headers.get('location'));
      return { r, loc, state: loc.searchParams.get('state'), nonce: r.headers.get('set-cookie')?.split(';')[0] };
    };
    const back = (app, q, cookie) => go(`/api/oauth/${app}/callback?${new URLSearchParams(q)}`, cookie).then((x) => x.headers.get('location'));
    view = (await call('/api/expert', { cookie: neha })).json;
    check('Neha can connect Zoom and Google; nothing connected yet', view.connections?.zoom.ready && view.connections.meet.ready && !view.connections.zoom.connected && !view.connections.meet.connected);
    check('Connect when signed out: back to sign in', (await go('/api/expert/connect/zoom')).headers.get('location') === '/');
    check('the owner cannot connect', (await go('/api/expert/connect/zoom', owner)).headers.get('location') === '/');
    const z = await begin('zoom');
    check('Connect Zoom: off to Zoom with a state, and a Lax cookie only for the way back',
      z.r.status === 302 && z.loc.origin === 'https://zoom.us' && z.loc.searchParams.get('client_id') === 'test-zoom-id' && z.loc.searchParams.get('redirect_uri') === `${base}/api/oauth/zoom/callback`
      && /SameSite=Lax/.test(z.r.headers.get('set-cookie')) && /Path=\/api\/oauth/.test(z.r.headers.get('set-cookie')) && /HttpOnly/.test(z.r.headers.get('set-cookie')));
    const tokenCalls = [];
    fake['https://zoom.us/oauth/token'] = (u, init) => {
      const b = new URLSearchParams(init.body);
      tokenCalls.push({ b, auth: init.headers?.Authorization });
      if (b.get('grant_type') === 'authorization_code') return [200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 }];
      return b.get('refresh_token') === 'refresh-1' ? [200, { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }] : [400, { reason: 'Invalid Token!', error: 'invalid_grant' }];
    };
    fake['https://api.zoom.us/v2/users/me'] = () => [200, { email: 'neha.zoom@example.com' }];
    check('way back without the cookie: refused', await back('zoom', { code: 'c1', state: z.state }) === '/?connect=zoom-expired#overview');
    check('way back with a forged state: refused', await back('zoom', { code: 'c1', state: `e30.${z.state.split('.')[1]}` }, z.nonce) === '/?connect=zoom-expired#overview');
    check('a Zoom state does not work for Google', await back('meet', { code: 'c1', state: z.state }, z.nonce) === '/?connect=meet-expired#overview');
    check('Zoom connected', await back('zoom', { code: 'c1', state: z.state }, z.nonce) === '/?connect=zoom-ok#overview');
    check('the code is swapped with the app keys and the same redirect', tokenCalls[0]?.b.get('code') === 'c1' && tokenCalls[0].b.get('redirect_uri') === `${base}/api/oauth/zoom/callback`
      && tokenCalls[0].auth === `Basic ${Buffer.from('test-zoom-id:test-zoom-secret').toString('base64')}`);
    check('a state works only once', await back('zoom', { code: 'c1', state: z.state }, z.nonce) === '/?connect=zoom-expired#overview');
    const [[zrow]] = await db().query("SELECT * FROM xd_connections WHERE pro_id = 'CW-E-101' AND app = 'zoom'");
    check('tokens kept encrypted', zrow && !zrow.access_enc.includes('access-1') && !zrow.refresh_enc.includes('refresh-1') && zrow.account === 'neha.zoom@example.com');
    view = (await call('/api/expert', { cookie: neha })).json;
    check('Overview: Zoom connected as her Zoom email', view.connections.zoom.connected && view.connections.zoom.account === 'neha.zoom@example.com' && !view.connections.zoom.broken);
    check('Kavya: nothing connected', (await call('/api/expert', { cookie: kavya })).json.connections.zoom.connected === false);
    check('a fresh token is used as it is', await tokenFor('CW-E-101', 'zoom') === 'access-1');
    await db().query("UPDATE xd_connections SET expires_at = 0 WHERE pro_id = 'CW-E-101' AND app = 'zoom'");
    check('an old one is refreshed, and the new refresh token Zoom gives is kept', await tokenFor('CW-E-101', 'zoom') === 'access-2' && await tokenFor('CW-E-101', 'zoom') === 'access-2'
      && tokenCalls.filter((c) => c.b.get('grant_type') === 'refresh_token').length === 1);

    // The attendance check reads Neha's Zoom meetings with her own token (Zoom has no record yet: waiting), nobody else's.
    const zoomAuth = new Set();
    fake['https://api.zoom.us/v2/past_meetings/'] = (u, init) => { zoomAuth.add(init.headers.Authorization); return [404, {}]; };
    await db().query("DELETE a FROM xd_attendance a JOIN sessions s ON s.id = a.session_id WHERE s.pro_id = 'CW-E-101' AND s.date >= ?", [addDays(view.now.date, -2)]);
    await db().query('DELETE FROM xd_meetings');
    await checkMeetings();
    const [ms] = await db().query('SELECT pro_id, app, status FROM xd_meetings');
    check('attendance check uses her own Zoom connection, and only hers', ms.length > 0 && ms.every((m) => m.pro_id === 'CW-E-101' && m.app === 'zoom' && m.status === 'waiting') && [...zoomAuth].join() === 'Bearer access-2',
      JSON.stringify({ ms: ms.length, auth: [...zoomAuth] }));

    await db().query("UPDATE xd_connections SET expires_at = 0 WHERE pro_id = 'CW-E-101' AND app = 'zoom'");
    let threw = false;
    try { await tokenFor('CW-E-101', 'zoom'); } catch { threw = true; }
    view = (await call('/api/expert', { cookie: neha })).json;
    check('Zoom refuses the refresh: stopped working, she sees Connect again', threw && view.connections.zoom.broken && view.connections.zoom.connected);
    const ox = (await call('/api/owner/experts', { cookie: owner })).json;
    check('owner sees who connected', ox.connectReady.zoom && JSON.stringify(ox.experts.find((e) => e.id === 'CW-E-101').connected) === '[{"app":"zoom","broken":true}]'
      && ox.experts.find((e) => e.id === 'CW-E-102').connected.length === 0);

    const g = await begin('meet');
    check('Connect Google: offline access, the read-only Meet scope', g.loc.origin === 'https://accounts.google.com' && g.loc.searchParams.get('access_type') === 'offline'
      && g.loc.searchParams.get('scope').split(' ').includes('https://www.googleapis.com/auth/meetings.space.readonly') && g.loc.searchParams.get('redirect_uri') === `${base}/api/oauth/meet/callback`);
    let scope = 'openid email';
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'neha@gmail.example' })).toString('base64url')}.y`;
    fake['https://oauth2.googleapis.com/token'] = (u, init) => {
      const b = new URLSearchParams(init.body);
      return b.get('client_secret') === 'test-google-secret' ? [200, { access_token: 'g-access', refresh_token: 'g-refresh', expires_in: 3600, scope, id_token: idToken }] : [401, { error: 'invalid_client' }];
    };
    check('Google without the Meet box ticked: not connected', await back('meet', { code: 'g1', state: g.state }, g.nonce) === '/?connect=meet-scope#overview');
    const g2 = await begin('meet');
    check('said no at Google', await back('meet', { error: 'access_denied', state: g2.state }, g2.nonce) === '/?connect=meet-denied#overview');
    scope = 'openid email https://www.googleapis.com/auth/meetings.space.readonly https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy';
    const g3 = await begin('meet');
    check('Google connected', await back('meet', { code: 'g3', state: g3.state }, g3.nonce) === '/?connect=meet-ok#overview');
    view = (await call('/api/expert', { cookie: neha })).json;
    check('Overview: Google connected as her Google email', view.connections.meet.connected && view.connections.meet.account === 'neha@gmail.example');
    let revoked = '';
    fake['https://oauth2.googleapis.com/revoke'] = (u) => { revoked = u; return [200, {}]; };
    check('Disconnect Google: gone, and the token cancelled at Google', (await call('/api/expert/disconnect', { cookie: neha, body: { app: 'meet' } })).status === 200
      && revoked.includes('g-refresh') && !(await call('/api/expert', { cookie: neha })).json.connections.meet.connected);
    check('Disconnect: unknown app refused', (await call('/api/expert/disconnect', { cookie: neha, body: { app: 'skype' } })).status === 400);
    check('only Zoom and Google talked to: no tokens sent anywhere else', outside.every((o) => /^https:\/\/(zoom\.us|api\.zoom\.us|oauth2\.googleapis\.com)\//.test(o.url)));
  } finally { globalThis.fetch = realFetch; }

  // --- Meera moves to the Cradlewell calendar: My times, leave, meeting links made in her Google ---
  await db().query("UPDATE professionals SET cal_url = NULL WHERE id = 'CW-E-103'");
  const meera = await signIn('meera@example.com');
  const today = (await call('/api/expert', { cookie: meera })).json.now.date;
  const tomorrow = addDays(today, 1);
  let tm = (await call('/api/expert/times', { cookie: meera })).json;
  check('My times: Cradlewell calendar, her week (Monday to Saturday, three times each)', tm.calendar === 'own' && [1, 2, 3, 4, 5, 6].every((d) => tm.week[d].length === 3) && tm.week[0].length === 0, JSON.stringify(tm));
  check('My times on Cal.com: set there', (await call('/api/expert/times', { cookie: neha })).json.calendar === 'cal'
    && (await call('/api/expert/times', { cookie: neha, body: { week: { 1: ['10:00'] } } })).status === 400);
  check('Cal.com link that is not a booking link: said so', /not a booking link/.test((await call('/api/expert/times', { cookie: neha })).json.error ?? ''));
  // A Cal.com expert sees the weekly hours her Cal.com free times show (Cal.com faked), read only.
  await db().query("UPDATE professionals SET cal_url = 'https://cal.com/ritu/birth-prep' WHERE id = 'CW-E-105'");
  const ritu = await signIn('ritu@example.com');
  let calAsked = '';
  {
    const realFetch2 = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (!u.startsWith('https://api.cal.com/')) return realFetch2(url, init);
      calAsked = u;
      return new Response(JSON.stringify({ status: 'success', data: { [tomorrow]: [{ start: `${tomorrow}T15:00:00.000+05:30` }, { start: `${tomorrow}T04:30:00.000Z` }] } }), { status: 200 });
    };
    try {
      const rt = (await call('/api/expert/times', { cookie: ritu })).json;
      const q = new URL(calAsked).searchParams, td = new Date(`${tomorrow}T00:00:00Z`).getUTCDay();
      check('Cal.com expert: weekly hours from her Cal.com free times, in India time', rt.calendar === 'cal' && rt.step === 60
        && JSON.stringify(rt.hours[td]) === '[{"start":"10:00","end":"11:00"},{"start":"15:00","end":"16:00"}]'
        && [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== td).every((d) => rt.hours[d].length === 0) && !('calUrl' in rt), JSON.stringify(rt));
      check('asked Cal.com for her event, the next four weeks', q.get('username') === 'ritu' && q.get('eventTypeSlug') === 'birth-prep' && q.get('start') === today && q.get('end') === addDays(today, 27) && q.get('timeZone') === 'Asia/Kolkata');
      check('her hours cannot be saved here', (await call('/api/expert/times', { cookie: ritu, body: { step: 60, hours: { 1: [{ start: '10:00', end: '12:00' }] } } })).status === 400);
    } finally { globalThis.fetch = realFetch2; }
  }
  // Ritu connects her own Cal.com account (API key): her Cal.com schedule shows on My times and saves to Cal.com (faked).
  {
    const realFetch3 = globalThis.fetch;
    let patched = null, evPatched = null, evOptions, evRefuse = false;
    const sched = { id: 77, ownerId: 5, name: 'Consultation', timeZone: 'Asia/Kolkata', isDefault: true,
      availability: [{ days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], startTime: '09:45', endTime: '19:00' }],
      overrides: [{ date: addDays(today, 3), startTime: '00:00', endTime: '00:00' }] };
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(String(url));
      if (u.origin !== 'https://api.cal.com') return realFetch3(url, init);
      const key = (init.headers?.Authorization ?? '').replace('Bearer ', '');
      const ok = (data) => new Response(JSON.stringify({ status: 'success', data }), { status: 200 });
      if (key === 'cal_live_refused000') return new Response(JSON.stringify({ status: 'error' }), { status: 401 });
      if (u.pathname === '/v2/me') return ok({ id: 5, username: key === 'cal_live_ritu123456' ? 'ritu' : 'someone-else', defaultScheduleId: 77 });
      if (u.pathname === '/v2/event-types') return ok([{ id: 9, title: 'Birth prep call', slug: u.searchParams.get('eventSlug'), scheduleId: null, lengthInMinutes: 30, ...(evOptions && { lengthInMinutesOptions: evOptions }) }]);
      if (u.pathname === '/v2/event-types/9' && init.method === 'PATCH') {
        if (evRefuse) return new Response(JSON.stringify({ status: 'error', error: { message: 'Bad length' } }), { status: 400 });
        evPatched = { version: init.headers['cal-api-version'], body: JSON.parse(init.body) }; return ok({ id: 9 });
      }
      if (u.pathname === '/v2/schedules' && (init.method ?? 'GET') === 'GET') return ok([sched]);
      if (u.pathname === '/v2/schedules/77' && init.method === 'PATCH') { patched = { version: init.headers['cal-api-version'], body: JSON.parse(init.body) }; return ok(sched); }
      if (u.pathname === '/v2/slots') return ok({});
      return new Response('{}', { status: 404 });
    };
    try {
      check('Cal.com expert without a key: read only', (await call('/api/expert/times', { cookie: ritu })).json.editable === false);
      check('an expert cannot add or remove a Cal.com key', (await call('/api/expert/calkey', { cookie: ritu, body: { key: 'cal_live_ritu123456' } })).status === 404
        && (await call('/api/owner/calkey', { cookie: ritu, body: { proId: 'CW-E-105', key: 'cal_live_ritu123456' } })).status === 403);
      const addKey = (key, proId = 'CW-E-105') => call('/api/owner/calkey', { cookie: owner, body: { proId, key } });
      check('owner adds a key: not a Cal.com key, a refused key, another account, an unknown expert: refused',
        (await addKey('hello')).status === 400 && (await addKey('cal_live_refused000')).status === 400
        && /someone-else/.test((await addKey('cal_live_other12345')).json.error) && (await addKey('cal_live_ritu123456', 'CW-E-999')).status === 404);
      check('owner adds her key: kept sealed', (await addKey('cal_live_ritu123456')).status === 200
        && await (async () => { const [[r]] = await db().query("SELECT key_enc, username FROM xd_calkeys WHERE pro_id = 'CW-E-105'"); return r.username === 'ritu' && !r.key_enc.includes('ritu123456'); })());
      const ok = (await call('/api/owner/experts', { cookie: owner })).json.experts.find((x) => x.id === 'CW-E-105');
      check('owner Experts page: key added, for which account, never the key', ok.calKey?.username === 'ritu' && !JSON.stringify(ok).includes('ritu123456'), JSON.stringify(ok.calKey));
      const ct = (await call('/api/expert/times', { cookie: ritu })).json;
      check('with the key: her Cal.com schedule, to change here', ct.editable === true && ct.schedule.name === 'Consultation'
        && JSON.stringify(ct.hours[1]) === '[{"start":"09:45","end":"19:00"}]' && ct.hours[0].length === 0
        && ct.overrides.length === 1 && ct.overrides[0].unavailable === true, JSON.stringify(ct));
      // The session length of the event in her booking link
      check('connected: her event and its session length', ct.event?.length === 30 && ct.event.title === 'Birth prep call', JSON.stringify(ct.event));
      const saveLen = (length) => call('/api/expert/times', { cookie: ritu, body: { hours: ct.hours, overrides: ct.overrides, length } });
      check('session length: the same one, nothing sent to the event', (await saveLen(30)).status === 200 && evPatched === null);
      check('session length: 45 minutes sent to her Cal.com event', (await saveLen(45)).status === 200
        && evPatched?.version === '2026-06-12' && JSON.stringify(evPatched.body) === '{"lengthInMinutes":45}', JSON.stringify(evPatched));
      evPatched = null;
      check('session length: not a sensible length refused, nothing sent', (await saveLen(3)).status === 400 && (await saveLen(30.5)).status === 400 && (await saveLen(600)).status === 400 && evPatched === null && patched?.body);
      evOptions = [30, 60];
      check('session length: families pick from several lengths, the new one is added to them', (await saveLen(45)).status === 200
        && JSON.stringify(evPatched?.body) === '{"lengthInMinutes":45,"lengthInMinutesOptions":[30,45,60]}', JSON.stringify(evPatched));
      check('session length: the other lengths are shown', JSON.stringify((await call('/api/expert/times', { cookie: ritu })).json.event.lengths) === '[30,60]');
      evOptions = undefined; evRefuse = true;
      const lr = await saveLen(60);
      check('session length refused by Cal.com: says the hours were saved but not the length', lr.status === 502 && /hours were saved, but not the session length/.test(lr.json.error), JSON.stringify(lr.json));
      evRefuse = false; evPatched = null; patched = null;
      const newHours = { ...ct.hours, 0: [{ start: '10:00', end: '13:00' }], 1: [{ start: '09:45', end: '13:00' }, { start: '14:00', end: '19:00' }] };
      const newOv = [...ct.overrides, { date: addDays(today, 10), unavailable: false, ranges: [{ start: '11:00', end: '12:00' }] }];
      check('save: weekly hours and date overrides sent to her Cal.com schedule', (await call('/api/expert/times', { cookie: ritu, body: { hours: newHours, overrides: newOv } })).status === 200
        && patched?.version === '2024-06-11'
        && JSON.stringify(patched.body.availability.find((x) => x.days.includes('Sunday'))) === '{"days":["Sunday"],"startTime":"10:00","endTime":"13:00"}'
        && patched.body.availability.filter((x) => x.days.includes('Monday')).length === 2
        && JSON.stringify(patched.body.overrides) === JSON.stringify([{ date: addDays(today, 3), startTime: '00:00', endTime: '00:00' }, { date: addDays(today, 10), startTime: '11:00', endTime: '12:00' }]), JSON.stringify(patched));
      patched = null;
      // A family booked her: hours or a day off that take that time away are refused until she moves it.
      const dayB = new Date(`${addDays(today, 5)}T00:00:00Z`).getUTCDay() === 0 ? addDays(today, 6) : addDays(today, 5);
      const dowB = new Date(`${dayB}T00:00:00Z`).getUTCDay();
      await db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES ('CW-S-CALX','CW-BK-CALX','CW-C-9001','CW-E-105','birth-prep','Birth Preparation',?,'11:00','11:45','online','confirmed','{}')`, [dayB]);
      const tryCal = (hours, overrides) => call('/api/expert/times', { cookie: ritu, body: { hours, overrides } });
      let cr = await tryCal({ ...newHours, [dowB]: [] }, newOv);
      check('Cal.com: turning off a booked day refused, with the session to move', cr.status === 409 && cr.json.conflicts?.[0]?.sessionId === 'CW-S-CALX' && patched === null, JSON.stringify(cr.json));
      cr = await tryCal(newHours, [...newOv, { date: dayB, unavailable: true, ranges: [] }]);
      check('Cal.com: unavailable on a booked day refused', cr.status === 409 && cr.json.conflicts?.length === 1 && patched === null);
      cr = await tryCal(newHours, [...newOv, { date: dayB, unavailable: false, ranges: [{ start: '14:00', end: '16:00' }] }]);
      check('Cal.com: other hours that day, without the booked time, refused', cr.status === 409 && patched === null);
      cr = await tryCal({ ...newHours, [dowB]: [{ start: '11:00', end: '11:30' }] }, newOv);
      check('Cal.com: hours that cut the session short refused', cr.status === 409 && patched === null);
      cr = await tryCal(newHours, [...newOv, { date: dayB, unavailable: false, ranges: [{ start: '10:00', end: '12:00' }] }]);
      check('Cal.com: hours that keep the booked time are saved', cr.status === 200 && patched !== null);
      await db().query("UPDATE sessions SET status = 'cancelled' WHERE id = 'CW-S-CALX'");
      check('Cal.com: once it is moved (or cancelled), the day can be turned off', (await tryCal({ ...newHours, [dowB]: [] }, newOv)).status === 200);
      patched = null;
      check('bad hours or overrides: refused, nothing sent to Cal.com', (await call('/api/expert/times', { cookie: ritu, body: { hours: { 1: [{ start: '12:00', end: '10:00' }] }, overrides: [] } })).status === 400
        && (await call('/api/expert/times', { cookie: ritu, body: { hours: {}, overrides: [{ date: 'soon', unavailable: true }] } })).status === 400 && patched === null);
      check('owner removes the key: read only again', (await call('/api/owner/calkey', { cookie: owner, body: { proId: 'CW-E-105', remove: true } })).status === 200
        && (await call('/api/expert/times', { cookie: ritu })).json.editable === false
        && (await call('/api/owner/experts', { cookie: owner })).json.experts.find((x) => x.id === 'CW-E-105').calKey === null);
    } finally { globalThis.fetch = realFetch3; }
  }
  await db().query("UPDATE professionals SET cal_url = 'https://cal.com/ritu-birth' WHERE id = 'CW-E-105'");
  const ver = async () => Number((await db().query("SELECT v FROM meta WHERE k = 'version'"))[0][0].v);
  let v0 = await ver();
  const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const saved = async () => (await db().query("SELECT work_days, slots, day_slots FROM professionals WHERE id = 'CW-E-103'"))[0][0];
  const wk = { ...tm.week, 1: [...tm.week[1], '09:00'], 0: ['11:30'] }; // only more times: no booking loses its time
  check('save a week (Monday one more time, Sunday on): kept where the app reads it, the app told', (await call('/api/expert/times', { cookie: meera, body: { week: wk } })).status === 200
    && await (async () => { const r = await saved(); return JSON.stringify(r.work_days) === '[0,1,2,3,4,5,6]' && r.slots.includes('09:00') && r.slots.includes('11:30')
      && JSON.stringify(r.day_slots[1]) === JSON.stringify([...wk[1]].sort()) && JSON.stringify(r.day_slots[0]) === '["11:30"]' && r.day_slots[2].length === 3; })() && await ver() === v0 + 1);
  check('My times: her booked sessions for the calendar, no family emails', tm.booked.length > 0 && tm.booked.every((x) => x.sessionId && x.date >= today && x.start && !('email' in x))
    && tm.last === addDays(today, 365) && /^\d\d:\d\d/.test(tm.now));
  check('My times: the saved week back', JSON.stringify((await call('/api/expert/times', { cookie: meera })).json.week[0]) === '["11:30"]');
  check('no day on, or a bad time: refused', (await call('/api/expert/times', { cookie: meera, body: { week: {} } })).status === 400
    && (await call('/api/expert/times', { cookie: meera, body: { week: { 1: ['9am'] } } })).status === 400);
  // Turning off a day families booked: refused, with those sessions to reschedule first; once moved, the day goes off.
  const mine = (await db().query("SELECT id, date, start, end, data FROM sessions WHERE pro_id = 'CW-E-103' AND mode = 'online' AND status = 'confirmed' AND date > ? ORDER BY date, start", [addDays(today, 1)]))[0]
    .filter((r) => (typeof r.data === 'string' ? JSON.parse(r.data) : r.data)?.group !== true && dow(r.date) !== dow(today));
  check('Meera has a 1-to-1 session to test with', mine.length > 0);
  const off = dow(mine[0].date), wkOff = { ...wk, [off]: [] };
  v0 = await ver();
  const no = await call('/api/expert/times', { cookie: meera, body: { week: wkOff } });
  const onOff = mine.filter((r) => dow(r.date) === off).map((r) => r.id).sort();
  check('day off with bookings: refused, those sessions listed to reschedule', no.status === 409 && /Reschedule/.test(no.json.error)
    && JSON.stringify(no.json.conflicts.map((c) => c.sessionId).sort()) === JSON.stringify(onOff)
    && no.json.conflicts.every((c) => c.date && c.start && c.end && c.title && 'client' in c && c.canChange === true), JSON.stringify(no.json));
  check('refused: nothing saved, the app not told', (await saved()).day_slots[off].length > 0 && await ver() === v0);
  for (const c of no.json.conflicts) {
    await call('/api/expert/session/change', { cookie: meera, body: { sessionId: c.sessionId, whole: false, date: addDays(c.date, 1), start: c.start, end: c.end, meetUrl: c.meetUrl } });
  }
  check('rescheduled, then saved: the day is off', (await call('/api/expert/times', { cookie: meera, body: { week: wkOff } })).status === 200 && (await saved()).day_slots[off].length === 0);
  check('turning a day back on: never blocked', (await call('/api/expert/times', { cookie: meera, body: { week: wk } })).status === 200);
  // Weekly hours, as the page saves them: ranges and a session length, turned into the start times the app books.
  tm = (await call('/api/expert/times', { cookie: meera })).json;
  check('My times: her start times shown as weekly hours', tm.step > 0 && [1, 2, 3, 4, 5, 6].every((d) => tm.hours[d].length > 0), JSON.stringify(tm.hours));
  const hrs = { ...tm.hours, 0: [{ start: '11:30', end: '13:15' }] };
  check('save weekly hours: the start times go where the app reads them', (await call('/api/expert/times', { cookie: meera, body: { hours: hrs, step: tm.step } })).status === 200
    && JSON.stringify((await saved()).day_slots[1]) === JSON.stringify(tm.week[1]) && (await saved()).day_slots[0][0] === '11:30');
  check('the hours come back as typed', JSON.stringify((await call('/api/expert/times', { cookie: meera })).json.hours[0]) === '[{"start":"11:30","end":"13:15"}]');
  check('overlapping hours: refused', (await call('/api/expert/times', { cookie: meera, body: { step: 60, hours: { 1: [{ start: '09:00', end: '12:00' }, { start: '11:00', end: '13:00' }] } } })).status === 400);
  const [[booked]] = await db().query("SELECT date FROM sessions WHERE pro_id = 'CW-E-103' AND status = 'confirmed' AND mode = 'online' AND date > ? ORDER BY date LIMIT 1", [today]);
  const lvNo = await call('/api/expert/leave', { cookie: meera, body: { from: booked.date, to: booked.date } });
  check('leave on a day with a booked session: refused, the sessions listed', lvNo.status === 409 && lvNo.json.conflicts.length > 0 && lvNo.json.conflicts.every((c) => c.date === booked.date));
  check('leave in the past: refused', (await call('/api/expert/leave', { cookie: meera, body: { from: addDays(today, -3), to: addDays(today, -2) } })).status === 400);
  const far = addDays(today, 120);
  check('leave added', (await call('/api/expert/leave', { cookie: meera, body: { from: far, to: addDays(far, 2), reason: 'Family wedding' } })).status === 200);
  tm = (await call('/api/expert/times', { cookie: meera })).json;
  check('leave listed', tm.leaves.length === 1 && tm.leaves[0].from === far && tm.leaves[0].reason === 'Family wedding');
  check('overlapping leave: refused', (await call('/api/expert/leave', { cookie: meera, body: { from: addDays(far, 1) } })).status === 409);
  check('leave removed; not someone else\'s', (await call('/api/expert/leave/remove', { cookie: meera, body: { id: 999999 } })).status === 404
    && (await call('/api/expert/leave/remove', { cookie: meera, body: { id: tm.leaves[0].id } })).status === 200 && (await call('/api/expert/times', { cookie: meera })).json.leaves.length === 0);

  // Her Google connected (as if through Connect Google), Google faked.
  const now = Date.now();
  await db().query(`INSERT INTO xd_connections (pro_id, app, account, scopes, access_enc, refresh_enc, expires_at, status, note, connected_at, updated_at) VALUES ('CW-E-103','meet','meera@gmail.test',?,?,?,?,'ok','',?,?)`,
    ['openid email https://www.googleapis.com/auth/meetings.space.readonly https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy',
      seal(process.env.XD_SECRET, 'm-access'), seal(process.env.XD_SECRET, 'm-refresh'), now + 36e5, now, now]);
  const mv = (await call('/api/expert', { cookie: meera })).json;
  check('Overview: her Google can make links; Google is her app', mv.me.calendar === 'own' && mv.me.connectApp === 'meet' && mv.connections.meet.links === true);
  await db().query("UPDATE customers SET email = 'ananya.k@mail.test' WHERE id = 'CW-C-9001'");
  await db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES ('CW-S-LINK','CW-BK-LINK','CW-C-9001','CW-E-103','lactation','Lactation Consultation',?,'10:00','10:45','online','confirmed',?)`,
    [tomorrow, JSON.stringify({ seq: 1, of: 1, meetUrl: 'https://meet.google.com/' })]);
  const gcal = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(base)) return realFetch(url, init);
    const body = init.body ? JSON.parse(init.body) : null;
    gcal.push({ u, method: init.method ?? 'GET', body, auth: init.headers?.Authorization });
    if (u.startsWith('https://www.googleapis.com/calendar/v3/freeBusy')) {
      return new Response(JSON.stringify({ calendars: { primary: { busy: [{ start: `${tomorrow}T12:00:00+05:30`, end: `${tomorrow}T13:00:00+05:30` }] } } }), { status: 200 });
    }
    if (u.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
      return new Response(JSON.stringify(init.method === 'POST' ? { id: 'ev1', hangoutLink: 'https://meet.google.com/xyz-abcd-efg' } : {}), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const famVer = async () => Number((await db().query("SELECT version FROM customers WHERE id = 'CW-C-9001'"))[0][0].version);
    const fv = await famVer();
    await syncLinks();
    const [[ls]] = await db().query("SELECT data FROM sessions WHERE id = 'CW-S-LINK'");
    const made = gcal.filter((x) => x.method === 'POST' && x.u.includes('/events'));
    check('a booking with no link gets a Google Meet link, saved in the session', ls.data.meetUrl === 'https://meet.google.com/xyz-abcd-efg' && ls.data.xdLink === true, JSON.stringify(ls.data));
    check('one Google Calendar event, the family invited, her own token', made.length === 1 && made[0].auth === 'Bearer m-access' && /sendUpdates=all/.test(made[0].u) && /conferenceDataVersion=1/.test(made[0].u)
      && JSON.stringify(made[0].body.attendees) === '[{"email":"ananya.k@mail.test"}]' && made[0].body.start.dateTime === `${tomorrow}T10:00:00+05:30`
      && made[0].body.conferenceData.createRequest.conferenceSolutionKey.type === 'hangoutsMeet' && /with Meera S\./.test(made[0].body.summary), JSON.stringify(made[0]?.body));
    check('sessions that already have a link are left alone', made.length === 1);
    check('the family\'s app is told to load again', await famVer() === fv + 1);
    const one = (await call('/api/expert', { cookie: meera })).json.oneUpcoming.find((x) => x.id === 'CW-S-LINK');
    check('Meera sees the link, ready to start', one?.link?.ok && one.link.url === 'https://meet.google.com/xyz-abcd-efg', JSON.stringify(one?.link));
    gcal.length = 0;
    await syncLinks();
    check('nothing to do the second time', gcal.length === 0);
    await db().query("UPDATE sessions SET start = '11:00', end = '11:45' WHERE id = 'CW-S-LINK'");
    await syncLinks();
    const moved = gcal.find((x) => x.method === 'PATCH');
    check('session moved: the meeting moves, the family is told', moved && /events\/ev1\?sendUpdates=all/.test(moved.u) && moved.body.start.dateTime === `${tomorrow}T11:00:00+05:30` && moved.body.end.dateTime === `${tomorrow}T11:45:00+05:30`);
    check('the link stays the same', (await db().query("SELECT data FROM sessions WHERE id = 'CW-S-LINK'"))[0][0].data.meetUrl === 'https://meet.google.com/xyz-abcd-efg');
    gcal.length = 0;
    await db().query("UPDATE sessions SET status = 'cancelled' WHERE id = 'CW-S-LINK'");
    await syncLinks();
    check('session cancelled: the meeting is removed, the family is told', gcal.some((x) => x.method === 'DELETE' && /events\/ev1\?sendUpdates=all/.test(x.u))
      && (await db().query("SELECT status FROM xd_links WHERE pro_id = 'CW-E-103' AND mkey = 's|CW-S-LINK'"))[0][0].status === 'deleted');
    v0 = await ver();
    await syncBusy();
    const [busyRows] = await db().query("SELECT date, start, end FROM xd_busy WHERE pro_id = 'CW-E-103'");
    check('her Google Calendar busy times are kept free for the app (times only), and the app told', JSON.stringify(busyRows) === JSON.stringify([{ date: tomorrow, start: '12:00', end: '13:00' }]) && await ver() === v0 + 1, JSON.stringify(busyRows));
    v0 = await ver();
    await syncBusy();
    check('busy times unchanged: the app is not told again', await ver() === v0);
    check('a Cal.com expert gets no links made', !gcal.some((x) => x.body?.summary && !/Meera/.test(x.body.summary)));
  } finally { globalThis.fetch = realFetch; }

  check('block Neha', (await call('/api/owner/access', { cookie: owner, body: { proId: 'CW-E-101', enabled: false } })).status === 200);
  check('Neha is signed out at once', (await call('/api/expert', { cookie: neha })).status === 401);
  check('and cannot sign in, even with her password', await signIn('neha@example.com', 'neha-pass-2') === null);
  n = outbox.length;
  check('and gets no reset link', (await call('/api/auth/forgot', { body: { email: 'sowmya@example.com' } })).status === 200 && outbox.length === n + 1
    && (await call('/api/auth/forgot', { body: { email: 'neha@example.com' } })).status === 200 && outbox.length === n + 1);
  check('unblocked: the old cookie still does not work', (await call('/api/owner/access', { cookie: owner, body: { proId: 'CW-E-101', enabled: true } })).status === 200 && (await call('/api/me', { cookie: neha })).status === 401);
  check('unblocked: signs in again with her password', !!(await signIn('neha@example.com', 'neha-pass-2')));

  // --- Sowmya: group only ---
  const sowmya = await signIn('sowmya@example.com');
  const sv = (await call('/api/expert', { cookie: sowmya })).json;
  check('Sowmya (group only): every tab, both client lists', JSON.stringify(sv.nav.find((t) => t.key === 'clients').subs.map((s) => s.key)) === '["clients.group","clients.one"]' && Array.isArray(sv.oneToday));

  // --- the page ---
  const page = await call('/');
  check('page served with a strict Content-Security-Policy', page.status === 200 && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy') ?? ''));
  check('server files are not served', (await call('/../server/db.mjs')).status === 404 && (await call('/%2e%2e/.env.local')).status === 404);
  check('app.js served', (await call('/app.js')).status === 200);

  // --- Join-click attendance: the family's own Join link, with the email booked for the session ---
  {
    const n = nowIST(), hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const mins = Number(n.time.slice(0, 2)) * 60 + Number(n.time.slice(3, 5));
    const start = hm(Math.max(0, mins - 5)), end = hm(Math.min(23 * 60 + 59, mins + 40));
    await db().query("INSERT INTO customers (id, name, mobile, email) VALUES ('CW-C-JN1','Join Family',NULL,'join.family@mail.test'), ('CW-C-JN2','No Email Family',NULL,NULL)");
    const add = (id, cust, date, st, en) => db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES (?,?,?,'CW-E-103','lactation','Lactation Consultation',?,?,?,'online','confirmed',?)`,
      [id, `BK-${id}`, cust, date, st, en, JSON.stringify({ seq: 1, of: 1, meetUrl: 'https://meet.google.com/abc-defg-hij' })]);
    await add('CW-S-JN1', 'CW-C-JN1', n.date, start, end);
    await add('CW-S-JN2', 'CW-C-JN2', n.date, start, end);
    await add('CW-S-JN3', 'CW-C-JN1', addDays(n.date, 1), '10:00', '10:45');
    const v0 = Number((await db().query("SELECT version FROM customers WHERE id = 'CW-C-JN1'"))[0][0].version);
    await syncJoinLinks();
    const urlOf = async (id) => { const d = (await db().query('SELECT data FROM sessions WHERE id = ?', [id]))[0][0].data; return (typeof d === 'string' ? JSON.parse(d) : d).joinUrl; };
    const j1 = await urlOf('CW-S-JN1'), j2 = await urlOf('CW-S-JN2'), j3 = await urlOf('CW-S-JN3');
    const tok = (u) => decodeURIComponent(new URL(u).pathname.split('/').pop());
    check('every coming online session gets its own Join link, the family\'s app told', /\/join\/CW-S-JN1\.[\w-]{22}$/.test(j1 ?? '') && j1 !== j2 && !!j3
      && Number((await db().query("SELECT version FROM customers WHERE id = 'CW-C-JN1'"))[0][0].version) > v0, j1);
    check('Join link: the Join page is served', (await call(`/join/${tok(j1)}`)).status === 200 && /join\.js/.test((await call(`/join/${tok(j1)}`)).text ?? ''));
    const info = await call(`/api/join/info?t=${encodeURIComponent(tok(j1))}`);
    check('Join page: the session, open now, never the family\'s email', info.status === 200 && info.json.state === 'open' && info.json.title === 'Lactation Consultation'
      && !JSON.stringify(info.json).includes('join.family'), JSON.stringify(info.json));
    check('a made-up or changed Join link: refused', (await call('/api/join/info?t=CW-S-JN1.AAAAAAAAAAAAAAAAAAAAAA')).status === 404
      && (await call('/api/join', { body: { t: tok(j1).replace('JN1', 'JN2'), email: 'join.family@mail.test' } })).status === 404);
    const att = async (id) => (await db().query('SELECT status, marked_by FROM xd_attendance WHERE session_id = ?', [id]))[0][0] ?? null;
    check('another email: refused, not marked', (await call('/api/join', { body: { t: tok(j1), email: 'someone@mail.test' } })).status === 403 && await att('CW-S-JN1') === null);
    const ok = await call('/api/join', { body: { t: tok(j1), email: '  Join.Family@MAIL.test ' } });
    check('the email booked (any case): sent to the meeting, marked present', ok.status === 200 && ok.json.url === 'https://meet.google.com/abc-defg-hij'
      && JSON.stringify(await att('CW-S-JN1')) === '{"status":"present","marked_by":"auto:join"}', JSON.stringify(ok.json));
    check('the click is kept', (await db().query("SELECT clicks FROM xd_joins WHERE session_id = 'CW-S-JN1'"))[0][0]?.clicks === 1);
    await db().query("UPDATE sessions SET date = ? WHERE id = 'CW-S-JN1'", [addDays(n.date, -1)]);
    check('the expert cannot change a mark from the Join link', (await call('/api/expert/attendance', { cookie: await signIn('meera@example.com'), body: { sessionId: 'CW-S-JN1', status: 'absent' } })).status === 403);
    const ne = await call('/api/join', { body: { t: tok(j2), email: 'anything@mail.test' } });
    check('no email on file: still sent to the meeting, not marked (the expert marks them)', ne.status === 200 && ne.json.url && await att('CW-S-JN2') === null);
    check('before the Join link opens: said so, not marked', (await call(`/api/join/info?t=${encodeURIComponent(tok(j3))}`)).json.state === 'early'
      && (await call('/api/join', { body: { t: tok(j3), email: 'join.family@mail.test' } })).status === 400 && await att('CW-S-JN3') === null);
  }

  // --- too many wrong passwords for one email: it waits, even for the right one ---
  for (let i = 0; i < 8; i++) await call('/api/auth/login', { body: { email: 'meera@example.com', password: `wrong-${i}` } });
  const locked = await call('/api/auth/login', { body: { email: 'meera@example.com', password: 'expert@123' } });
  check('8 wrong passwords: that email waits 15 minutes', locked.status === 400 && /Too many wrong passwords/.test(locked.json.error));
  check('other emails are not held up', !!(await signIn('kavya@example.com')));
} finally {
  srv.close();
  await close();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
