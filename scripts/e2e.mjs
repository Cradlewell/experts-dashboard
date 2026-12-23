// End-to-end check of the whole dashboard against a TEST database (cradlewell_xd_test, emptied and filled with demo
// data first). Signs in like a real person (codes are read from the test outbox) and tries what each person may and
// may not do. Usage: npm run test:e2e
process.env.XD_MAIL_TEST = '1';
process.env.MYSQL_DATABASE = 'cradlewell_xd_test';
process.env.OWNER_EMAILS = 'owner@example.com';
delete process.env.XD_DEV_CODES;
process.env.XD_FIXED_CODE = ''; // the real random codes, whatever .env.local says

const { makeDemo } = await import('./demo-db.mjs');
await makeDemo('cradlewell_xd_test', { quiet: true });
const { makeServer } = await import('../server.mjs');
const { connect, close, db } = await import('../server/db.mjs');
const { outbox } = await import('../server/mail.mjs');
await connect();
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
const lastCode = (email) => { const m = [...outbox].reverse().find((x) => x.to === email); return m && /\b(\d{6})\b/.exec(m.subject)?.[1]; };
async function signIn(email) {
  const n = outbox.length;
  await call('/api/auth/code', { body: { email } });
  if (outbox.length === n) return null;
  const r = await call('/api/auth/verify', { body: { email, code: lastCode(email) } });
  return r.status === 200 ? r.headers.get('set-cookie').split(';')[0] : null;
}

try {
  // --- signing in ---
  let n = outbox.length;
  check('unknown email: same answer, no mail', (await call('/api/auth/code', { body: { email: 'nobody@example.com' } })).status === 200 && outbox.length === n);
  check('expert without access (Kavya): no mail', (await call('/api/auth/code', { body: { email: 'kavya@example.com' } })).status === 200 && outbox.length === n);
  check('bad email refused', (await call('/api/auth/code', { body: { email: 'not-an-email' } })).status === 400);
  check('POST without JSON refused', (await call('/api/auth/code', { body: 'email=a@b.co', type: 'application/x-www-form-urlencoded' })).status === 415);
  await call('/api/auth/code', { body: { email: 'NEHA@example.com ' } });
  check('Neha gets a code (email case and spaces ignored)', outbox.length === n + 1 && outbox.at(-1).to === 'neha@example.com');
  check('wrong code refused', (await call('/api/auth/verify', { body: { email: 'neha@example.com', code: '000000' } })).status === 400);
  const code = lastCode('neha@example.com');
  const v = await call('/api/auth/verify', { body: { email: 'neha@example.com', code } });
  const neha = v.headers.get('set-cookie')?.split(';')[0];
  check('right code signs in with an HttpOnly, SameSite=Strict cookie', v.status === 200 && /HttpOnly/.test(v.headers.get('set-cookie')) && /SameSite=Strict/.test(v.headers.get('set-cookie')));
  check('a code works only once', (await call('/api/auth/verify', { body: { email: 'neha@example.com', code } })).status === 400);
  check('no cookie: signed out', (await call('/api/me')).status === 401);
  check('forged cookie refused', (await call('/api/me', { cookie: neha.replace(/\.[\w-]+$/, '.AAAA') })).status === 401);

  // --- Neha: teaches both ---
  const me = (await call('/api/me', { cookie: neha })).json;
  check('Neha (both): Overview, Group, 1-to-1, Clients', JSON.stringify(me.nav.map((t) => t.key)) === '["overview","group","one","clients"]', JSON.stringify(me.nav));
  let view = (await call('/api/expert', { cookie: neha })).json;
  check('Neha has group classes today/upcoming/completed', Array.isArray(view.groupToday) && view.groupUpcoming.length > 0 && view.groupCompleted.length > 0);
  check('Neha has 1-to-1 sessions (private yoga)', view.oneCompleted.length > 0 && view.oneUpcoming.length > 0);
  check('Neha has both client lists', view.clientsGroup.length > 0 && view.clientsOne.length > 0);
  check('clients: names only, no phone or email', !/mobile|phone|@example/.test(JSON.stringify(view.clientsGroup) + JSON.stringify(view.groupCompleted)));
  check('owner pages closed to experts', (await call('/api/owner/experts', { cookie: neha })).status === 403);

  const done = view.groupCompleted[0].people[0], done2 = view.groupCompleted[0].people[1];
  check('mark present', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done.sessionId, status: 'present' } })).status === 200);
  check('change a mark needs Edit (Neha has Write)', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done.sessionId, status: 'absent' } })).status === 403);
  check('mark absent', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done2.sessionId, status: 'absent' } })).status === 200);
  check('upcoming group classes: a count, no names', view.groupUpcoming.every((c) => typeof c.booked === 'number' && !('people' in c)) && view.groupToday.every((c) => !('people' in c)));
  check('today has no class that has ended', view.groupToday.every((c) => !c.ended) && view.oneToday.every((s) => !s.ended));
  const [[future]] = await db().query("SELECT id FROM sessions WHERE pro_id = 'CW-E-101' AND date > CURDATE() LIMIT 1");
  check('cannot mark a class that has not happened', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: future.id, status: 'present' } })).status === 400);
  const [[other]] = await db().query("SELECT id FROM sessions WHERE pro_id = 'CW-E-102' AND date < CURDATE() LIMIT 1");
  check("cannot mark another expert's session", (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: other.id, status: 'present' } })).status === 404);
  check('make-up for someone present refused', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: done.sessionId, action: 'makeup' } })).status === 400);
  check('ask for a make-up', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: done2.sessionId, action: 'makeup', note: 'Was unwell' } })).status === 200);
  check('asked once only', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: done2.sessionId, action: 'makeup' } })).status === 400);
  const absentOne = view.oneCompleted[0];
  await call('/api/expert/attendance', { cookie: neha, body: { sessionId: absentOne.id, status: 'absent' } });
  check('extend needs Edit', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: absentOne.id, action: 'extend' } })).status === 403);
  view = (await call('/api/expert', { cookie: neha })).json;
  const c0 = view.groupCompleted[0];
  check('the class shows the marks and the follow-up', c0.people.find((p) => p.sessionId === done2.sessionId)?.followup?.action === 'makeup' && c0.counts.present >= 1);

  // --- the owner ---
  const owner = await signIn('owner@example.com');
  check('owner signs in', !!owner);
  check('owner: no expert dashboard', (await call('/api/expert', { cookie: owner })).status === 403);
  const list = (await call('/api/owner/experts', { cookie: owner })).json.experts;
  check('owner sees the 6 experts from the admin dashboard', list.length === 6);
  check('teaches: Sowmya group, Meera 1-to-1, Neha both', list.find((e) => e.id === 'CW-E-102').teaches.one === false && list.find((e) => e.id === 'CW-E-103').teaches.group === false && list.find((e) => e.id === 'CW-E-101').teaches.one === true);
  check('no 1-to-1 permission rows for a group-only expert', !list.find((e) => e.id === 'CW-E-102').rows.some((r) => r.key.startsWith('one')));
  check('Kavya: no meeting links (Zoom not connected in Cal.com)', list.find((e) => e.id === 'CW-E-104').counts.noLink > 0);
  check('no access without an email (Pooja)', (await call('/api/owner/access', { cookie: owner, body: { proId: 'CW-E-106', enabled: true } })).status === 400);
  check('give Kavya access', (await call('/api/owner/access', { cookie: owner, body: { proId: 'CW-E-104', enabled: true } })).status === 200);
  const kavya = await signIn('kavya@example.com');
  const kme = (await call('/api/me', { cookie: kavya })).json;
  check('Kavya (1-to-1 only): no group tab', kme && !kme.nav.some((t) => t.key === 'group') && kme.nav.some((t) => t.key === 'one'));
  const kview = (await call('/api/expert', { cookie: kavya })).json;
  check('Kavya: one client list only, no group data', !('clientsGroup' in kview) && Array.isArray(kview.clientsOne) && !('groupToday' in kview));

  const perms = { ...list.find((e) => e.id === 'CW-E-101').perms, 'one.completed': 3, 'group.completed': 3, 'group.upcoming': 0 };
  check('save permissions', (await call('/api/owner/perms', { cookie: owner, body: { proId: 'CW-E-101', perms } })).status === 200);
  view = (await call('/api/expert', { cookie: neha })).json;
  check('Neha: Upcoming group tab gone and not sent', !view.nav.find((t) => t.key === 'group').subs.some((s) => s.key === 'group.upcoming') && !('groupUpcoming' in view));
  check('with Edit: change a mark', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done.sessionId, status: 'absent' } })).status === 200);
  check('with Edit: ask to extend', (await call('/api/expert/followup', { cookie: neha, body: { sessionId: absentOne.id, action: 'extend' } })).status === 200);
  check('absence with a follow-up stays absent', (await call('/api/expert/attendance', { cookie: neha, body: { sessionId: done2.sessionId, status: 'present' } })).status === 400);

  const fus = (await call('/api/owner/followups', { cookie: owner })).json.followups;
  check('owner sees the 2 follow-ups with names', fus.length === 2 && fus.every((f) => f.expert === 'Neha R.' && f.client && f.status === 'open'));
  check('mark a follow-up done', (await call('/api/owner/followups/done', { cookie: owner, body: { id: fus[0].id } })).status === 200);

  check('remove Neha', (await call('/api/owner/access', { cookie: owner, body: { proId: 'CW-E-101', enabled: false } })).status === 200);
  check('Neha is signed out at once', (await call('/api/expert', { cookie: neha })).status === 401);
  check('and gets no new code', await signIn('neha@example.com') === null);
  check('given access again: the old cookie still does not work', (await call('/api/owner/access', { cookie: owner, body: { proId: 'CW-E-101', enabled: true } })).status === 200 && (await call('/api/me', { cookie: neha })).status === 401);
  check('a second code within 30 seconds is not sent', await signIn('neha@example.com') === null);
  await db().query("UPDATE xd_codes SET sent_at = sent_at - 60000 WHERE email = 'neha@example.com'");
  check('signs in again with a new code', !!(await signIn('neha@example.com')));

  // --- Sowmya: group only ---
  const sowmya = await signIn('sowmya@example.com');
  const sv = (await call('/api/expert', { cookie: sowmya })).json;
  check('Sowmya (group only): clients tab has Group only', JSON.stringify(sv.nav.find((t) => t.key === 'clients').subs.map((s) => s.key)) === '["clients.group"]' && !('oneToday' in sv));

  // --- the page ---
  const page = await call('/');
  check('page served with a strict Content-Security-Policy', page.status === 200 && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy') ?? ''));
  check('server files are not served', (await call('/../server/db.mjs')).status === 404 && (await call('/%2e%2e/.env.local')).status === 404);
  check('app.js served', (await call('/app.js')).status === 200);

  // --- the demo code ---
  process.env.XD_FIXED_CODE = '112233';
  check('demo code signs in without sending one', (await call('/api/auth/verify', { body: { email: 'meera@example.com', code: '112233' } })).status === 200);
  check('demo code still needs an email with access', (await call('/api/auth/verify', { body: { email: 'nobody@example.com', code: '112233' } })).status === 400);
  process.env.XD_FIXED_CODE = '';
} finally {
  srv.close();
  await close();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
