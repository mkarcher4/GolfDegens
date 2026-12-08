import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as S from '../js/skills.js';

const html = fs.readFileSync(new URL('./fixtures/lsg-all-stats.html', import.meta.url), 'utf8');

test('parses the All Stats table: columns, values, slugs, missing values', () => {
  const p = S.parseLsgAllStats(html);
  assert.equal(p.players.length, 60);
  for (const f of ['name', 'lsg', 'ott', 'app', 'arg', 'putt']) assert.ok(p.found[f], f);
  const s = p.players.find((x) => x.name === 'Scottie Scheffler');
  assert.deepEqual([s.lsg, s.ott, s.app, s.arg, s.putt, s.sgPutt, s.slug], [108.7, 102.3, 104.6, 104.9, 106.8, 0.58, 'scheffler-scottie']);
  assert.equal(p.players.find((x) => x.name === 'Rickie Fowler').putt, null);
});

test('percentiles, LSG+ rank, name matching and links', () => {
  const { players, ranked } = S.withPercentiles(S.parseLsgAllStats(html).players);
  assert.equal(ranked, 60);
  const idx = S.skillIndex(players);
  const s = S.findSkill(idx, 'Scottie Scheffler');
  assert.equal(s.lsgRank, 1);
  assert.equal(s.pct.lsg, 100);
  assert.ok(s.pct.putt >= 0 && s.pct.putt <= 100);
  assert.equal(S.findSkill(idx, 'Byeong Hun An').name, 'Byeong-Hun An');   // hyphen
  assert.equal(S.findSkill(idx, 'Ludvig Åberg').name, 'Ludvig Åberg');     // &Aring; decoded
  assert.equal(S.findSkill(idx, 'Nobody Here'), null);
  assert.equal(S.lsgPlayerUrl(s), 'https://www.losingstrokesgained.com/player/scheffler-scottie');
  assert.equal(S.lsgPlayerUrl({ name: 'Tom Kim' }), 'https://www.losingstrokesgained.com/player/kim-tom');
});

test('no table → nothing found (app hides the card instead of breaking)', () => {
  assert.deepEqual(S.parseLsgAllStats('<html><body>Maintenance</body></html>').players, []);
});
