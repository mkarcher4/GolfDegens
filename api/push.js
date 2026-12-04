// GET  /api/push                       → { publicKey } for subscribing
// POST /api/push { action:'subscribe', degen, sub, pin }   → save this phone for that Degen's alerts
// POST /api/push { action:'unsubscribe', endpoint }        → stop alerts on this phone
// POST /api/push { action:'test', degen, pin }             → send a test alert to that Degen's phones
import { vapidKeys, saveSub, removeSub, notifyDegen } from '../server/webpush.js';
import { loadConfig, send, body, pinOk, wrap } from '../server/common.js';

export default wrap(async (req, res) => {
  if (req.method === 'GET') return send(res, 200, { publicKey: (await vapidKeys()).publicKey });
  if (req.method !== 'POST') return send(res, 405, { error: 'GET or POST' });
  const b = await body(req);
  const config = await loadConfig();
  if (b.action === 'unsubscribe') { if (b.endpoint) await removeSub(String(b.endpoint)); return send(res, 200, { ok: true }); }
  if (!pinOk(b.pin, 'LEAGUE_PIN')) return send(res, 401, { error: 'Wrong league PIN' });
  if (!config.degens.includes(b.degen)) return send(res, 400, { error: 'Unknown Degen' });
  if (b.action === 'subscribe') {
    const s = b.sub || {};
    if (!s.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys || !s.keys.p256dh || !s.keys.auth) return send(res, 400, { error: 'Bad subscription' });
    await saveSub(b.degen, s);
    return send(res, 200, { ok: true });
  }
  if (b.action === 'test') {
    const n = await notifyDegen(b.degen, { title: 'Golf Degens', body: 'Draft alerts are on. You’ll get one when you’re on the clock.', url: '/' });
    return send(res, 200, { ok: true, sent: n });
  }
  send(res, 400, { error: 'Unknown action' });
});
