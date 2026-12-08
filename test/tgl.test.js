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
