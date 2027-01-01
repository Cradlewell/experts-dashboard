// End-to-end check of the whole dashboard against a TEST database (cradlewell_xd_test, emptied and filled with demo
// data first). Signs in like a real person (email and password; reset links are read from the test outbox) and tries what each person may and
// may not do. Usage: npm run test:e2e
process.env.XD_MAIL_TEST = '1';
process.env.MYSQL_DATABASE = 'cradlewell_xd_test';
delete process.env.XD_DEV_CODES;
process.env.XD_DEFAULT_PASSWORD = ''; // the default password is expert@123, whatever .env.local says
// Experts connecting their own Zoom and Google: test app keys (Zoom and Google themselves are faked below), no company
// accounts and no made-up demo lists, whatever .env.local says.
Object.assign(process.env, { ZOOM_OAUTH_CLIENT_ID: 'test-zoom-id', ZOOM_OAUTH_CLIENT_SECRET: 'test-zoom-secret', GOOGLE_OAUTH_CLIENT_ID: 'test-google-id',
  GOOGLE_OAUTH_CLIENT_SECRET: 'test-google-secret', XD_PUBLIC_URL: '', XD_AUTO_DEMO: '', ZOOM_ACCOUNT_ID: '', GOOGLE_SERVICE_ACCOUNT_FILE: '', GOOGLE_REFRESH_TOKEN: '' });

const { makeDemo } = await import('./demo-db.mjs');
await makeDemo('cradlewell_xd_test', { quiet: true });
{ // These checks were written with Neha on Cal.com (the demo has her on the Cradlewell calendar): back on it here.
  const { connect: c0, db: d0, close: x0 } = await import('../server/db.mjs');
  await c0();
  await d0().query("UPDATE professionals SET cal_url = 'https://cal.com/neha-yoga' WHERE id = 'CW-E-101'");
  await x0();
}
const { makeServer } = await import('../server.mjs');
const { connect, close, db } = await import('../server/db.mjs');
const { outbox } = await import('../server/mail.mjs');
const { addDays, toMin } = await import('../lib/time.mjs');
const { setConnectionsOn, tokenFor } = await import('../server/connect.mjs');
const { checkMeetings, autoMark } = await import('../server/autoatt.mjs');
const { syncLinks, syncBusy } = await import('../server/links.mjs');
const { seal } = await import('../lib/seal.mjs');
const { syncJoinLinks, markNoShows } = await import('../server/join.mjs');
const { ipOf } = await import('../server/api.mjs');
const { nowIST } = await import('../lib/time.mjs');
setConnectionsOn((await connect()).connections);
const srv = makeServer().listen(0);
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;

// What the Cradlewell admin dashboard does now (there is no owner sign-in here): block or unblock an expert
// (Experts page), and save an expert's Cal.com API key with them (Edit expert). The same writes, straight to the database.
async function setAccess(proId, enabled) {
  await db().query(`INSERT INTO xd_access (pro_id, enabled, token_ver, updated_by, updated_at) VALUES (?,?,?,?,?)
    ON DUPLICATE KEY UPDATE token_ver = IF(VALUES(enabled) = 0, token_ver + 1, token_ver), enabled = VALUES(enabled),
      updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`, [proId, enabled ? 1 : 0, enabled ? 0 : 1, 'admin dashboard', Date.now()]);
  if (!enabled) await db().query('DELETE FROM xd_push_subs WHERE pro_id = ?', [proId]).catch(() => {});
}
const setCalKey = (proId, key) => db().query('UPDATE professionals SET cal_key = ? WHERE id = ?', [key, proId]);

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
  check('forgot: a look-alike email (accented) gets no mail', (await call('/api/auth/forgot', { body: { email: 'neha@exämple.com' } })).status === 200 && outbox.length === n);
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
  check('Neha (both): Overview, Group, 1-to-1, Clients, Messages, My times', JSON.stringify(me.nav.map((t) => t.key)) === '["overview","group","one","clients","messages","times"]', JSON.stringify(me.nav));
  let view = (await call('/api/expert', { cookie: neha })).json;
  check('Neha has group classes today/upcoming/completed', Array.isArray(view.groupToday) && view.groupUpcoming.length > 0 && view.groupCompleted.length > 0);
  check('Neha has 1-to-1 sessions (private yoga)', view.oneCompleted.length > 0 && view.oneUpcoming.length > 0);
  check('Neha has both client lists', view.clientsGroup.length > 0 && view.clientsOne.length > 0);
  check('clients: name only, never a phone number or email', !/@example/.test(JSON.stringify([view.clientsGroup, view.clientsOne, view.groupCompleted, view.oneCompleted, view.oneUpcoming])) && view.clientsGroup.every((c) => !('phone' in c)));
  check('no owner pages any more', (await call('/api/owner/experts', { cookie: neha })).status === 404);

  const done = view.groupCompleted[0].people[0], done2 = view.groupCompleted[0].people[1];
  // Attendance is filled in by itself (Join now: present; nobody joined: absent). Experts cannot mark it.
  check('experts cannot mark attendance', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done.sessionId, status: 'present' } })).status === 404);
  await db().query(`INSERT INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?, 'CW-E-101', ?, 'present', 'auto:join', 0), (?, 'CW-E-101', ?, 'absent', 'auto:nojoin', 0)`,
    [done.sessionId, done.clientId, done2.sessionId, done2.clientId]);
  check('upcoming group classes: a count, no names', view.groupUpcoming.every((c) => typeof c.booked === 'number' && !('people' in c)));
  check("today's classes: a count, no names", view.groupToday.every((c) => typeof c.booked === 'number' && !('people' in c)));
  check('today lists only what has not ended yet', [...view.groupToday, ...view.oneToday].every((x) => x.date === view.now.date && !x.ended));
  const ov = view.overview.sessions;
  check('overview: classes and 1-to-1 sessions, oldest first', ov.some((x) => x.kind === 'group') && ov.some((x) => x.kind === 'one')
    && ov.every((x, i) => !i || (ov[i - 1].date + ov[i - 1].start) <= (x.date + x.start)));
  check('overview: every session lists its clients by id only, one per booking (Total clients card)', ov.every((x) => Array.isArray(x.clients) && x.clients.length === x.booked && x.clients.every((id) => typeof id === 'string' && /^CW-C-/.test(id))));
  check('overview: a group class not ended yet is a count, no names', ov.filter((x) => x.kind === 'group' && !x.ended).every((x) => typeof x.booked === 'number' && !('who' in x) && !('people' in x)));
  check('overview: ended ones list who came (name and mark only, no phone numbers)', ov.filter((x) => x.ended).every((x) => x.people?.length === x.booked
    && x.people.every((p) => JSON.stringify(Object.keys(p)) === '["name","att"]')) && !JSON.stringify(ov).includes('phone'));
  const [[other]] = await db().query("SELECT id FROM sessions WHERE pro_id = 'CW-E-102' AND date < CURDATE() LIMIT 1");
  // A mark filled in from Zoom.
  const auto = view.groupCompleted[1].people[0];
  await db().query(`INSERT INTO xd_attendance (session_id, pro_id, customer_id, status, marked_by, marked_at) VALUES (?, 'CW-E-101', ?, 'absent', 'auto:zoom', 0)`, [auto.sessionId, auto.clientId]);
  const autoView = (await call('/api/expert', { cookie: neha })).json;
  check('the page says it came from Zoom', autoView.groupCompleted[1].people[0].attBy === 'zoom');
  check('make-up requests are gone', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: done2.sessionId, action: 'makeup' } })).status === 404);
  view = (await call('/api/expert', { cookie: neha })).json;
  const c0 = view.groupCompleted[0];
  check('the class shows the marks', c0.people.find((p) => p.sessionId === done2.sessionId)?.att === 'absent' && c0.counts.present >= 1 && !('followup' in c0.people[0]));
  check('overview: ended ones count as completed', view.overview.sessions.filter((x) => x.ended).length >= 2);
  check('overview: present and absent counted per session', view.overview.sessions.some((x) => x.absent >= 1) && view.overview.sessions.some((x) => x.present >= 1)
    && view.overview.sessions.every((x) => x.present + x.absent <= x.booked));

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
    check('cancel refused within an hour of the start too', (await call('/api/expert/session/cancel', { cookie: neha, body: { sessionId: 'CW-S-SOON' } })).status === 400
      && (await db().query("SELECT status FROM sessions WHERE id = 'CW-S-SOON'"))[0][0].status === 'confirmed');
    check('the page knows it cannot be changed', [...(await call('/api/expert', { cookie: neha })).json.oneToday, ...(await call('/api/expert', { cookie: neha })).json.oneUpcoming].find((x) => x.id === 'CW-S-SOON')?.canChange === false);
    await db().query("DELETE FROM sessions WHERE id = 'CW-S-SOON'");
  }
  check('change refused: a start so late it would end after midnight', /ends the same day/.test((await call('/api/expert/session/change', { cookie: neha, body: { sessionId: one.id, date: moveTo, start: '23:50' } })).json?.error ?? ''));
  check('change refused: not a date', (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: one.id, date: '2026-02-31', start: '10:00', end: '11:00' } })).status === 400);
  const past = addDays(view.now.date, -2);
  check('change refused: into the past', /hour from now/.test((await call('/api/expert/session/change', { cookie: neha, body: { sessionId: one.id, date: past, start: '10:00', end: '11:00' } })).json?.error ?? ''));
  const [[was]] = await db().query('SELECT start, end, JSON_UNQUOTE(JSON_EXTRACT(data, "$.meetUrl")) AS url FROM sessions WHERE id = ?', [one.id]);
  const len = toMin(was.end) - toMin(was.start), endAt = `${String(Math.floor((600 + len) / 60)).padStart(2, '0')}:${String((600 + len) % 60).padStart(2, '0')}`;
  // Only the date and start are taken: an end time or link sent along is ignored.
  check('move a 1-to-1 session (date and start only)', (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: one.id, date: moveTo, start: '10:00', end: '23:00', meetUrl: 'https://zoom.us/j/999' } })).json?.people === 1);
  const [[moved]] = await db().query('SELECT date, start, end, JSON_UNQUOTE(JSON_EXTRACT(data, "$.meetUrl")) AS url FROM sessions WHERE id = ?', [one.id]);
  check('the move is in the app\'s sessions table: same length, same link', moved.date === moveTo && moved.start === '10:00' && moved.end === endAt && moved.url === was.url, JSON.stringify({ was, moved }));
  check("cannot change another expert's session", (await call('/api/expert/session/change', { cookie: neha, body: { sessionId: other.id, date: moveTo, start: '10:00', end: '11:00' } })).status === 404);
  check("cannot cancel another expert's session", (await call('/api/expert/session/cancel', { cookie: neha, body: { sessionId: other.id } })).status === 404);

  const cls = view.groupUpcoming[0];
  const r1 = await call('/api/expert/session/change', { cookie: neha, body: { sessionId: cls.sessionId, whole: true, date: cls.date, start: '18:00' } });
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

  check('experts cannot add sessions (Add a session was removed)', (await call('/api/expert/session/add', { cookie: neha, body: { sessionId: person.sessions[0].id, date: moveTo, start: '10:00', end: '11:00' } })).status === 404);

  // --- no owner sign-in: blocking, the key and the change list are in the Cradlewell admin dashboard ---
  check('an owner email cannot sign in here', await signIn('owner@example.com') === null);
  const kavya = await signIn('kavya@example.com');
  check('Kavya signs in without anyone giving access', !!kavya);
  const kme = (await call('/api/me', { cookie: kavya })).json;
  check('Kavya (1-to-1 only) has no Group classes tab', JSON.stringify(kme?.nav.map((t) => t.key)) === '["overview","one","clients","messages","times"]'
    && JSON.stringify(kme.nav.find((t) => t.key === 'clients').subs.map((s) => s.key)) === '["clients.one"]', JSON.stringify(kme?.nav));
  const kview = (await call('/api/expert', { cookie: kavya })).json;
  check('Kavya: both client lists and the group lists (empty)', Array.isArray(kview.clientsGroup) && kview.clientsGroup.length === 0 && Array.isArray(kview.clientsOne) && Array.isArray(kview.groupToday));
  check('experts cannot see the change list', (await call('/api/owner/changes', { cookie: kavya })).status === 404);
  // Every change experts made is noted for the admin dashboard's Expert changes page (it reads xd_changes).
  const [chg] = await db().query('SELECT * FROM xd_changes ORDER BY id');
  check('every change experts made is noted, open', chg.length === 4 && chg.every((x) => x.pro_id === 'CW-E-101' && x.status === 'open'), JSON.stringify(chg.map((x) => x.action)));
  const js = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
  const wholeMove = chg.find((x) => x.action === 'change' && x.people > 1);
  check('a whole-class move is one change with before and after', js(wholeMove?.before_json)?.start && js(wholeMove.after_json).start === '18:00' && wholeMove.client === null);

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
    const z = await begin('zoom');
    check('Connect Zoom: off to Zoom with a state, and a Lax __Host- cookie for the way back (no other site can set it)',
      z.r.status === 302 && z.loc.origin === 'https://zoom.us' && z.loc.searchParams.get('client_id') === 'test-zoom-id' && z.loc.searchParams.get('redirect_uri') === `${base}/api/oauth/zoom/callback`
      && /^__Host-xd_oauth=/.test(z.r.headers.get('set-cookie')) && /SameSite=Lax/.test(z.r.headers.get('set-cookie')) && /Path=\/;/.test(z.r.headers.get('set-cookie'))
      && /Secure/.test(z.r.headers.get('set-cookie')) && /HttpOnly/.test(z.r.headers.get('set-cookie')));
    const tokenCalls = [];
    fake['https://zoom.us/oauth/token'] = (u, init) => {
      const b = new URLSearchParams(init.body);
      tokenCalls.push({ b, auth: init.headers?.Authorization });
      if (b.get('grant_type') === 'authorization_code') return [200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 }];
      return b.get('refresh_token') === 'refresh-1' ? [200, { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }] : [400, { reason: 'Invalid Token!', error: 'invalid_grant' }];
    };
    fake['https://api.zoom.us/v2/users/me'] = () => [200, { email: 'neha.zoom@example.com' }];
    check('way back without the cookie: refused', await back('zoom', { code: 'c1', state: z.state }) === '/?connect=zoom-expired#overview');
    check('way back with a plain xd_oauth cookie (one another *.cradlewell.com site could set): refused',
      await back('zoom', { code: 'c1', state: z.state }, z.nonce.replace('__Host-', '')) === '/?connect=zoom-expired#overview');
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

    const g = await begin('meet');
    check('Connect Google: offline access, the read-only Meet scope', g.loc.origin === 'https://accounts.google.com' && g.loc.searchParams.get('access_type') === 'offline'
      && g.loc.searchParams.get('scope').split(' ').includes('https://www.googleapis.com/auth/meetings.space.readonly') && !/freebusy/.test(g.loc.searchParams.get('scope')) && g.loc.searchParams.get('redirect_uri') === `${base}/api/oauth/meet/callback`);
    let scope = 'openid email';
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'neha@gmail.example' })).toString('base64url')}.y`;
    fake['https://oauth2.googleapis.com/token'] = (u, init) => {
      const b = new URLSearchParams(init.body);
      return b.get('client_secret') === 'test-google-secret' ? [200, { access_token: 'g-access', refresh_token: 'g-refresh', expires_in: 3600, scope, id_token: idToken }] : [401, { error: 'invalid_client' }];
    };
    check('Google without the Meet box ticked: not connected', await back('meet', { code: 'g1', state: g.state }, g.nonce) === '/?connect=meet-scope#overview');
    const g2 = await begin('meet');
    check('said no at Google', await back('meet', { error: 'access_denied', state: g2.state }, g2.nonce) === '/?connect=meet-denied#overview');
    scope = 'openid email https://www.googleapis.com/auth/meetings.space.readonly https://www.googleapis.com/auth/calendar.events';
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
    && (await call('/api/expert/times', { cookie: neha, body: { step: 60, hours: { 1: [{ start: '10:00', end: '11:00' }] } } })).status === 400);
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
        && (await call('/api/owner/calkey', { cookie: ritu, body: { proId: 'CW-E-105', key: 'cal_live_ritu123456' } })).status === 404);
      // The key saved with her in the admin dashboard (it checks the key there). One for another Cal.com account: read only.
      await setCalKey('CW-E-105', 'cal_live_other12345');
      check('a key for another Cal.com account: read only', (await call('/api/expert/times?fresh=1', { cookie: ritu })).json.editable === false);
      await setCalKey('CW-E-105', 'cal_live_ritu123456');
      const ct = (await call('/api/expert/times?fresh=1', { cookie: ritu })).json;
      check('with the key saved in the admin dashboard: her Cal.com schedule, to change here', ct.editable === true && ct.schedule.name === 'Consultation'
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
      await setCalKey('CW-E-105', null);
      check('key removed in the admin dashboard: read only again', (await call('/api/expert/times', { cookie: ritu })).json.editable === false);
      // The shared Cradlewell key (CAL_API_KEY): her event uses the account's default schedule, shared with others.
      process.env.CAL_API_KEY = 'cal_live_ritu123456';
      patched = null;
      const sh = await call('/api/expert/times', { cookie: ritu, body: { hours: newHours, overrides: newOv } });
      check("shared Cal.com key: a schedule other events use is not changed", sh.status === 400 && /own schedule/.test(sh.json?.error ?? '') && patched === null, JSON.stringify(sh.json));
      delete process.env.CAL_API_KEY;
    } finally { globalThis.fetch = realFetch3; delete process.env.CAL_API_KEY; }
  }
  await db().query("UPDATE professionals SET cal_url = 'https://cal.com/ritu-birth' WHERE id = 'CW-E-105'");
  const ver = async () => Number((await db().query("SELECT v FROM meta WHERE k = 'version'"))[0][0].v);
  let v0 = await ver();
  const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const saved = async () => (await db().query("SELECT work_days, slots, day_slots, date_slots FROM professionals WHERE id = 'CW-E-103'"))[0][0];
  const plus = (t, m) => { const x = Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) + m; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  const range = (t) => ({ start: t, end: plus(t, tm.step) }); // one start time
  // Only more times (Monday one at 07:00, Sunday on at 11:30): no booking loses its time.
  const wk = { ...tm.hours, 1: [range('07:00'), ...tm.hours[1]], 0: [range('11:30')] };
  const saveWk = (hours) => call('/api/expert/times', { cookie: meera, body: { hours, step: tm.step } });
  check('save a week (Monday one more time, Sunday on): kept where the app reads it, the app told', (await saveWk(wk)).status === 200
    && await (async () => { const r = await saved(); return JSON.stringify(r.work_days) === '[0,1,2,3,4,5,6]' && r.slots.includes('07:00') && r.slots.includes('11:30')
      && JSON.stringify(r.day_slots[1]) === JSON.stringify(['07:00', ...tm.week[1]].sort()) && JSON.stringify(r.day_slots[0]) === '["11:30"]' && r.day_slots[2].length === 3; })() && await ver() === v0 + 1);
  check('My times: her booked sessions for the calendar, no family emails', tm.booked.length > 0 && tm.booked.every((x) => x.sessionId && x.date >= today && x.start && !('email' in x))
    && tm.last === addDays(today, 365) && /^\d\d:\d\d/.test(tm.now));
  check('My times: the saved week back', JSON.stringify((await call('/api/expert/times', { cookie: meera })).json.week[0]) === '["11:30"]');
  check('no day on, or a bad time: refused', (await saveWk({})).status === 400 && (await saveWk({ 1: [{ start: '9am', end: '10:00' }] })).status === 400);
  // Turning off a day families booked: refused, with those sessions to reschedule first; once moved, the day goes off.
  const mine = (await db().query("SELECT id, date, start, end, data FROM sessions WHERE pro_id = 'CW-E-103' AND mode = 'online' AND status = 'confirmed' AND date > ? ORDER BY date, start", [addDays(today, 1)]))[0]
    .filter((r) => (typeof r.data === 'string' ? JSON.parse(r.data) : r.data)?.group !== true && dow(r.date) !== dow(today));
  check('Meera has a 1-to-1 session to test with', mine.length > 0);
  const off = dow(mine[0].date), wkOff = { ...wk, [off]: [] };
  v0 = await ver();
  const no = await saveWk(wkOff);
  const onOff = mine.filter((r) => dow(r.date) === off).map((r) => r.id).sort();
  check('day off with bookings: refused, those sessions listed to reschedule', no.status === 409 && /Reschedule/.test(no.json.error)
    && JSON.stringify(no.json.conflicts.map((c) => c.sessionId).sort()) === JSON.stringify(onOff)
    && no.json.conflicts.every((c) => c.date && c.start && c.end && c.title && 'client' in c && c.canChange === true), JSON.stringify(no.json));
  check('refused: nothing saved, the app not told', (await saved()).day_slots[off].length > 0 && await ver() === v0);
  for (const c of no.json.conflicts) {
    await call('/api/expert/session/change', { cookie: meera, body: { sessionId: c.sessionId, whole: false, date: addDays(c.date, 1), start: c.start, end: c.end, meetUrl: c.meetUrl } });
  }
  check('rescheduled, then saved: the day is off', (await saveWk(wkOff)).status === 200 && (await saved()).day_slots[off].length === 0);
  check('turning a day back on: never blocked', (await saveWk(wk)).status === 200);
  // Weekly hours, as the page saves them: ranges and a session length, turned into the start times the app books.
  tm = (await call('/api/expert/times', { cookie: meera })).json;
  check('My times: her start times shown as weekly hours', tm.step > 0 && [1, 2, 3, 4, 5, 6].every((d) => tm.hours[d].length > 0), JSON.stringify(tm.hours));
  const hrs = { ...tm.hours, 0: [{ start: '11:30', end: '13:15' }] };
  check('save weekly hours: the start times go where the app reads them', (await call('/api/expert/times', { cookie: meera, body: { hours: hrs, step: tm.step } })).status === 200
    && JSON.stringify((await saved()).day_slots[1]) === JSON.stringify(tm.week[1]) && (await saved()).day_slots[0][0] === '11:30');
  check('the hours come back as typed', JSON.stringify((await call('/api/expert/times', { cookie: meera })).json.hours[0]) === '[{"start":"11:30","end":"13:15"}]');
  check('overlapping hours: refused', (await call('/api/expert/times', { cookie: meera, body: { step: 60, hours: { 1: [{ start: '09:00', end: '12:00' }, { start: '11:00', end: '13:00' }] } } })).status === 400);
  check('My times has no leave list (days off are set in the admin dashboard)', !('leaves' in (await call('/api/expert/times', { cookie: meera })).json)
    && (await call('/api/expert/leave', { cookie: meera, body: { from: addDays(today, 120) } })).status === 404);

  // Specific dates: a date with its own hours or unavailable, saved where the app reads them (date_slots).
  {
    const d1 = addDays(today, 200), d2 = addDays(today, 201);
    const saveD = (dates, hours = hrs) => call('/api/expert/times', { cookie: meera, body: { hours, step: tm.step, dates } });
    v0 = await ver();
    const sd = await saveD([{ date: d1, ranges: [{ start: '10:00', end: plus('10:00', tm.step) }] }, { date: d2, unavailable: true }]);
    const ds = (await saved()).date_slots;
    check('specific dates: saved for the app (own hours, or none), the app told', sd.status === 200 && JSON.stringify(ds[d1]) === '["10:00"]' && JSON.stringify(ds[d2]) === '[]' && await ver() === v0 + 1, JSON.stringify(sd.json));
    const back = (await call('/api/expert/times', { cookie: meera })).json.dates;
    check('specific dates come back as typed', JSON.stringify(back) === JSON.stringify([{ date: d1, unavailable: false, ranges: [{ start: '10:00', end: plus('10:00', tm.step) }] }, { date: d2, unavailable: true, ranges: [] }]), JSON.stringify(back));
    check('a date in the past, a year ahead, twice, or hours shorter than a session: refused', (await saveD([{ date: addDays(today, -1), unavailable: true }])).status === 400
      && (await saveD([{ date: addDays(today, 400), unavailable: true }])).status === 400 && (await saveD([{ date: d1, unavailable: true }, { date: d1, unavailable: true }])).status === 400
      && (await saveD([{ date: d1, ranges: [{ start: '10:00', end: '10:05' }] }])).status === 400);
    check('saving the week without dates keeps them', (await call('/api/expert/times', { cookie: meera, body: { hours: hrs, step: tm.step } })).status === 200 && JSON.stringify((await saved()).date_slots[d1]) === '["10:00"]');
    const [[bk]] = await db().query("SELECT date, start FROM sessions WHERE pro_id = 'CW-E-103' AND mode = 'online' AND status = 'confirmed' AND date > ? AND JSON_EXTRACT(data, '$.group') IS NULL ORDER BY date LIMIT 1", [addDays(today, 1)]);
    const clashD = await saveD([{ date: bk.date, unavailable: true }]);
    check('a date off where a family booked: refused, that session listed', clashD.status === 409 && clashD.json.conflicts.some((c) => c.date === bk.date && c.start === bk.start), JSON.stringify(clashD.json));
    check('removing every date: back to weekly hours', (await saveD([])).status === 200 && JSON.stringify((await saved()).date_slots) === '{}');
  }

  // Her Google connected (as if through Connect Google), Google faked.
  const now = Date.now();
  await db().query(`INSERT INTO xd_connections (pro_id, app, account, scopes, access_enc, refresh_enc, expires_at, status, note, connected_at, updated_at) VALUES ('CW-E-103','meet','meera@gmail.test',?,?,?,?,'ok','',?,?)`,
    ['openid email https://www.googleapis.com/auth/meetings.space.readonly https://www.googleapis.com/auth/calendar.events',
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
    if (u.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events?') && (init.method ?? 'GET') === 'GET') {
      // Two pages: her own event, an invite she accepted, one nobody answered, one she declined, a "free" event.
      const ev = (h, more) => ({ start: { dateTime: `${tomorrow}T${h}:00:00+05:30` }, end: { dateTime: `${tomorrow}T${h}:30:00+05:30` }, ...more });
      const me = (responseStatus) => ({ organizer: { email: 'x@other.test' }, attendees: [{ email: 'x@other.test' }, { email: 'meera@gmail.test', self: true, responseStatus }] });
      return new Response(JSON.stringify(/pageToken=p2/.test(u)
        ? { items: [ev('17', me('declined')), ev('18', { transparency: 'transparent', organizer: { self: true } })] }
        : { items: [{ start: { dateTime: `${tomorrow}T12:00:00+05:30` }, end: { dateTime: `${tomorrow}T13:00:00+05:30` }, organizer: { self: true } },
          ev('14', me('accepted')), ev('15', me('needsAction'))], nextPageToken: 'p2' }), { status: 200 });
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
    // The session given to another family: the first family's invite is cancelled, the new family gets their own.
    await db().query("INSERT INTO customers (id, name, mobile, email) VALUES ('CW-C-LNK2','Other Family',NULL,'other.fam@mail.test')");
    await db().query("UPDATE sessions SET customer_id = 'CW-C-LNK2' WHERE id = 'CW-S-LINK'");
    gcal.length = 0;
    await syncLinks();
    const remade = gcal.find((x) => x.method === 'POST' && x.u.includes('/events'));
    check('given to another family: the old invite is cancelled, a new one goes to the new family only', gcal.some((x) => x.method === 'DELETE' && /events\/ev1\?sendUpdates=all/.test(x.u))
      && JSON.stringify(remade?.body.attendees) === '[{"email":"other.fam@mail.test"}]'
      && (await db().query("SELECT note FROM xd_links WHERE pro_id = 'CW-E-103' AND mkey = 's|CW-S-LINK'"))[0][0].note === 'to:other.fam@mail.test', JSON.stringify(gcal));
    gcal.length = 0;
    await syncLinks();
    check('and then nothing more to do', gcal.length === 0);
    gcal.length = 0;
    await db().query("UPDATE sessions SET status = 'cancelled' WHERE id = 'CW-S-LINK'");
    await syncLinks();
    check('session cancelled: the meeting is removed, the family is told', gcal.some((x) => x.method === 'DELETE' && /events\/ev1\?sendUpdates=all/.test(x.u))
      && (await db().query("SELECT status FROM xd_links WHERE pro_id = 'CW-E-103' AND mkey = 's|CW-S-LINK'"))[0][0].status === 'deleted');
    v0 = await ver();
    await syncBusy();
    const [busyRows] = await db().query("SELECT date, start, end FROM xd_busy WHERE pro_id = 'CW-E-103'");
    check('her Google Calendar busy times are kept free for the app (times only), and the app told', JSON.stringify(busyRows) === JSON.stringify([{ date: tomorrow, start: '12:00', end: '13:00' }, { date: tomorrow, start: '14:00', end: '14:30' }]) && await ver() === v0 + 1, JSON.stringify(busyRows));
    check('busy times: invites she never answered or declined, and "free" events, do not close her times; all pages read',
      gcal.filter((x) => /primary\/events\?/.test(x.u)).length === 2 && !busyRows.some((b) => ['15:00', '17:00', '18:00'].includes(b.start)));
    v0 = await ver();
    await syncBusy();
    check('busy times unchanged: the app is not told again', await ver() === v0);
    check('a Cal.com expert gets no links made', !gcal.some((x) => x.body?.summary && !/Meera/.test(x.body.summary)));
    // Moved to another start: the dashboard's link stays, still looked after by the dashboard.
    await db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES ('CW-S-LNK3','CW-BK-LNK3','CW-C-9001','CW-E-103','lactation','Lactation Consultation',?,'15:00','15:45','online','confirmed',?)`,
      [tomorrow, JSON.stringify({ seq: 1, of: 1, meetUrl: '' })]);
    await syncLinks();
    const d3 = async () => (await db().query("SELECT data FROM sessions WHERE id = 'CW-S-LNK3'"))[0][0].data;
    const given = (await d3()).meetUrl;
    const ch3 = await call('/api/expert/session/change', { cookie: meera, body: { sessionId: 'CW-S-LNK3', date: tomorrow, start: '15:30', meetUrl: 'https://zoom.us/j/12345678901' } });
    check('moved: still the dashboard\'s link, still looked after by the dashboard (a link sent along is ignored)', ch3.status === 200 && (await d3()).meetUrl === given && (await d3()).xdLink === true);
    await db().query("DELETE FROM sessions WHERE id = 'CW-S-LNK3'");
  } finally { globalThis.fetch = realFetch; }

  await setAccess('CW-E-101', false); // blocked in the admin dashboard
  check('Neha is signed out at once', (await call('/api/expert', { cookie: neha })).status === 401);
  check('and cannot sign in, even with her password', await signIn('neha@example.com', 'neha-pass-2') === null);
  n = outbox.length;
  check('and gets no reset link', (await call('/api/auth/forgot', { body: { email: 'sowmya@example.com' } })).status === 200 && outbox.length === n + 1
    && (await call('/api/auth/forgot', { body: { email: 'neha@example.com' } })).status === 200 && outbox.length === n + 1);
  await setAccess('CW-E-101', true);
  check('unblocked: the old cookie still does not work', (await call('/api/me', { cookie: neha })).status === 401);
  check('unblocked: signs in again with her password', !!(await signIn('neha@example.com', 'neha-pass-2')));

  // --- Sowmya: group only ---
  const sowmya = await signIn('sowmya@example.com');
  const sv = (await call('/api/expert', { cookie: sowmya })).json;
  check('Sowmya (group only): no 1-to-1 tab, only group clients', JSON.stringify(sv.nav.map((t) => t.key)) === '["overview","group","clients","messages","times"]'
    && JSON.stringify(sv.nav.find((t) => t.key === 'clients').subs.map((s) => s.key)) === '["clients.group"]', JSON.stringify(sv.nav));

  // --- the page ---
  const page = await call('/');
  check('page served with a strict Content-Security-Policy', page.status === 200 && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy') ?? ''));
  check('server files are not served', (await call('/../server/db.mjs')).status === 404 && (await call('/%2e%2e/.env.local')).status === 404);
  check('app.js served', (await call('/app.js')).status === 200);

  // --- Join-click attendance: the family's own Join link: Join now marks them present, nothing to type ---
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
      && (await call('/api/join', { body: { t: tok(j1).replace('JN1', 'JN2') } })).status === 404);
    const att = async (id) => (await db().query('SELECT status, marked_by FROM xd_attendance WHERE session_id = ?', [id]))[0][0] ?? null;
    check('not marked before the tap', await att('CW-S-JN1') === null);
    const ok = await call('/api/join', { body: { t: tok(j1) } });
    check('Join now (nothing to type): sent to the meeting and marked present from the Join link', ok.status === 200 && ok.json.url === 'https://meet.google.com/abc-defg-hij'
      && JSON.stringify(await att('CW-S-JN1')) === '{"status":"present","marked_by":"auto:join"}', JSON.stringify(ok.json));
    check('the click is kept, with the email they registered', JSON.stringify((await db().query("SELECT email, clicks FROM xd_joins WHERE session_id = 'CW-S-JN1'"))[0][0]) === '{"email":"join.family@mail.test","clicks":1}');
    const many = await Promise.all(Array.from({ length: 40 }, () => call('/api/join', { body: { t: tok(j1) } })));
    check('40 taps from one address (families on one mobile network): all go through', many.every((r) => r.status === 200));
    await db().query("UPDATE sessions SET date = ? WHERE id = 'CW-S-JN1'", [addDays(n.date, -1)]);
    const ne = await call('/api/join', { body: { t: tok(j2) } });
    check('no email on file: also sent to the meeting and marked present', ne.status === 200 && ne.json.url && (await att('CW-S-JN2'))?.status === 'present');
    check('before the Join link opens: said so, not marked', (await call(`/api/join/info?t=${encodeURIComponent(tok(j3))}`)).json.state === 'early'
      && (await call('/api/join', { body: { t: tok(j3) } })).status === 400 && await att('CW-S-JN3') === null);
    // The session given to another family: the old family's link stops, the new family gets a new one.
    await db().query("UPDATE sessions SET customer_id = 'CW-C-JN2' WHERE id = 'CW-S-JN3'");
    await syncJoinLinks();
    const j3b = await urlOf('CW-S-JN3');
    check('a session given to another family: the old Join link stops, a new one is written', (await call(`/api/join/info?t=${encodeURIComponent(tok(j3))}`)).status === 404
      && j3b !== j3 && (await call(`/api/join/info?t=${encodeURIComponent(tok(j3b))}`)).status === 200);

    // A yoga class with no link yet: Neha pastes her Zoom link on today's card and shares it with everyone booked.
    const addY = (id, cust, date) => db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES (?,?,?,'CW-E-101','prenatal-yoga','Prenatal Yoga Class',?,?,?,'online','confirmed','{"group": true}')`,
      [id, `BK-${id}`, cust, date, start, end]);
    await addY('CW-S-YG1', 'CW-C-JN1', n.date); await addY('CW-S-YG2', 'CW-C-JN2', n.date); await addY('CW-S-YG3', 'CW-C-JN1', addDays(n.date, 1));
    await syncJoinLinks();
    const y1 = tok(await urlOf('CW-S-YG1')), y2 = tok(await urlOf('CW-S-YG2'));
    const wait = await call(`/api/join/info?t=${encodeURIComponent(y1)}`);
    check('Join page before the teacher shares the link: open, not ready, and Join now waits (not marked)', wait.json.state === 'open' && wait.json.ready === false
      && (await call('/api/join', { body: { t: y1 } })).status === 503 && await att('CW-S-YG1') === null, JSON.stringify(wait.json));
    const nehaY = await signIn('neha@example.com', 'neha-pass-2'), share = (body, cookie = nehaY) => call('/api/expert/class/link', { cookie, body });
    const ZOOM = 'https://us05web.zoom.us/j/81234567890?pwd=abc';
    check('share link: no link, not a web address, or a booking page: refused', (await share({ sessionId: 'CW-S-YG1', meetUrl: '' })).status === 400
      && (await share({ sessionId: 'CW-S-YG1', meetUrl: 'zoom link' })).status === 400 && (await share({ sessionId: 'CW-S-YG1', meetUrl: 'https://cal.com/neha/yoga' })).status === 400);
    check('share link: another expert\'s class: not found; tomorrow\'s class: on the day only', (await share({ sessionId: 'CW-S-YG1', meetUrl: ZOOM }, await signIn('sowmya@example.com'))).status === 404
      && (await share({ sessionId: 'CW-S-YG3', meetUrl: ZOOM })).status === 400);
    const vY = Number((await db().query("SELECT version FROM customers WHERE id = 'CW-C-JN2'"))[0][0].version);
    const sh = await share({ sessionId: 'CW-S-YG2', meetUrl: ` ${ZOOM} ` });
    const dataOf = async (id) => { const d = (await db().query('SELECT data FROM sessions WHERE id = ?', [id]))[0][0].data; return typeof d === 'string' ? JSON.parse(d) : d; };
    check('share link: saved for everyone booked into the class (not tomorrow\'s), kept as theirs, their app told', sh.status === 200 && sh.json.people === 2
      && (await dataOf('CW-S-YG1')).meetUrl === ZOOM && (await dataOf('CW-S-YG2')).pasted === true && !(await dataOf('CW-S-YG3')).meetUrl
      && Number((await db().query("SELECT version FROM customers WHERE id = 'CW-C-JN2'"))[0][0].version) > vY, JSON.stringify(sh.json));
    const yj = await call('/api/join', { body: { t: y1 } });
    check('after it is shared: ready, and Join now opens her Zoom and marks them present', (await call(`/api/join/info?t=${encodeURIComponent(y1)}`)).json.ready === true
      && yj.json.url === ZOOM && (await att('CW-S-YG1'))?.marked_by === 'auto:join' && await att('CW-S-YG2') === null);
    const yc = (await call('/api/expert', { cookie: nehaY })).json.groupToday.find((c) => c.sessionId?.startsWith('CW-S-YG'));
    check('today\'s card: link shared, 1 of 2 joined (no names before it ends)', yc?.link.ok && yc.booked === 2 && yc.joined === 1 && !yc.people, JSON.stringify(yc));
    check('share link: changed again for everyone', (await share({ sessionId: 'CW-S-YG1', meetUrl: 'https://zoom.us/my/neha.yoga' })).json.people === 2
      && (await dataOf('CW-S-YG2')).meetUrl === 'https://zoom.us/my/neha.yoga');
  }

  // --- Yoga times stay as the Cradlewell team set them; Neha's weekly hours may not take one away ---
  {
    await db().query("UPDATE professionals SET cal_url = NULL WHERE id = 'CW-E-101'");
    await db().query("UPDATE sessions SET status = 'cancelled' WHERE pro_id = 'CW-E-101' AND date >= ?", [nowIST().date]); // 1-to-1 bookings out of the way
    const nehaC = await signIn('neha@example.com', 'neha-pass-2');
    const week = (byDay) => Object.fromEntries(Object.entries(byDay).map(([d, list]) => [d, list.map(([start, end]) => ({ start, end }))]));
    const saveHours = (hours) => call('/api/expert/times', { cookie: nehaC, body: { step: 60, hours } });
    const yogaRow = async () => JSON.stringify((await db().query("SELECT group_class FROM custom_services WHERE id = 'prenatal-yoga'"))[0][0].group_class);
    const before = await yogaRow();
    // The demo's prenatal yoga: 8:00 and 7:30 pm. Her hours cover both on weekdays.
    const covering = { 1: [['07:00', '10:00'], ['19:00', '21:00']], 2: [['07:00', '10:00'], ['19:00', '21:00']], 3: [['07:00', '10:00'], ['19:00', '21:00']], 4: [['07:00', '10:00'], ['19:00', '21:00']], 5: [['07:00', '10:00'], ['19:00', '21:00']] };
    check('weekly hours that keep the yoga times: saved, the yoga times untouched', (await saveHours(week(covering))).status === 200 && await yogaRow() === before
      && !('classes' in (await call('/api/expert/times', { cookie: nehaC })).json) && (await call('/api/expert/class-times', { cookie: nehaC, body: {} })).status === 404);
    const away = await saveHours(week({ ...covering, 3: [['07:00', '10:00']] }));
    check('hours that take a yoga time away: refused, the class named, nothing saved', away.status === 409
      && /^Your yoga class runs then: Prenatal Yoga at 7:30 pm on Wednesdays\. Keep that time/.test(away.json.error) && await yogaRow() === before
      && (await call('/api/expert/times', { cookie: nehaC })).json.hours[3].length === 2, JSON.stringify(away.json));
    check('hours that never covered a yoga time are left alone (Saturday added, Monday evening was never there)',
      (await saveHours(week({ ...covering, 6: [['10:00', '12:00']] }))).status === 200);
    let mon = addDays(nowIST().date, 1);
    while (new Date(`${mon}T00:00:00Z`).getUTCDay() !== 1) mon = addDays(mon, 1);
    const offMon = await call('/api/expert/times', { cookie: nehaC, body: { step: 60, hours: week(covering), dates: [{ date: mon, unavailable: true }] } });
    check('a specific date may not take a yoga class away either', offMon.status === 409 && /^Your yoga class runs on Mon \d+ \w+: Prenatal Yoga at 8 am, Prenatal Yoga at 7:30 pm/.test(offMon.json.error), JSON.stringify(offMon.json));
    // Wednesday evening changed from 7–9 pm to 8:30–9:30 pm: the 7:30 pm class can move to 8:30 pm. Asked first, with
    // the classes booked then; once she says yes, the class time, her hours on every class day and the booked class move.
    let wed = addDays(nowIST().date, 2);
    while (new Date(`${wed}T00:00:00Z`).getUTCDay() !== 3) wed = addDays(wed, 1);
    await db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES ('CW-S-MV1','BK-MV1','CW-C-JN1','CW-E-101','prenatal-yoga','Prenatal Yoga Class',?,'19:30','20:30','online','confirmed','{"group": true}')`, [wed]);
    const moved = week({ ...covering, 3: [['07:00', '10:00'], ['20:30', '21:30']] });
    const ask = await saveHours(moved);
    const y0 = ask.json.yoga?.[0];
    check('hours that move a yoga time: asked where to move it, with the classes booked then', ask.status === 409 && y0?.id === 'prenatal-yoga' && y0.from === '19:30'
      && JSON.stringify(y0.options) === '["20:30"]' && y0.booked === 1 && y0.people === 1, JSON.stringify(ask.json));
    check('a move to a time outside the new hours: refused', (await call('/api/expert/times', { cookie: nehaC, body: { step: 60, hours: moved, moveClasses: [{ id: 'prenatal-yoga', from: '19:30', to: '12:00' }] } })).status === 400);
    const go = await call('/api/expert/times', { cookie: nehaC, body: { step: 60, hours: moved, moveClasses: [{ id: 'prenatal-yoga', from: '19:30', to: '20:30' }] } });
    const gc = JSON.parse(await yogaRow());
    const nh = (await call('/api/expert/times', { cookie: nehaC })).json.hours;
    const [[mv1]] = await db().query("SELECT start, end FROM sessions WHERE id = 'CW-S-MV1'");
    check('moved: the class time the app shows, her hours on every class day, and the booked class', go.status === 200 && go.json.moved?.[0]?.to === '20:30' && go.json.moved[0].people === 1
      && JSON.stringify(gc.times.map((x) => x.start)) === '["08:00","20:30"]' && [1, 2, 3, 4, 5].every((d) => nh[d].some((r) => r.start <= '20:30' && r.end >= '21:30'))
      && mv1.start === '20:30' && mv1.end === '21:30', JSON.stringify({ go: go.json, gc, nh: nh[1], mv1 }));
    await db().query("UPDATE professionals SET cal_url = 'https://cal.com/neha-yoga' WHERE id = 'CW-E-101'");
  }

  // --- reminder emails to experts, 10 minutes before an online session ---
  {
    const D = '2031-03-10';
    const add = (id, pro, cust, data) => db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES (?,?,?,?,'lactation','Lactation Consultation',?,'10:00','10:45','online','confirmed',?)`,
      [id, `BK-${id}`, cust, pro, D, JSON.stringify(data)]);
    await add('CW-S-RM1', 'CW-E-103', 'CW-C-JN1', { group: true, meetUrl: 'https://meet.google.com/rem-inde-rxx' });
    await add('CW-S-RM2', 'CW-E-103', 'CW-C-JN2', { group: true });
    await add('CW-S-RM3', 'CW-E-102', 'CW-C-JN1', { meetUrl: 'https://meet.google.com/rem-inde-ryy' });
    await db().query("INSERT INTO xd_access (pro_id, enabled, updated_at) VALUES ('CW-E-102', 0, 0)"); // Sowmya blocked for now
    const { sendReminders } = await import('../server/remind.mjs');
    let n = outbox.length;
    check('11 minutes before: no reminder yet', await sendReminders({ date: D, time: '09:49' }) === 0 && outbox.length === n);
    const sent = await sendReminders({ date: D, time: '09:50' });
    const mails = outbox.slice(n);
    check('10 minutes before: one email for the group class, to the expert, with her meeting link (not a Join link)', sent === 1 && mails.length === 1
      && mails[0].to === 'meera@example.com' && /2 booked/.test(mails[0].text) && /Join: https:\/\/meet\.google\.com\/rem-inde-rxx/.test(mails[0].text)
      && !/\/join\//.test(mails[0].text), JSON.stringify(mails));
    check('a blocked expert gets none', !mails.some((m) => m.to === 'sowmya@example.com'));
    n = outbox.length;
    check('sent once: not again the next minute', await sendReminders({ date: D, time: '09:51' }) === 0 && outbox.length === n);
    await db().query("UPDATE sessions SET start = '10:30', end = '11:15' WHERE id IN ('CW-S-RM1','CW-S-RM2')");
    const moved = await sendReminders({ date: D, time: '10:25' });
    check('moved to a new time: a new reminder', moved === 1 && outbox.length === n + 1 && /10:30 AM/.test(outbox.at(-1).subject), JSON.stringify({ moved, mails: outbox.slice(n) }));
    await db().query("DELETE FROM xd_access WHERE pro_id = 'CW-E-102'");
    await db().query("DELETE FROM sessions WHERE id IN ('CW-S-RM1','CW-S-RM2','CW-S-RM3')");
  }

  // --- HashCal experts: My times shows their booking page's weekly times, read only ---
  {
    await db().query("UPDATE professionals SET cal_url = 'https://cal.hashboard.in/clinic/30min' WHERE id = 'CW-E-104'");
    const kavya = await signIn('kavya@example.com');
    const realFetch5 = globalThis.fetch;
    let asked = 0, page = 200;
    globalThis.fetch = async (url, init = {}) => {
      if (!String(url).startsWith('https://calapi.hashboard.in/')) return realFetch5(url, init);
      asked += 1;
      if (String(url) !== 'https://calapi.hashboard.in/api/v1/public/clinic/30min') return new Response('{}', { status: 404 });
      return new Response(JSON.stringify(page === 200 ? { duration: 30, timezone: 'Asia/Kolkata', blockedDates: [], locationType: 'zoom',
        availability: [{ dayOfWeek: 2, startTime: '11:00', endTime: '11:30' }, { dayOfWeek: 2, startTime: '11:30', endTime: '12:00' }, { dayOfWeek: 3, startTime: '11:00', endTime: '11:30' }] } : {}), { status: page });
    };
    try {
      const t = (await call('/api/expert/times', { cookie: kavya })).json;
      check('HashCal: My times shows the weekly times, read only', t?.provider === 'hashcal' && t.editable === false && t.length === 30
        && JSON.stringify(t.hours[2]) === '[{"start":"11:00","end":"12:00"}]' && JSON.stringify(t.hours[3]) === '[{"start":"11:00","end":"11:30"}]' && t.hours[1].length === 0, JSON.stringify(t));
      check('HashCal: opened again soon, not asked again', (await call('/api/expert/times', { cookie: kavya })).status === 200 && asked === 1);
      check('HashCal: saving here is refused (changed in HashCal)', (await call('/api/expert/times', { cookie: kavya, body: { hours: {}, overrides: [] } })).status === 400);
      await db().query("UPDATE professionals SET cal_url = 'https://cal.hashboard.in/clinic/gone' WHERE id = 'CW-E-104'");
      const g = (await call('/api/expert/times', { cookie: await signIn('kavya@example.com') })).json;
      check('HashCal: a page that is not there says so', /no booking page/.test(g?.error ?? ''), JSON.stringify(g));
    } finally { globalThis.fetch = realFetch5; }
    await db().query("UPDATE professionals SET cal_url = 'https://cal.com/kavya-wellness' WHERE id = 'CW-E-104'");
  }

  // --- browser notifications to experts, 10 minutes before an online session (server/push.mjs) ---
  {
    const { createECDH, createHmac, createDecipheriv } = await import('node:crypto');
    const { setPushOn, sendPushReminders } = await import('../server/push.mjs');
    setPushOn(true);
    // What the browser does with a message (RFC 8291).
    const readPush = (buf, ua, auth) => {
      const hkdf = (salt, ikm, info, len) => createHmac('sha256', createHmac('sha256', salt).update(ikm).digest()).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
      const salt = buf.subarray(0, 16), as = buf.subarray(21, 21 + buf[20]), ct = buf.subarray(21 + buf[20]);
      const ikm = hkdf(Buffer.from(auth, 'base64url'), ua.computeSecret(as), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), as]), 32);
      const d = createDecipheriv('aes-128-gcm', hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
      d.setAuthTag(ct.subarray(-16));
      const p = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
      return JSON.parse(p.subarray(0, p.lastIndexOf(2)).toString());
    };
    const meera = await signIn('meera@example.com');
    const k = await call('/api/expert/push/key', { cookie: meera });
    check('push: the server key for the browser', k.status === 200 && Buffer.from(k.json.key, 'base64url').length === 65);
    check('push: only for signed-in experts', (await call('/api/expert/push/key')).status === 401);
    const ua = createECDH('prime256v1'); ua.generateKeys();
    const keys = { p256dh: ua.getPublicKey('base64url'), auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
    const endpoint = 'https://fcm.googleapis.com/fcm/send/test-meera';
    const bad = await Promise.all([{ endpoint: 'https://evil.example/fcm', keys }, { endpoint: 'http://fcm.googleapis.com/x', keys }, { endpoint: 'https://169.254.169.254/x', keys }, { endpoint, keys: { p256dh: 'abc', auth: keys.auth } }]
      .map((body) => call('/api/expert/push/subscribe', { cookie: meera, body })));
    check('push: only a real push service, with real browser keys', bad.every((r) => r.status === 400), bad.map((r) => r.status).join());
    check('push: turned on', (await call('/api/expert/push/subscribe', { cookie: meera, body: { endpoint, keys } })).status === 200
      && (await db().query("SELECT pro_id FROM xd_push_subs"))[0].map((r) => r.pro_id).join() === 'CW-E-103');
    const D = '2031-04-14';
    await db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES
      ('CW-S-PU1','BK-PU1','CW-C-JN1','CW-E-103','lactation','Lactation Consultation',?,'10:00','10:45','online','confirmed',?),
      ('CW-S-PU2','BK-PU2','CW-C-JN1','CW-E-103','lactation','Lactation Consultation',?,'15:00','15:45','online','confirmed','{}')`,
    [D, JSON.stringify({ meetUrl: 'https://meet.google.com/pus-hnot-ify' }), D]);
    const realFetch4 = globalThis.fetch, pushed = [];
    let reply = 201;
    globalThis.fetch = async (url, init = {}) => {
      if (!String(url).startsWith('https://fcm.googleapis.com/')) return realFetch4(url, init);
      pushed.push({ url: String(url), headers: init.headers, msg: readPush(init.body, ua, keys.auth) });
      return new Response('', { status: reply });
    };
    try {
      check('push: 11 minutes before, nothing yet', await sendPushReminders({ date: D, time: '09:49' }) === 0 && pushed.length === 0);
      const sent = await sendPushReminders({ date: D, time: '09:50' });
      const m = pushed[0];
      check('push: 10 minutes before, one notification, encrypted for this browser, with the meeting link', sent === 1 && pushed.length === 1 && m.url === endpoint
        && m.msg.title === 'Lactation Consultation starts in 10 minutes' && /^1-to-1 with .+ · 10:00 AM\nClick to join on Google Meet$/.test(m.msg.body)
        && m.msg.url === 'https://meet.google.com/pus-hnot-ify' && m.msg.join === true && /^vapid t=.+, k=/.test(m.headers.Authorization) && m.headers.TTL === '600', JSON.stringify(m?.msg));
      check('push: sent once', await sendPushReminders({ date: D, time: '09:51' }) === 0 && pushed.length === 1);
      reply = 500;
      check('push: the push service failed: tried again next minute', await sendPushReminders({ date: D, time: '14:50' }) === 0
        && (await db().query("SELECT COUNT(*) n FROM xd_push_sent WHERE start = '15:00'"))[0][0].n === 0);
      reply = 201;
      const again = await sendPushReminders({ date: D, time: '14:51' });
      check('push: no meeting link yet: says so and opens the dashboard', again === 1 && pushed.at(-1).msg.join === false && /No meeting link yet/.test(pushed.at(-1).msg.body)
        && pushed.at(-1).msg.url.endsWith('/#one.today'), JSON.stringify(pushed.at(-1).msg));
      await db().query("DELETE FROM xd_push_sent WHERE start = '15:00'");
      reply = 410;
      await sendPushReminders({ date: D, time: '14:52' });
      check('push: a browser that turned it off is forgotten', (await db().query('SELECT COUNT(*) n FROM xd_push_subs'))[0][0].n === 0);
      reply = 201;
      await call('/api/expert/push/subscribe', { cookie: meera, body: { endpoint, keys } });
      check('push: signing out turns it off for this browser', (await call('/api/expert/push/unsubscribe', { cookie: meera, body: { endpoint } })).status === 200
        && (await db().query('SELECT COUNT(*) n FROM xd_push_subs'))[0][0].n === 0);
    } finally { globalThis.fetch = realFetch4; }
    check('push: the service worker is served', (await call('/sw.js')).status === 200 && /showNotification/.test((await call('/sw.js')).text));
    await db().query("DELETE FROM sessions WHERE id IN ('CW-S-PU1','CW-S-PU2')");
  }

  // --- the address the sign-in limits count: a made-up X-Forwarded-For does not get around them ---
  {
    const fake = (xff, peer = '10.0.0.9') => ({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: peer } });
    check('sign-in limits: a made-up X-Forwarded-For is ignored', ipOf(fake('1.2.3.4')) === '10.0.0.9');
    process.env.XD_BEHIND_PROXY = '1';
    check('behind nginx: the address nginx added (the last one)', ipOf(fake('6.6.6.6, 1.2.3.4', '127.0.0.1')) === '1.2.3.4' && ipOf(fake('', '::ffff:127.0.0.1')) === '::ffff:127.0.0.1');
    check('behind nginx: someone reaching the port directly cannot pick their address', ipOf(fake('1.2.3.4')) === '10.0.0.9');
    delete process.env.XD_BEHIND_PROXY;
  }

  // --- an expert profile given a new email (a new person): the old password, connections and reminder browsers stop ---
  {
    const { setIdentityOn, checkIdentities } = await import('../server/identity.mjs');
    setIdentityOn(true);
    await checkIdentities(); // first sight: only noted
    const ritu = await signIn('ritu@example.com');
    check('identity: Ritu sets her own password', (await call('/api/me/password', { cookie: ritu, body: { current: 'expert@123', next: 'ritu-pass-1' } })).status === 200);
    const sub = (id) => db().query("INSERT INTO xd_push_subs (id, pro_id, endpoint, p256dh, auth, created_at) VALUES (?, 'CW-E-105', 'https://fcm.googleapis.com/fcm/send/x', 'k', 'a', 0)", [id.padEnd(64, '0')]);
    const subs = async () => Number((await db().query("SELECT COUNT(*) n FROM xd_push_subs WHERE pro_id = 'CW-E-105'"))[0][0].n);
    await sub('a');
    await db().query("INSERT INTO xd_connections (pro_id, app, account, access_enc, refresh_enc, expires_at, connected_at, updated_at) VALUES ('CW-E-105', 'meet', 'ritu.old@gmail.test', 'x', 'x', 0, 0, 0)");
    await db().query("UPDATE professionals SET email = 'ritu.new@example.com' WHERE id = 'CW-E-105'");
    const r1 = await call('/api/auth/login', { body: { email: 'ritu.new@example.com', password: 'ritu-pass-1' } });
    check('identity: the old password does not open the profile under its new email', r1.status === 400 && /Forgot password/.test(r1.json?.error ?? ''), JSON.stringify(r1.json));
    check('identity: nor does the default password', (await call('/api/auth/login', { body: { email: 'ritu.new@example.com', password: 'expert@123' } })).status === 400);
    check("identity: the old person's Google connection and reminder browsers are gone", await subs() === 0
      && Number((await db().query("SELECT COUNT(*) n FROM xd_connections WHERE pro_id = 'CW-E-105'"))[0][0].n) === 0);
    const n = outbox.length;
    await call('/api/auth/forgot', { body: { email: 'ritu.new@example.com' } });
    const token = /#reset=([\w-]+)/.exec(outbox.at(-1)?.text ?? '')?.[1];
    check('identity: the new person sets a password with Forgot password, then signs in', outbox.length === n + 1 && (await call('/api/auth/reset', { body: { token, password: 'ritu-new-1' } })).status === 200
      && !!(await signIn('ritu.new@example.com', 'ritu-new-1')));
    check('identity: her new password is not taken for a change of hands', await checkIdentities() === 0 && !!(await signIn('ritu.new@example.com', 'ritu-new-1')));
    await sub('b');
    await call('/api/me/password', { cookie: await signIn('ritu.new@example.com', 'ritu-new-1'), body: { current: 'ritu-new-1', next: 'ritu-new-2' } });
    check('a new password: the browsers getting her reminders stop', await subs() === 0);
    await sub('c');
    await setAccess('CW-E-105', false);
    check('blocked: the browsers getting her reminders stop', await subs() === 0);
    await setAccess('CW-E-105', true);
    setIdentityOn(false);
  }

  // --- Messages: chat with today's clients (the Cradlewell app's chat table) ---
  {
    const kav = await signIn('kavya@example.com');
    const { date: td, time: tt } = nowIST();
    const [[mine]] = await db().query("SELECT customer_id AS id FROM sessions WHERE pro_id = 'CW-E-104' AND status <> 'cancelled' AND (date > ? OR (date = ? AND end > ?)) ORDER BY date LIMIT 1", [td, td, tt]);
    const [[other]] = await db().query("SELECT id FROM customers WHERE id NOT IN (SELECT customer_id FROM sessions WHERE pro_id = 'CW-E-104')");
    let l = await call('/api/expert/messages', { cookie: kav });
    check('Messages: a client with no session today is not listed', l.status === 200 && l.json.on && !l.json.clients.some((c) => c.id === mine.id), JSON.stringify(l.json).slice(0, 200));
    const picked = await call(`/api/expert/messages?c=${mine.id}`, { cookie: kav });
    check('Messages: opened from a session\'s message button, a client whose session is another day is listed, with that next session',
      picked.status === 200 && picked.json.clients.some((c) => c.id === mine.id && c.next?.date > td), JSON.stringify(picked.json).slice(0, 200));
    check('Messages: the message button cannot list someone who is not her client',
      !(await call(`/api/expert/messages?c=${other.id}`, { cookie: kav })).json.clients.some((c) => c.id === other.id));
    await db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES ('CW-S-MSG1','BK-MSG1',?,'CW-E-104','lactation','Lactation Consultation',?,'23:30','23:59','online','confirmed','{}')`, [mine.id, td]);
    l = await call('/api/expert/messages', { cookie: kav });
    check('Messages: the list has Kavya\'s clients with a session today, with its time', l.status === 200 && l.json.on && l.json.clients.some((c) => c.id === mine.id && c.next?.date === td && c.next.start === '23:30' && c.unread === 0), JSON.stringify(l.json).slice(0, 200));
    check('Messages: no one without a session with her', !l.json.clients.some((c) => c.id === other.id));
    check('Messages: signed out refused', (await call('/api/expert/messages')).status === 401);
    const s1 = await call('/api/expert/messages/send', { cookie: kav, body: { customerId: mine.id, text: '  Hello, how is the baby?  ' } });
    check('Messages: sending to a client works (trimmed, status sent)', s1.status === 200 && s1.json.message.text === 'Hello, how is the baby?' && s1.json.message.status === 'sent');
    check('Messages: empty refused', (await call('/api/expert/messages/send', { cookie: kav, body: { customerId: mine.id, text: '   ' } })).status === 400);
    check('Messages: over 1000 characters refused', (await call('/api/expert/messages/send', { cookie: kav, body: { customerId: mine.id, text: 'x'.repeat(1001) } })).status === 400);
    check('Messages: not her client refused (send and read)', (await call('/api/expert/messages/send', { cookie: kav, body: { customerId: other.id, text: 'hi' } })).status === 404
      && (await call(`/api/expert/messages/thread?c=${other.id}`, { cookie: kav })).status === 404);
    const [[row]] = await db().query('SELECT sender, nurse_id FROM chat_messages WHERE id = ?', [s1.json.message.id]);
    check('Messages: saved in the Cradlewell chat as from the expert', row?.sender === 'expert' && row?.nurse_id === 'CW-E-104');
    // The family answers (as the Cradlewell app would).
    await db().query("INSERT INTO chat_messages (customer_id, nurse_id, sender, body, at_ms) VALUES (?, 'CW-E-104', 'family', 'She is feeding well, thank you', ?)", [mine.id, Date.now()]);
    check('Messages: the menu count shows the unread answer', (await call('/api/expert', { cookie: kav })).json.unreadMessages === 1);
    l = await call('/api/expert/messages', { cookie: kav });
    const c = l.json.clients[0];
    check('Messages: the newest chat comes first, with its last message and unread count', c.id === mine.id && c.unread === 1 && c.last.text === 'She is feeding well, thank you' && !c.last.mine);
    const [[d]] = await db().query("SELECT delivered_ms, read_ms FROM chat_messages WHERE sender = 'family' AND customer_id = ?", [mine.id]);
    check('Messages: opening the list marks it delivered, not read', d.delivered_ms != null && d.read_ms == null);
    const th = await call(`/api/expert/messages/thread?c=${mine.id}`, { cookie: kav });
    check('Messages: the chat, oldest first, mine marked', th.status === 200 && th.json.messages.length === 2 && th.json.messages[0].mine && !th.json.messages[1].mine);
    check('Messages: reading it clears the unread count', (await call('/api/expert', { cookie: kav })).json.unreadMessages === 0);
    // Files: a photo, a PDF; anything else, too big or not her client refused; only her chats' files open.
    const up = (cust, name, bytes, type = 'application/octet-stream') => fetch(`${base}/api/expert/messages/file?c=${cust}&name=${encodeURIComponent(name)}`,
      { method: 'POST', headers: { 'Content-Type': type, Cookie: kav }, body: bytes }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
    const pic = await up(mine.id, 'scan.png', PNG);
    check('Messages: a photo is sent, with its type from its bytes', pic.status === 200 && pic.json.message.file?.type === 'image/png' && pic.json.message.file.size === PNG.length, JSON.stringify(pic.json));
    const pdf = await up(mine.id, 'diet plan.pdf', Buffer.from('%PDF-1.4 test'));
    check('Messages: a PDF is sent', pdf.status === 200 && pdf.json.message.file?.type === 'application/pdf');
    check('Messages: a web page named .png refused', (await up(mine.id, 'x.png', Buffer.from('<html><script>alert(1)</script>'))).status === 400);
    check('Messages: a file sent as JSON or text refused', (await up(mine.id, 'a.png', PNG, 'text/plain')).status === 415);
    check('Messages: over 10 MB refused', [400, 413].includes((await up(mine.id, 'big.pdf', Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(10 * 1024 * 1024)]))).status));
    check('Messages: a file to someone not her client refused', (await up(other.id, 'scan.png', PNG)).status === 404);
    const got = await fetch(`${base}${pic.json.message.file.url}`, { headers: { Cookie: kav } });
    const gotBytes = Buffer.from(await got.arrayBuffer());
    check('Messages: her file opens, sandboxed, the same bytes', got.status === 200 && got.headers.get('content-type') === 'image/png' && /sandbox/.test(got.headers.get('content-security-policy')) && got.headers.get('x-content-type-options') === 'nosniff' && gotBytes.equals(PNG));
    const pdfGet = await fetch(`${base}${pdf.json.message.file.url}`, { headers: { Cookie: kav } });
    check('Messages: a PDF opens in the browser', /^inline/.test(pdfGet.headers.get('content-disposition')));
    const th2 = await call(`/api/expert/messages/thread?c=${mine.id}`, { cookie: kav });
    check('Messages: files show in the chat with their name and link', th2.json.messages.some((m) => m.file?.name === 'diet plan.pdf' && m.text === 'diet plan.pdf'));
    const neh = await signIn('meera@example.com');
    check('Messages: another expert cannot open her file', (await fetch(`${base}${pic.json.message.file.url}`, { headers: { Cookie: neh } })).status === 404);
    const nt = await call(`/api/expert/messages/thread?c=${mine.id}`, { cookie: neh });
    check('Messages: another expert does not see Kavya\'s chat', nt.status === 404 || (nt.status === 200 && !nt.json.messages.length), `${nt.status} ${nt.text.slice(0, 120)}`);
  }

  // --- absent by itself: nobody pressed Join now (last: it marks every such session in the test database) ---
  {
    const n = nowIST(), y = addDays(n.date, -1);
    const add = (id, date, meetUrl) => db().query(`INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES (?,?,'CW-C-JN1','CW-E-103','lactation','Lactation Consultation',?,'10:00','10:45','online','confirmed',?)`,
      [id, `BK-${id}`, date, JSON.stringify({ seq: 1, of: 1, meetUrl })]);
    await add('CW-S-NS1', y, 'https://meet.google.com/abc-defg-hij'); // ended yesterday, with a link
    await add('CW-S-NS2', y, 'https://meet.google.com/'); // the link never shared: still nobody joined
    await add('CW-S-NS3', addDays(n.date, 1), 'https://meet.google.com/abc-defg-hij'); // not yet
    await add('CW-S-NS4', y, 'https://meet.google.com/abc-defg-hij'); // for Zoom/Meet to put right
    await add('CW-S-NS5', addDays(n.date, -3), 'https://meet.google.com/abc-defg-hij'); // too long ago
    await syncJoinLinks();
    await db().query("UPDATE sessions SET data = JSON_SET(data, '$.joinUrl', 'x') WHERE id = 'CW-S-NS5'");
    await markNoShows();
    const att = async (id) => (await db().query('SELECT status, marked_by FROM xd_attendance WHERE session_id = ?', [id]))[0][0] ?? null;
    check('nobody pressed Join now: absent by itself once it ended', JSON.stringify(await att('CW-S-NS1')) === '{"status":"absent","marked_by":"auto:nojoin"}');
    check('the link never shared: absent too (nobody joined)', (await att('CW-S-NS2'))?.marked_by === 'auto:nojoin');
    check('not before it ends, not days later', await att('CW-S-NS3') === null && await att('CW-S-NS5') === null);
    check('a Join now mark is never touched', JSON.stringify(await att('CW-S-JN2')) === '{"status":"present","marked_by":"auto:join"}');
    const meera = await signIn('meera@example.com');
    const p1 = (await call('/api/expert', { cookie: meera })).json;
    const item = JSON.stringify(p1).includes('"attBy":"nojoin"');
    check('the expert sees it, and cannot change it', item && (await call('/api/expert/attendance', { cookie: meera, body: { sessionId: 'CW-S-NS1', status: 'present' } })).status === 404
      && (await att('CW-S-NS1')).status === 'absent');
    await autoMark('CW-S-NS4', 'CW-E-103', 'CW-C-JN1', 'present', 'meet');
    await autoMark('CW-S-JN2', 'CW-E-103', 'CW-C-JN2', 'absent', 'meet');
    check('Google Meet or Zoom put in who really came over it, never over another mark', JSON.stringify(await att('CW-S-NS4')) === '{"status":"present","marked_by":"auto:meet"}'
      && (await att('CW-S-JN2')).marked_by === 'auto:join');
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
