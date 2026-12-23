// Small crypto helpers for the Zoom and Google connections (server/connect.mjs). Pure: the secret is passed in.
//   seal / unseal: AES-256-GCM, for the tokens kept in the database.
//   signed / readSigned: an HMAC-signed, expiring value, for the OAuth "state" sent to Zoom or Google and back.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const keyOf = (secret) => createHash('sha256').update(`xd-connections:${secret}`).digest();

export function seal(secret, text) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

// The text, or null when the box was not sealed with this secret (XD_SECRET changed) or was altered.
export function unseal(secret, box) {
  const [v, iv, tag, body] = String(box ?? '').split('.');
  if (v !== 'v1' || !iv || !tag || body === undefined) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', keyOf(secret), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch { return null; }
}

const mac = (secret, kind, s) => createHmac('sha256', secret).update(`${kind}:${s}`).digest('base64url');

// obj must have x: when it expires (ms).
export function signed(secret, kind, obj) {
  const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${body}.${mac(secret, kind, body)}`;
}

// The object, or null when the signature is wrong or it has expired.
export function readSigned(secret, kind, s, now = Date.now()) {
  const [body, sig] = String(s ?? '').split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(mac(secret, kind, body)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try { const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return o && o.x > now ? o : null; } catch { return null; }
}
