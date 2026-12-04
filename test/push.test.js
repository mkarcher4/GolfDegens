import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { encrypt, vapidKeys } from '../server/webpush.js';

const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

test('web push payload decrypts like a browser would (RFC 8291)', () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: 'https://push.example/x', keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
  const msg = JSON.stringify({ title: 'You’re on the clock', body: 'Round 2, pick 9' });
  const enc = encrypt(sub, msg);
  // Parse the aes128gcm header and decrypt with the phone's private key.
  const salt = enc.subarray(0, 16), rs = enc.readUInt32BE(16), idlen = enc[20], asPub = enc.subarray(21, 21 + idlen), ct = enc.subarray(21 + idlen);
  assert.equal(rs, 4096); assert.equal(idlen, 65);
  const shared = ua.computeSecret(asPub);
  const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2);
  assert.equal(plain.subarray(0, plain.length - 1).toString(), msg);
});

test('VAPID keys are stable and usable for ES256', async () => {
  const k1 = await vapidKeys(), k2 = await vapidKeys();
  assert.equal(k1.publicKey, k2.publicKey);
  const raw = Buffer.from(k1.publicKey.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.equal(raw.length, 65); assert.equal(raw[0], 4);
  const priv = crypto.createPrivateKey({ key: k1.privateJwk, format: 'jwk' });
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33)) }, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from('hello'), { key: priv, dsaEncoding: 'ieee-p1363' });
  assert.ok(crypto.verify('sha256', Buffer.from('hello'), { key: pub, dsaEncoding: 'ieee-p1363' }, sig));
});
