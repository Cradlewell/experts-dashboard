// The dashboard's API: /api/...  Every answer is JSON. Calls that change something must be POST with a JSON body;
// the sign-in cookie is SameSite=Strict, so other websites cannot make them.
import { sendCode, checkCode, sessionCookie, clearCookie, signedIn, isSecure, cleanEmail, validEmail } from './auth.mjs';
import { expertView, markAttendance, askFollowup, ownerExperts, setAccess, setPerms, followups, followupDone } from './data.mjs';
import { nav, permRows, LEVELS } from '../lib/perms.mjs';

const MAX_BODY = 16 * 1024;

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw Object.assign(new Error('Send JSON.'), { status: 415, expose: true });
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw Object.assign(new Error('Too much data.'), { status: 413, expose: true }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw Object.assign(new Error('Bad JSON.'), { status: 400, expose: true }); }
}

// A few tries per minute per address for the sign-in calls (in memory: enough for one server).
const hits = new Map();
function tooMany(req, what, max) {
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
  const key = `${what}|${ip}`, now = Date.now();
  const h = hits.get(key);
  if (!h || now - h.start > 15 * 60e3) { hits.set(key, { start: now, n: 1 }); return false; }
  h.n += 1;
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v.start > 15 * 60e3) hits.delete(k);
  return h.n > max;
}

export async function handleApi(req, res, url) {
  const path = url.pathname, method = req.method;
  try {
    // --- signing in ---
    if (path === '/api/auth/code' && method === 'POST') {
      if (tooMany(req, 'code', 20)) return send(res, 429, { error: 'Too many tries. Please wait a few minutes.' });
      const email = cleanEmail((await readJson(req)).email);
      if (!validEmail(email)) return send(res, 400, { error: 'Type your full email address.' });
      try { await sendCode(email); } catch (e) { console.error('Sign-in code not sent:', e.message); return send(res, 503, { error: 'We could not send the email right now. Please try again later.' }); }
      return send(res, 200, { ok: true });
    }
    if (path === '/api/auth/verify' && method === 'POST') {
      if (tooMany(req, 'verify', 40)) return send(res, 429, { error: 'Too many tries. Please wait a few minutes.' });
      const b = await readJson(req);
      const r = await checkCode(cleanEmail(b.email), String(b.code ?? '').trim());
      if (r.error) return send(res, 400, { error: r.error });
      return send(res, 200, { ok: true, role: r.who.role }, { 'Set-Cookie': sessionCookie(r.who, isSecure(req)) });
    }
    if (path === '/api/auth/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(isSecure(req)) });

    const me = await signedIn(req);
    if (!me) return send(res, 401, { error: 'Please sign in.' });

    if (path === '/api/me' && method === 'GET') {
      return send(res, 200, me.role === 'owner'
        ? { role: 'owner', email: me.email, name: me.name }
        : { role: 'expert', email: me.email, name: me.name, nav: nav(me.expert.perms, me.expert.teaches) });
    }

    // --- an expert's own dashboard ---
    if (path.startsWith('/api/expert')) {
      if (me.role !== 'expert') return send(res, 403, { error: 'Only for experts.' });
      if (path === '/api/expert' && method === 'GET') return send(res, 200, await expertView(me));
      if (path === '/api/expert/attendance' && method === 'POST') { const b = await readJson(req); await markAttendance(me, b.sessionId, b.status); return send(res, 200, { ok: true }); }
      if (path === '/api/expert/followup' && method === 'POST') { const b = await readJson(req); await askFollowup(me, b.sessionId, b.action, b.note); return send(res, 200, { ok: true }); }
    }

    // --- the owner's pages ---
    if (path.startsWith('/api/owner')) {
      if (me.role !== 'owner') return send(res, 403, { error: 'Only for the owner.' });
      if (path === '/api/owner/experts' && method === 'GET') {
        const list = await ownerExperts();
        return send(res, 200, { levels: LEVELS, experts: list.map((e) => ({ ...e, rows: permRows(e.teaches) })) });
      }
      if (path === '/api/owner/access' && method === 'POST') { const b = await readJson(req); await setAccess(me, String(b.proId ?? ''), !!b.enabled); return send(res, 200, { ok: true }); }
      if (path === '/api/owner/perms' && method === 'POST') { const b = await readJson(req); await setPerms(me, String(b.proId ?? ''), b.perms); return send(res, 200, { ok: true }); }
      if (path === '/api/owner/followups' && method === 'GET') return send(res, 200, { followups: await followups() });
      if (path === '/api/owner/followups/done' && method === 'POST') { const b = await readJson(req); await followupDone(me, b.id); return send(res, 200, { ok: true }); }
    }
    return send(res, 404, { error: 'Not found.' });
  } catch (e) {
    if (e.expose) return send(res, e.status ?? 400, { error: e.message });
    console.error(e);
    return send(res, 500, { error: 'Something went wrong. Please try again.' });
  }
}
