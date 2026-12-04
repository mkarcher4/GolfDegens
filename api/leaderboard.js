// GET /api/leaderboard?week=N
// Live ESPN leaderboard for a tournament, normalized. Cached ~30s (CDN + Redis) so six phones
// don't each hit ESPN. Saves winner / FRL / DFL results to the week, and a final snapshot
// once the tournament is over so history never depends on ESPN again.
import * as store from '../server/store.js';
import * as L from '../js/league.js';
import { K, loadConfig, loadSchedule, patchWeek, bump, send, query, wrap } from '../server/common.js';
import { fetchEspnEvent } from '../server/espn.js';

const TTL_MS = 30_000;

export default wrap(async (req, res) => {
  const q = query(req);
  const week = Number(q.week);
  const config = await loadConfig();
  const { tournaments } = await loadSchedule(config);
  const t = tournaments.find((x) => x.week === week);
  if (!t) return send(res, 404, { error: 'Unknown week' });

  const cached = await store.get(K.lb(week));
  // Only trust a saved "final" copy made by this version (v2); older copies could have been
  // frozen at the end of a day's play by mistake, so those get re-pulled.
  const fresh = !q.force && cached && ((cached.final && cached.v === 2) || Date.now() - cached.ts < TTL_MS);
  if (fresh) return send(res, 200, cached, cacheHeaders(cached));

  const rec = (await store.get(K.week(week))) || {};
  const fmt = L.weekFormat(t, rec);
  let raw = null;
  try { raw = await fetchEspnEvent(t, rec); } catch (e) { console.warn(e); }

  if (!raw) {
    const body = cached ? { ...cached, stale: true } : { week, ts: Date.now(), available: false, event: null, players: [], results: L.computeResults(null, fmt) };
    if (!cached) await store.set(K.lb(week), body);
    return send(res, 200, body, { cdn: 'max-age=60' });
  }

  const lb = L.normalizeEspnEvent(raw);
  if (rec.override && Array.isArray(rec.override.wd)) lb.players = L.applyManualWd(lb.players, rec.override.wd);
  const results = L.computeResults(lb, fmt);
  // MMGW winner once the tournament is final.
  if (results.final) {
    const [picks] = await store.lists([K.picks(week)]);
    results.mmgw = L.mmgwResult(picks, lb, fmt, config.degens).winners;
  } else results.mmgw = [];
  // Hole-by-hole scorecards, kept separately so the leaderboard stays light for six phones.
  const cards = L.extractScorecards(raw);
  // Holes-in-one, saved as soon as they happen (they pay out whatever happens later).
  results.hios = L.holeInOnes(cards).map(({ key, name, round, hole }) => ({ key, name, round, hole }));
  const body = {
    week,
    v: 2,
    ts: Date.now(),
    available: true,
    final: lb.state === 'post',
    event: { id: lb.id, name: lb.name, state: lb.state, period: lb.period, detail: lb.detail, start: lb.start, broadcasts: lb.broadcasts },
    players: lb.players.map(slim),
    results,
  };
  await store.set(K.lb(week), body);
  await store.set(K.cards(week), { ts: body.ts, final: body.final, ...cards });

  // Persist results when something new is known.
  const prev = rec.result || {};
  const changed = prev.final !== results.final || prev.frlFinal !== results.frlFinal
    || JSON.stringify(prev.winner) !== JSON.stringify(results.winner)
    || JSON.stringify(prev.frlLeaders) !== JSON.stringify(results.frlLeaders)
    || JSON.stringify(prev.dfl) !== JSON.stringify(results.dfl)
    || JSON.stringify(prev.mmgw || []) !== JSON.stringify(results.mmgw || [])
    || JSON.stringify(prev.hios || []) !== JSON.stringify(results.hios || []);
  const patch = {};
  if (changed && (results.frlFinal || results.final || prev.final || prev.frlFinal || (results.hios || []).length || (prev.hios || []).length)) patch.result = { final: results.final, frlFinal: results.frlFinal, winner: results.winner, frlLeaders: results.frlLeaders, dfl: results.dfl, mmgw: results.mmgw, hios: results.hios };
  if (Object.keys(patch).length) { await patchWeek(week, patch); if (patch.result) await bump(); }

  send(res, 200, body, cacheHeaders(body));
});

const cacheHeaders = (b) => ({ cdn: b.final ? 'max-age=3600' : 'max-age=30' });

// Trim per-hole data before storing/sending.
function slim(p) {
  return {
    id: p.id, name: p.name, key: p.key, flag: p.flag, country: p.country, pos: p.pos, posNum: p.posNum, toPar: p.toPar, status: p.status,
    today: p.today, todayStr: p.todayStr, thru: p.thru, order: p.order,
    rounds: p.rounds.map((r) => ({ strokes: r.strokes, toPar: r.toPar, holes: r.holes, started: r.started })),
  };
}
