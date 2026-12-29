// Web Push (browser notifications sent by the server, even when the dashboard is closed), with node:crypto only.
//   vapidKeys: the server's own key pair (VAPID, RFC 8292); the browser is given the public key when it subscribes.
//   encrypt: the message, encrypted for one browser (RFC 8291, aes128gcm); only that browser can read it.
//   pushRequest: the request to the browser's push service (Google, Mozilla, Apple or Microsoft).
//   pushHostOk: only those push services are ever called (the address comes from the browser).
import { createECDH, createHmac, createCipheriv, createPrivateKey, randomBytes, sign } from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s ?? ''), 'base64url');

export function vapidKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

// The push services of Chrome / Edge / Opera (Google), Firefox (Mozilla), Safari (Apple) and Edge on Windows (Microsoft).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^(.+\.)?push\.apple\.com$/, /^(.+\.)?notify\.windows\.com$/];
export function pushHostOk(endpoint) {
  try { const u = new URL(endpoint); return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname)); } catch { return false; }
}

// A browser's subscription keys: p256dh a P-256 public key (65 bytes), auth 16 bytes.
export const subKeysOk = (keys) => unb64u(keys?.p256dh).length === 65 && unb64u(keys?.p256dh)[0] === 4 && unb64u(keys?.auth).length === 16;

const hkdf = (salt, ikm, info, len) => {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
};

// RFC 8291. test: {salt, senderPrivate} to repeat the RFC's example; never set otherwise.
export function encrypt(payload, keys, test = {}) {
  const ua = unb64u(keys.p256dh), auth = unb64u(keys.auth);
  const as = createECDH('prime256v1');
  if (test.senderPrivate) as.setPrivateKey(unb64u(test.senderPrivate)); else as.generateKeys();
  const asPub = as.getPublicKey();
  const salt = test.salt ? unb64u(test.salt) : randomBytes(16);
  const ikm = hkdf(auth, as.computeSecret(ua), Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0); head.writeUInt32BE(4096, 16); head.writeUInt8(asPub.length, 20);
  return Buffer.concat([head, asPub, body]);
}

// The signed VAPID token for one push service (good for 12 hours).
export function vapidToken(endpoint, subject, vapid, nowSec = Math.floor(Date.now() / 1000)) {
  const pub = unb64u(vapid.publicKey);
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: vapid.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
  const part = (o) => b64u(JSON.stringify(o));
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: subject })}`;
  return `${data}.${b64u(sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }))}`;
}

// {url, init} for fetch: one message to one browser. ttl: seconds the push service keeps it while the device is off.
export function pushRequest(sub, message, vapid, subject, ttl = 600) {
  return {
    url: sub.endpoint,
    init: {
      method: 'POST',
      headers: {
        TTL: String(ttl), Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        Authorization: `vapid t=${vapidToken(sub.endpoint, subject, vapid)}, k=${vapid.publicKey}`,
      },
      body: encrypt(JSON.stringify(message), sub.keys),
    },
  };
}
