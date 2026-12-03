// GET /api/scorecard?week=N&golfer=<name>
// One golfer's hole-by-hole card for every round. Uses the scorecards saved with the latest
// leaderboard pull; if there aren't any yet (or they're stale), pulls ESPN once and saves them.
import * as store from '../server/store.js';
import * as L from '../js/league.js';
import { K, loadConfig, loadSchedule, send, query, wrap } from '../server/common.js';
import { fetchEspnEvent } from '../server/espn.js';

const TTL_MS = 30_000;

export default wrap(async (req, res) => {
  const q = query(req);
  const week = Number(q.week);
  const key = L.nameKey(q.golfer || '');
  if (!key) return send(res, 400, { error: 'Missing golfer' });
  const config = await loadConfig();
  const { tournaments } = await loadSchedule(config);
  const t = tournaments.find((x) => x.week === week);
  if (!t) return send(res, 404, { error: 'Unknown week' });

  let cards = await store.get(K.cards(week));
  if (!cards || (!cards.final && Date.now() - cards.ts > TTL_MS)) {
    const rec = (await store.get(K.week(week))) || {};
    let raw = null;
    try { raw = await fetchEspnEvent(t, rec); } catch (e) { console.warn(e); }
    if (raw) {
      const lb = L.normalizeEspnEvent(raw);
      cards = { ts: Date.now(), final: lb.state === 'post', ...L.extractScorecards(raw) };
      await store.set(K.cards(week), cards);
    }
  }
  if (!cards) return send(res, 404, { error: "ESPN hasn't posted scorecards for this tournament yet." });
  const card = L.buildScorecard(cards, key);
  if (!card) return send(res, 404, { error: 'No scorecard for that golfer yet.' });
  send(res, 200, { week, ts: cards.ts, final: !!cards.final, ...card }, { cdn: cards.final ? 'max-age=3600' : 'max-age=30' });
});
