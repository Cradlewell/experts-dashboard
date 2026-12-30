// The dashboard's API: /api/...  Every answer is JSON. Calls that change something must be POST with a JSON body;
// the sign-in cookie is SameSite=Strict, so other websites cannot make them.
import { login, sendReset, resetPassword, changePassword, usesDefault, sessionCookie, clearCookie, signedIn, isSecure, cleanEmail, validEmail } from './auth.mjs';
import { expertView, markAttendance, changeSession, cancelSession, shareLink, ownerExperts, setAccess, changes, changeHandled } from './data.mjs';
import { connectStart, connectFinish, disconnect, oauthReady } from './connect.mjs';
import { timesOf, saveTimes } from './times.mjs';
import { setCalKey, removeCalKey } from './calsched.mjs';
import { allExperts } from './experts.mjs';
import { joinInfo, join } from './join.mjs';
import { pushOn, serverKey, subscribe, unsubscribe } from './push.mjs';
import { chatList, chatThread, chatSend, chatFile, chatFileGet, FILE_MAX } from './messages.mjs';
import { nav } from '../lib/tabs.mjs';
import { env } from './env.mjs';

const MAX_BODY = 16 * 1024;

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function redirect(res, { location, cookie }) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...(cookie && { 'Set-Cookie': cookie }) });
  res.end();
}

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw Object.assign(new Error('Send JSON.'), { status: 415, expose: true });
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw Object.assign(new Error('Too much data.'), { status: 413, expose: true }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw Object.assign(new Error('Bad JSON.'), { status: 400, expose: true }); }
}

// A file sent as it is (Content-Type application/octet-stream: a page on another site cannot send that without asking
// first, and the sign-in cookie is SameSite=Strict), up to max bytes.
async function readFile(req, max) {
  if (!/^application\/octet-stream\b/i.test(req.headers['content-type'] ?? '')) throw Object.assign(new Error('Send the file.'), { status: 415, expose: true });
  if (Number(req.headers['content-length']) > max) throw Object.assign(new Error('Files can be up to 10 MB.'), { status: 413, expose: true });
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('Files can be up to 10 MB.'), { status: 413, expose: true }); chunks.push(c); }
  return Buffer.concat(chunks);
}

// The visitor's address. Behind a web server (nginx) on this machine set XD_BEHIND_PROXY=1: then it is the last
// X-Forwarded-For entry, the one nginx added (anything before it came from the visitor and can be made up). The header
// counts only on a connection from this machine (nginx); someone reaching the port directly could write anything in it.
const fromThisMachine = (a) => /^(127\.|::1$|::ffff:127\.)/.test(a);
export const ipOf = (req) => {
  const peer = req.socket.remoteAddress || '';
  return (env('XD_BEHIND_PROXY') === '1' && fromThisMachine(peer) && String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim()) || peer;
};

// A few tries per minute per address for the sign-in calls (in memory: enough for one server).
const hits = new Map();
function tooMany(req, what, max) {
  const ip = ipOf(req);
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
    // --- a family's Join link (no sign-in: the link itself, shown only to that family in the app) ---
    // No limit per address: families on one mobile network share an address, and a Join link cannot be guessed.
    if (path === '/api/join/info' && method === 'GET') return send(res, 200, await joinInfo(url.searchParams.get('t') ?? ''));
    if (path === '/api/join' && method === 'POST') return send(res, 200, await join(String((await readJson(req)).t ?? '')));
    // --- signing in ---
    if (path === '/api/auth/login' && method === 'POST') {
      if (tooMany(req, 'login', 100)) return send(res, 429, { error: 'Too many tries. Please wait a few minutes.' });
      const b = await readJson(req);
      const email = cleanEmail(b.email);
      if (!validEmail(email)) return send(res, 400, { error: 'Type your full email address.' });
      const r = await login(email, b.password);
      if (r.error) return send(res, 400, { error: r.error });
      return send(res, 200, { ok: true, role: r.who.role }, { 'Set-Cookie': sessionCookie(r.who, isSecure(req)) });
    }
    if (path === '/api/auth/forgot' && method === 'POST') {
      if (tooMany(req, 'forgot', 10)) return send(res, 429, { error: 'Too many tries. Please wait a few minutes.' });
      const email = cleanEmail((await readJson(req)).email);
      if (!validEmail(email)) return send(res, 400, { error: 'Type your full email address.' });
      try { await sendReset(email); } catch (e) { console.error('Reset link not sent:', e.message); return send(res, 503, { error: 'We could not send the email right now. Please try again later.' }); }
      return send(res, 200, { ok: true });
    }
    if (path === '/api/auth/reset' && method === 'POST') {
      if (tooMany(req, 'reset', 20)) return send(res, 429, { error: 'Too many tries. Please wait a few minutes.' });
      const b = await readJson(req);
      const r = await resetPassword(b.token, b.password);
      return r.error ? send(res, 400, { error: r.error }) : send(res, 200, { ok: true });
    }
    if (path === '/api/auth/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(isSecure(req)) });

    // --- an expert connecting their Zoom or Google account (server/connect.mjs) ---
    // Zoom or Google sends them back here. The sign-in cookie does not come along (SameSite=Strict): the signed state does.
    const back = /^\/api\/oauth\/(zoom|meet)\/callback$/.exec(path);
    if (back && method === 'GET') return redirect(res, await connectFinish(back[1], url, req));

    const me = await signedIn(req);
    // Connect is a link the browser follows (not fetch): signed out, back to the sign-in page rather than JSON.
    const start = /^\/api\/expert\/connect\/(zoom|meet)$/.exec(path);
    if (start && method === 'GET' && me?.role !== 'expert') return redirect(res, { location: '/' });
    if (!me) return send(res, 401, { error: 'Please sign in.' });

    if (path === '/api/me' && method === 'GET') {
      const defaultPassword = await usesDefault(me);
      return send(res, 200, me.role === 'owner'
        ? { role: 'owner', email: me.email, name: me.name, designation: 'Cradlewell team', defaultPassword }
        : { role: 'expert', email: me.email, name: me.name, designation: me.expert.designation, nav: nav(me.expert.teaches), defaultPassword });
    }
    if (path === '/api/me/password' && method === 'POST') {
      if (tooMany(req, 'password', 20)) return send(res, 429, { error: 'Too many tries. Please wait a few minutes.' });
      const b = await readJson(req);
      const r = await changePassword(me, b.current, b.next);
      if (r.error) return send(res, 400, { error: r.error });
      // This browser stays signed in with the new password; the others are signed out.
      const who = { role: me.role, id: me.id, email: me.email, ver: me.expert?.tokenVer ?? 0, pv: r.pv };
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(who, isSecure(req)) });
    }

    // --- an expert's own dashboard ---
    if (path.startsWith('/api/expert')) {
      if (me.role !== 'expert') return send(res, 403, { error: 'Only for experts.' });
      if (path === '/api/expert' && method === 'GET') return send(res, 200, await expertView(me));
      if (path === '/api/expert/attendance' && method === 'POST') { const b = await readJson(req); await markAttendance(me, b.sessionId, b.status); return send(res, 200, { ok: true }); }
      if (path === '/api/expert/session/change' && method === 'POST') return send(res, 200, { ok: true, ...(await changeSession(me, await readJson(req))) });
      if (path === '/api/expert/class/link' && method === 'POST') return send(res, 200, { ok: true, ...(await shareLink(me, await readJson(req))) });
      if (path === '/api/expert/session/cancel' && method === 'POST') return send(res, 200, { ok: true, ...(await cancelSession(me, await readJson(req))) });
      if (start && method === 'GET') return redirect(res, await connectStart(me, start[1], req));
      if (path === '/api/expert/times' && method === 'GET') return send(res, 200, await timesOf(me, url.searchParams.get('fresh') === '1'));
      if (path === '/api/expert/times' && method === 'POST') return send(res, 200, { ok: true, ...(await saveTimes(me, await readJson(req))) });
      // Messages: the client list, one conversation (after: only newer messages), send one.
      if (path === '/api/expert/messages' && method === 'GET') return send(res, 200, await chatList(me));
      if (path === '/api/expert/messages/thread' && method === 'GET') return send(res, 200, { messages: await chatThread(me, url.searchParams.get('c'), url.searchParams.get('after')) });
      if (path === '/api/expert/messages/send' && method === 'POST') {
        if (tooMany(req, 'chat', 120)) return send(res, 429, { error: 'Too many messages. Please wait a few minutes.' });
        const b = await readJson(req);
        return send(res, 200, { message: await chatSend(me, b.customerId, b.text) });
      }
      // A file: POST the bytes with ?c=<client>&name=<file name>; GET ?id=<message> opens one (images and PDFs in the
      // browser, Word files download), sandboxed so nothing in it can run on this site.
      if (path === '/api/expert/messages/file' && method === 'POST') {
        if (tooMany(req, 'chat-file', 30)) return send(res, 429, { error: 'Too many files. Please wait a few minutes.' });
        const buf = await readFile(req, FILE_MAX);
        return send(res, 200, { message: await chatFile(me, url.searchParams.get('c'), url.searchParams.get('name'), buf) });
      }
      if (path === '/api/expert/messages/file' && method === 'GET') {
        const f = await chatFileGet(me, url.searchParams.get('id'));
        const inline = /^(image\/|application\/pdf$)/.test(f.type);
        res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': f.data.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox", 'Cross-Origin-Resource-Policy': 'same-origin',
          'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\w .()-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}` });
        return res.end(f.data);
      }
      // Browser notifications: the server's public key (for the browser to subscribe with), turn on, turn off.
      if (path === '/api/expert/push/key' && method === 'GET') return send(res, 200, pushOn() ? { key: (await serverKey()).publicKey } : { key: null });
      if (path === '/api/expert/push/subscribe' && method === 'POST') { await subscribe(me, await readJson(req)); return send(res, 200, { ok: true }); }
      if (path === '/api/expert/push/unsubscribe' && method === 'POST') { const b = await readJson(req); await unsubscribe(me, b.endpoint); return send(res, 200, { ok: true }); }
      if (path === '/api/expert/disconnect' && method === 'POST') { const b = await readJson(req); await disconnect(me.id, String(b.app ?? '')); return send(res, 200, { ok: true }); }
    }

    // --- the owner's pages ---
    if (path.startsWith('/api/owner')) {
      if (me.role !== 'owner') return send(res, 403, { error: 'Only for the owner.' });
      if (path === '/api/owner/experts' && method === 'GET') return send(res, 200, { experts: await ownerExperts(), connectReady: oauthReady() });
      if (path === '/api/owner/calkey' && method === 'POST') { // each expert's Cal.com API key: only the owner adds or removes it
        const b = await readJson(req), e = (await allExperts()).find((x) => x.id === String(b.proId ?? ''));
        if (!e) throw Object.assign(new Error('Expert not found.'), { status: 404, expose: true });
        if (b.remove) await removeCalKey(e.id); else await setCalKey(e, b.key);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/owner/access' && method === 'POST') { const b = await readJson(req); await setAccess(me, String(b.proId ?? ''), !!b.enabled); return send(res, 200, { ok: true }); }
      if (path === '/api/owner/changes' && method === 'GET') return send(res, 200, { changes: await changes() });
      if (path === '/api/owner/changes/done' && method === 'POST') { const b = await readJson(req); await changeHandled(me, b.id); return send(res, 200, { ok: true }); }
    }
    return send(res, 404, { error: 'Not found.' });
  } catch (e) {
    if (e.expose) return send(res, e.status ?? 400, { error: e.message, ...e.extra });
    console.error(e);
    return send(res, 500, { error: 'Something went wrong. Please try again.' });
  }
}
