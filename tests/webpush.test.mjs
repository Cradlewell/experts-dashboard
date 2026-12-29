import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createHmac, createDecipheriv, createPublicKey, verify } from 'node:crypto';
import { encrypt, vapidKeys, vapidToken, pushHostOk, subKeysOk, pushRequest } from '../lib/webpush.mjs';

const unb64u = (s) => Buffer.from(s, 'base64url');

// RFC 8291, Appendix A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

// What a browser does with the message (written separately from encrypt, from RFC 8291).
function decrypt(buf, uaPrivate, auth) {
  const hkdf = (salt, ikm, info, len) => createHmac('sha256', createHmac('sha256', salt).update(ikm).digest()).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
  const salt = buf.subarray(0, 16), idlen = buf[20], asPub = buf.subarray(21, 21 + idlen), ct = buf.subarray(21 + idlen);
  const ua = createECDH('prime256v1'); ua.setPrivateKey(unb64u(uaPrivate));
  const ikm = hkdf(unb64u(auth), ua.computeSecret(asPub), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32);
  const d = createDecipheriv('aes-128-gcm', hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(ct.subarray(-16));
  const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
  return plain.subarray(0, plain.lastIndexOf(2)).toString();
}

test('push messages are encrypted exactly as RFC 8291 says', () => {
  const out = encrypt(RFC.plaintext, { p256dh: RFC.uaPublic, auth: RFC.auth }, { salt: RFC.salt, senderPrivate: RFC.asPrivate });
  assert.equal(out.toString('base64url'), RFC.body);
});

test('a browser can read a push message; anyone else cannot', () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const keys = { p256dh: ua.getPublicKey('base64url'), auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const msg = JSON.stringify({ title: 'Prenatal Yoga starts in 10 minutes' });
  assert.equal(decrypt(encrypt(msg, keys), ua.getPrivateKey('base64url'), keys.auth), msg);
  const other = createECDH('prime256v1'); other.generateKeys();
  assert.throws(() => decrypt(encrypt(msg, keys), other.getPrivateKey('base64url'), keys.auth));
});

test('the VAPID token is signed with the server key, for that push service', () => {
  const v = vapidKeys();
  const t = vapidToken('https://fcm.googleapis.com/fcm/send/abc', 'mailto:care@example.com', v, 1_000_000);
  const [h, c, s] = t.split('.');
  assert.deepEqual(JSON.parse(unb64u(h)), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(unb64u(c)), { aud: 'https://fcm.googleapis.com', exp: 1_000_000 + 12 * 3600, sub: 'mailto:care@example.com' });
  const pub = unb64u(v.publicKey);
  const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, unb64u(s)));
  const r = pushRequest({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: RFC.uaPublic, auth: RFC.auth } }, { title: 'x' }, v, 'mailto:a@b.c');
  assert.match(r.init.headers.Authorization, new RegExp(`^vapid t=.+, k=${v.publicKey}$`));
  assert.equal(r.init.headers['Content-Encoding'], 'aes128gcm');
});

test('only the real push services are called, with real browser keys', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/Q', 'https://wns2-bl2p.notify.windows.com/w/?token=x']) assert.ok(pushHostOk(ok), ok);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://evil.com/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.com/x', 'https://localhost/x', 'https://169.254.169.254/x', 'nonsense']) assert.ok(!pushHostOk(bad), bad);
  assert.ok(subKeysOk({ p256dh: RFC.uaPublic, auth: RFC.auth }));
  assert.ok(!subKeysOk({ p256dh: 'abc', auth: RFC.auth }) && !subKeysOk({ p256dh: RFC.uaPublic, auth: 'abc' }) && !subKeysOk(null));
});
