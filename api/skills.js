// GET /api/skills — golfer skill ratings (Losing Strokes Gained, refreshed daily).
// ?force=1&pin=<admin PIN> pulls fresh data now.
import { send, query, wrap, pinOk } from '../server/common.js';
import { getSkills } from '../server/lsg.js';

const FIELDS = ['name', 'slug', 'lsg', 'lsgRank', 'ott', 'app', 'arg', 'putt', 'ballSpd', 'dist', 'fwy', 'sgArg', 'sgPutt', 'pct'];

export default wrap(async (req, res) => {
  const q = query(req);
  const force = q.force === '1' && pinOk(q.pin, 'ADMIN_PIN');
  const s = await getSkills({ force });
  const players = (s.players || []).map((p) => Object.fromEntries(FIELDS.filter((f) => p[f] != null).map((f) => [f, p[f]])));
  send(res, 200, { ts: s.ts, count: players.length, ranked: s.ranked || 0, found: s.found || [], error: s.error || null, players }, { cdn: 'public, s-maxage=3600, stale-while-revalidate=86400' });
});
