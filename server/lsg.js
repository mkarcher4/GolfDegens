// Pulls golfer skill ratings from Losing Strokes Gained's All Stats page, at most once a day,
// and keeps the last good copy in the store so the app still works if the site is down.
import * as store from './store.js';
import { LSG_URL, parseLsgAllStats, withPercentiles } from '../js/skills.js';

const KEY = 'gd:skills';
const DAY = 24 * 60 * 60 * 1000;
const RETRY = 60 * 60 * 1000; // after a failed pull, wait an hour before trying again

async function fetchHtml() {
  if (process.env.MOCK_LSG) {
    const fs = await import('node:fs/promises');
    return fs.readFile(new URL('../test/fixtures/lsg-all-stats.html', import.meta.url), 'utf8');
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(LSG_URL, { signal: ctl.signal, headers: { 'User-Agent': 'GolfDegens/1.0 (private 6-person league app; one request per day)', Accept: 'text/html' } });
    if (!res.ok) throw new Error(`Losing Strokes Gained ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Returns { ts, players, ranked, found, error? } — cached for a day.
export async function getSkills({ force = false } = {}) {
  const cached = await store.get(KEY);
  const fresh = cached && Date.now() - cached.ts < (cached.players && cached.players.length ? DAY : RETRY);
  if (cached && fresh && !force) return cached;
  try {
    const parsed = parseLsgAllStats(await fetchHtml());
    if (parsed.players.length < 20) throw new Error(`Only ${parsed.players.length} golfers found (columns: ${parsed.headers.slice(0, 12).join(', ') || 'none'})`);
    const { players, ranked } = withPercentiles(parsed.players);
    const out = { ts: Date.now(), players, ranked, found: Object.keys(parsed.found) };
    await store.set(KEY, out);
    return out;
  } catch (e) {
    console.warn('LSG skills pull failed:', e.message);
    // Keep serving the last good copy; remember the failure so we don't retry on every request.
    const keep = cached && cached.players && cached.players.length ? { ...cached, error: e.message, ts: cached.ts } : { ts: Date.now(), players: [], ranked: 0, found: [], error: e.message };
    if (!(cached && cached.players && cached.players.length)) await store.set(KEY, keep);
    return keep;
  }
}
