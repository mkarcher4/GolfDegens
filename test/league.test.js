import test from 'node:test';
import assert from 'node:assert/strict';
import scheduleRows from '../js/schedule-data.js';
import * as L from '../js/league.js';
import { mockScoreboard } from '../scripts/mock-espn.js';

const schedule = L.parseSchedule(scheduleRows, 2027);
const cfg = L.DEFAULT_CONFIG;

test('schedule parses dates, tiers, formats', () => {
  assert.equal(schedule.length, 33);
  const amex = schedule.find((t) => t.week === 1);
  assert.deepEqual([amex.start, amex.end], ['2027-01-18', '2027-01-24']);
  const masters = schedule.find((t) => t.name === 'Masters Tournament');
  assert.equal(masters.tag, 'Major');
  assert.equal(masters.format.rounds, 8);
  assert.equal(masters.format.mmgwCount, 5);
  const players = schedule.find((t) => /PLAYERS/.test(t.name));
  assert.equal(players.format.rounds, 8);
  const tc = schedule.find((t) => t.name === 'TOUR Championship');
  assert.deepEqual([tc.format.rounds, tc.format.dfl, tc.format.mmgwCount], [4, true, 4]);
  const apr = schedule.find((t) => t.dateLabel === 'March 29-April 4');
  assert.deepEqual([apr.start, apr.end], ['2027-03-29', '2027-04-04']);
  const aug = schedule.find((t) => t.dateLabel === 'July 26-Aug. 1');
  assert.deepEqual([aug.start, aug.end], ['2027-07-26', '2027-08-01']);
  assert.equal(schedule.find((t) => t.name === 'Valero Texas Open').format.rounds, 6);
  for (const t of schedule) assert.ok(t.start && t.end, t.dateLabel);
});

test('current week selection', () => {
  assert.equal(L.currentWeek(schedule, '2026-11-19'), 33); // Hero is next up
  assert.equal(L.currentWeek(schedule, '2027-02-10'), 4);
  assert.equal(L.currentWeek(schedule, '2027-12-01'), 32);
});

test('snake order incl. DFL round', () => {
  const order = ['MK', 'CC', 'GW', 'JR', 'JS', 'MM'];
  const seq = L.snakeSequence(order, { rounds: 4, dfl: true });
  assert.equal(seq.length, 30);
  assert.equal(seq[5].degen, 'MM');
  assert.equal(seq[6].degen, 'MM');
  assert.equal(seq[11].degen, 'MK');
  assert.equal(seq[24].round, 5);
  assert.ok(seq[24].dfl);
  assert.equal(seq[24].degen, 'MK');
});

test('odds paste parsing', () => {
  const txt = 'Scottie Scheffler +450\nRory McIlroy\n+800\nLudvig Åberg\t1400\nJ.J. Spaun -110\nWINNER\n';
  const o = L.parseOddsText(txt);
  assert.deepEqual(o.map((x) => [x.name, x.odds]), [['Scottie Scheffler', 450], ['Rory McIlroy', 800], ['Ludvig Åberg', 1400], ['J.J. Spaun', -110]]);
  assert.equal(L.nameKey('Ludvig Åberg'), L.nameKey('Ludvig Aberg'));
  assert.equal(L.nameKey('Nicolai Højgaard'), 'nicolai hojgaard');
});

test('ESPN normalizer: live round 3 with and without status objects', () => {
  for (const withStatus of [true, false]) {
    const ev = L.normalizeEspnEvent(L.matchEspnEvent(mockScoreboard({ stage: 'r3', withStatus }).events, 'The American Express'));
    assert.equal(ev.name, 'The American Express');
    assert.equal(ev.period, 3);
    const cut = ev.players.filter((p) => p.status === 'cut');
    assert.equal(cut.length, 21, `withStatus=${withStatus}`);
    const live = ev.players.find((p) => p.status === 'active' && p.rounds[2].started);
    assert.ok(/^\d+$/.test(live.thru));
    const notStarted = ev.players.find((p) => p.status === 'active' && !p.rounds[2].started);
    assert.ok(notStarted.thru.includes(':'), notStarted.thru);
    assert.equal(ev.players[0].posNum, 1);
  }
});

test('results: FRL solo, FRL tie, winner, DFL', () => {
  const r2 = L.normalizeEspnEvent(mockScoreboard({ stage: 'r2' }).events[0]);
  const res = L.computeResults(r2, { dfl: false });
  assert.ok(res.frlFinal);
  assert.deepEqual(res.frlLeaders.map((p) => p.name), ['Collin Morikawa']);
  const tie = L.computeResults(L.normalizeEspnEvent(mockScoreboard({ stage: 'r2', frlTie: true }).events[0]), {});
  assert.deepEqual(tie.frlLeaders.map((p) => p.name).sort(), ['Collin Morikawa', 'Gary Woodland']);
  const fin = L.normalizeEspnEvent(mockScoreboard({ stage: 'final' }).events[0]);
  const fr = L.computeResults(fin, { dfl: true });
  assert.ok(fr.final);
  assert.equal(fr.winner.name, fin.players[0].name);
  assert.ok(fr.dfl.length >= 1);
  const r1 = L.computeResults(L.normalizeEspnEvent(mockScoreboard({ stage: 'r1' }).events[0]), {});
  assert.equal(r1.frlFinal, false);
});

test('MMGW best 4 of 6, CUT when fewer than 4 alive', () => {
  const lb = { state: 'in', period: 3, players: [
    ...[-7, -5, -5, -3, -2, -1].map((s, i) => ({ id: `a${i}`, key: `a${i}`, name: `a${i}`, toPar: s, status: 'active' })),
    ...[-4, 2].map((s, i) => ({ id: `b${i}`, key: `b${i}`, name: `b${i}`, toPar: s, status: 'active' })),
    ...[3, 4, 5, 6].map((s, i) => ({ id: `c${i}`, key: `c${i}`, name: `c${i}`, toPar: s, status: 'cut' })),
  ] };
  const picks = (ids) => ids.map((id) => ({ golfer: { id, name: id } }));
  const fmt = { mmgwCount: 4 };
  assert.equal(L.mmgwFor(picks(['a0', 'a1', 'a2', 'a3', 'a4', 'a5']), lb, fmt).score, -20);
  assert.equal(L.mmgwFor(picks(['b0', 'b1', 'c0', 'c1', 'c2', 'c3']), lb, fmt).cut, true);
  assert.equal(L.mmgwFor(picks(['a0', 'b0', 'b1', 'a1', 'c0', 'c1']), lb, fmt).score, -14);
});

test('season money: wins, undrafted winner, FRL rollover and split, DFL', () => {
  const degens = cfg.degens;
  const wk = (n) => schedule.find((x) => x.week === n);
  const t = [wk(6), wk(4), wk(5)].map((x, i) => ({ ...x, week: i + 1 })).concat(schedule.find((x) => x.name === 'TOUR Championship'));
  const mkPicks = (pairs) => pairs.map(([degen, name], i) => ({ pick: i + 1, degen, golfer: { name } }));
  const records = {
    // Week 1 (tier 3, $15): MK drafted winner A; FRL leader undrafted -> rolls to $6
    1: { picks: mkPicks([['MK', 'Alpha'], ['CC', 'Bravo']]), result: { final: true, winner: { name: 'Alpha', key: 'alpha' }, frlFinal: true, frlLeaders: [{ name: 'Zed', key: 'zed' }] } },
    // Week 2 (tier 2, $20): winner undrafted -> no money; FRL $6 tie between CC and GW golfers
    2: { picks: mkPicks([['CC', 'Cat'], ['GW', 'Dog']]), result: { final: true, winner: { name: 'Nobody', key: 'nobody' }, frlFinal: true, frlLeaders: [{ name: 'Cat', key: 'cat' }, { name: 'Dog', key: 'dog' }] } },
    // Week 3 (tier 2, $20): commissioner override winner = Echo (JR)
    3: { picks: mkPicks([['JR', 'Echo']]), override: { winner: 'Echo', frl: 'none' } },
  };
  const tc = t[3];
  records[tc.week] = {
    picks: [...mkPicks([['MM', 'Fox']]), { pick: 25, degen: 'JS', dfl: true, golfer: { name: 'Last Guy' } }],
    result: { final: true, winner: { name: 'Fox', key: 'fox' }, frlFinal: false, dfl: [{ name: 'Last Guy', key: 'last guy' }] },
  };
  const s = L.computeSeason(t, records, cfg);
  const by = Object.fromEntries(s.standings.map((r) => [r.degen, r]));
  assert.equal(by.MK.wins, 1);
  assert.equal(by.MK.winnings, 75);
  assert.equal(s.weeks[0].frlRolled, true);
  assert.equal(s.weeks[1].frlStake, 6);
  assert.equal(s.weeks[1].winnerDegen, 'Undrafted');
  // FRL split: pool 36, each gets 18, net +12
  assert.equal(by.CC.frls, 1);
  assert.equal(by.GW.frls, 1);
  assert.equal(by.CC.winnings, 12);
  // week 3 override FRL none -> rolls again from 5 (reset after week 2) to 6
  assert.equal(s.weeks[2].frlStake, 5);
  assert.equal(by.JR.winnings, 100);
  assert.equal(s.weeks[3].frlStake, 6);
  // Tour Championship tier 1 $30 -> 150; DFL $5 -> 25
  assert.equal(by.MM.winnings, 150);
  assert.equal(by.JS.winnings, 25);
  assert.equal(by.JS.dfls, 1);
  // money balances to zero
  assert.equal(s.standings.reduce((a, r) => a + r.net, 0), 0);
  assert.equal(degens.length, 6);
});

test('draft order upload formats', () => {
  const order = ['MK', 'CC', 'GW', 'JR', 'JS', 'MM'];
  const a = L.parseDraftOrders({ 1: order, 'WM Phoenix Open': order, 'Masters Tournament #': order }, schedule, cfg.degens);
  assert.deepEqual(Object.keys(a.orders).map(Number).sort((x, y) => x - y), [1, 4, 12]);
  const b = L.parseDraftOrders([{ week: 2, order }, { tournament: 'Bogus Open', order }, { week: 3, order: ['MK'] }], schedule, cfg.degens);
  assert.deepEqual(Object.keys(b.orders), ['2']);
  assert.equal(b.errors.length, 2);
});

test('FRL compares to par, not strokes (two-course events)', () => {
  const mk = (name, strokes, toPar) => ({ name, key: L.nameKey(name), id: name, status: 'active', toPar, order: 1,
    rounds: [{ strokes, toPar, holes: 18, started: true }, { strokes: null, toPar: null, holes: 0 }, {}, {}] });
  const lb = { state: 'in', period: 2, players: [mk('Jesper Svensson', 64, -8), mk('Michael Thorbjornsen', 64, -6), mk('Max Greyserman', 65, -7)] };
  const r = L.computeResults(lb, {});
  assert.deepEqual(r.frlLeaders.map((p) => p.name), ['Jesper Svensson']);
});

test('multi-course weeks have no FRL and carry the pot unchanged', () => {
  const [amex, sentry, pebble, phx] = [1, 2, 3, 4].map((n) => schedule.find((x) => x.week === n));
  assert.ok(amex.multiCourse && sentry.multiCourse && pebble.multiCourse);
  assert.ok(!phx.multiCourse);
  assert.ok(!schedule.find((t) => t.name === 'U.S. Open').multiCourse);
  const pk = (d, n) => [{ pick: 1, degen: d, golfer: { name: n } }];
  const fin = (w, f) => ({ final: true, winner: { name: w, key: L.nameKey(w) }, frlFinal: true, frlLeaders: [{ name: f, key: L.nameKey(f) }] });
  const t = [phx, amex, { ...phx, week: 99 }];
  const records = {
    4: { picks: pk('MK', 'A'), result: fin('A', 'Nobody') },        // undrafted FRL -> $5 rolls to $6
    1: { picks: pk('MK', 'A'), result: fin('A', 'A') },             // multi-course: FRL ignored, $6 stays
    99: { picks: pk('CC', 'B'), result: fin('B', 'B') },            // CC wins FRL at $6
  };
  const s = L.computeSeason(t, records, cfg);
  assert.equal(s.weeks[1].noFrl, true);
  assert.equal(s.weeks[1].frlStake, 6);
  assert.equal(s.weeks[2].frlStake, 6);
  const by = Object.fromEntries(s.standings.map((r) => [r.degen, r]));
  assert.equal(by.MK.frls, 0);
  assert.equal(by.CC.frls, 1);
  assert.equal(by.CC.winnings, 100 + 30);
  // commissioner can force FRL on/off
  assert.equal(L.frlActive(amex, { frl: 'on' }), true);
  assert.equal(L.frlActive(phx, { frl: 'off' }), false);
});

test('WD detection: ESPN flag, score text, and no-round-1 fallback', () => {
  const ls = (n, toPar) => ({ period: 1, value: 72 + toPar, displayValue: L.fmtToPar(toPar), linescores: Array.from({ length: n }, (_, i) => ({ period: i + 1, value: 4 })) });
  const c = (id, name, extra) => ({ id, sortOrder: Number(id), athlete: { id, displayName: name }, score: '-3', linescores: [ls(18, -3), { period: 2, value: 34, displayValue: '-1', linescores: Array.from({ length: 9 }, (_, i) => ({ period: i + 1, value: 4 })) }], ...extra });
  const ev = { id: '1', name: 'RSM', competitions: [{ status: { period: 2, type: { state: 'in' } }, competitors: [
    c('1', 'Leader Guy', {}),
    { id: '2', sortOrder: 2, athlete: { id: '2', displayName: 'Cameron Champ' }, score: 'E', linescores: [] },             // screenshot case
    c('3', 'Flagged Out', { status: { type: { name: 'STATUS_WITHDRAWN' } } }),
    c('4', 'Score Says WD', { score: 'WD' }),
    c('5', 'Second Guy', {}),
    { id: '6', sortOrder: 6, athlete: { id: '6', displayName: 'Late Starter' }, score: 'E', linescores: [{ period: 1, value: 0, displayValue: '-', teeTime: '2026-11-20T18:00:00Z', linescores: [] }] },
  ] }] };
  const n = L.normalizeEspnEvent(ev);
  const by = Object.fromEntries(n.players.map((p) => [p.name, p]));
  assert.equal(by['Cameron Champ'].status, 'wd');
  assert.equal(by['Cameron Champ'].pos, 'WD');
  assert.equal(by['Cameron Champ'].toPar, null);
  assert.equal(by['Flagged Out'].status, 'wd');
  assert.equal(by['Score Says WD'].status, 'wd');
  assert.equal(by['Late Starter'].status, 'active'); // has a tee time: suspended/late, not WD
  assert.equal(by['Leader Guy'].status, 'active');
  assert.deepEqual(n.players.slice(-3).map((p) => p.status), ['wd', 'wd', 'wd']); // sorted to the bottom
  // MMGW ignores WDs
  const picks = ['Leader Guy', 'Cameron Champ', 'Flagged Out', 'Second Guy', 'Late Starter', 'Score Says WD'].map((name) => ({ golfer: { name } }));
  const m = L.mmgwFor(picks, n, { mmgwCount: 4 });
  assert.equal(m.cut, true); // 3 of 6 out -> can't reach 4 -> CUT
  // Commissioner WD override
  const patched = L.applyManualWd(n.players, ['Second Guy']);
  const sg = patched.find((p) => p.name === 'Second Guy');
  assert.equal(sg.status, 'wd');
  assert.equal(sg.pos, 'WD');
  assert.equal(patched[patched.length - 1].status, 'wd');
  assert.equal(n.players.find((p) => p.name === 'Second Guy').status, 'active'); // original untouched
});

test('end of a day is not the end of the tournament', () => {
  const base = mockScoreboard({ stage: 'r2' }).events[0];
  const withStatus = (status) => ({ ...base, competitions: [{ ...base.competitions[0], status }] });
  // ESPN's end-of-day status: state "post", completed true, "Round 2 - Play Complete"
  const day = L.normalizeEspnEvent(withStatus({ period: 2, type: { name: 'STATUS_PLAY_COMPLETE', state: 'post', completed: true, shortDetail: 'Round 2 - Play Complete' } }));
  assert.equal(day.state, 'in');
  assert.equal(day.complete, false);
  const r = L.computeResults(day, {});
  assert.equal(r.final, false);
  assert.equal(r.winner, null);
  assert.ok(r.frlFinal); // FRL is still settled after round 1
  // Even a "completed" flag without Play Complete text doesn't end it before round 4
  assert.equal(L.normalizeEspnEvent(withStatus({ period: 3, type: { state: 'post', completed: true, shortDetail: 'Round 3' } })).complete, false);
  // Round 4 play complete (e.g. playoff pending) is not final either
  assert.equal(L.normalizeEspnEvent(withStatus({ period: 4, type: { name: 'STATUS_PLAY_COMPLETE', state: 'post', completed: true, shortDetail: 'Round 4 - Play Complete' } })).complete, false);
  // The real finish
  const fin = L.normalizeEspnEvent(withStatus({ period: 4, type: { name: 'STATUS_FINAL', state: 'post', completed: true, shortDetail: 'Final' } }));
  assert.equal(fin.state, 'post');
  assert.ok(L.computeResults(fin, {}).final);
});

test('Hero World Challenge bonus event: 2026, fixed id, 2-round draft, first by date', () => {
  const hero = schedule.find((t) => t.name === 'Hero World Challenge');
  assert.deepEqual([hero.week, hero.start, hero.end, hero.label], [33, '2026-11-30', '2026-12-06', '2026 Bonus']);
  assert.deepEqual([hero.format.rounds, hero.format.mmgwCount, hero.format.dfl, hero.multiCourse], [2, 2, false, false]);
  assert.equal(schedule[0].week, 33);               // sorted ahead of the 2027 season
  assert.equal(schedule[1].name, 'The American Express');
  assert.equal(schedule[1].week, 1);                // existing ids unchanged
  assert.equal(L.currentWeek(schedule, '2026-12-03'), 33);
  assert.equal(L.currentWeek(schedule, '2026-12-08'), 1);
  assert.deepEqual([L.neighbors(schedule, 33).next.week, L.neighbors(schedule, 1).prev.week], [1, 33]);
  assert.equal(L.snakeSequence(['MK', 'CC', 'GW', 'JR', 'JS', 'MM'], hero.format).length, 12);
  const s = L.computeSeason(schedule, {}, cfg);
  assert.equal(s.weeks[0].week, 33);
});

test('positions only count golfers who have started (early starters are T1, not T19)', () => {
  const comp = (i, extra) => ({ id: String(i), sortOrder: i, athlete: { id: String(i), displayName: `Golfer ${i}` }, score: 'E', linescores: [{ period: 1, value: 0, displayValue: '-', linescores: [] }], ...extra });
  const started = (i) => comp(i, { score: '+1', linescores: [{ period: 1, value: 5, displayValue: '+1', linescores: [{ period: 1, value: 5 }] }] });
  const ev = { id: '1', name: 'Hero World Challenge', competitions: [{ status: { period: 1, type: { state: 'in' } }, competitors: [comp(1), comp(2), started(19), started(20), ...Array.from({ length: 16 }, (_, k) => comp(k + 3))] }] };
  const lb = L.normalizeEspnEvent(ev);
  const by = Object.fromEntries(lb.players.map((p) => [p.name, p]));
  assert.equal(by['Golfer 19'].pos, 'T1');
  assert.equal(by['Golfer 20'].pos, 'T1');
  assert.equal(by['Golfer 1'].pos, '–');
  assert.equal(by['Golfer 1'].toPar, null);
  assert.deepEqual(lb.players.slice(0, 2).map((p) => p.name), ['Golfer 19', 'Golfer 20']); // on course listed first
  // nobody started: no positions, no leaders
  const pre = L.normalizeEspnEvent({ ...ev, competitions: [{ ...ev.competitions[0], competitors: Array.from({ length: 5 }, (_, k) => comp(k + 1)) }] });
  assert.ok(pre.players.every((p) => p.pos === '–' && p.toPar == null));
});

test('scorecards: par from ESPN score-to-par, field fallback, symbols, totals', () => {
  const PARS = [4, 4, 3, 5, 4, 4, 3, 5, 4, 4, 4, 3, 5, 4, 4, 3, 5, 4];
  const holes = (scores, withType = true) => scores.map((v, i) => ({ period: i + 1, value: v, ...(withType ? { scoreType: { displayValue: L.fmtToPar(v - PARS[i]) } } : {}) }));
  const golfer = (id, name, r1, withType) => ({ id, athlete: { id, displayName: name }, linescores: [{ period: 1, value: r1.reduce((a, b) => a + b, 0), displayValue: '-', linescores: holes(r1, withType) }] });
  const even = PARS.slice();
  const star = PARS.map((p, i) => (i === 0 ? p - 2 : i === 1 ? p - 1 : i === 2 ? p + 1 : i === 3 ? p + 2 : p)); // eagle, birdie, bogey, double
  const partial = star.slice(0, 5);
  const ev = { competitions: [{ competitors: [golfer('1', 'Star Player', star), golfer('2', 'Even Steven', even), golfer('3', 'Half Way', partial), golfer('4', 'Field Guy', even)] }] };
  const cards = L.extractScorecards(ev);
  const sc = L.buildScorecard(cards, L.nameKey('Star Player'));
  const r1 = sc.rounds[0];
  assert.deepEqual(r1.holes.map((h) => h.par), PARS);
  assert.deepEqual(r1.holes.slice(0, 5).map((h) => h.type), ['eagle', 'birdie', 'bogey', 'double', 'par']);
  assert.deepEqual([r1.out.par, r1.in.par, r1.total.par, r1.total.strokes, r1.toPar, r1.played], [36, 36, 72, 72, 0, 18]);
  const half = L.buildScorecard(cards, L.nameKey('Half Way')).rounds[0];
  assert.equal(half.played, 5);
  assert.equal(half.holes[10].par, 4); // unplayed holes still show par from the field
  assert.equal(half.holes[10].strokes, null);
  assert.equal(L.buildScorecard(cards, 'nobody'), null);
  // ESPN without per-hole score-to-par: par comes from what most of the field shot
  const noType = { competitions: [{ competitors: [golfer('1', 'Star Player', star, false), golfer('2', 'A', even, false), golfer('3', 'B', even, false), golfer('4', 'C', even, false)] }] };
  const fb = L.buildScorecard(L.extractScorecards(noType), L.nameKey('Star Player')).rounds[0];
  assert.deepEqual(fb.holes.map((h) => h.par), PARS);
  assert.deepEqual(fb.holes.slice(0, 4).map((h) => h.type), ['eagle', 'birdie', 'bogey', 'double']);
});

test('FRL is decided only when every golfer has finished round 1', () => {
  const holes = (n) => Array.from({ length: n }, (_, i) => ({ period: i + 1, value: 4 }));
  const g = (id, name, n, rel, extra = {}) => ({ id, sortOrder: Number(id), athlete: { id, displayName: name }, score: L.fmtToPar(rel),
    linescores: [{ period: 1, value: n === 18 ? 72 + rel : 4 * n, displayValue: L.fmtToPar(rel), linescores: holes(n) }], ...extra });
  const ev = (players, period) => ({ id: '1', name: 'X', competitions: [{ status: { period, type: { state: 'in' } }, competitors: players }] });
  // Friday morning: ESPN says round 2, but one golfer is still finishing round 1 (suspended play)
  const late = L.computeResults(L.normalizeEspnEvent(ev([g('1', 'Leader', 18, -7), g('2', 'Chaser', 18, -5), g('3', 'Late', 16, -6)], 2)), {});
  assert.equal(late.frlFinal, false);
  assert.deepEqual(late.frlLeaders, []);
  // Everyone in (a withdrawal doesn't hold it up)
  const done = L.computeResults(L.normalizeEspnEvent(ev([g('1', 'Leader', 18, -7), g('2', 'Chaser', 18, -5), g('3', 'Late', 18, -6), g('4', 'Gone', 9, 2, { status: { type: { name: 'STATUS_WITHDRAWN' } } })], 2)), {});
  assert.equal(done.frlFinal, true);
  assert.deepEqual(done.frlLeaders.map((p) => p.name), ['Leader']);
  // Same day, before anyone has teed off: not decided
  assert.equal(L.computeResults(L.normalizeEspnEvent(ev([g('1', 'A', 0, 0), g('2', 'B', 0, 0)], 1)), {}).frlFinal, false);
});

test('How to Watch: TV windows, clock parsing, live now, ESPN networks', () => {
  const hero = schedule.find((t) => t.week === 33);
  const w = L.tvWindows(hero, {});
  assert.equal(w.length, 6);
  assert.deepEqual(L.tournamentDays(hero), ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual(['2:30 PM', '12:00 PM', '12:30am', '14:45', '11:30 AM', 'noonish'].map(L.parseClock), [870, 720, 30, 885, 690, null]);
  assert.deepEqual(w.map((x) => L.windowLive(x, '2026-12-05', 15 * 60)), [false, false, false, true, false, false]);
  assert.equal(w.some((x) => L.windowLive(x, '2026-12-05', 17 * 60)), false); // ends at 5:00
  // commissioner list overrides the built-in default
  const mine = L.tvWindows(hero, { tv: [{ date: '2026-12-06', start: '6:00 PM', end: '8:00 PM', networks: 'ESPN+, Peacock' }] });
  assert.deepEqual(mine, [{ date: '2026-12-06', start: '6:00 PM', end: '8:00 PM', networks: ['ESPN+', 'Peacock'] }]);
  assert.deepEqual(L.tvWindows(schedule.find((t) => t.week === 4), {}), []); // nothing posted
  assert.deepEqual(L.broadcastNames({ broadcasts: [{ names: ['Golf Channel', 'NBC'] }], geoBroadcasts: [{ media: { shortName: 'Peacock' } }, { media: { shortName: 'NBC' } }] }), ['Golf Channel', 'NBC', 'Peacock']);
});

test('draft stats: history totals kept, app picks added by tournament year', async () => {
  const { default: history } = await import('../js/draft-history.js');
  const degens = cfg.degens;
  const base = L.buildDraftStats(history, schedule, {}, degens, 2027);
  assert.equal(base.rows.length, 221);
  assert.equal(base.totalPicks, 3630);
  const young = base.rows.find((r) => r.golfer === 'Cameron Young');
  assert.deepEqual([young.total, young.by.CC, young.years[2024], young.avgRound], [64, 26, 21, 2.8]);
  assert.deepEqual(base.years, [2026, 2025, 2024]);
  assert.deepEqual([base.pairs[0].degen, base.pairs[0].golfer, base.pairs[0].n], ['CC', 'Cameron Young', 26]);
  // app picks: Hero (2026) + AmEx (2027); a brand-new golfer; a winner
  const records = {
    33: { picks: [{ pick: 1, round: 1, degen: 'MK', golfer: { name: 'Cameron Young' } }] },
    1: { picks: [{ pick: 1, round: 1, degen: 'CC', golfer: { name: 'Cameron Young' } }, { pick: 2, round: 2, degen: 'JR', golfer: { name: 'Brand New Guy' } }],
         result: { final: true, winner: { name: 'Brand New Guy', key: 'brand new guy' }, frlFinal: false, frlLeaders: [] } },
  };
  const s = L.buildDraftStats(history, schedule, records, degens, 2027);
  const y2 = s.rows.find((r) => r.golfer === 'Cameron Young');
  assert.deepEqual([y2.total, y2.by.CC, y2.by.MK, y2.years[2026], y2.years[2027]], [66, 27, 12, 20, 1]);
  assert.equal(y2.avgRound, Math.round(((2.8 * 64 + 1 + 1) / 66) * 10) / 10);
  const nu = s.rows.find((r) => r.golfer === 'Brand New Guy');
  assert.deepEqual([nu.total, nu.by.JR, nu.years[2027], nu.avgRound, nu.wins], [1, 1, 1, 2, 1]);
  assert.deepEqual(s.years, [2027, 2026, 2025, 2024]);
  const jr = s.season.degens.find((d) => d.degen === 'JR');
  assert.deepEqual([jr.picks, jr.wins, jr.avgWinRound], [1, 1, 2]);
  assert.equal(s.season.winning[0].golfer, 'Brand New Guy');
  assert.equal(s.season.degens.find((d) => d.degen === 'MK').picks, 0); // Hero pick is 2026, not the 2027 season
});

test('history wins credited to golfers; season records merge history + live', async () => {
  const H = await import('../js/draft-history.js');
  const s = L.buildDraftStats(H.default, schedule, {}, cfg.degens, 2027, H.HISTORY_WINS, H.HISTORY_EXTRA_PICKS);
  const by = (n) => s.rows.find((r) => r.golfer === n);
  assert.equal(by('Scottie Scheffler').wins, 14);   // 8 in 2024, 5 in 2025, 1 in 2026
  assert.equal(by('Rory McIlroy').wins, 6);      // incl. 2024 Zurich team win with Lowry
  assert.equal(by('Shane Lowry').wins, 1);
  assert.equal(by('Matt Fitzpatrick').wins, 2);
  assert.equal(by('Alex Fitzpatrick').wins, 0);
  assert.equal(s.rows.reduce((a, r) => a + r.wins, 0), 72);   // incl. manual credits: Campbell, Mexico 2025 and Koivun, 3M 2026 (both JR)
  const rec = L.seasonRecords(H.SEASON_RECORDS, { 2027: { MK: { wins: 1, frls: 0, winnings: 75 } } }, cfg.degens);
  assert.deepEqual(rec.years, [2024, 2025, 2026, 2027]);
  const mk = rec.rows.find((r) => r.degen === 'MK');
  assert.deepEqual([mk.wins, mk.frls, mk.winnings, mk.by[2027].wins], [7 + 3 + 5 + 1, 2 + 1 + 2, 800 + 430 + 570 + 75, 1]);
  assert.equal(rec.rows.find((r) => r.degen === 'JS').by[2027], null);
  assert.equal(rec.undrafted.wins, 19);
});

test('computeSeason onlyYear counts that year but keeps the FRL rollover chain', () => {
  const hero = schedule.find((t) => t.week === 33), phx = schedule.find((t) => t.week === 4);
  const fin = (w, f) => ({ final: true, winner: { name: w, key: L.nameKey(w) }, frlFinal: true, frlLeaders: [{ name: f, key: L.nameKey(f) }] });
  const records = { 33: { picks: [{ degen: 'MK', golfer: { name: 'A' } }], result: fin('A', 'Nobody') }, 4: { picks: [{ degen: 'CC', golfer: { name: 'B' } }], result: fin('B', 'B') } };
  const all = L.computeSeason([hero, phx], records, cfg);
  const y27 = L.computeSeason([hero, phx], records, cfg, { onlyYear: 2027 });
  const g = (s, d) => s.standings.find((r) => r.degen === d);
  assert.equal(g(all, 'MK').wins, 1);
  assert.equal(g(y27, 'MK').wins, 0);              // Hero is 2026
  assert.equal(g(y27, 'CC').frls, 1);
  assert.equal(y27.weeks[1].frlStake, 6);          // rolled from the Hero
  assert.equal(g(y27, 'CC').winnings, 100 + 30);
});

test('draft stats split by year and Degen', async () => {
  const H = await import('../js/draft-history.js');
  const s = L.buildDraftStats(H.default, schedule, {}, cfg.degens, 2027, H.HISTORY_WINS);
  const cy = s.rows.find((r) => r.golfer === 'Cameron Young');
  const y25 = L.draftRowForYear(cy, '2025');
  assert.deepEqual([y25.total, y25.by.CC, y25.avgRound, y25.wins], [24, 16, 4, 1]);
  assert.equal(L.draftRowForYear(cy, '2026').wins, 2);
  for (const y of ['2024', '2025', '2026']) {
    const sum = s.rows.reduce((a, r) => a + Object.values(L.draftRowForYear(r, y).by).reduce((x, n) => x + n, 0), 0);
    assert.equal(sum, s.rows.reduce((a, r) => a + (r.years[y] || 0), 0));
  }
});

test('Degen-specific average draft round', async () => {
  const H = await import('../js/draft-history.js');
  const s = L.buildDraftStats(H.default, schedule, {}, cfg.degens, 2027, H.HISTORY_WINS);
  const cy = s.rows.find((r) => r.golfer === 'Cameron Young');
  assert.equal(L.degenAvgRound(cy, 'CC', '2025'), 4.2);      // 67 rounds over 16 picks
  assert.equal(L.degenAvgRound(cy, 'CC'), Math.round(((26 + 67 + 2) / 26) * 10) / 10);
  assert.equal(L.degenAvgRound(cy, 'GW', '2025'), null);
});

test('golfer nationality map', async () => {
  const C = await import('../js/golfer-countries.js');
  const H = (await import('../js/draft-history.js')).default;
  const names = new Set(H.map((h) => h.golfer));
  for (const n of Object.keys(C.GOLFER_COUNTRY)) assert.ok(names.has(n), n);
  assert.equal(C.GOLFER_COUNTRY['Rory McIlroy'], 'NIR');
  assert.equal(C.GOLFER_COUNTRY['Robert MacIntyre'], 'SCO');
  assert.equal(C.GOLFER_COUNTRY['Scottie Scheffler'], undefined);   // defaults to USA
  assert.equal(C.countryCode('United States'), 'USA');
  assert.equal(C.countryCode('Northern Ireland'), 'NIR');
  assert.match(C.flagUrl('NIR'), /gb-nir\.svg$/);
});

test('multi-year rows and multi-Degen average round', async () => {
  const H = await import('../js/draft-history.js');
  const s = L.buildDraftStats(H.default, schedule, {}, cfg.degens, 2027, H.HISTORY_WINS);
  const cy = s.rows.find((r) => r.golfer === 'Cameron Young');
  const v = L.draftRowForYears(cy, ['2024', '2025']);
  assert.deepEqual([v.total, v.by.CC, v.wins], [45, 24, 1]);
  assert.equal(L.degenAvgRound(cy, ['CC', 'MK'], ['2024', '2025']), Math.round(((26 + 67 + 3 + 10) / 29) * 10) / 10);
  assert.equal(L.draftRowForYears(cy, []), cy);
});

test('tee times from the leaderboard feed reach the Today column', () => {
  const lb = [{ id: '1', athlete: { id: '9', displayName: 'Ludvig Åberg' }, status: { teeTime: '2026-12-04T17:40:00Z', thru: 0 } },
    { athlete: { displayName: 'Scottie Scheffler' }, status: {}, linescores: [{ period: 2, teeTime: '2026-12-04T18:00:00Z' }] }];
  const times = L.teeTimesFromLeaderboard(lb);
  const sb = [{ athlete: { id: '9', displayName: 'Ludvig Aberg' }, linescores: [{ period: 1, value: 68, displayValue: '-4', linescores: [] }], score: '-4' },
    { athlete: { id: '5', displayName: 'Scottie Scheffler' }, linescores: [{ period: 1, value: 70, displayValue: '-2', linescores: [] }], score: '-2' }];
  L.applyTeeTimes(sb, times);
  assert.equal(sb[0].status.teeTime, '2026-12-04T17:40:00Z');
  assert.equal(sb[1].status.teeTime, '2026-12-04T18:00:00Z');
  const ev = { competitions: [{ status: { period: 2, type: { state: 'in', name: 'STATUS_IN_PROGRESS' } }, competitors: sb }] };
  const n = L.normalizeEspnEvent(ev);
  const ab = n.players.find((p) => p.name === 'Ludvig Aberg');
  assert.equal(ab.teeTimeStr, '12:40PM');
});

test('cut rules and projected cut line', () => {
  const rule = (name, rec) => L.cutRuleFor({ name, rounds: 6 }, rec);
  assert.deepEqual(rule('WM Phoenix Open'), { n: 65, round: 2 });
  assert.equal(rule('The Sentry').n, 0);
  assert.equal(rule('Masters Tournament').n, 50);
  assert.deepEqual(rule('The Genesis Invitational'), { n: 50, within: 10, round: 2 });
  assert.equal(rule('The American Express').round, 3);
  assert.equal(rule('WM Phoenix Open', { cut: 'none' }).n, 0);
  assert.equal(rule('The Sentry', { cut: '70' }).n, 70);
  const mk = (n, f) => Array.from({ length: n }, (_, i) => ({ status: 'active', toPar: f(i) }));
  const ev = { state: 'in', period: 2, players: mk(100, (i) => Math.floor(i / 10) - 5) };   // 10 at each score from -5
  const c = L.cutLine(ev, { n: 65, round: 2 });
  assert.deepEqual(c, { kind: 'projected', score: 1, making: 70 });      // 65th is +1, ties take it to 70
  assert.equal(L.cutLine({ ...ev, period: 3 }, { n: 65, round: 2 }), null);
  assert.equal(L.cutLine(ev, { n: 0, round: 2 }), null);
  const w = L.cutLine(ev, { n: 50, within: 10, round: 2 });
  assert.equal(w.score, 5);                                                // leader -5, within 10 → +5
  assert.deepEqual(L.cutLine({ ...ev, players: [...ev.players, { status: 'cut', toPar: 9 }] }, { n: 65, round: 2 }), { kind: 'final' });
});

test('MMGW winners tracked every week; side pot only when turned on', () => {
  const phx = schedule.find((x) => x.week === 4), gen = schedule.find((x) => x.week === 5);
  const fin = { final: true, winner: { name: 'Nobody', key: 'nobody' }, frlFinal: true, frlLeaders: [{ name: 'Nobody', key: 'nobody' }] };
  const picks = [{ degen: 'CC', golfer: { name: 'A' } }];
  const records = {
    4: { picks, result: { ...fin, mmgw: ['MK'] } },                       // $0: tracked only
    5: { picks, mmgwStake: 5, result: { ...fin, mmgw: ['GW', 'JR'] } },    // $5 pot, tie splits
  };
  const s = L.computeSeason([phx, gen], records, cfg);
  const g = (d) => s.standings.find((r) => r.degen === d);
  assert.equal(g('MK').mmgws, 1);
  assert.equal(g('MK').winnings, 0);
  assert.equal(g('GW').mmgws, 1);
  assert.equal(g('GW').winnings, 30 / 2 - 5);            // pool $30 split two ways, minus own $5
  assert.equal(g('CC').net, -5);
  assert.deepEqual(s.weeks[1].mmgwDegens, ['GW', 'JR']);
  assert.equal(s.weeks[1].mmgwStake, 5);
  // Override from the Commish wins over the automatic result.
  const s2 = L.computeSeason([gen], { 5: { ...records[5], override: { mmgw: ['CC'] } } }, cfg);
  assert.deepEqual(s2.weeks[0].mmgwDegens, ['CC']);
});

test('mmgwResult picks the lowest index; cut teams cannot win', () => {
  const fmt = { mmgwCount: 1 };
  const lb = { players: [
    { name: 'A', key: 'a', status: 'active', toPar: -8, rounds: [] },
    { name: 'B', key: 'b', status: 'active', toPar: -3, rounds: [] },
    { name: 'C', key: 'c', status: 'cut', toPar: 4, rounds: [] },
  ] };
  const picks = [{ degen: 'CC', golfer: { name: 'A' } }, { degen: 'GW', golfer: { name: 'B' } }, { degen: 'JR', golfer: { name: 'C' } }];
  const r = L.mmgwResult(picks, lb, fmt, ['CC', 'GW', 'JR']);
  assert.deepEqual(r.winners, ['CC']);
});

test('HIO fund: aces found on the cards pay $round from each other Degen', () => {
  const cards = { players: {
    'a': { name: 'A', r: [[null, [1, -2]], [], [], [[1, -2]]] },        // R1 hole 2, R4 hole 1
    'b': { name: 'B', r: [[[3, 0]], [[2, -1]], [], []] },
  } };
  const hios = L.holeInOnes(cards);
  assert.deepEqual(hios.map((h) => [h.key, h.round, h.hole]), [['a', 1, 2], ['a', 4, 1]]);
  const phx = schedule.find((x) => x.week === 4);
  const rec = { picks: [{ degen: 'MK', golfer: { name: 'A' } }, { degen: 'CC', golfer: { name: 'B' } }], result: { hios } };
  const s = L.computeSeason([phx], { 4: rec }, cfg);
  const g = (d) => s.standings.find((r) => r.degen === d);
  assert.equal(g('MK').hios, 2);
  assert.equal(g('MK').winnings, (1 + 4) * 5);          // R1 $1 ×5 + R4 $4 ×5
  assert.equal(g('CC').net, -(1 + 4));
  assert.deepEqual([s.hioFund.count, s.hioFund.paid], [2, 25]);
  // Undrafted aces pay nothing.
  const s2 = L.computeSeason([phx], { 4: { ...rec, picks: rec.picks.slice(1) } }, cfg);
  assert.equal(s2.hioFund.count, 0);
  // DFL picks at East Lake don't count.
  const s3 = L.computeSeason([phx], { 4: { ...rec, picks: [{ degen: 'MK', dfl: true, golfer: { name: 'A' } }, rec.picks[1]] } }, cfg);
  assert.equal(s3.hioFund.count, 0);
  assert.equal(s3.standings.find((r) => r.degen === 'MK').hios, 0);
});

test('extra picks the sheet missed: Koivun 3M 2026 counts for JR without changing average rounds', async () => {
  const H = await import('../js/draft-history.js');
  const s = L.buildDraftStats(H.default, schedule, {}, cfg.degens, 2027, H.HISTORY_WINS, H.HISTORY_EXTRA_PICKS);
  const r = s.rows.find((x) => x.golfer === 'Jackson Koivun');
  assert.equal(r.by.JR, 1);
  assert.equal(r.total, 8);
  assert.deepEqual(r.winsYD['2026'], { JR: 1 });
  assert.equal(L.degenAvgRound(r, ['JR']), null);
  assert.equal(L.degenAvgRound(r, ['CC']), 4.8);
});

test('manual correction: Brian Campbell, 2025 Mexico Open, credited to JR', async () => {
  const H = await import('../js/draft-history.js');
  const s = L.buildDraftStats(H.default, schedule, {}, cfg.degens, 2027, H.HISTORY_WINS, H.HISTORY_EXTRA_PICKS);
  const r = s.rows.find((x) => x.golfer === 'Brian Campbell');
  assert.deepEqual([r.total, r.by.JR, r.years['2025'], r.wins], [1, 1, 1, 1]);
  assert.deepEqual(r.winsYD['2025'], { JR: 1 });
});

test('mid-event WD: finished earlier rounds, no tee time, golfers below him are going → WD and last', () => {
  const hole = (n) => ({ period: n, value: 4 });
  const rd = (period, holes, val, disp, tee) => ({ period, value: val, displayValue: disp, teeTime: tee, linescores: Array.from({ length: holes }, (_, k) => hole(k + 1)) });
  const done2 = (r3) => [rd(1, 18, 70, '-2'), rd(2, 18, 70, '-2'), ...(r3 ? [r3] : [])];
  const c = (id, name, order, lines, extra = {}) => ({ id, sortOrder: order, athlete: { id, displayName: name }, score: { displayValue: '-4' }, linescores: lines, status: extra });
  const field = (jtLines, teeTimes = true) => [
    c('1', 'Leader One', 1, done2(teeTimes ? rd(3, 0, null, '-', '2026-12-05T18:00Z') : null)),
    c('2', 'Second Guy', 2, done2(teeTimes ? rd(3, 0, null, '-', '2026-12-05T17:50Z') : null)),
    c('3', 'Justin Thomas', 3, jtLines),
    c('4', 'Early Starter', 4, done2(rd(3, 5, null, '-1'))),
  ];
  const ev = (comps) => ({ id: '9', name: 'Hero World Challenge', competitions: [{ status: { period: 3, type: { state: 'in' } }, competitors: comps }] });

  const lb = L.normalizeEspnEvent(ev(field(done2())));
  const jt = lb.players.find((p) => p.name === 'Justin Thomas');
  assert.equal(jt.status, 'wd');
  assert.equal(jt.pos, 'WD');
  assert.equal(lb.players[lb.players.length - 1].name, 'Justin Thomas');
  assert.equal(lb.players.find((p) => p.name === 'Leader One').status, 'active');

  // Tee-time feed down: leaders waiting with no tee time must NOT be marked WD.
  const noTimes = L.normalizeEspnEvent(ev(field(done2(), false)));
  assert.deepEqual(noTimes.players.filter((p) => p.status === 'wd').map((p) => p.name), []);

  // WD flag carried over from ESPN's leaderboard feed.
  const comps = field(done2(rd(3, 0, null, '-', '2026-12-05T17:40Z')));
  const times = L.teeTimesFromLeaderboard([{ athlete: { id: '3', displayName: 'Justin Thomas' }, status: { displayValue: 'WD', type: { name: 'STATUS_WITHDRAWN' } } }]);
  L.applyTeeTimes(comps, times);
  assert.equal(L.normalizeEspnEvent(ev(comps)).players.find((p) => p.name === 'Justin Thomas').status, 'wd');
});
