import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../js/tgl.js';

const config = { degens: ['CC', 'GW', 'JR', 'JS', 'MK', 'MM'], tierStakes: { 1: 25 } };
const order = ['MK', 'CC', 'JR', 'GW', 'MM', 'JS'];
const teams = ['LA', 'BOS', 'ATL', 'NY', 'JUP', 'BAY']; // MOT left undrafted

test('draft clock: one round in order, then done; 7 teams in the 2027 schedule', () => {
  assert.equal(T.TGL_TEAMS.length, 7);
  assert.equal(T.TGL_SCHEDULE.length, 14);
  const s = T.tglState({ order, picks: [] });
  assert.deepEqual(T.tglClock(s), { degen: 'MK', pick: 1, of: 6 });
  s.picks = order.map((d, i) => ({ degen: d, team: teams[i] }));
  assert.equal(T.tglClock(s), null);
  assert.equal(T.tglOwners(s).get('MOT'), undefined);
});

test('standings: W/L/points, $ bets only between Degens, SoFi Cup = Tier 1 payout', () => {
  const s = T.tglState({ order, picks: order.map((d, i) => ({ degen: d, team: teams[i] })), stake: 5,
    results: { m1: 'MOT', m2: 'LA', m3: 'NY' } }); // m1 BOS(CC) loses to undrafted MOT; m2 JUP(MM) vs LA(MK); m3 BAY(JS) vs NY(GW)
  let st = T.tglStandings(s, config);
  const r = (team) => st.rows.find((x) => x.team === team);
  assert.deepEqual([r('MOT').w, r('MOT').degen], [1, null]);
  assert.deepEqual([r('BOS').l, r('BOS').matchNet], [1, 0]);       // no bet vs the undrafted team
  assert.deepEqual([r('LA').w, r('LA').pts, r('LA').matchNet], [1, 3, 5]);
  assert.equal(r('JUP').matchNet, -5);
  assert.equal(r('BAY').net, -5);

  s.champion = 'LA';
  st = T.tglStandings(s, config);
  assert.equal(r('LA').champNet, 125);                            // 5 × $25
  assert.equal(st.rows.find((x) => x.team === 'NY').champNet, -25);
  assert.equal(st.rows.reduce((a, x) => a + x.net, 0), 0);        // money always balances

  s.champion = 'MOT';                                               // undrafted champion → no payout
  st = T.tglStandings(s, config);
  assert.equal(st.rows.reduce((a, x) => a + Math.abs(x.champNet), 0), 0);
});

test('playoff matches count for money, not regular-season points', () => {
  const s = T.tglState({ order, picks: order.map((d, i) => ({ degen: d, team: teams[i] })), playoffs: [{ id: 'p1', stage: 'Finals G1', a: 'LA', b: 'NY' }], results: { p1: 'NY' } });
  const st = T.tglStandings(s, config);
  const ny = st.rows.find((x) => x.team === 'NY');
  assert.deepEqual([ny.pts, ny.pw, ny.matchNet], [0, 1, 5]);
});

test('ESPN sync: reads matches, fills results, adds playoffs, crowns champion, never overrides the Commish', async () => {
  const E = await import('../server/tgl-espn.js');
  const ev = (id, date, a, sa, b, sb, opts = {}) => ({ id, date: `${date}T18:00Z`, name: opts.name || `${a} vs. ${b}`, status: { type: { state: opts.live ? 'in' : 'post', completed: !opts.live } },
    competitions: [{ competitors: [{ team: { displayName: a }, score: String(sa), winner: opts.flag === 'a' }, { team: { displayName: b }, score: String(sb), winner: opts.flag === 'b' }] }] });
  assert.equal(E.teamFromName('Motor City Golf Club'), 'MOT');
  assert.equal(E.teamFromName('Los Angeles Golf Club'), 'LA');
  const events = [
    ev('1', '2026-12-27', 'Boston Common Golf', 7, 'Motor City Golf Club', 5),                 // m1: BOS by score
    ev('2', '2026-12-27', 'Los Angeles Golf Club', 3, 'Jupiter Links Golf Club', 3, { flag: 'b' }), // m2: OT, winner flag
    ev('3', '2027-01-03', 'New York Golf Club', 0, 'The Bay Golf Club', 0, { live: true }),     // m3: in progress
    ev('9', '2027-03-22', 'Los Angeles Golf Club', 6, 'New York Golf Club', 4, { name: 'TGL Finals, Match 1' }),
    ev('10', '2027-03-23', 'Los Angeles Golf Club', 5, 'New York Golf Club', 2, { name: 'TGL Finals, Match 2' }),
  ].map(E.readTglEvent);
  assert.deepEqual([events[0].a, events[0].b, events[0].winner], ['BOS', 'MOT', 'BOS']);
  assert.equal(events[1].winner, 'JUP');
  assert.equal(events[2].winner, null);

  const s = T.tglState({ results: { m2: 'LA' }, manual: { m2: true } });
  const changes = E.mergeTglResults(s, events);
  assert.equal(s.results.m1, 'BOS');
  assert.equal(s.results.m2, 'LA');            // Commish's result kept
  assert.equal(s.results.m3, undefined);
  assert.equal(s.playoffs.length, 2);
  assert.deepEqual(s.playoffs.map((p) => p.stage), ['Finals G1', 'Finals G2']);
  assert.equal(s.champion, 'LA');
  assert.ok(changes.length >= 4);
  assert.deepEqual(E.mergeTglResults(s, events), []);   // second run: nothing new
});

test('final alerts: winner and loser Degens each get one, with score and bet; never twice', async () => {
  const order = ['MK', 'CC', 'JR', 'GW', 'MM', 'JS'];
  const teams = ['LA', 'BOS', 'ATL', 'NY', 'JUP', 'BAY'];
  const s = T.tglState({ order, picks: order.map((d, i) => ({ degen: d, team: teams[i] })), stake: 5,
    results: { m1: 'BOS', m2: 'LA' }, scores: { m1: [7, 5], m2: [3, 4] } });
  const a = T.finalAlerts(s);
  const m1 = a.filter((x) => x.id === 'm1' && x.degen);   // BOS (CC) vs undrafted MOT: only CC, no bet
  assert.deepEqual(m1.map((x) => x.degen), ['CC']);
  assert.equal(m1[0].payload.body, 'Boston Common beat Motor City 7–5.');
  const m2 = a.filter((x) => x.id === 'm2' && x.degen);   // JUP (MM) 3 – LA (MK) 4
  assert.deepEqual(m2.map((x) => [x.degen, x.payload.title]), [['MK', 'TGL final: you won 🏆'], ['MM', 'TGL final: you lost']]);
  assert.equal(m2[0].payload.body, 'Los Angeles beat Jupiter Links 4–3. +$5 from MM.');
  s.alerted = { m1: true, m2: true };
  assert.deepEqual(T.finalAlerts(s), []);
});

test('TGL stats: read pages, merge teams/players, per-match numbers from snapshot differences', async () => {
  const S = await import('../server/tgl-stats.js');
  const page = (rows) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { pageData: { page: { pageContent: { stats: rows } } } } } })}</script></html>`;
  const v = (o) => Object.entries(o).map(([id, value]) => ({ id, value, displayValue: String(value), rank: '1' }));
  const p1 = page([
    { playerId: 126, playerFirstName: 'Jackson', playerLastName: 'Koivun', teamName: 'Motor City Golf Club', teamAbbreviation: 'DET', values: v({ holesPlayedCount: 9, holePointsWon: 8 }) },
    { playerId: 7, playerFirstName: 'Rory', playerLastName: 'McIlroy', teamName: 'Boston Common Golf', teamAbbreviation: 'BOS', values: v({ holesPlayedCount: 9, holePointsWon: 3 }) },
  ]);
  const p2 = page([
    { teamName: 'Motor City Golf Club', teamAbbreviation: 'DET', values: v({ triplesHoleWinCount: 5, triplesHolePointsWon: 6, singlesHoleWinCount: 1, singlesHolePointsWon: 1, hammerWinCount: 2 }) },
    { teamName: 'Boston Common Golf', teamAbbreviation: 'BOS', values: v({ triplesHoleWinCount: 2, triplesHolePointsWon: 3, singlesHoleWinCount: 1, singlesHolePointsWon: 2 }) },
  ]);
  assert.equal(S.readStatsPage(p1).length, 2);
  assert.deepEqual(S.readStatsPage('<html>no data</html>'), []);
  const snap = S.buildSnapshot([S.readStatsPage(p1), S.readStatsPage(p2)]);
  assert.deepEqual([snap.teams.MOT.holesWon, snap.teams.MOT.pointsWon, snap.players[126].team], [6, 7, 'MOT']);

  // m1 = BOS vs MOT, final. First snapshot gives the whole match.
  const tgl = T.tglState({ results: { m1: 'MOT' } });
  let st = S.applySnapshot({}, snap, tgl);
  assert.equal(st.matches.m1.players[126].holePointsWon, 8);
  assert.deepEqual(S.matchTopScorers(st.matches.m1).map((x) => x.name), ['Jackson Koivun']);

  // Next match for MOT: only the new points count.
  const snap2 = S.buildSnapshot([S.readStatsPage(p1.replace('"value":8', '"value":11')), S.readStatsPage(p2.replace('"value":5', '"value":8'))]);
  tgl.results.m6 = 'MOT'; // m6 = MOT vs JUP
  st = S.applySnapshot(st, snap2, tgl);
  assert.equal(st.matches.m6.players[126].holePointsWon, 3);
  assert.equal(st.matches.m1.players[126].holePointsWon, 8);   // unchanged

  // A final whose stats haven't posted yet waits for the next sync.
  tgl.results.m2 = 'LA';
  st = S.applySnapshot(st, snap2, tgl);
  assert.equal(st.done.m2, undefined);
});

test('TGL stats version changes with the page list (forces a re-read when columns are added)', async () => {
  const S = await import('../server/tgl-stats.js');
  assert.ok(S.STATS_VERSION.includes('player.driverSwingSpeed.avgDriverClubSpeedMph'));
  assert.ok(S.STATS_VERSION.includes('player.driverBallSpeed.avgDriverBallSpeedMph'));
  const st = S.applySnapshot({}, { teams: {}, players: {} }, T.tglState({}));
  assert.equal(st.version, S.STATS_VERSION);
});
