// Pulls TGL match results from ESPN (ESPN carries TGL as its own golf "tour").
// The feed is unofficial, so everything is read defensively: team names are matched by keyword,
// and the winner comes from ESPN's winner flag or, once a match is final, the higher score.
import * as T from '../js/tgl.js';

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/golf/tgl/scoreboard';
const KEYWORDS = { ATL: ['atlanta'], BAY: ['bay'], BOS: ['boston'], JUP: ['jupiter'], LA: ['los angeles', 'la golf'], MOT: ['motor city', 'detroit'], NY: ['new york'] };

export function teamFromName(name) {
  const n = String(name || '').toLowerCase();
  for (const [id, words] of Object.entries(KEYWORDS)) if (words.some((w) => n.includes(w))) return id;
  return null;
}
const ymd = (iso) => String(iso).slice(0, 10).replace(/-/g, '');

async function getJSON(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 GolfDegens', Accept: 'application/json' } });
    if (!res.ok) throw new Error(`ESPN TGL ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

// One ESPN event → { date, a, b, winner, final, stage, label }
export function readTglEvent(ev) {
  const comp = (ev.competitions || [])[0] || {};
  const st = (comp.status || ev.status || {}).type || {};
  const final = st.completed === true || st.state === 'post' || /final/i.test(st.name || st.description || '');
  const cs = (comp.competitors || []).map((c) => {
    const name = (c.team && (c.team.displayName || c.team.name || c.team.location)) || (c.athlete && c.athlete.displayName) || c.displayName || c.name || '';
    const raw = c.score && typeof c.score === 'object' ? c.score.displayValue ?? c.score.value : c.score;
    return { team: teamFromName(name), score: raw == null || raw === '' ? null : Number(raw), winner: c.winner === true };
  }).filter((c) => c.team);
  if (cs.length !== 2) return null;
  let winner = (cs.find((c) => c.winner) || {}).team || null;
  if (!winner && final && cs.every((c) => Number.isFinite(c.score)) && cs[0].score !== cs[1].score) winner = cs[0].score > cs[1].score ? cs[0].team : cs[1].team;
  const label = `${ev.name || ''} ${ev.shortName || ''} ${((comp.notes || [])[0] || {}).headline || ''} ${(ev.season && ev.season.slug) || ''}`;
  const stage = /play[- ]?in/i.test(label) ? 'Play-in' : /semi/i.test(label) ? 'Semifinal' : /final/i.test(label) && /match\s*1|game\s*1/i.test(label) ? 'Finals G1'
    : /final/i.test(label) && /match\s*2|game\s*2/i.test(label) ? 'Finals G2' : /final/i.test(label) && /match\s*3|game\s*3/i.test(label) ? 'Finals G3' : null;
  return { id: String(ev.id || ''), date: String(ev.date || comp.date || '').slice(0, 10), a: cs[0].team, b: cs[1].team, sa: cs[0].score, sb: cs[1].score, winner: final ? winner : null, final, stage };
}

// Fetch every TGL event for the season (one range request, falling back to one request per match day).
export async function fetchTglEvents(season = T.TGL_SEASON, onlyDays = null) {
  const from = `${season - 1}1201`, to = `${season}0331`;
  try {
    const d = await getJSON(`${BASE}?dates=${from}-${to}&limit=100`);
    const evs = (d.events || []).map(readTglEvent).filter(Boolean);
    if (evs.length) return evs;
  } catch (e) { console.warn('TGL range fetch failed', e.message); }
  const days = onlyDays && onlyDays.length ? onlyDays : [...new Set(T.TGL_SCHEDULE.map((m) => m.date))];
  const out = [];
  for (const day of days) {
    try { const d = await getJSON(`${BASE}?dates=${ymd(day)}`); out.push(...(d.events || []).map(readTglEvent).filter(Boolean)); } catch {}
  }
  return out;
}

// Merge ESPN results into the TGL state. Commish-entered results always win (s.manual[id]).
// Returns the list of changes made.
export function mergeTglResults(s, events) {
  const changes = [];
  const sameTeams = (m, e) => (m.a === e.a && m.b === e.b) || (m.a === e.b && m.b === e.a);
  const near = (d1, d2) => Math.abs(new Date(d1) - new Date(d2)) <= 2 * 864e5;
  const lastRegular = T.TGL_SCHEDULE[T.TGL_SCHEDULE.length - 1].date;
  for (const e of events) {
    let m = T.TGL_SCHEDULE.find((x) => sameTeams(x, e) && near(s.dates[x.id] || x.date, e.date));
    if (!m) m = (s.playoffs || []).find((x) => x.espnId && x.espnId === e.id);
    if (!m) {
      // A playoff match the Commish added by hand: same teams, same day (or no date yet). Link it to ESPN's match.
      m = (s.playoffs || []).find((x) => !x.espnId && sameTeams(x, e) && (!x.date || x.date === e.date));
      if (m) m.espnId = e.id;
    }
    // Playoff matches ESPN lists after the regular season: add them automatically.
    if (!m && e.date > lastRegular) {
      m = { id: `p${e.id || Date.now().toString(36)}`, espnId: e.id, stage: e.stage || 'Playoff', date: e.date, time: '', tv: '', a: e.a, b: e.b, auto: true };
      s.playoffs.push(m);
      changes.push(`Added ${m.stage}: ${T.teamById(e.a).short} vs ${T.teamById(e.b).short}`);
    }
    if (m && e.final && Number.isFinite(e.sa) && Number.isFinite(e.sb)) {
      // Store the final score in the schedule's team order.
      const sc = m.a === e.a ? [e.sa, e.sb] : [e.sb, e.sa];
      s.scores = s.scores || {};
      if (!s.scores[m.id] || s.scores[m.id][0] !== sc[0] || s.scores[m.id][1] !== sc[1]) s.scores[m.id] = sc;
    }
    if (!m || !e.winner || (s.manual && s.manual[m.id])) continue;
    if (s.results[m.id] !== e.winner) { s.results[m.id] = e.winner; changes.push(`${T.teamById(e.winner).short} won ${m.stage || `match ${m.id.slice(1)}`}`); }
  }
  // SoFi Cup: first team to two Finals wins, unless the Commish set the champion.
  if (!s.championManual) {
    const wins = {};
    for (const m of s.playoffs || []) if (/^Finals/.test(m.stage) && s.results[m.id]) wins[s.results[m.id]] = (wins[s.results[m.id]] || 0) + 1;
    const champ = Object.keys(wins).find((t) => wins[t] >= 2) || null;
    if (champ && s.champion !== champ) { s.champion = champ; changes.push(`${T.teamById(champ).short} won the SoFi Cup`); }
  }
  return changes;
}
