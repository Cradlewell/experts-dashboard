// One Google account that hosts the Google Meet calls (no Google Workspace service account): lets the dashboard read
// who joined its meetings. Run it once on your own computer: npm run google-token
//
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.local, from an OAuth client of type "Desktop app" in Google
// Cloud Console (with the Google Meet REST API turned on). It opens Google's sign-in page: sign in as the account
// that hosts the meetings and allow it. The refresh token is then added to .env.local as GOOGLE_REFRESH_TOKEN; copy
// that line to the live server's .env.local too.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { env, ENV_FILE } from '../server/env.mjs';

const id = env('GOOGLE_CLIENT_ID'), secret = env('GOOGLE_CLIENT_SECRET');
if (!id || !secret) { console.error('Put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.local first (see the README).'); process.exit(1); }
const state = randomBytes(16).toString('hex');

const srv = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname !== '/') { res.writeHead(404).end(); return; }
  const done = (msg) => { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(msg); srv.close(); };
  if (url.searchParams.get('state') !== state) { res.writeHead(400).end('Wrong state. Run the script again.'); return; }
  if (!url.searchParams.get('code')) return done(`Google said: ${url.searchParams.get('error') ?? 'no code'}. Run the script again.`);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
    code: url.searchParams.get('code'), client_id: id, client_secret: secret, redirect_uri: redirect, grant_type: 'authorization_code' }) });
  const t = await r.json();
  if (!t.refresh_token) { console.error('No refresh token from Google:', t.error_description ?? t.error ?? r.status); return done('That did not work: see the terminal.'); }
  const had = existsSync(ENV_FILE) && /^\s*GOOGLE_REFRESH_TOKEN\s*=/m.test(readFileSync(ENV_FILE, 'utf8'));
  if (had) console.log(`.env.local already has GOOGLE_REFRESH_TOKEN. Replace it with:\nGOOGLE_REFRESH_TOKEN=${t.refresh_token}`);
  else { appendFileSync(ENV_FILE, `\nGOOGLE_REFRESH_TOKEN=${t.refresh_token}\n`); console.log('Added GOOGLE_REFRESH_TOKEN to .env.local. Copy that line to the live server\'s .env.local too.'); }
  done('Done. You can close this tab.');
});
let redirect = '';
srv.listen(0, '127.0.0.1', () => {
  redirect = `http://127.0.0.1:${srv.address().port}`;
  const q = new URLSearchParams({ client_id: id, redirect_uri: redirect, response_type: 'code', access_type: 'offline', prompt: 'consent', state,
    scope: 'https://www.googleapis.com/auth/meetings.space.readonly' });
  console.log(`Open this in your browser and sign in as the Google account that hosts the meetings:\n\nhttps://accounts.google.com/o/oauth2/v2/auth?${q}\n`);
});
