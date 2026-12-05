// Golf Degens — league rules engine.
// Pure functions only (no DOM, no network) so the browser and the API share one copy.

export const DEFAULT_CONFIG = {
  season: 2027,
  leagueName: 'Golf Degens',
  degens: ['CC', 'GW', 'JR', 'JS', 'MK', 'MM'],
  commissioner: 'MK',
  tierStakes: { 1: 30, 2: 20, 3: 15 },
  frlBase: 5,      // FRL stake per Degen when the pot resets
  frlStep: 1,      // added per Degen each week the FRL goes unwon
  dflStake: 5,     // Tour Championship dead-last side pot, per Degen
};

// ───────────────────────── Schedule ─────────────────────────

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const monthIdx = (s) => MONTHS[String(s).toLowerCase().replace('.', '').slice(0, s.toLowerCase().startsWith('sept') ? 4 : 3)];
const iso = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function parseDateRange(text, year) {
  const m = String(text).trim().match(/^([A-Za-z]+)\.?\s+(\d{1,2})\s*[-–]\s*(?:([A-Za-z]+)\.?\s+)?(\d{1,2})$/);
  if (!m) return { start: null, end: null };
  const m1 = monthIdx(m[1]);
  const m2 = m[3] ? monthIdx(m[3]) : m1;
  return { start: iso(year, m1, +m[2]), end: iso(year, m2, +m[4]) };
}

// Marks in the schedule file: "+" signature event, "#" major, "^" co-sanctioned.
const MARKS = { '+': 'Signature', '#': 'Major', '^': 'Co-sanctioned' };

export function cleanTournamentName(name) {
  return String(name).replace(/\s*[+#^]+\s*$/, '').trim();
}

export function formatFor(t, roundsOverride) {
  const isTourChamp = /\btour championship\b/i.test(t.name);
  if (isTourChamp) { const r = roundsOverride || 4; return { rounds: r, dfl: true, mmgwCount: r, label: `${r}-Round Draft + DFL` }; }
  const rounds = roundsOverride || Number(t.rounds) || (Number(t.tier) === 1 ? 8 : 6);
  // Best 4 (best 5 in 8-round drafts), or every golfer when the draft is shorter than that.
  return { rounds, dfl: false, mmgwCount: Math.min(rounds >= 8 ? 5 : 4, rounds), label: `${rounds}-Round Draft` };
}

// Rows may carry optional extras: "week" (a fixed id, so adding an event never renumbers
// the others), "year" (an event outside the season year), "rounds" (draft length) and
// "label" (shown instead of "Week N"). Tournaments come back sorted by date.
export function parseSchedule(rows, year) {
  return rows.map((r, i) => {
    const mark = (String(r.tournament).match(/([+#^])\s*$/) || [])[1] || null;
    const { start, end } = parseDateRange(r.date, Number(r.year) || year);
    const t = {
      week: Number(r.week) || i + 1,
      label: r.label || null,
      rounds: r.rounds ? Number(r.rounds) : null,
      name: cleanTournamentName(r.tournament),
      tag: mark ? MARKS[mark] : null,
      dateLabel: r.date,
      course: r.course,
      location: r.location,
      tier: Number(r.tiers ?? r.tier ?? 3),
      // More than one course listed (e.g. "Pebble Beach Golf Links, Spyglass Hill") => no FRL that week.
      multiCourse: /,/.test(String(r.course || '')),
      tv: Array.isArray(r.tv) ? r.tv : null, // default TV windows (ET) if the schedule supplies them
      start,
      end,
    };
    t.format = formatFor(t);
    return t;
  }).sort((a, b) => String(a.start).localeCompare(String(b.start)));
}

// Previous / next tournament by date (week ids aren't always consecutive).
export function neighbors(tournaments, week) {
  const i = tournaments.findIndex((t) => t.week === week);
  return { prev: tournaments[i - 1] || null, next: tournaments[i + 1] || null };
}

// Week to open by default: the one containing today; otherwise the next one; after the season, the last.
export function currentWeek(tournaments, todayISO) {
  const hit = tournaments.find((t) => t.start <= todayISO && todayISO <= t.end);
  if (hit) return hit.week;
  const next = tournaments.find((t) => t.start > todayISO);
  return next ? next.week : tournaments[tournaments.length - 1].week;
}

export function weekFormat(t, rec) {
  return formatFor(t, rec && rec.rounds ? Number(rec.rounds) : null);
}

// FRL runs unless the tournament is multi-course. Commissioner can force it: rec.frl = 'on' | 'off'.
export function frlActive(t, rec) {
  if (rec && rec.frl === 'on') return true;
  if (rec && rec.frl === 'off') return false;
  return !t.multiCourse;
}

export function stakeFor(t, rec, config) {
  if (rec && rec.stake != null && rec.stake !== '') return Number(rec.stake);
  return Number(config.tierStakes[t.tier] ?? 0);
}

// ───────────────────────── Draft ─────────────────────────

// Full snake sequence. The DFL round (Tour Championship) continues the snake.
export function snakeSequence(order, fmt) {
  const total = fmt.rounds + (fmt.dfl ? 1 : 0);
  const seq = [];
  for (let r = 1; r <= total; r++) {
    const ord = r % 2 === 1 ? order : [...order].reverse();
    for (const degen of ord) seq.push({ pick: seq.length + 1, round: r, degen, dfl: fmt.dfl && r === total });
  }
  return seq;
}

export function onTheClock(order, fmt, picks) {
  if (!order || !order.length) return null;
  const seq = snakeSequence(order, fmt);
  return seq[picks.length] || null; // null => draft complete
}

// ───────────────────────── Names & odds ─────────────────────────

export function nameKey(name) {
  return String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ø/gi, 'o').replace(/æ/gi, 'ae').replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[.'’,]/g, '')
    .replace(/-/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseAmericanOdds(s) {
  const m = String(s).trim().match(/^([+\-−]?)(\d{2,6})$/);
  if (!m) return null;
  const n = Number(m[2]);
  return m[1] === '-' || m[1] === '−' ? -n : n;
}

export function impliedProb(odds) {
  if (odds == null) return 0;
  return odds < 0 ? -odds / (-odds + 100) : 100 / (odds + 100);
}

export function fmtOdds(odds) {
  if (odds == null) return '';
  return odds > 0 ? `+${odds}` : String(odds);
}

// Accepts text pasted from DraftKings or a spreadsheet:
//   "Scottie Scheffler +450", "Scottie Scheffler\t450", or a name line followed by an odds line.
export function parseOddsText(text) {
  const out = [];
  let pendingName = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/ /g, ' ').trim();
    if (!line) continue;
    const solo = parseAmericanOdds(line.replace(/\s/g, ''));
    if (solo != null && pendingName) {
      out.push({ name: pendingName, odds: solo });
      pendingName = null;
      continue;
    }
    const m = line.match(/^(.*?[A-Za-zÀ-ÿ.'’)])[\s,\t:]+([+\-−]?\d{2,6})\s*$/);
    if (m && /[A-Za-z]/.test(m[1])) {
      out.push({ name: m[1].trim(), odds: parseAmericanOdds(m[2]) });
      pendingName = null;
    } else if (/[A-Za-z]/.test(line) && !/^(odds|winner|outright|player|name)\b/i.test(line)) {
      pendingName = line;
    }
  }
  const seen = new Set();
  return out.filter((o) => o.odds != null && !seen.has(nameKey(o.name)) && seen.add(nameKey(o.name)));
}

// ───────────────────────── Scores ─────────────────────────

export function parseToPar(s) {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  const t = String(s).trim();
  if (/^e(ven)?$/i.test(t)) return 0;
  const n = parseInt(t.replace('+', ''), 10);
  return Number.isNaN(n) ? null : n;
}

export function fmtToPar(n) {
  if (n == null) return '–';
  if (n === 0) return 'E';
  return n > 0 ? `+${n}` : String(n);
}

// ───────────────────────── ESPN normalizer ─────────────────────────
// ESPN's public golf scoreboard JSON is undocumented and shifts a little between events,
// so every field is read defensively with fallbacks.

const dv = (x) => (x && typeof x === 'object' ? (x.displayValue ?? x.value) : x);

function statusFlag(c) {
  // ESPN puts WD/DQ/CUT in different places depending on the event, so look at the
  // status object, the score, and every round's display value.
  const scoreTxt = String(dv(c.score) ?? '');
  const roundTxt = (c.linescores || []).map((l) => l && l.displayValue).filter(Boolean).join(' ');
  const txt = `${JSON.stringify(c.status || {})} ${scoreTxt} ${roundTxt}`.replace(/MADE[_ ]?CUT/gi, '');
  if (/(^|[^A-Z])(WD|WITHDRAWN|WITHDREW|DNS|DID_NOT_START)([^A-Z]|$)/i.test(txt)) return 'wd';
  if (/(^|[^A-Z])(DQ|DISQUALIFIED)([^A-Z]|$)/i.test(txt)) return 'dq';
  if (/(^|[^A-Z])(CUT|MC|MDF)([^A-Z]|$)/i.test(txt)) return 'cut';
  return 'active';
}

const STATUS_RANK = { active: 0, cut: 1, wd: 2, dq: 3 };
// Active golfers on the course first (ESPN order), then those yet to tee off, then CUT / WD / DQ.
const byStatusThenOrder = (a, b) => (STATUS_RANK[a.status] - STATUS_RANK[b.status]) || ((a.toPar == null) - (b.toPar == null)) || (a.order - b.order);

function markOut(p, status) {
  p.status = status;
  p.today = null;
  p.todayStr = '–';
  p.thru = status.toUpperCase();
  p.pos = status.toUpperCase();
  p.posNum = 900 + STATUS_RANK[status];
  if (!p.rounds.some((r) => r && r.started)) p.toPar = null;
  return p;
}

// Commissioner-marked withdrawals (names), applied on top of ESPN.
export function applyManualWd(players, names) {
  const keys = new Set((names || []).map(nameKey));
  if (!keys.size || !players) return players;
  return players.map((p) => (keys.has(p.key) && p.status === 'active' ? markOut({ ...p, rounds: p.rounds }, 'wd') : p)).sort(byStatusThenOrder);
}

function readRounds(c) {
  const rounds = [null, null, null, null].map(() => ({ strokes: null, toPar: null, holes: 0, started: false, teeTime: null }));
  for (const ls of c.linescores || []) {
    const p = Number(ls.period);
    if (!(p >= 1 && p <= 4)) continue;
    const holes = (ls.linescores || []).filter((h) => h && Number(h.period) >= 1 && Number(h.period) <= 18 && h.value != null).length;
    const shown = ls.displayValue;
    const val = ls.value;
    const hasStrokes = val != null && shown !== '-' && Number(val) > 0;
    rounds[p - 1] = {
      strokes: hasStrokes ? Number(val) : null,
      toPar: hasStrokes || holes > 0 ? parseToPar(shown) : null,
      holes: holes || (hasStrokes && Number(val) > 50 ? 18 : 0),
      started: holes > 0 || hasStrokes,
      teeTime: ls.teeTime || null,
    };
  }
  return rounds;
}

export function normalizeEspnEvent(ev) {
  const comp = (ev.competitions || [])[0] || {};
  const st = comp.status || ev.status || {};
  const type = st.type || {};
  const espnState = type.state || (type.completed ? 'post' : 'pre');
  const period = Number(st.period) || 0;
  // ESPN marks the event "post"/completed at the end of EVERY day ("Round 2 - Play Complete").
  // The tournament is only over once ESPN calls it Final and round 4 (or a playoff) is done.
  const statusName = String(type.name || '');
  const statusText = `${type.description || ''} ${type.detail || ''} ${type.shortDetail || ''}`;
  const dayDone = /PLAY_COMPLETE|SUSPEND|DELAY/i.test(statusName) || /play complete|suspended|delayed/i.test(statusText);
  const saysFinal = /FINAL/i.test(statusName) || /^\s*final\b/i.test(type.shortDetail || type.detail || type.description || '');
  const complete = espnState === 'post' && !dayDone && (saysFinal || type.completed === true) && (period === 0 || period >= 4);
  const state = complete ? 'post' : espnState === 'post' ? 'in' : espnState;

  let players = (comp.competitors || []).map((c, i) => {
    const a = c.athlete || {};
    const name = a.displayName || a.fullName || [a.firstName, a.lastName].filter(Boolean).join(' ') || `Player ${i + 1}`;
    const rounds = readRounds(c);
    const cs = c.status || {};
    return {
      id: String(a.id || c.id || ''),
      name,
      key: nameKey(name),
      order: Number(c.sortOrder ?? c.order ?? i + 1),
      toPar: parseToPar(dv(c.score)),
      rounds,
      status: statusFlag(c),
      espnPos: cs.position && (cs.position.displayName || cs.position.abbreviation) || null,
      espnThru: cs.thru != null ? Number(cs.thru) : null,
      espnPeriod: cs.period != null ? Number(cs.period) : null,
      teeTime: cs.teeTime || null,
      flag: (a.flag && (a.flag.href || null)) || null,
      country: (a.flag && (a.flag.alt || a.flag.description)) || null,
    };
  });
  players.sort((a, b) => a.order - b.order);

  // Fallback WD detection: once round 2 is under way, a golfer with no round-1 score
  // (and no tee time) never played — ESPN shows these as WD.
  if ((state === 'in' || state === 'post') && period >= 2) {
    for (const p of players) {
      if (p.status === 'active' && !p.rounds[0].started && !p.rounds[0].teeTime && !p.teeTime && !p.rounds.some((r) => r.started)) p.status = 'wd';
    }
  }
  // Mid-event WD: in round 2+, a golfer who finished the earlier rounds but hasn't started this one
  // and has no tee time, while someone ranked below him has started or has a tee time, has withdrawn.
  // (Missed cuts sit at the very bottom with nobody active below them, so they aren't caught here.)
  if ((state === 'in' || state === 'post') && period >= 2 && period <= 4) {
    const cur = period - 1;
    const busy = (q) => q.rounds[cur].started || !!q.rounds[cur].teeTime || !!q.teeTime;
    // Only trust a missing tee time when tee times are actually coming through (someone waiting has one),
    // or when everyone else is already out on the course.
    const timesKnown = players.some((q) => q.status === 'active' && !q.rounds[cur].started && (q.rounds[cur].teeTime || q.teeTime));
    players.forEach((p, i) => {
      if (p.status !== 'active' || busy(p)) return;
      if (!p.rounds.slice(0, cur).every((r) => r.started)) return;
      const others = players.filter((q) => q !== p && q.status === 'active');
      const allOut = others.length && others.every((q) => q.rounds[cur].started);
      if ((timesKnown || allOut) && players.slice(i + 1).some((q) => q.status === 'active' && busy(q))) p.status = 'wd';
    });
  }
  for (const p of players) if (p.status !== 'active' && !p.rounds.some((r) => r.started)) p.toPar = null;

  // Fallback cut detection when ESPN gives no status: in round 3+, players ranked below
  // everyone who has round-3+ data (ESPN sorts missed cuts to the bottom) missed the cut.
  if (period >= 3) {
    let lastWithData = -1;
    players.forEach((p, i) => { if (p.rounds[2].started || p.rounds[3].started) lastWithData = i; });
    if (lastWithData >= 0) {
      players.forEach((p, i) => {
        if (p.status === 'active' && i > lastWithData && !p.rounds[2].started && !p.teeTime) p.status = 'cut';
      });
    }
  }

  // Today / Thru
  for (const p of players) {
    p.teeTimeStr = null;
    const r = p.espnPeriod || period || 1;
    const cur = p.rounds[Math.min(Math.max(r, 1), 4) - 1];
    p.currentRound = r;
    if (p.status !== 'active') {
      p.today = null; p.todayStr = '–'; p.thru = p.status.toUpperCase();
    } else if (cur && cur.started) {
      const holes = p.espnThru != null && p.espnThru > 0 ? p.espnThru : cur.holes;
      const done = holes >= 18 || (cur.strokes != null && cur.holes === 0 && cur.strokes > 50);
      p.today = cur.toPar;
      p.todayStr = done && cur.strokes ? String(cur.strokes) : fmtToPar(cur.toPar);
      p.thru = done ? 'F' : String(holes);
    } else {
      p.today = null;
      p.todayStr = '–';
      const tt = p.teeTime || (cur && cur.teeTime);
      p.thru = tt ? fmtTeeTime(tt) : (state === 'post' ? 'F' : '–');
      if (tt && state !== 'post') p.teeTimeStr = fmtTeeTime(tt);   // today's tee time, before they tee off
    }
  }

  // Golfers who haven't hit a shot yet have no score (ESPN shows them at "E"), so they don't
  // count toward positions — otherwise early starters at +1 would be T19 behind a field of E's.
  for (const p of players) if (p.status === 'active' && !p.rounds.some((r) => r.started)) p.toPar = null;

  // Positions: ESPN's own when present, else computed with ties.
  const active = players.filter((p) => p.status === 'active' && p.toPar != null);
  for (const p of players) {
    if (p.status !== 'active') { p.pos = p.status.toUpperCase(); p.posNum = 999; continue; }
    if (p.toPar == null) { p.pos = '–'; p.posNum = 998; continue; }
    const better = active.filter((q) => q.toPar < p.toPar).length;
    const tie = active.filter((q) => q.toPar === p.toPar).length > 1;
    p.posNum = better + 1;
    p.pos = p.espnPos && p.espnPos !== '-' ? p.espnPos : `${tie ? 'T' : ''}${better + 1}`;
  }

  players.sort(byStatusThenOrder);

  return {
    id: String(ev.id || ''),
    name: ev.name || ev.shortName || '',
    state,
    complete,
    period,
    detail: type.shortDetail || type.detail || '',
    start: ev.date || comp.date || null,
    broadcasts: broadcastNames(comp, ev),
    players,
  };
}

function fmtTeeTime(t) {
  const m = /^\s*(\d{1,2}:\d{2})\s*([AP]M)\b/i.exec(String(t));   // already a clock time, e.g. "1:40 PM"
  if (m) return `${m[1]}${m[2].toUpperCase()}`;
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '–';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).replace(' ', '');
}

// Pick which ESPN event on a scoreboard is ours (weeks can have an opposite-field event too).
export function matchEspnEvent(events, tournamentName) {
  const words = (s) => new Set(nameKey(s).replace(/\b(the|presented|by|pres|championship|classic|open|tournament|invitational|of|in|at)\b/g, ' ').split(' ').filter((w) => w.length > 1));
  const target = words(tournamentName);
  let best = null, bestScore = -1;
  for (const ev of events || []) {
    const w = words(ev.name || ev.shortName || '');
    let overlap = 0;
    for (const x of target) if (w.has(x)) overlap++;
    const n = ((ev.competitions || [])[0]?.competitors || []).length;
    const score = overlap * 1000 + n; // name match first, then the bigger field
    if (score > bestScore) { bestScore = score; best = ev; }
  }
  return best;
}

// ───────────────────────── Results (winner / FRL / DFL) ─────────────────────────

export function computeResults(lb, fmt) {
  const res = { final: false, winner: null, frlFinal: false, frlLeaders: [], dfl: [], r1Leaders: [] };
  if (!lb || !lb.players || !lb.players.length) return res;
  const players = lb.players;
  const pick = (p) => ({ name: p.name, key: p.key, id: p.id, flag: p.flag || null, country: p.country || null });

  // First round: leaders among those who finished R1.
  const r1 = players.filter((p) => p.rounds[0].toPar != null && p.rounds[0].holes >= 18);
  const r1Live = players.filter((p) => p.rounds[0].toPar != null);
  // The FRL is decided only once EVERY golfer has finished round 1 (withdrawals aside) — not just
  // when ESPN moves to round 2, since a suspended or late first round can finish on Friday.
  const r1AllIn = players.some((p) => p.rounds[0].started)
    && players.every((p) => p.status === 'wd' || p.status === 'dq' || p.rounds[0].holes >= 18);
  const r1Done = lb.state === 'post' || lb.period >= 3 || r1AllIn;
  const pool = r1Done ? r1 : r1Live;
  if (pool.length) {
    // Always compare to par, never strokes: multi-course events (RSM, AmEx, Pebble) have different pars.
    const scoreOf = (p) => p.rounds[0].toPar;
    const best = Math.min(...pool.map(scoreOf));
    res.r1Leaders = pool.filter((p) => scoreOf(p) === best).map(pick);
    if (r1Done) { res.frlFinal = true; res.frlLeaders = res.r1Leaders; }
  }

  if (lb.state === 'post') {
    res.final = true;
    const finishers = players.filter((p) => p.status === 'active' && p.toPar != null);
    const winner = finishers.find((p) => p.pos === '1') || [...finishers].sort((a, b) => a.order - b.order)[0];
    res.winner = winner ? pick(winner) : null;
    if (fmt && fmt.dfl && finishers.length) {
      const worst = Math.max(...finishers.map((p) => p.toPar));
      res.dfl = finishers.filter((p) => p.toPar === worst).map(pick);
    }
  }
  return res;
}

// Commissioner overrides beat ESPN-derived results.
export function effectiveResults(rec) {
  const auto = (rec && rec.result) || {};
  const o = (rec && rec.override) || {};
  const asList = (v) => (v === 'none' ? [] : (v || []).map((n) => ({ name: n, key: nameKey(n) })));
  return {
    final: o.winner != null ? true : !!auto.final,
    winner: o.winner === 'none' ? null : o.winner ? { name: o.winner, key: nameKey(o.winner) } : auto.winner || null,
    frlFinal: o.frl != null ? true : !!auto.frlFinal,
    frlLeaders: o.frl != null ? asList(o.frl) : auto.frlLeaders || [],
    dfl: o.dfl != null ? asList(o.dfl) : auto.dfl || [],
    mmgw: o.mmgw != null ? (o.mmgw === 'none' ? [] : [].concat(o.mmgw)) : (auto.mmgw || []),
    hios: o.hios != null ? (o.hios === 'none' ? [] : [].concat(o.hios)) : (auto.hios || []),
    overridden: { winner: o.winner != null, frl: o.frl != null, dfl: o.dfl != null, mmgw: o.mmgw != null },
  };
}

// ───────────────────────── Teams & MMGW ─────────────────────────

export function findPlayer(lbPlayers, golfer) {
  if (!lbPlayers || !golfer) return null;
  return (golfer.id && lbPlayers.find((p) => p.id === golfer.id)) || lbPlayers.find((p) => p.key === nameKey(golfer.name)) || null;
}

// Map golfer key -> Degen for regular (non-DFL) picks, and separately for DFL picks.
export function ownership(picks) {
  const reg = new Map(), dfl = new Map();
  for (const p of picks || []) (p.dfl ? dfl : reg).set(nameKey(p.golfer.name), p.degen);
  return { reg, dfl };
}

export function cutDecided(lb) {
  return !!lb && (lb.state === 'post' || lb.period >= 3 || lb.players.some((p) => p.status === 'cut'));
}

export function mmgwFor(degenPicks, lb, fmt) {
  const regular = degenPicks.filter((p) => !p.dfl);
  const rows = regular.map((p) => findPlayer(lb && lb.players, p.golfer));
  const alive = rows.filter((p) => p && p.status === 'active' && p.toPar != null);
  const need = fmt.mmgwCount;
  const decided = cutDecided(lb);
  const deadCount = rows.filter((p) => p && p.status !== 'active').length;
  if ((decided || deadCount > regular.length - need) && regular.length >= need && alive.length < need && rows.some(Boolean)) {
    return { cut: true, score: null, counted: [] };
  }
  if (!alive.length) return { cut: false, score: null, counted: [] };
  const counted = [...alive].sort((a, b) => a.toPar - b.toPar).slice(0, need);
  return { cut: false, score: counted.reduce((s, p) => s + p.toPar, 0), counted: counted.map((p) => p.key) };
}

// ───────────────────────── Money ─────────────────────────

// Walks the season in order so the FRL rollover carries correctly.
export function computeSeason(tournaments, records, config, opts = {}) {
  const degens = config.degens;
  const N = degens.length;
  const table = Object.fromEntries(degens.map((d) => [d, { degen: d, wins: 0, frls: 0, dfls: 0, mmgws: 0, hios: 0, winnings: 0, net: 0 }]));
  const hioFund = { count: 0, paid: 0, list: [] };
  const weeks = [];
  let frlStake = Number(config.frlBase);

  let tbl = table;
  const settle = (pot, stake, winners) => {
    // winners: array of Degens, one entry per winning golfer (a Degen can appear twice).
    const pool = stake * N;
    const recv = Object.fromEntries(degens.map((d) => [d, 0]));
    winners.forEach((d) => { if (recv[d] != null) recv[d] += pool / winners.length; });
    for (const d of degens) {
      const delta = recv[d] - stake;
      tbl[d].net += delta;
      if (delta > 0) tbl[d].winnings += delta;
    }
  };

  for (const t of tournaments) {
    // opts.onlyYear: count money/wins only for that year's tournaments (FRL rollovers still carry through).
    tbl = !opts.onlyYear || Number(String(t.start).slice(0, 4)) === opts.onlyYear
      ? table : Object.fromEntries(degens.map((d) => [d, { wins: 0, frls: 0, dfls: 0, mmgws: 0, hios: 0, winnings: 0, net: 0 }]));
    const counted = tbl === table;
    const rec = records[t.week] || {};
    const fmt = weekFormat(t, rec);
    const picks = rec.picks || [];
    const stake = stakeFor(t, rec, config);
    const weekFrl = rec.frlStake != null && rec.frlStake !== '' ? Number(rec.frlStake) : frlStake;
    const res = effectiveResults(rec);
    const own = ownership(picks);
    const drafted = picks.length > 0;
    const w = {
      week: t.week, stake, payout: stake * (N - 1), frlStake: weekFrl, frlPayout: weekFrl * (N - 1),
      golfWinner: res.winner ? res.winner.name : null, golfWinnerFlag: res.winner ? res.winner.flag || null : null, winnerDegen: null,
      golfFrl: res.frlLeaders.map((p) => p.name), golfFrlFlags: res.frlLeaders.map((p) => p.flag || null), frlDegens: [],
      dfl: res.dfl.map((p) => p.name), dflDegens: [],
      final: res.final, frlFinal: res.frlFinal, drafted, frlRolled: false, noFrl: !frlActive(t, rec),
      mmgwStake: Number(rec.mmgwStake) > 0 ? Number(rec.mmgwStake) : 0, mmgwDegens: [], hios: [],
    };

    // HIO fund: a drafted golfer's ace (regular picks only, not DFL) pays its Degen $round from each other Degen (R1 $1 … R4 $4).
    // Counted as soon as it happens — no need to wait for the tournament to finish.
    if (drafted) {
      for (const h of res.hios || []) {
        // Only regular draft picks count — DFL picks at East Lake don't earn HIO money.
        const d = own.reg.get(h.key);
        const stake = hioStake(Number(h.round));
        if (!d || !stake) continue;
        settle('hio', stake, [d]);
        tbl[d].hios++;
        w.hios.push({ ...h, degen: d, stake });
        if (counted) { hioFund.count++; hioFund.paid += stake * (N - 1); hioFund.list.push({ week: t.week, ...h, degen: d, stake }); }
      }
    }

    if (drafted && res.final && res.winner) {
      const d = own.reg.get(res.winner.key);
      if (d) { settle('main', stake, [d]); tbl[d].wins++; w.winnerDegen = d; } else w.winnerDegen = 'Undrafted';
    } else if (drafted && res.final) {
      w.winnerDegen = 'Undrafted';
    }

    if (w.noFrl) {
      // Multi-course week: no FRL. The pot carries to next week unchanged (no +$1).
      w.golfFrl = [];
      frlStake = weekFrl;
    } else if (drafted && res.frlFinal) {
      const owners = res.frlLeaders.map((p) => own.reg.get(p.key));
      if (owners.length && owners.every(Boolean)) {
        settle('frl', weekFrl, owners);
        [...new Set(owners)].forEach((d) => tbl[d].frls++);
        w.frlDegens = [...new Set(owners)];
        frlStake = Number(config.frlBase);
      } else {
        w.frlDegens = ['Undrafted'];
        w.frlRolled = true;
        frlStake = weekFrl + Number(config.frlStep);
      }
    } else if (rec.frlStake != null && rec.frlStake !== '') {
      frlStake = weekFrl; // manual stake set for a week not yet decided carries forward
    }

    // MMGW: tracked every week (bragging rights); money only when the Commish turns on the side pot.
    if (drafted && res.final && res.mmgw.length) {
      const ws = res.mmgw.filter((d) => degens.includes(d));
      if (ws.length) {
        w.mmgwDegens = ws;
        ws.forEach((d) => tbl[d].mmgws++);
        if (w.mmgwStake > 0) settle('mmgw', w.mmgwStake, ws);
      }
    }

    if (drafted && fmt.dfl && res.final && res.dfl.length) {
      const owners = res.dfl.map((p) => own.dfl.get(p.key));
      if (owners.every(Boolean)) {
        settle('dfl', Number(config.dflStake), owners);
        [...new Set(owners)].forEach((d) => tbl[d].dfls++);
        w.dflDegens = [...new Set(owners)];
      } else w.dflDegens = ['Undrafted'];
    }
    weeks.push(w);
  }

  const standings = Object.values(table).sort((a, b) => b.winnings - a.winnings || b.wins - a.wins || a.degen.localeCompare(b.degen));
  return { standings, weeks, nextFrlStake: frlStake, hioFund };
}

// Live FRL stake for a given week (what's riding on it right now).
export function frlStakeForWeek(season, week) {
  const w = season.weeks.find((x) => x.week === week);
  return w ? w.frlStake : null;
}

// ───────────────────────── Draft-order upload ─────────────────────────
// Accepts any of:
//   { "1": ["MK","CC",...], "2": [...] }                       (keys = week numbers)
//   { "The American Express": ["MK",...] }                      (keys = tournament names)
//   [ { "week": 1, "order": [...] }, { "tournament": "WM Phoenix Open", "order": [...] } ]
export function parseDraftOrders(json, tournaments, degens) {
  const out = {};
  const errors = [];
  const resolve = (k) => {
    if (/^\d+$/.test(String(k))) return Number(k);
    const key = nameKey(cleanTournamentName(k));
    const has = (a, b) => ` ${a} `.includes(` ${b} `);
    const t = tournaments.find((x) => nameKey(x.name) === key) || tournaments.find((x) => has(nameKey(x.name), key) || has(key, nameKey(x.name)));
    return t ? t.week : null;
  };
  const entries = Array.isArray(json)
    ? json.map((e) => [e.week ?? e.tournament ?? e.name, e.order ?? e.draftOrder])
    : Object.entries(json.orders || json);
  for (const [k, order] of entries) {
    const week = resolve(k);
    if (!week) { errors.push(`Unknown tournament "${k}"`); continue; }
    const ord = (order || []).map((d) => String(d).trim().toUpperCase());
    const set = new Set(ord);
    if (ord.length !== degens.length || set.size !== degens.length || !ord.every((d) => degens.includes(d))) {
      errors.push(`Week ${week}: order must list each of ${degens.join(', ')} exactly once`);
      continue;
    }
    out[week] = ord;
  }
  return { orders: out, errors };
}

// ───────────────────────── Scorecards ─────────────────────────
// ESPN nests each hole inside each round: { period: <hole>, value: <strokes>, scoreType: { displayValue: "-1" } }.
// Par for a hole = strokes − score-to-par on that hole. If ESPN ever omits the score-to-par, we fall
// back to what most of the field shot on that hole (almost always par).

function holeRel(h) {
  const st = h && h.scoreType;
  const v = st && (st.displayValue ?? st.value);
  return v == null || v === '' ? null : parseToPar(v);
}

const mode = (arr) => {
  const n = new Map();
  for (const x of arr) n.set(x, (n.get(x) || 0) + 1);
  let best = null, bestN = 0;
  for (const [x, c] of n) if (c > bestN || (c === bestN && x < best)) { best = x; bestN = c; }
  return best;
};

// Compact per-golfer hole data for a whole event: players[key].r[round][hole] = [strokes, rel].
export function extractScorecards(ev) {
  const comp = (ev.competitions || [])[0] || {};
  const players = {};
  const parVotes = [0, 1, 2, 3].map(() => Array.from({ length: 18 }, () => ({ exact: [], strokes: [] })));
  for (const c of comp.competitors || []) {
    const a = c.athlete || {};
    const name = a.displayName || a.fullName || '';
    if (!name) continue;
    const r = [0, 1, 2, 3].map(() => Array.from({ length: 18 }, () => null));
    for (const ls of c.linescores || []) {
      const ri = Number(ls.period) - 1;
      if (!(ri >= 0 && ri <= 3)) continue;
      for (const h of ls.linescores || []) {
        const hi = Number(h.period) - 1;
        if (!(hi >= 0 && hi <= 17) || h.value == null || !(Number(h.value) > 0)) continue;
        const strokes = Number(h.value);
        const rel = holeRel(h);
        r[ri][hi] = [strokes, rel];
        if (rel != null) parVotes[ri][hi].exact.push(strokes - rel);
        parVotes[ri][hi].strokes.push(strokes);
      }
    }
    players[nameKey(name)] = { name, id: String(a.id || c.id || ''), r };
  }
  // Field par per round/hole: exact (from score-to-par) when available, else the most common score.
  const fieldPar = parVotes.map((round) => round.map((v) => {
    if (v.exact.length) return mode(v.exact);
    if (v.strokes.length >= 3) return Math.min(5, Math.max(3, mode(v.strokes)));
    return null;
  }));
  return { players, fieldPar };
}

export function scoreType(rel) {
  if (rel == null) return null;
  if (rel <= -2) return 'eagle';
  if (rel === -1) return 'birdie';
  if (rel === 0) return 'par';
  if (rel === 1) return 'bogey';
  return 'double';
}

// One golfer's card, ready to draw: 4 rounds × 18 holes with par, strokes, and type.
export function buildScorecard(cards, golferKey) {
  const p = cards && cards.players && cards.players[golferKey];
  if (!p) return null;
  const rounds = p.r.map((holes, ri) => {
    const row = holes.map((cell, hi) => {
      const fp = cards.fieldPar && cards.fieldPar[ri] ? cards.fieldPar[ri][hi] : null;
      const strokes = cell ? cell[0] : null;
      let rel = cell ? cell[1] : null;
      // Golfer's own par when ESPN told us; otherwise the field's par for this hole.
      const par = strokes != null && rel != null ? strokes - rel : fp;
      if (strokes != null && rel == null && par != null) rel = strokes - par;
      return { hole: hi + 1, par, strokes, rel, type: scoreType(rel) };
    });
    const sum = (list, k) => (list.some((h) => h[k] != null) ? list.reduce((s, h) => s + (h[k] || 0), 0) : null);
    const out = row.slice(0, 9), inn = row.slice(9);
    const played = row.filter((h) => h.strokes != null);
    return {
      round: ri + 1,
      holes: row,
      played: played.length,
      out: { par: out.every((h) => h.par != null) ? sum(out, 'par') : null, strokes: sum(out, 'strokes') },
      in: { par: inn.every((h) => h.par != null) ? sum(inn, 'par') : null, strokes: sum(inn, 'strokes') },
      total: { par: row.every((h) => h.par != null) ? sum(row, 'par') : null, strokes: sum(row, 'strokes') },
      toPar: played.length && played.every((h) => h.rel != null) ? played.reduce((s, h) => s + h.rel, 0) : null,
    };
  });
  return { name: p.name, id: p.id, key: golferKey, rounds };
}

// ───────────────────────── How to Watch ─────────────────────────
// ESPN lists networks as broadcasts: [{ names: ["Golf Channel", "NBC"] }] and/or
// geoBroadcasts: [{ media: { shortName: "ESPN+" } }]. Collect them, de-duplicated.
export function broadcastNames(comp, ev) {
  const out = [];
  const add = (n) => { const v = String(n || '').trim(); if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v); };
  for (const src of [comp || {}, ev || {}]) {
    for (const b of src.broadcasts || []) { (b.names || []).forEach(add); if (b.media) add(b.media.shortName || b.media.name); }
    for (const b of src.geoBroadcasts || []) if (b.media) add(b.media.shortName || b.media.name);
  }
  return out;
}

// The four tournament days (Thu–Sun, or Wed–Sat for a Saturday finish): the last four days of the week.
export function tournamentDays(t) {
  const days = [];
  for (let k = 3; k >= 0; k--) {
    const d = new Date(`${t.end}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - k);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

// "2:30 PM" / "14:30" / "2:30pm" → minutes after midnight (ET). null if unreadable.
export function parseClock(s) {
  const m = String(s || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?$/i);
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] || 0);
  if (h > 23 || min > 59) return null;
  const ap = (m[3] || '').toLowerCase();
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return h * 60 + min;
}

// TV windows for a week: commissioner's list, else the schedule's default, sorted by day and start.
export function tvWindows(t, rec) {
  const list = (rec && Array.isArray(rec.tv) && rec.tv.length ? rec.tv : t.tv) || [];
  return list
    .filter((w) => w && w.date && parseClock(w.start) != null)
    .map((w) => ({ date: w.date, start: w.start, end: w.end || '', networks: (Array.isArray(w.networks) ? w.networks : String(w.networks || '').split(',')).map((n) => String(n).trim()).filter(Boolean) }))
    .sort((a, b) => a.date.localeCompare(b.date) || parseClock(a.start) - parseClock(b.start));
}

// Is this window on the air at the given moment (ET date + minutes)?
export function windowLive(w, todayISO, nowMinutes) {
  const s = parseClock(w.start), e = parseClock(w.end);
  return w.date === todayISO && s != null && e != null && nowMinutes >= s && nowMinutes < e;
}

// ───────────────────────── Draft stats ─────────────────────────
// History (2024–2026 spreadsheet totals) + every pick made in the app, counted by tournament year.
export function buildDraftStats(history, tournaments, records, degens, season, historyWins = [], extraPicks = []) {
  const rows = new Map();
  const yearSet = new Set();
  const zeros = () => Object.fromEntries(degens.map((d) => [d, 0]));
  const blank = (name) => ({ golfer: name, key: nameKey(name), total: 0, by: zeros(), years: {}, roundSum: 0, roundN: 0, wins: 0, yb: {}, winsBy: {}, winsYD: {} });
  const addWinYD = (r, y, d) => { const m = (r.winsYD[y] ||= {}); m[d] = (m[d] || 0) + 1; };
  // yb[year] = { by: {degen: n}, roundSum, roundN } — lets the table filter by year (and by Degen within a year).
  // rs/rn = sum and count of draft rounds by Degen, for each Degen's average round.
  const ybFor = (r, y) => (r.yb[y] ||= { by: zeros(), rs: zeros(), rn: zeros(), roundSum: 0, roundN: 0 });
  for (const h of history || []) {
    const r = blank(h.golfer);
    r.total = h.total;
    for (const d of degens) r.by[d] = (h.by && h.by[d]) || 0;
    for (const [y, n] of Object.entries(h.years || {})) { r.years[y] = n; yearSet.add(Number(y)); }
    r.roundSum = (h.avgRound || 0) * h.total;
    r.roundN = h.avgRound ? h.total : 0;
    for (const [y, v] of Object.entries(h.ys || {})) {
      const b = ybFor(r, y), n = Object.values(v.by || {}).reduce((a, x) => a + x, 0);
      for (const d of degens) {
        b.by[d] = (v.by && v.by[d]) || 0;
        if (v.rs && v.rs[d] != null) { b.rs[d] = v.rs[d]; b.rn[d] = b.by[d]; }
      }
      b.roundSum = (v.avg || 0) * n; b.roundN = v.avg ? n : 0;
    }
    r.inHistory = true;
    rows.set(r.key, r);
  }
  // Picks the spreadsheet missed: add to the counts only (round unknown, so averages are untouched).
  for (const x of extraPicks || []) {
    const k = nameKey(x.golfer);
    if (!rows.has(k)) { const r = blank(x.golfer); r.inHistory = true; rows.set(k, r); }
    const r = rows.get(k), y = String(x.season);
    r.total++; r.by[x.degen] = (r.by[x.degen] || 0) + 1; r.years[y] = (r.years[y] || 0) + 1; yearSet.add(Number(y));
    ybFor(r, y).by[x.degen]++;
  }
  for (const w of historyWins) {
    for (const g of w.golfers || []) { const r = rows.get(nameKey(g)); if (r) { r.wins++; r.winsBy[w.season] = (r.winsBy[w.season] || 0) + 1; addWinYD(r, w.season, w.degen); } }
  }
  const winning = [], winningAll = [];
  const seasonDegens = Object.fromEntries(degens.map((d) => [d, { degen: d, picks: 0, wins: 0, frls: 0, winRounds: [], firstRound: 0 }]));
  for (const t of tournaments) {
    const rec = records[t.week] || {};
    const picks = rec.picks || [];
    if (!picks.length) continue;
    const year = Number(String(t.start).slice(0, 4));
    yearSet.add(year);
    const res = effectiveResults(rec);
    for (const p of picks) {
      const key = nameKey(p.golfer.name);
      if (!rows.has(key)) rows.set(key, blank(p.golfer.name));
      const r = rows.get(key);
      if (p.golfer.country && !r.espnCountry) r.espnCountry = p.golfer.country;   // ESPN's country text, for the country filter
      r.total++;
      r.by[p.degen] = (r.by[p.degen] || 0) + 1;
      r.years[year] = (r.years[year] || 0) + 1;
      const b = ybFor(r, year);
      b.by[p.degen] = (b.by[p.degen] || 0) + 1;
      if (!p.dfl && p.round) { r.roundSum += p.round; r.roundN++; b.roundSum += p.round; b.roundN++; b.rs[p.degen] = (b.rs[p.degen] || 0) + p.round; b.rn[p.degen] = (b.rn[p.degen] || 0) + 1; }
      const won = !p.dfl && res.final && res.winner && res.winner.key === key;
      if (won) { r.wins++; r.winsBy[year] = (r.winsBy[year] || 0) + 1; addWinYD(r, year, p.degen); winningAll.push({ year, week: t.week, tournament: t.name, golfer: p.golfer.name, degen: p.degen }); }
      if (year === season && seasonDegens[p.degen]) {
        const s = seasonDegens[p.degen];
        s.picks++;
        if (p.round === 1 && !p.dfl) s.firstRound++;
        if (won) { s.wins++; s.winRounds.push(p.round); winning.push({ week: t.week, tournament: t.name, golfer: p.golfer.name, degen: p.degen, round: p.round, pick: p.pick }); }
        if (!p.dfl && res.frlFinal && frlActive(t, rec) && res.frlLeaders.some((x) => x.key === key)) s.frls++;
      }
    }
  }
  const list = [...rows.values()].map((r) => ({ ...r, avgRound: r.roundN ? Math.round((r.roundSum / r.roundN) * 10) / 10 : null }));
  const years = [...yearSet].sort((a, b) => b - a);
  const totalPicks = list.reduce((s, r) => s + r.total, 0);
  const profiles = degens.map((d) => {
    const mine = list.filter((r) => r.by[d] > 0).sort((a, b) => b.by[d] - a.by[d] || a.golfer.localeCompare(b.golfer));
    const picks = mine.reduce((s, r) => s + r.by[d], 0);
    return { degen: d, picks, unique: mine.length, favorites: mine.slice(0, 3).map((r) => ({ golfer: r.golfer, n: r.by[d] })) };
  });
  const pairs = [];
  for (const r of list) for (const d of degens) if (r.by[d] > 0) pairs.push({ degen: d, golfer: r.golfer, n: r.by[d], share: r.by[d] / r.total });
  pairs.sort((a, b) => b.n - a.n || b.share - a.share);
  const seasonRows = degens.map((d) => {
    const s = seasonDegens[d];
    return { ...s, avgWinRound: s.winRounds.length ? Math.round((s.winRounds.reduce((a, b) => a + b, 0) / s.winRounds.length) * 10) / 10 : null };
  });
  return { rows: list, years, totalPicks, profiles, pairs: pairs.slice(0, 8), season: { year: season, degens: seasonRows, winning, winningAll } };
}

// Each Degen's wins / FRLs / winnings by season: history from the league sheets plus live app seasons.
export function seasonRecords(historyRecords, live, degens) {
  const years = [...new Set([...Object.keys(historyRecords || {}).map(Number), ...Object.keys(live || {}).map(Number)])].sort((a, b) => a - b);
  const rows = degens.map((d) => {
    const by = {};
    let wins = 0, frls = 0, winnings = 0;
    for (const y of years) {
      // Sheet history plus anything played in the app that year (e.g. the 2026 Hero World Challenge).
      const h = historyRecords && historyRecords[y] && historyRecords[y][d];
      const l = live && live[y] && live[y][d];
      const r = h || (l && (l.wins || l.frls || l.winnings))
        ? { wins: ((h && h.wins) || 0) + ((l && l.wins) || 0), frls: ((h && h.frls) || 0) + ((l && l.frls) || 0), winnings: ((h && h.winnings) || 0) + ((l && l.winnings) || 0) }
        : null;
      by[y] = r ? { wins: r.wins || 0, frls: r.frls || 0, winnings: Math.round(r.winnings || 0) } : null;
      if (r) { wins += r.wins || 0; frls += r.frls || 0; winnings += r.winnings || 0; }
    }
    return { degen: d, by, wins, frls, winnings: Math.round(winnings) };
  });
  rows.sort((a, b) => b.winnings - a.winnings || b.wins - a.wins);
  const undrafted = { by: {}, wins: 0 };
  for (const y of years) { const u = historyRecords && historyRecords[y] && historyRecords[y].Undrafted; if (u) { undrafted.by[y] = u; undrafted.wins += u.wins; } }
  return { years, rows, undrafted };
}

// One golfer-row as seen for a single year ('all' = every year).
export function draftRowForYear(r, year) {
  if (!year || year === 'all') return r;
  const b = r.yb && r.yb[year];
  return {
    ...r,
    total: (r.years && r.years[year]) || 0,
    by: b ? b.by : Object.fromEntries(Object.keys(r.by).map((d) => [d, 0])),
    avgRound: b && b.roundN ? Math.round((b.roundSum / b.roundN) * 10) / 10 : null,
    wins: (r.winsBy && r.winsBy[year]) || 0,
  };
}

// Average draft round for a golfer by one or more Degens, in some years ('all'/empty = every year).
export function degenAvgRound(r, degens, years) {
  const ds = [].concat(degens);
  const ys = !years || years === 'all' ? null : [].concat(years).map(String);
  let sum = 0, n = 0;
  for (const [y, b] of Object.entries(r.yb || {})) {
    if (ys && ys.length && !ys.includes(String(y))) continue;
    for (const d of ds) { sum += (b.rs && b.rs[d]) || 0; n += (b.rn && b.rn[d]) || 0; }
  }
  return n ? Math.round((sum / n) * 10) / 10 : null;
}

// One golfer-row as seen for several years combined (empty = every year).
export function draftRowForYears(r, years) {
  const ys = [].concat(years || []).map(String);
  if (!ys.length) return r;
  if (ys.length === 1) return draftRowForYear(r, ys[0]);
  const by = Object.fromEntries(Object.keys(r.by).map((d) => [d, 0]));
  let total = 0, rs = 0, rn = 0, wins = 0;
  for (const y of ys) {
    total += (r.years && r.years[y]) || 0;
    wins += (r.winsBy && r.winsBy[y]) || 0;
    const b = r.yb && r.yb[y];
    if (b) { for (const d of Object.keys(by)) by[d] += b.by[d] || 0; rs += b.roundSum || 0; rn += b.roundN || 0; }
  }
  return { ...r, total, by, avgRound: rn ? Math.round((rs / rn) * 10) / 10 : null, wins };
}

// Tee times from ESPN's leaderboard feed: Map of athlete id / name key → ISO time.
// The feed puts it on competitor.status.teeTime (sometimes only status.displayValue like "1:40 PM").
export function teeTimesFromLeaderboard(competitors) {
  const out = new Map();
  for (const c of competitors || []) {
    const st = c.status || {};
    const clock = /^\s*\d{1,2}:\d{2}\s*[AP]M\b/i.test(String(st.displayValue || '')) ? st.displayValue : null;
    const t = st.teeTime || (c.linescores || []).map((l) => l && l.teeTime).filter(Boolean).pop() || clock || null;
    const a = c.athlete || {};
    const name = a.displayName || a.fullName || '';
    // This feed often flags withdrawals the scoreboard feed misses — carry WD/DQ across too.
    const flag = statusFlag({ status: st, score: c.score });
    if (flag === 'wd' || flag === 'dq') {
      if (a.id || c.id) out.set(`out:id:${a.id || c.id}`, flag);
      if (name) out.set(`out:nm:${nameKey(name)}`, flag);
    }
    if (!t || flag === 'wd' || flag === 'dq') continue;
    if (a.id || c.id) out.set(`id:${a.id || c.id}`, t);
    if (name) out.set(`nm:${nameKey(name)}`, t);
  }
  return out;
}
// Copy those tee times onto scoreboard competitors (as status.teeTime), without overwriting one ESPN already sent.
export function applyTeeTimes(competitors, times) {
  for (const c of competitors || []) {
    const a = c.athlete || {};
    const name = a.displayName || a.fullName || '';
    const t = times.get(`id:${a.id || c.id}`) || (name && times.get(`nm:${nameKey(name)}`));
    if (t && !(c.status && c.status.teeTime)) c.status = { ...(c.status || {}), teeTime: t };
    const out = times.get(`out:id:${a.id || c.id}`) || (name && times.get(`out:nm:${nameKey(name)}`));
    if (out) c.status = { ...(c.status || {}), gdOut: out.toUpperCase() };
  }
  return competitors;
}

// ── Cut line ──
// How many make the cut (top N and ties), and after which round. The Commish can override per week.
export const CUT_OPTIONS = [
  ['auto', 'Auto (by tournament)'], ['none', 'No cut'], ['50', 'Top 50 & ties'], ['50+10', 'Top 50 & ties + within 10'],
  ['60', 'Top 60 & ties'], ['65', 'Top 65 & ties'], ['70', 'Top 70 & ties'],
];
function cutPreset(v) {
  if (v === 'none') return { n: 0 };
  if (v === '50+10') return { n: 50, within: 10 };
  const n = Number(v);
  return n > 0 ? { n } : null;
}
export function cutRuleFor(t, rec = {}) {
  const pre = rec.cut && rec.cut !== 'auto' ? cutPreset(String(rec.cut)) : null;
  const name = String((t && t.name) || '');
  const round = /american express/i.test(name) ? 3 : 2;   // AmEx cuts after 54 holes
  if (pre) return { ...pre, round };
  if (t && t.rounds && t.rounds < 4) return { n: 0, round };   // short app formats (e.g. the Hero bonus)
  if (/sentry|hero world|tour championship|st\.? jude|bmw championship|pebble beach|rbc heritage|truist|travelers|cadillac|ryder|presidents cup|tgl/i.test(name)) return { n: 0, round };
  if (/masters/i.test(name)) return { n: 50, round };
  if (/genesis|arnold palmer|memorial/i.test(name)) return { n: 50, within: 10, round };
  if (/u\.?s\.? open/i.test(name)) return { n: 60, round };
  if (/the open|open championship|pga championship/i.test(name)) return { n: 70, round };
  if (/zurich/i.test(name)) return { n: 0, round };          // team event: cut is by team, not shown
  return { n: 65, round };
}
// Where the cut falls on the leaderboard: projected while the cut rounds are being played,
// then the real line once ESPN marks players CUT. Returns null when there's nothing to draw.
export function cutLine(ev, rule) {
  if (!ev || !rule || !rule.n) return null;
  const players = ev.players || [];
  if (players.some((p) => p.status === 'cut')) return { kind: 'final' };
  if (ev.state !== 'in' || (ev.period || 1) > rule.round) return null;
  const scored = players.filter((p) => p.status === 'active' && p.toPar != null).sort((a, b) => a.toPar - b.toPar);
  if (scored.length <= rule.n) return null;
  let score = scored[rule.n - 1].toPar;
  if (rule.within) score = Math.max(score, scored[0].toPar + rule.within);
  const making = scored.filter((p) => p.toPar <= score).length;
  return { kind: 'projected', score, making };
}

// MMGW winner(s) for a finished week: the Degen(s) with the lowest MMGW Index (ties split).
// Teams that missed the cut can't win it.
export function mmgwResult(picks, lb, fmt, degens) {
  if (!lb || !lb.players || !lb.players.length || !(picks || []).length) return { winners: [], scores: {} };
  const scores = {};
  for (const d of degens) {
    const m = mmgwFor((picks || []).filter((p) => p.degen === d), lb, fmt);
    scores[d] = m.cut ? null : m.score;
  }
  const vals = Object.values(scores).filter((v) => v != null);
  if (!vals.length) return { winners: [], scores };
  const best = Math.min(...vals);
  return { winners: degens.filter((d) => scores[d] === best), scores, best };
}

// Holes-in-one from the hole-by-hole cards (extractScorecards): one entry per ace, rounds 1–4.
export function holeInOnes(cards) {
  const out = [];
  for (const [key, p] of Object.entries((cards && cards.players) || {})) {
    (p.r || []).forEach((holes, ri) => (holes || []).forEach((cell, hi) => {
      if (cell && Number(cell[0]) === 1 && ri <= 3) out.push({ key, name: p.name, round: ri + 1, hole: hi + 1 });
    }));
  }
  return out.sort((a, b) => a.round - b.round || a.hole - b.hole || a.name.localeCompare(b.name));
}
// HIO payout per Degen by round: $1 in R1 … $4 in R4.
export const hioStake = (round) => (round >= 1 && round <= 4 ? round : 0);
