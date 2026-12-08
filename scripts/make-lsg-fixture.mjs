// Builds test/fixtures/lsg-all-stats.html: a stand-in for losingstrokesgained.com/all-stats
// (same column layout, made-up values) for tests and MOCK_LSG=1 local runs.
import fs from 'node:fs';
import { mockScoreboard } from './mock-espn.js';

const names = mockScoreboard({ stage: 'r2' }).events[0].competitions[0].competitors.map((c) => c.athlete.displayName)
  .map((n) => (n === 'Byeong Hun An' ? 'Byeong-Hun An' : n === 'Ludvig Åberg' ? 'Ludvig &Aring;berg' : n));
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const v = (base, spread) => (base + (rnd() - 0.5) * spread).toFixed(1);
const heads = ['Rank', 'Player', 'Tee shots', 'Stuff+ n', 'LSG+', 'Stuff+', 'vs Field', 'Fairway%', 'Ball spd', 'Total distance', 'Approach+', 'Stuff+', 'Control+', 'Ball Striking+', 'ARG+', 'SG: ARG/rd', 'Putt+', 'SG: Putt/rd', 'Burn%'];
const rows = names.map((n, i) => {
  const slug = n.toLowerCase().replace(/&aring;/g, 'a').replace(/[^a-z ]/g, '').split(' ').reverse().join('-');
  const isScottie = n === 'Scottie Scheffler';
  const r = isScottie
    ? ['108.7', '102.3', '+1.2', '61.0', '175.4', '305', '104.6', '102.3', '104.0', '106.0', '104.9', '+0.28', '106.8', '+0.58', '57.5']
    : [v(100, 12), v(100, 8), '+0.0', v(60, 12), v(172, 10), String(Math.round(290 + rnd() * 30)), v(100, 8), v(100, 8), v(100, 8), v(100, 8), v(100, 8), (rnd() - 0.5).toFixed(2).replace(/^(?!-)/, '+'), v(100, 10), (rnd() - 0.5).toFixed(2).replace(/^(?!-)/, '+'), v(55, 10)];
  if (n === 'Rickie Fowler') r[12] = '—'; // missing value
  return `<tr><td>${i + 1}</td><td><a href="/player/${slug}">${n}</a></td><td>${200 + i}</td><td>${150 + i}</td>${r.map((x) => `<td>${x.replace('-', '&minus;')}</td>`).join('')}</tr>`;
});
const html = `<!doctype html><html><body><h1>All Stats</h1><table class="stats"><thead><tr>${heads.map((h) => `<th>${h} <span>⇅</span></th>`).join('')}</tr></thead><tbody>${rows.join('\n')}</tbody></table></body></html>`;
fs.writeFileSync(new URL('../test/fixtures/lsg-all-stats.html', import.meta.url), html);
console.log(`wrote ${names.length} golfers`);
