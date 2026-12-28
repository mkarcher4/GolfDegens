// TGL mode: each Degen drafts one TGL team. Every match between two Degens' teams is a side bet
// (loser pays winner, $5 by default); the Degen whose team wins the SoFi Cup collects a Tier 1 payout
// from every other Degen. All TGL money is kept separate from the weekly PGA Tour money.
// Shared by server and browser.

export const TGL_SEASON = 2027;

export const TGL_TEAMS = [
  { id: 'ATL', odds: 450, name: 'Atlanta Drive GC', short: 'Atlanta Drive', roster: ['Justin Thomas', 'Billy Horschel', 'Patrick Cantlay', 'Chris Gotterup', 'Michael Brennan'] },
  { id: 'BAY', odds: 475, name: 'The Bay Golf Club', short: 'The Bay', roster: ['Wyndham Clark', 'Min Woo Lee', 'Ludvig Åberg', 'Blades Brown', 'Ryan Fox'] },
  { id: 'BOS', odds: 425, name: 'Boston Common Golf', short: 'Boston Common', roster: ['Rory McIlroy', 'Shane Lowry', 'Keegan Bradley', 'Hideki Matsuyama', 'Michael Thorbjornsen'] },
  { id: 'JUP', odds: 800, name: 'Jupiter Links Golf Club', short: 'Jupiter Links', roster: ['Tiger Woods', 'Tom Kim', 'Max Homa', 'Akshay Bhatia', 'Keith Mitchell'] },
  { id: 'LA', odds: 550, name: 'Los Angeles Golf Club', short: 'Los Angeles', roster: ['Tommy Fleetwood', 'Justin Rose', 'Collin Morikawa', 'Sahith Theegala', 'Ben James'] },
  { id: 'MOT', odds: 600, name: 'Motor City Golf Club', short: 'Motor City', roster: ['Brooks Koepka', 'Jackson Koivun', 'Si Woo Kim', 'Jake Knapp', 'Bud Cauley'] },
  { id: 'NY', odds: 450, name: 'New York Golf Club', short: 'New York', roster: ['Matt Fitzpatrick', 'Rickie Fowler', 'Cameron Young', 'Ben Griffin', 'Alex Fitzpatrick'] },
];
// SoFi Cup odds to win the 2027 title (pre-season, Dec 26, 2026).
export const TGL_ODDS_NOTE = 'SoFi Cup odds, Dec 26';
// Teams sorted by best odds (shortest price first).
export const teamsByOdds = () => [...TGL_TEAMS].sort((a, b) => (a.odds ?? 1e9) - (b.odds ?? 1e9) || a.name.localeCompare(b.name));
export const teamById = (id) => TGL_TEAMS.find((t) => t.id === id) || null;

// 2027 regular season (all times ET). Matches 8–9 were announced as "Jan. 17 or 18".
export const TGL_SCHEDULE = [
  { id: 'm1', date: '2026-12-27', time: '1:00 PM', tv: 'ESPN', a: 'BOS', b: 'MOT' },
  { id: 'm2', date: '2026-12-27', time: '3:00 PM', tv: 'ABC', a: 'JUP', b: 'LA' },
  { id: 'm3', date: '2027-01-03', time: '1:00 PM', tv: 'ESPN', a: 'BAY', b: 'NY' },
  { id: 'm4', date: '2027-01-05', time: '9:00 PM', tv: 'ESPN2', a: 'ATL', b: 'BAY' },
  { id: 'm5', date: '2027-01-09', time: '12:00 PM', tv: 'ABC', a: 'NY', b: 'ATL' },
  { id: 'm6', date: '2027-01-10', time: '4:00 PM', tv: 'ABC', a: 'MOT', b: 'JUP' },
  { id: 'm7', date: '2027-01-12', time: '7:00 PM', tv: 'ESPN', a: 'JUP', b: 'BOS' },
  { id: 'm8', date: '2027-01-17', time: '7:00 PM', tv: 'ESPN', a: 'LA', b: 'NY', tbc: 'Jan 17 or 18' },
  { id: 'm9', date: '2027-01-17', time: '9:00 PM', tv: 'ESPN', a: 'BAY', b: 'MOT', tbc: 'Jan 17 or 18' },
  { id: 'm10', date: '2027-01-31', time: '7:00 PM', tv: 'ESPN2', a: 'ATL', b: 'BOS' },
  { id: 'm11', date: '2027-02-09', time: '9:00 PM', tv: 'ESPN2', a: 'NY', b: 'JUP' },
  { id: 'm12', date: '2027-02-22', time: '8:00 PM', tv: 'ESPN2', a: 'MOT', b: 'LA' },
  { id: 'm13', date: '2027-02-23', time: '5:00 PM', tv: 'ESPN', a: 'BOS', b: 'BAY' },
  { id: 'm14', date: '2027-02-23', time: '7:00 PM', tv: 'ESPN', a: 'LA', b: 'ATL' },
];
export const PLAYOFF_STAGES = ['Play-in', 'Semifinal', 'Finals G1', 'Finals G2', 'Finals G3'];

export const DEFAULT_TGL = { season: TGL_SEASON, order: [], picks: [], results: {}, manual: {}, playoffs: [], champion: null, championManual: false, stake: 5, dates: {}, syncedAt: 0, syncNote: '', scores: {}, alerted: {} };
export const tglState = (s) => ({ ...DEFAULT_TGL, ...(s || {}), results: { ...((s && s.results) || {}) }, manual: { ...((s && s.manual) || {}) }, dates: { ...((s && s.dates) || {}) }, playoffs: [...((s && s.playoffs) || [])], scores: { ...((s && s.scores) || {}) }, alerted: { ...((s && s.alerted) || {}) } });

// Whose pick it is (one round, in the Commish's order), or null when every Degen has a team.
export function tglClock(state) {
  const s = tglState(state);
  if (!s.order.length || s.picks.length >= s.order.length) return null;
  return { degen: s.order[s.picks.length], pick: s.picks.length + 1, of: s.order.length };
}
export function tglOwners(state) {
  const m = new Map();
  for (const p of tglState(state).picks) m.set(p.team, p.degen);
  return m;
}

// Every match (regular season, then playoffs the Commish adds), with owners and the result.
export function tglMatches(state) {
  const s = tglState(state);
  const own = tglOwners(s);
  const reg = TGL_SCHEDULE.map((m, i) => ({ ...m, n: i + 1, stage: 'Regular season', date: s.dates[m.id] || m.date, tbc: s.dates[m.id] ? null : m.tbc }));
  const po = (s.playoffs || []).map((m) => ({ ...m, playoff: true }));
  return [...reg, ...po].map((m) => {
    const winner = s.results[m.id] || null;
    const da = own.get(m.a) || null, db = own.get(m.b) || null;
    return { ...m, da, db, winner, score: s.scores[m.id] || null, bet: !!(da && db && da !== db), stake: s.stake };
  });
}

// Standings: W/L and points (3 per win) from the regular season; money from every Degen-vs-Degen
// match (regular season and playoffs) plus the SoFi Cup payout.
export function tglStandings(state, config) {
  const s = tglState(state);
  const own = tglOwners(s);
  const degens = (config && config.degens) || [...new Set(s.picks.map((p) => p.degen))];
  const champStake = Number((config && config.tierStakes && config.tierStakes[1]) ?? 0);
  const row = (team, degen) => ({ team, degen, w: 0, l: 0, pts: 0, pw: 0, pl: 0, matchNet: 0, champNet: 0, net: 0 });
  const rows = TGL_TEAMS.map((t) => row(t.id, own.get(t.id) || null));
  const byTeam = new Map(rows.map((r) => [r.team, r]));
  for (const m of tglMatches(s)) {
    if (!m.winner) continue;
    const loser = m.winner === m.a ? m.b : m.a;
    const W = byTeam.get(m.winner), Lr = byTeam.get(loser);
    if (!W || !Lr) continue;
    if (m.playoff) { W.pw++; Lr.pl++; } else { W.w++; Lr.l++; W.pts += 3; }
    if (m.bet) { W.matchNet += m.stake; Lr.matchNet -= m.stake; }
  }
  const champDegen = s.champion ? own.get(s.champion) || null : null;
  if (champDegen && champStake) {
    for (const r of rows) {
      if (!r.degen) continue;
      r.champNet = r.degen === champDegen ? champStake * (degens.length - 1) : -champStake;
    }
  }
  for (const r of rows) r.net = r.matchNet + r.champNet;
  rows.sort((a, b) => b.pts - a.pts || b.w - a.w || a.l - b.l || b.net - a.net || a.team.localeCompare(b.team));
  return { rows, champion: s.champion, champDegen, champStake };
}

// Push alerts for matches that just went final: one to each Degen whose team played.
export function finalAlerts(state) {
  const s = tglState(state);
  const out = [];
  for (const m of tglMatches(s)) {
    if (!m.winner || s.alerted[m.id]) continue;
    const loser = m.winner === m.a ? m.b : m.a;
    const W = teamById(m.winner), Lt = teamById(loser);
    const wd = m.winner === m.a ? m.da : m.db, ld = m.winner === m.a ? m.db : m.da;
    const sc = m.score ? (m.winner === m.a ? `${m.score[0]}–${m.score[1]}` : `${m.score[1]}–${m.score[0]}`) : '';
    const what = `${W.short} beat ${Lt.short}${sc ? ` ${sc}` : ''}`;
    const tag = `gd-tgl-${m.id}`;
    if (wd) out.push({ id: m.id, degen: wd, payload: { title: 'TGL final: you won 🏆', body: `${what}.${m.bet ? ` +$${m.stake} from ${ld}.` : ''}`, url: '/#/tgl', tag } });
    if (ld) out.push({ id: m.id, degen: ld, payload: { title: 'TGL final: you lost', body: `${what}.${m.bet ? ` −$${m.stake} to ${wd}.` : ''}`, url: '/#/tgl', tag } });
    out.push({ id: m.id, degen: null });   // marks the match as alerted even if nobody owns either team
  }
  return out;
}

// True when a match from today or yesterday (ET) has started and still has no result — time to check ESPN.
export function tglSyncDue(state, now = new Date()) {
  const s = tglState(state);
  const day = (d) => d.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const today = day(now), yest = day(new Date(now - 864e5));
  return tglMatches(s).some((m) => !m.winner && (m.date === today || m.date === yest));
}
