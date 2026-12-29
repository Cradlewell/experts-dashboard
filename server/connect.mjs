// Each expert connects their own Zoom or Google account (Overview → "Connect Zoom" / "Connect Google"). With it:
//   - attendance is filled in from the meetings they host (server/autoatt.mjs);
//   - for experts on the Cradlewell calendar (no Cal.com link), the meeting link of each booking is made in their
//     account, with a Google Calendar invite to the family, and their Google Calendar's busy times are kept free
//     (server/links.mjs).
// The dashboard never starts or records a meeting. A new expert connects themselves: nothing to change in .env.local
// and no restart.
//
// Needs, once, for the whole dashboard (see the README, "Each expert connects their own account"):
//   Zoom: a General app ("user-managed") on marketplace.zoom.us: ZOOM_OAUTH_CLIENT_ID, ZOOM_OAUTH_CLIENT_SECRET.
//   Google: an OAuth client of type "Web application": GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET.
//   Redirect URL for both: <XD_PUBLIC_URL>/api/oauth/zoom/callback and <XD_PUBLIC_URL>/api/oauth/meet/callback.
//
// The tokens are kept in xd_connections, sealed with a key made from XD_SECRET (lib/seal.mjs). If XD_SECRET changes,
// every expert has to connect again.
import { randomBytes } from 'node:crypto';
import { db } from './db.mjs';
import { env } from './env.mjs';
import { expertWithAccess } from './experts.mjs';
import { seal, unseal, signed, readSigned } from '../lib/seal.mjs';

export const MEET_SCOPE = 'https://www.googleapis.com/auth/meetings.space.readonly';
// Making meetings (a calendar event with a Meet link, the family invited) and reading busy times.
export const EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
// Busy times are read with the events scope too (server/links.mjs asks Google only for times and answers, never titles).
const GOOGLE_NEEDS = [MEET_SCOPE, EVENTS_SCOPE];
// __Host-: only this site can set it (not another *.cradlewell.com site, not plain HTTP), always Secure, Path=/.
const NONCE_COOKIE = '__Host-xd_oauth';
const STATE_MINUTES = 10;
const secret = () => process.env.XD_SECRET;

let tableOn = false; // xd_connections exists (server/db.mjs connect())
export const setConnectionsOn = (on) => { tableOn = !!on; };

// Which apps experts can connect: those whose OAuth app is set up in .env.local.
export const oauthReady = () => ({
  zoom: tableOn && !!(env('ZOOM_OAUTH_CLIENT_ID') && env('ZOOM_OAUTH_CLIENT_SECRET')),
  meet: tableOn && !!(env('GOOGLE_OAUTH_CLIENT_ID') && env('GOOGLE_OAUTH_CLIENT_SECRET')),
});

const PROVIDER = {
  zoom: {
    authorize: 'https://zoom.us/oauth/authorize',
    token: 'https://zoom.us/oauth/token',
    id: () => env('ZOOM_OAUTH_CLIENT_ID'),
    key: () => env('ZOOM_OAUTH_CLIENT_SECRET'),
    extra: {},
  },
  meet: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    id: () => env('GOOGLE_OAUTH_CLIENT_ID'),
    key: () => env('GOOGLE_OAUTH_CLIENT_SECRET'),
    // offline + consent: Google gives a refresh token every time, so the connection keeps working.
    extra: { scope: `openid email ${GOOGLE_NEEDS.join(' ')}`, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false' },
  },
};

// The address Zoom and Google send the expert back to. XD_PUBLIC_URL on the live server (https://experts.cradlewell.com);
// else this request's own address (your computer: http://localhost:5180).
function base(req) {
  const set = env('XD_PUBLIC_URL').replace(/\/+$/, '');
  if (set) return set;
  const proto = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? 'https' : 'http';
  return `${proto}://${req.headers.host}`;
}
const redirectUri = (req, app) => `${base(req)}/api/oauth/${app}/callback`;

const nonceCookie = (value, maxAge) => `${NONCE_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

async function post(url, form, app, what) {
  const headers = {};
  if (app === 'zoom') headers.Authorization = `Basic ${Buffer.from(`${PROVIDER.zoom.id()}:${PROVIDER.zoom.key()}`).toString('base64')}`;
  else Object.assign(form, { client_id: PROVIDER.meet.id(), client_secret: PROVIDER.meet.key() });
  const r = await fetch(url, { method: 'POST', headers, body: new URLSearchParams(form), signal: AbortSignal.timeout(20e3) });
  const text = await r.text();
  let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
  if (!r.ok) throw Object.assign(new Error(`${what}: HTTP ${r.status} ${text.slice(0, 200)}`), { status: r.status, code: j.error ?? j.reason ?? '' });
  return j;
}

// --- connecting -------------------------------------------------------------------------------------------------
const used = new Map(); // nonce -> expiry: each state works once

// GET /api/expert/connect/<app>, by the signed-in expert: off to Zoom or Google.
export async function connectStart(me, app, req) {
  if (!oauthReady()[app]) return { location: `/?connect=${app}-off#overview` };
  const nonce = randomBytes(16).toString('base64url');
  const state = signed(secret(), 'oauth', { p: me.id, v: me.expert.tokenVer, a: app, n: nonce, x: Date.now() + STATE_MINUTES * 60e3 });
  const q = new URLSearchParams({ response_type: 'code', client_id: PROVIDER[app].id(), redirect_uri: redirectUri(req, app), state, ...PROVIDER[app].extra });
  return { location: `${PROVIDER[app].authorize}?${q}`, cookie: nonceCookie(nonce, STATE_MINUTES * 60) };
}

// GET /api/oauth/<app>/callback: Zoom or Google sends the expert back here. The sign-in cookie is not sent on this
// (it is SameSite=Strict), so who it is comes from the signed state, and the __Host-xd_oauth cookie proves it is the same
// browser that started. Always ends on the Overview page with ?connect=<app>-<result>.
export async function connectFinish(app, url, req) {
  const back = (result) => ({ location: `/?connect=${app}-${result}#overview`, cookie: nonceCookie('', 0) });
  const s = readSigned(secret(), 'oauth', url.searchParams.get('state'));
  const cookie = new RegExp(`(?:^|;\\s*)${NONCE_COOKIE}=([\\w-]+)`).exec(req.headers.cookie ?? '')?.[1];
  if (!s || s.a !== app || !cookie || cookie !== s.n || used.has(s.n)) return back('expired');
  used.set(s.n, s.x);
  for (const [k, x] of used) if (x < Date.now()) used.delete(k);
  if (url.searchParams.get('error')) return back('denied');
  const code = url.searchParams.get('code');
  if (!code || !oauthReady()[app]) return back('failed');
  const x = await expertWithAccess('id', s.p);
  if (!x || x.tokenVer !== s.v) return back('expired');
  try {
    const t = await post(PROVIDER[app].token, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(req, app) }, app, `${app} sign-in`);
    if (!t.access_token || !t.refresh_token) return back('failed');
    // Google lets people untick a permission: both are needed (attendance; links and busy times).
    if (app === 'meet' && !GOOGLE_NEEDS.every((x) => String(t.scope ?? '').split(' ').includes(x))) return back('scope');
    const account = app === 'meet' ? googleEmail(t.id_token) : await zoomEmail(t.access_token);
    await store(x.id, app, account, t);
    return back('ok');
  } catch (e) {
    console.error(`Connect ${app} (${s.p}): ${e.message}`);
    return back('failed');
  }
}

// The email in Google's id_token (straight from Google's token endpoint over HTTPS, so its signature need not be checked).
function googleEmail(idToken) {
  try { return String(JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')).email ?? ''); } catch { return ''; }
}
async function zoomEmail(token) {
  try {
    const r = await fetch('https://api.zoom.us/v2/users/me', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20e3) });
    return r.ok ? String((await r.json()).email ?? '') : '';
  } catch { return ''; }
}

async function store(proId, app, account, t) {
  const now = Date.now();
  await db().query(
    `INSERT INTO xd_connections (pro_id, app, account, scopes, access_enc, refresh_enc, expires_at, status, note, connected_at, updated_at)
     VALUES (?,?,?,?,?,?,?,'ok','',?,?)
     ON DUPLICATE KEY UPDATE account = VALUES(account), scopes = VALUES(scopes), access_enc = VALUES(access_enc), refresh_enc = VALUES(refresh_enc),
       expires_at = VALUES(expires_at), status = 'ok', note = '', connected_at = VALUES(connected_at), updated_at = VALUES(updated_at)`,
    [proId, app, account.slice(0, 120), String(t.scope ?? '').slice(0, 1000), seal(secret(), t.access_token), seal(secret(), t.refresh_token), now + (Number(t.expires_in) || 3600) * 1e3, now, now]);
}

// --- using a connection ---------------------------------------------------------------------------------------------
const refreshing = new Map(); // `${proId}|${app}` -> promise, so one refresh at a time

async function broken(proId, app, note) {
  await db().query(`UPDATE xd_connections SET status = 'broken', note = ?, updated_at = ? WHERE pro_id = ? AND app = ?`, [note.slice(0, 200), Date.now(), proId, app]);
}

// A working access token for this expert's own Zoom or Google account. Throws when there is none; when Zoom or Google
// says the connection was taken away (or XD_SECRET changed), it is marked broken and the expert sees "Connect again".
export async function tokenFor(proId, app) {
  const k = `${proId}|${app}`;
  if (refreshing.has(k)) return refreshing.get(k);
  const p = (async () => {
    const [[row]] = await db().query('SELECT * FROM xd_connections WHERE pro_id = ? AND app = ?', [proId, app]);
    if (!row || row.status !== 'ok') throw new Error(`${proId} has no working ${app} connection.`);
    const access = unseal(secret(), row.access_enc), refresh = unseal(secret(), row.refresh_enc);
    if (!refresh) { await broken(proId, app, 'Cannot read the saved connection (XD_SECRET changed?).'); throw new Error('Saved connection unreadable.'); }
    if (access && Number(row.expires_at) > Date.now() + 2 * 60e3) return access;
    if (!oauthReady()[app]) throw new Error(`The ${app} OAuth app is not set up in .env.local.`);
    let t;
    try {
      t = await post(PROVIDER[app].token, { grant_type: 'refresh_token', refresh_token: refresh }, app, `${app} refresh`);
    } catch (e) {
      // 400/401: the refresh token no longer works (removed in Zoom or Google, or expired). Anything else: try later.
      if (e.status === 400 || e.status === 401) await broken(proId, app, e.message);
      throw e;
    }
    // Zoom gives a new refresh token every time (the old one stops working): always keep the newest.
    await db().query(`UPDATE xd_connections SET access_enc = ?, refresh_enc = ?, expires_at = ?, updated_at = ? WHERE pro_id = ? AND app = ?`,
      [seal(secret(), t.access_token), seal(secret(), t.refresh_token || refresh), Date.now() + (Number(t.expires_in) || 3600) * 1e3, Date.now(), proId, app]);
    return t.access_token;
  })();
  refreshing.set(k, p);
  try { return await p; } finally { refreshing.delete(k); }
}

// Whether a connection can make meeting links: Zoom always (the Zoom app's scopes include it); Google only when it was
// connected with the calendar permission (an older connection: connect again).
export const canLink = (app, scopes) => app === 'zoom' || String(scopes ?? '').split(' ').includes(EVENTS_SCOPE);
export const canBusy = (app, scopes) => app === 'meet' && String(scopes ?? '').split(' ').includes(EVENTS_SCOPE);

// Working connections of experts who still have access (active, not blocked by the owner). A blocked expert's own
// Google/Zoom account gets no new meetings or invites and is not read.
const LIVE = `SELECT c.pro_id, c.app, c.scopes FROM xd_connections c JOIN professionals p ON p.id = c.pro_id
  LEFT JOIN xd_access a ON a.pro_id = c.pro_id WHERE c.status = 'ok' AND p.active = 1 AND COALESCE(a.enabled, 1) = 1`;

// The working connections with what each can do: Map `${proId}|${app}` -> {link, busy}.
export async function linkConnections() {
  const out = new Map();
  if (!tableOn) return out;
  const [rows] = await db().query(LIVE);
  for (const r of rows) out.set(`${r.pro_id}|${r.app}`, { link: canLink(r.app, r.scopes), busy: canBusy(r.app, r.scopes) });
  return out;
}

// The working connections: a Set of `${proId}|${app}`.
export async function liveConnections() {
  if (!tableOn) return new Set();
  const [rows] = await db().query(LIVE);
  return new Set(rows.map((r) => `${r.pro_id}|${r.app}`));
}

// For the expert's Overview: {zoom: {ready, connected, account, broken, since, links}, meet: {...}}. null: the table is
// missing. links: it can make meeting links (false: a Google connection from before: connect again).
export async function connectionsOf(proId) {
  if (!tableOn) return null;
  const ready = oauthReady();
  const [rows] = await db().query('SELECT app, account, scopes, status, connected_at FROM xd_connections WHERE pro_id = ?', [proId]);
  const out = {};
  for (const app of ['zoom', 'meet']) {
    const r = rows.find((x) => x.app === app);
    out[app] = { ready: ready[app], connected: !!r, account: r?.account ?? '', broken: r?.status === 'broken', since: r ? Number(r.connected_at) : null, links: !!r && canLink(app, r.scopes) };
  }
  return out;
}

// For the owner's Experts page: Map proId -> [{app, broken}].
export async function connectionsByPro() {
  const out = new Map();
  if (!tableOn) return out;
  const [rows] = await db().query('SELECT pro_id, app, status FROM xd_connections');
  for (const r of rows) {
    if (!out.has(r.pro_id)) out.set(r.pro_id, []);
    out.get(r.pro_id).push({ app: r.app, broken: r.status === 'broken' });
  }
  return out;
}

// The expert disconnects: forget the tokens, and ask Zoom or Google to cancel them too (best effort).
export async function disconnect(proId, app) {
  if (!['zoom', 'meet'].includes(app)) throw Object.assign(new Error('Unknown app.'), { status: 400, expose: true });
  if (!tableOn) return;
  const [[row]] = await db().query('SELECT refresh_enc FROM xd_connections WHERE pro_id = ? AND app = ?', [proId, app]);
  await db().query('DELETE FROM xd_connections WHERE pro_id = ? AND app = ?', [proId, app]);
  const refresh = row && unseal(secret(), row.refresh_enc);
  if (!refresh || !oauthReady()[app]) return;
  try {
    if (app === 'meet') await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refresh)}`, { method: 'POST', signal: AbortSignal.timeout(10e3) });
    else await post('https://zoom.us/oauth/revoke', { token: refresh }, 'zoom', 'zoom revoke');
  } catch (e) { console.error(`Disconnect ${app} (${proId}): could not cancel the token at ${app}: ${e.message}`); }
}
