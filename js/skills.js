// Golfer skill data from Losing Strokes Gained (losingstrokesgained.com/all-stats).
// The server reads the All Stats table once a day; the app shows it on a golfer's skill card.
// Shared by server and browser: no DOM, no dependencies.
import { nameKey } from './league.js';

export const LSG_URL = 'https://www.losingstrokesgained.com/all-stats';
export const LSG_SITE = 'https://www.losingstrokesgained.com';

// The four skill areas on the card, plus the overall rating.
export const SKILL_AREAS = [
  ['ott', 'Off the Tee'],
  ['app', 'Approach'],
  ['arg', 'Around the Green'],
  ['putt', 'Putting'],
];
// Extra numbers shown under the bars when the site has them.
export const SKILL_FACTS = [
  ['ballSpd', 'Ball speed', (v) => `${v.toFixed(1)} mph`],
  ['dist', 'Drive distance', (v) => `${Math.round(v)} yds`],
  ['fwy', 'Fairways', (v) => `${v.toFixed(1)}%`],
  ['sgArg', 'SG Short game / rd', (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`],
  ['sgPutt', 'SG Putting / rd', (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`],
];

// Column header (lowercased, spaces/arrows stripped) → our field. Stuff+ appears twice on the page:
// the first is driving (Off the Tee), the second is approach.
const HEADERS = {
  player: 'name',
  'lsg+': 'lsg',
  'stuff+(ott)': 'ott', 'approach+': 'app', 'arg+': 'arg', 'putt+': 'putt',
  'ballstriking+': 'bs',
  ballspd: 'ballSpd', ballspeed: 'ballSpd',
  totaldistance: 'dist',
  'fairway%': 'fwy',
  'sg:arg/rd': 'sgArg', 'sgarg/rd': 'sgArg',
  'sg:putt/rd': 'sgPutt', 'sgputt/rd': 'sgPutt',
  teeshots: 'teeShots',
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', minus: '-', ndash: '-', mdash: '—', plus: '+' };
const ACCENT = { acute: '\u0301', grave: '\u0300', circ: '\u0302', uml: '\u0308', tilde: '\u0303', ring: '\u030A', cedil: '\u0327', slash: '\u0338' };
function decode(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([A-Za-z])(acute|grave|circ|uml|tilde|ring|cedil|slash);/g, (m, l, k) => (ACCENT[k] ? `${l}${ACCENT[k]}`.normalize('NFC') : m))
    .replace(/&(aelig|AElig|szlig);/g, (m, n) => ({ aelig: 'æ', AElig: 'Æ', szlig: 'ß' })[n])
    .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENTITIES ? ENTITIES[n.toLowerCase()] : m));
}
const text = (html) => decode(String(html).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const headKey = (h) => text(h).toLowerCase().replace(/[⇅▲▼↑↓]/g, '').replace(/\s+/g, '');
function num(s) {
  const t = String(s).replace(/[−–]/g, '-').replace(/[,%]/g, '').replace(/[^\d.+-]/g, '');
  if (!t || t === '-' || t === '+') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
const cells = (rowHtml, tag) => [...rowHtml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi'))].map((m) => m[1]);

// Read the All Stats table. Returns { players: [{ name, slug, lsg, ott, app, arg, putt, … }], headers, found }.
export function parseLsgAllStats(html) {
  const tables = [...String(html).matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((m) => m[0]);
  const table = tables.find((t) => /LSG\+/i.test(t) && /Putt\+/i.test(t)) || tables.find((t) => /LSG\+/i.test(t));
  if (!table) return { players: [], headers: [], found: {} };

  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  const headRow = rows.find((r) => /<th\b/i.test(r)) || '';
  const headers = cells(headRow, 'th').map(headKey);
  // Map each column to a field; the first plain "Stuff+" is driving, the next is approach.
  let stuffSeen = 0;
  const fields = headers.map((h) => {
    if (h === 'stuff+') return ++stuffSeen === 1 ? 'ott' : 'appStuff';
    if (h === 'stuff+(app)') return 'appStuff';
    return HEADERS[h] || null;
  });
  const found = Object.fromEntries(fields.filter(Boolean).map((f) => [f, true]));

  const players = [];
  for (const r of rows) {
    if (r === headRow || !/<td\b/i.test(r)) continue;
    const tds = cells(r, 'td');
    const p = {};
    tds.forEach((html, i) => {
      const f = fields[i];
      if (!f) return;
      if (f === 'name') {
        p.name = text(html);
        const slug = html.match(/href="[^"]*\/player\/([^"/?#]+)/i);
        if (slug) p.slug = slug[1];
      } else p[f] = num(text(html));
    });
    if (p.name) players.push(p);
  }
  return { players, headers, found };
}

// Percentile (0–100) of each skill among every player with a value, plus the LSG+ rank.
export function withPercentiles(players) {
  const out = players.map((p) => ({ ...p, pct: {} }));
  for (const f of ['lsg', 'ott', 'app', 'arg', 'putt']) {
    const vals = out.map((p) => p[f]).filter((v) => v != null).sort((a, b) => a - b);
    const n = vals.length;
    if (!n) continue;
    for (const p of out) {
      if (p[f] == null) continue;
      const below = vals.filter((v) => v < p[f]).length;
      const same = vals.filter((v) => v === p[f]).length;
      p.pct[f] = n === 1 ? 100 : Math.round((100 * (below + (same - 1) / 2)) / (n - 1));
    }
  }
  const ranked = out.filter((p) => p.lsg != null).sort((a, b) => b.lsg - a.lsg);
  ranked.forEach((p, i) => { p.lsgRank = i && ranked[i - 1].lsg === p.lsg ? ranked[i - 1].lsgRank : i + 1; });
  return { players: out, ranked: ranked.length };
}

// Rank (1 = best) and count for each extra stat, so the card can show "12/180". Higher is better for all five.
export function factRanks(players) {
  for (const [f] of SKILL_FACTS) {
    const has = players.filter((p) => p[f] != null).sort((a, b) => b[f] - a[f]);
    has.forEach((p, i) => {
      p.rk = p.rk || {};
      p.rk[f] = { rank: i && has[i - 1][f] === p[f] ? has[i - 1].rk[f].rank : i + 1, of: has.length };
    });
  }
  return players;
}

// Index by name key, with a "last name + first initial" fallback for spelling differences
// (e.g. "Byeong Hun An" vs "Byeong-Hun An", "Matt" vs "Matthew").
export function skillIndex(players) {
  factRanks(players || []);
  const byKey = new Map(), byShort = new Map();
  for (const p of players || []) {
    const k = nameKey(p.name);
    byKey.set(k, p);
    const sk = shortKey(k);
    byShort.set(sk, byShort.has(sk) ? null : p); // ambiguous → no fallback
  }
  return { byKey, byShort };
}
function shortKey(k) {
  const w = k.split(' ').filter(Boolean);
  return w.length > 1 ? `${w[w.length - 1]} ${w[0][0]}` : k;
}
export function findSkill(index, name) {
  if (!index || !name) return null;
  const k = nameKey(name);
  return index.byKey.get(k) || index.byShort.get(shortKey(k)) || null;
}

// Link to the golfer's page on the site (its slugs are surname-firstname).
export function lsgPlayerUrl(p) {
  if (p && p.slug) return `${LSG_SITE}/player/${p.slug}`;
  const w = nameKey(p && p.name).split(' ').filter(Boolean);
  return w.length > 1 ? `${LSG_SITE}/player/${w.slice(1).join('-')}-${w[0]}` : LSG_SITE;
}
