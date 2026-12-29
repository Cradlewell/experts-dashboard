// Cradlewell experts dashboard. Usage: npm start  ->  http://localhost:5180
// Serves the page (public/) and the API (server/api.mjs). Reads the Cradlewell app's MySQL database.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './server/env.mjs';
import { connect, config } from './server/db.mjs';
import { handleApi } from './server/api.mjs';
import { startAutoAttendance } from './server/autoatt.mjs';
import { setConnectionsOn } from './server/connect.mjs';
import { startLinks } from './server/links.mjs';
import { startJoinLinks } from './server/join.mjs';
import { startReminders } from './server/remind.mjs';
import { startPush } from './server/push.mjs';
import { setIdentityOn, startIdentity } from './server/identity.mjs';

const root = fileURLToPath(new URL('./public/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
};

export function makeServer() {
  return createServer(async (req, res) => {
    let url, path;
    try { url = new URL(req.url, 'http://x'); path = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end('Bad request'); return; }
    if (url.pathname.startsWith('/api/')) {
      try { await handleApi(req, res, url); } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500).end(); }
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    // A family's Join link (/join/<token>): the Join page, which reads the token from the address.
    const page = path === '/' ? 'index.html' : /^\/join\/[\w.-]+$/.test(path) ? 'join.html' : path.slice(1);
    const file = normalize(join(root, page));
    const rel = relative(root, file);
    if (!rel || rel.startsWith('..') || rel.split(sep).includes('..')) { res.writeHead(404).end('Not found'); return; }
    try {
      if (!(await stat(file)).isFile()) throw new Error();
      const body = req.method === 'HEAD' ? undefined : await readFile(file); // before the headers: a failed read can still say 404
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY });
      res.end(body);
    } catch {
      if (!res.headersSent) res.writeHead(404).end('Not found');
      else res.destroy();
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(env('PORT', '5180'));
  makeServer().listen(port, async () => {
    console.log(`Cradlewell experts dashboard: http://localhost:${port}`);
    try { const ok = await connect(); const c = config(); console.log(`MySQL connected: ${c.host}:${c.port}/${c.database}`); setConnectionsOn(ok.connections); if (ok.meetings) startAutoAttendance(); if (ok.links) startLinks(); startJoinLinks(); if (ok.reminders) startReminders(); setIdentityOn(ok.identity); startIdentity(); startPush(ok.push); }
    catch (e) { console.log(`MySQL not connected (${e.code ?? e.message}). Check the MYSQL_ settings in .env.local.`); }
  });
}
