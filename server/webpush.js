// Web Push with no dependencies: VAPID (RFC 8292) + aes128gcm payload encryption (RFC 8291).
// Keys are made once and kept in the store, so there is nothing to set up in Vercel.
import crypto from 'node:crypto';
import * as store from './store.js';

const KEY = 'gd:vapid';
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export async function vapidKeys() {
  let k = await store.get(KEY);
  if (k && k.publicKey && k.privateJwk) return k;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  k = {
    publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(pub.x), unb64u(pub.y)])), // uncompressed point, for the browser
    privateJwk: privateKey.export({ format: 'jwk' }),
  };
  await store.set(KEY, k);
  return k;
}

function vapidJwt(endpoint, keys, subject) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: keys.privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${b64u(sig)}`;
}

const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

// Encrypt a payload for one subscription ({ endpoint, keys: { p256dh, auth } }).
export function encrypt(sub, payload, { salt = crypto.randomBytes(16), ecdh = crypto.createECDH('prime256v1') } = {}) {
  if (!ecdh.getPublicKey) throw new Error('bad ecdh');
  try { ecdh.getPrivateKey(); } catch { ecdh.generateKeys(); }
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

// Send one notification. Returns 'ok', 'gone' (subscription expired: drop it) or 'error'.
export async function sendPush(sub, data, { ttl = 3600, subject = 'mailto:commish@golfdegens.app' } = {}) {
  const keys = await vapidKeys();
  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        TTL: String(ttl),
        Urgency: 'high',
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        Authorization: `vapid t=${vapidJwt(sub.endpoint, keys, subject)}, k=${keys.publicKey}`,
      },
      body: encrypt(sub, JSON.stringify(data)),
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    return res.ok ? 'ok' : 'error';
  } catch {
    return 'error';
  }
}

// Subscriptions per Degen: { CC: [sub, …], … }
const SUBS = 'gd:push';
export async function subsFor(degen) { const all = (await store.get(SUBS)) || {}; return all[degen] || []; }
export async function saveSub(degen, sub) {
  const all = (await store.get(SUBS)) || {};
  const list = (all[degen] || []).filter((s) => s.endpoint !== sub.endpoint);
  // Drop this phone from any other Degen (a phone drafts for one Degen).
  for (const d of Object.keys(all)) all[d] = (all[d] || []).filter((s) => s.endpoint !== sub.endpoint);
  all[degen] = [...list, { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, at: Date.now() }].slice(-5);
  await store.set(SUBS, all);
}
export async function removeSub(endpoint) {
  const all = (await store.get(SUBS)) || {};
  for (const d of Object.keys(all)) all[d] = (all[d] || []).filter((s) => s.endpoint !== endpoint);
  await store.set(SUBS, all);
}
export async function notifyDegen(degen, data) {
  const subs = await subsFor(degen);
  const results = await Promise.all(subs.map((s) => sendPush(s, data)));
  const gone = subs.filter((_, i) => results[i] === 'gone');
  for (const g of gone) await removeSub(g.endpoint);
  return results.filter((r) => r === 'ok').length;
}
