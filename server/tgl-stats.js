// TGL season stats from tglgolf.com. Each "Full List" stats page carries its whole table in the
// page's __NEXT_DATA__ (props.pageProps.pageData.page.pageContent.stats), so no browser is needed.
// Stats are season totals; per-match numbers come from the difference between the snapshots taken
// before and after each match.
import * as T from '../js/tgl.js';
import { teamFromName } from './tgl-espn.js';

export const TGL_SEASON_ID = 133; // 2027 season on tglgolf.com
const BASE = 'https://tglgolf.com/full-standings';

// [who, stat, sortBy] — one page each.
export const STAT_PAGES = [
  ['team', 'hammersUsage', 'hammersAcceptedCount'],
  ['team', 'hammerResults', 'hammerWinCount'],
  ['team', 'hammersUsedFull', 'hammersUsedCount'],
  ['team', 'hammerPointsFull', 'hammerPointsDifferential'],
  ['team', 'triplesHoles', 'triplesHolePointsWon'],
  ['team', 'singlesHoles', 'singlesHolePointsWon'],
  ['team', 'driverDistance', 'avgDriverTotalYards'],
  ['player', 'totalHoles', 'holePointsWon'],
  ['player', 'triplesHoles', 'triplesHolePointsWon'],
  ['player', 'singlesHoles', 'singlesHolePointsWon'],
  ['player', 'driverDistance', 'avgDriverTotalYards'],
  ['player', 'driverSwingSpeed', 'avgDriverClubSpeedMph'],
  ['player', 'driverBallSpeed', 'avgDriverBallSpeedMph'],
  ['player', 'firConsistencyFull', 'firConsistency'],
  ['player', 'girConsistencyFull', 'girConsistency'],
  ['player', 'scramblingCapabilityFull', 'scramblingCapability'],
  ['player', 'puttEfficiency', 'shortPuttEfficiency'],
];

// Changes whenever the list of pages changes, so the app re-reads the site right away.
export const STATS_VERSION = STAT_PAGES.map((p) => p.join('.')).join('|');

export const pageUrl = (who, stat, sortBy, seasonId = TGL_SEASON_ID) =>
  `${BASE}/${who}?stat=${stat}&scope=regular-season&sortBy=${sortBy}&sortDesc=true&seasonId=${seasonId}&league=tgl`;

// Pull the stats rows out of one page's HTML.
export function readStatsPage(html) {
  const m = String(html).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return [];
  let d;
  try { d = JSON.parse(m[1]); } catch { return []; }
  const rows = (((((d.props || {}).pageProps || {}).pageData || {}).page || {}).pageContent || {}).stats;
  return Array.isArray(rows) ? rows : [];
}

const teamOf = (row) => teamFromName(row.teamName || '') || (row.teamAbbreviation === 'DET' ? 'MOT' : T.teamById(row.teamAbbreviation) ? row.teamAbbreviation : null);
const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

// Merge rows from every page into { teams: {ATL: {id: value}}, players: {pid: {name, team, v}} }.
export function buildSnapshot(pages) {
  const teams = {}, players = {};
  for (const rows of pages) {
    for (const r of rows) {
      const team = teamOf(r);
      if (!team) continue;
      const vals = {}, disp = {};
      for (const v of r.values || []) if (v && v.id) { vals[v.id] = num(v.value); if (v.displayValue != null && v.displayValue !== '-') disp[v.id] = String(v.displayValue); }
      if (r.playerId != null) {
        const p = (players[r.playerId] ||= { name: `${r.playerFirstName || ''} ${r.playerLastName || ''}`.trim(), team, v: {}, d: {} });
        Object.assign(p.v, vals);
        Object.assign(p.d, disp);
      } else {
        Object.assign((teams[team] ||= {}), vals);
      }
    }
  }
  // Handy totals.
  for (const t of Object.values(teams)) {
    t.holesWon = (t.triplesHoleWinCount ?? 0) + (t.singlesHoleWinCount ?? 0);
    t.pointsWon = (t.triplesHolePointsWon ?? 0) + (t.singlesHolePointsWon ?? 0);
    t.holesPlayed = (t.triplesHolesPlayedCount ?? t.triplesHolePlayedCount ?? 0) + (t.singlesHolesPlayedCount ?? t.singlesHolePlayedCount ?? 0);
  }
  for (const p of Object.values(players)) {
    p.v.holesWon = (p.v.triplesHoleWinCount ?? 0) + (p.v.singlesHoleWinCount ?? 0);
  }
  return { teams, players };
}

async function getText(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 GolfDegens (private league app)', Accept: 'text/html' } });
    if (!res.ok) throw new Error(`tglgolf.com ${res.status}`);
    return await res.text();
  } finally { clearTimeout(timer); }
}

export async function fetchSnapshot(seasonId = TGL_SEASON_ID) {
  const pages = [];
  const queue = [...STAT_PAGES];
  const worker = async () => { while (queue.length) { const [w, s, b] = queue.shift(); try { pages.push(readStatsPage(await getText(pageUrl(w, s, b, seasonId)))); } catch (e) { console.warn('TGL stats page failed', s, e.message); } } };
  await Promise.all([worker(), worker(), worker(), worker()]);
  const snap = buildSnapshot(pages);
  if (!Object.keys(snap.teams).length && !Object.keys(snap.players).length) throw new Error('No TGL stats found');
  return snap;
}

// Counting stats only (averages and percentages don't subtract meaningfully).
const isCount = (k) => !/^avg|Efficiency|Capability|Consistency|max/i.test(k);
function diff(cur = {}, prev = {}) {
  const out = {};
  for (const [k, v] of Object.entries(cur)) {
    if (!isCount(k) || typeof v !== 'number') continue;
    const d = v - (typeof prev[k] === 'number' ? prev[k] : 0);
    if (d) out[k] = d;
  }
  return out;
}

// Apply a fresh snapshot: per-match numbers for newly final matches whose stats have landed.
// Returns the updated stats object.
export function applySnapshot(stats, snap, tglState) {
  const st = { season: T.TGL_SEASON, done: {}, matches: {}, prev: null, ...(stats || {}) };
  const prev = st.prev || { teams: {}, players: {} };
  const finals = T.tglMatches(tglState).filter((m) => m.winner && !st.done[m.id]);
  for (const m of finals) {
    const teams = {};
    for (const id of [m.a, m.b]) teams[id] = diff(snap.teams[id], prev.teams[id]);
    const played = Object.values(teams).some((t) => (t.triplesHoleWinCount || 0) + (t.singlesHoleWinCount || 0) + (t.triplesHolePointsWon || 0) + (t.singlesHolePointsWon || 0) + (t.holesPlayed || 0) > 0);
    if (!played) continue; // tglgolf.com hasn't posted this match yet — try again on the next sync
    const players = {};
    for (const [pid, p] of Object.entries(snap.players)) {
      if (p.team !== m.a && p.team !== m.b) continue;
      const d = diff(p.v, (prev.players[pid] || {}).v);
      if (Object.keys(d).length) players[pid] = { name: p.name, team: p.team, ...d };
    }
    st.matches[m.id] = { at: Date.now(), teams, players };
    st.done[m.id] = true;
  }
  st.teams = snap.teams;
  st.players = snap.players;
  st.prev = { teams: snap.teams, players: snap.players };
  st.ts = Date.now();
  st.version = STATS_VERSION;
  return st;
}

// Top scorer(s) in one match: [{name, team, pts}]
export function matchTopScorers(matchStats) {
  const ps = Object.values((matchStats && matchStats.players) || {}).map((p) => ({ name: p.name, team: p.team, pts: p.holePointsWon || 0 })).filter((p) => p.pts > 0);
  const best = Math.max(0, ...ps.map((p) => p.pts));
  return ps.filter((p) => p.pts === best && best > 0);
}
