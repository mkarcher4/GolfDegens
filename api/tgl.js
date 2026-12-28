// POST /api/tgl — TGL mode.
//   { action: 'pick', degen, team, by, pin, adminPin }      draft a team (on the clock, or the Commish)
//   Commish only (adminPin): setOrder {order}, undoPick, resetDraft, setResult {id, winner|null},
//   setChampion {team|null}, addPlayoff {stage, date, time, tv, a, b}, removePlayoff {id},
//   setStake {stake}, setDate {id, date}
import * as store from '../server/store.js';
import * as T from '../js/tgl.js';
import { loadConfig, bump, send, body, pinOk, isAdmin, wrap } from '../server/common.js';
import { notifyDegen } from '../server/webpush.js';
import { fetchTglEvents, mergeTglResults } from '../server/tgl-espn.js';
import { fetchSnapshot, applySnapshot, STATS_VERSION } from '../server/tgl-stats.js';

export const TGL_STATS_KEY = 'gd:tglstats';
const STATS_EVERY = 20 * 60 * 1000;

const SYNC_EVERY = 10 * 60 * 1000;

// Send "TGL final" alerts for newly final matches and mark them so nobody is alerted twice.
// Only matches from the last 3 days alert, so a first sync of old results doesn't flood phones.
export async function sendFinalAlerts(s) {
  const recent = (id) => { const m = T.tglMatches(s).find((x) => x.id === id); return !m || !m.date || Date.now() - new Date(`${m.date}T23:59:00-05:00`) < 3 * 864e5; };
  for (const a of T.finalAlerts(s)) {
    s.alerted[a.id] = true;
    if (!a.degen || !recent(a.id)) continue;
    try { await notifyDegen(a.degen, a.payload); } catch (e) { console.warn('TGL alert failed', e.message); }
  }
}

export const TGL_KEY = 'gd:tgl';
const teamOk = (id) => !!T.teamById(id);

// GET /api/tgl?sync=1 — pull results from ESPN (at most every 10 minutes unless the Commish forces it).
// Refresh TGL stats from tglgolf.com when a final match still needs its stats (or daily otherwise).
export async function syncStats(s, force) {
  const st = (await store.get(TGL_STATS_KEY)) || {};
  const pending = T.tglMatches(s).some((m) => m.winner && !(st.done || {})[m.id]);
  const age = Date.now() - (st.tried || 0);
  const stale = st.version !== STATS_VERSION && Object.keys(s.results || {}).length && age > 60e3; // new columns added
  if (!force && !stale && !(pending && age > STATS_EVERY) && !(age > 24 * 3600e3 && Object.keys(s.results || {}).length)) return { skipped: true };
  st.tried = Date.now();
  try {
    const snap = await fetchSnapshot();
    const next = applySnapshot(st, snap, s);
    next.tried = st.tried; next.error = null;
    await store.set(TGL_STATS_KEY, next);
    return { ok: true, matches: Object.keys(next.matches || {}).length };
  } catch (e) {
    st.error = e.message;
    await store.set(TGL_STATS_KEY, st);
    return { error: e.message };
  }
}

export async function sync(s, force) {
  if (!force && Date.now() - (s.syncedAt || 0) < SYNC_EVERY) return { changes: [], skipped: true };
  s.syncedAt = Date.now();
  try {
    // Days that still need a result (played already, no winner yet) — keeps the fallback lookup small.
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const due = [...new Set(T.tglMatches(s).filter((m) => !m.winner && m.date && m.date <= today).map((m) => m.date))];
    const events = await fetchTglEvents(s.season, due);
    const changes = mergeTglResults(s, events);
    s.syncNote = events.length ? `ESPN: ${events.length} matches, ${events.filter((e) => e.winner).length} final` : 'ESPN returned no TGL matches yet';
    return { changes };
  } catch (e) {
    s.syncNote = `ESPN sync failed: ${e.message}`;
    return { changes: [], error: e.message };
  }
}

export default wrap(async (req, res) => {
  if (req.method === 'GET') {
    const { query } = await import('../server/common.js');
    const q = query(req);
    const s = T.tglState(await store.get(TGL_KEY));
    const force = q.force === '1' && isAdmin(q.pin);
    const out = await sync(s, force);
    if (!out.skipped) { await sendFinalAlerts(s); await store.set(TGL_KEY, s); if (out.changes.length) await bump(); }
    const stats = await syncStats(s, force);
    if (stats.ok) await bump();
    return send(res, 200, { ok: true, tgl: s, changes: out.changes, error: out.error || null, stats });
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'GET or POST only' });
  const b = await body(req);
  const admin = !!(b.adminPin && isAdmin(b.adminPin));
  const config = await loadConfig();
  const s = T.tglState(await store.get(TGL_KEY));
  const save = async (msg) => { await store.set(TGL_KEY, s); await bump(); send(res, 200, { ok: true, tgl: s, msg }); };

  if (b.action === 'pick') {
    if (!admin && !pinOk(b.pin, 'LEAGUE_PIN')) return send(res, 401, { error: 'Wrong league PIN' });
    const clock = T.tglClock(s);
    if (!s.order.length) return send(res, 409, { error: 'The Commish hasn’t set the TGL draft order yet' });
    if (!clock) return send(res, 409, { error: 'The TGL draft is complete', tgl: s });
    if (clock.degen !== b.degen) return send(res, 409, { error: `It’s ${clock.degen}’s pick`, tgl: s });
    if (!admin && b.by !== clock.degen) return send(res, 403, { error: `Only ${clock.degen} (or the Commish) can make this pick` });
    if (!teamOk(b.team)) return send(res, 400, { error: 'Unknown team' });
    if (s.picks.some((p) => p.team === b.team)) return send(res, 409, { error: `${T.teamById(b.team).name} is already taken`, tgl: s });
    s.picks.push({ degen: clock.degen, team: b.team, at: Date.now() });
    const next = T.tglClock(s);
    if (next) {
      try {
        await notifyDegen(next.degen, { title: 'You’re on the clock', body: `TGL draft: pick ${next.pick} of ${next.of}. ${clock.degen} took ${T.teamById(b.team).short}.`, url: '/#/tgl', tag: 'gd-tgl-clock' });
      } catch (e) { console.warn('push failed', e.message); }
    }
    return save();
  }

  if (!admin) return send(res, 401, { error: 'Commissioner PIN required' });
  switch (b.action) {
    case 'setOrder': {
      const order = (b.order || []).filter((d) => config.degens.includes(d));
      if (new Set(order).size !== order.length || order.length !== config.degens.length) return send(res, 400, { error: 'Order must list each Degen once' });
      if (s.picks.length) return send(res, 409, { error: 'Reset the TGL draft before changing the order' });
      s.order = order;
      return save('TGL draft order saved');
    }
    case 'undoPick': s.picks.pop(); return save('Last TGL pick undone');
    case 'resetDraft': s.picks = []; return save('TGL draft reset');
    case 'setResult': {
      const m = T.tglMatches(s).find((x) => x.id === b.id);
      if (!m) return send(res, 404, { error: 'Unknown match' });
      if (b.winner && b.winner !== m.a && b.winner !== m.b) return send(res, 400, { error: 'Winner must be one of the two teams' });
      if (b.winner) { s.results[b.id] = b.winner; s.manual[b.id] = true; } else { delete s.results[b.id]; delete s.manual[b.id]; delete s.alerted[b.id]; }
      if (b.winner && !s.alerted[b.id]) await sendFinalAlerts(s);
      return save();
    }
    case 'setChampion':
      if (b.team && !teamOk(b.team)) return send(res, 400, { error: 'Unknown team' });
      s.champion = b.team || null;
      s.championManual = !!b.team;
      return save(b.team ? `${T.teamById(b.team).short} set as SoFi Cup champion` : 'Champion cleared');
    case 'addPlayoff': {
      if (!teamOk(b.a) || !teamOk(b.b) || b.a === b.b) return send(res, 400, { error: 'Pick two different teams' });
      const id = `p${Date.now().toString(36)}`;
      s.playoffs.push({ id, stage: T.PLAYOFF_STAGES.includes(b.stage) ? b.stage : 'Playoff', date: String(b.date || ''), time: String(b.time || ''), tv: String(b.tv || ''), a: b.a, b: b.b });
      return save('Playoff match added');
    }
    case 'removePlayoff':
      s.playoffs = s.playoffs.filter((m) => m.id !== b.id);
      delete s.results[b.id];
      return save('Playoff match removed');
    case 'setStake': {
      const v = Number(b.stake);
      if (!(v >= 0 && v <= 100)) return send(res, 400, { error: 'Stake must be $0–$100' });
      s.stake = v;
      return save(`Match bet set to $${v}`);
    }
    case 'setDate':
      if (!T.TGL_SCHEDULE.some((m) => m.id === b.id)) return send(res, 404, { error: 'Unknown match' });
      if (b.date) s.dates[b.id] = String(b.date); else delete s.dates[b.id];
      return save('Match date updated');
    default:
      return send(res, 400, { error: 'Unknown action' });
  }
});
