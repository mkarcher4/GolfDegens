#!/usr/bin/env node
// End-to-end check of the app the way a Degen sees it on a phone.
//
//   npm run verify                    # all tabs at 360 and 390 px, mock round 2
//   npm run verify -- --stage final   # mock ESPN stage: r1 | r2 | r3 | final
//   npm run verify -- --tabs tgl,money --widths 375
//
// What it does:
//   1. Builds a throwaway data file (.data/verify-store.json) with a demo week (draft order + picks),
//      a drafted TGL league with results and stats. Your normal .data/dev-store.json is never touched.
//   2. Starts the dev server with mock ESPN, mock skill ratings, ADMIN_PIN=1234.
//   3. Opens each tab in headless Chrome at each width and checks for:
//        ERRORS   — page crashes / console errors, sideways page scroll
//        WARNINGS — tables wider than their card (unless inside a scroll box), cut-off cells
//   4. Saves screenshots to .verify/<tab>-<width>.png (look at them!) and exits 1 on any ERROR.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const STAGE = arg('stage', 'r2');
const TABS = arg('tabs', 'week,money,schedule,stats,tgl,admin').split(',');
const WIDTHS = arg('widths', '360,390').split(',').map(Number);
const OUT = path.join(ROOT, '.verify');
const STORE = path.join(ROOT, '.data', 'verify-store.json');
const ROUTES = { week: '#/week/4', money: '#/money', schedule: '#/schedule', stats: '#/stats', tgl: '#/tgl', admin: '#/admin' };
// Boxes that are allowed to scroll sideways on purpose.
const SCROLL_OK = ['.tgl-st-scroll', '.order-strip', '.filters', '.tabs-bottom', '.sc-scroll', '.scorecard'];

// ── Playwright (global install, or local node_modules) ──
async function loadPlaywright() {
  const tries = [];
  try { tries.push(path.join(execSync('npm root -g').toString().trim(), 'playwright', 'index.mjs')); } catch {}
  tries.push(path.join(ROOT, 'node_modules', 'playwright', 'index.mjs'));
  for (const p of tries) if (fs.existsSync(p)) return import(pathToFileURL(p).href);
  console.error('Playwright not found. Install it with: npm i -g playwright && npx playwright install chromium');
  process.exit(2);
}
const chromePath = () => [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && fs.existsSync(p));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, () => { const { port } = s.address(); s.close(() => res(port)); }); });

// ── Demo data ──
function seed() {
  const order = ['MK', 'CC', 'JR', 'GW', 'MM', 'JS'];
  const names = ['Tony Finau', 'Ben Griffin', 'Scottie Scheffler', 'Rory McIlroy', 'Xander Schauffele', 'Collin Morikawa', 'Sungjae Im', 'Byeong Hun An', 'Justin Thomas', 'Max Homa', 'Sam Burns', 'Tom Kim'];
  const snake = [...order, ...[...order].reverse()];
  const tglTeams = ['LA', 'BOS', 'ATL', 'NY', 'JUP', 'BAY'];
  const P = (name, team, pts) => ({ name, team, v: { holePointsWon: pts, holesWon: pts - 1, triplesHolePointsWon: pts - 2, singlesHolePointsWon: 2, avgDriverTotalYards: 318.4, avgDriverClubSpeedMph: 121.3, avgDriverBallSpeedMph: 178.2, firConsistency: 0.8, girConsistency: 0.67, scramblingCapability: 0.5, shortPuttEfficiency: 0.9, midPuttEfficiency: 0.33, longPuttEfficiency: 0 }, d: { firConsistency: '80.0 %', girConsistency: '66.7 %', scramblingCapability: '50.0 %', shortPuttEfficiency: '90.0 %', midPuttEfficiency: '33.3 %', longPuttEfficiency: '0.0 %' } });
  const store = {
    'gd:week:4': JSON.stringify({ order, mmgwStake: 5 }),
    'gd:picks:4': JSON.stringify(names.map((n, i) => JSON.stringify({ pick: i + 1, round: i < 6 ? 1 : 2, degen: snake[i], dfl: false, golfer: { name: n }, at: Date.now() }))),
    'gd:tgl': { order, picks: order.map((d, i) => ({ degen: d, team: tglTeams[i], at: 1 })), results: { m1: 'MOT', m2: 'LA' }, scores: { m1: [5, 7], m2: [5, 7] }, alerted: { m1: true, m2: true }, stake: 5, syncedAt: Date.now() },
    'gd:tglstats': {
      ts: Date.now(), version: 'verify',
      teams: { MOT: { pointsWon: 7, holesWon: 6, hammersUsedCount: 3, hammerWinCount: 2, hammerLossCount: 1, hammerPointsDifferential: 2 }, LA: { pointsWon: 7, holesWon: 5, hammersUsedCount: 2, hammerWinCount: 1, hammerLossCount: 0, hammerPointsDifferential: 1 }, BOS: { pointsWon: 5, holesWon: 3, hammersUsedCount: 3, hammerWinCount: 1, hammerLossCount: 1, hammerPointsDifferential: -2 }, JUP: { pointsWon: 5, holesWon: 4, hammersUsedCount: 3, hammerWinCount: 0, hammerLossCount: 1, hammerPointsDifferential: -1 } },
      players: { 1: P('Michael Thorbjornsen', 'BOS', 6), 2: P('Jackson Koivun', 'MOT', 8), 3: P('Sahith Theegala', 'LA', 4), 4: P('Tom Kim', 'JUP', 2) },
      matches: { m1: { players: { 2: { name: 'Jackson Koivun', team: 'MOT', holePointsWon: 8 } } }, m2: { players: { 3: { name: 'Sahith Theegala', team: 'LA', holePointsWon: 4 } } } },
    },
  };
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  fs.writeFileSync(STORE, JSON.stringify(store));
}

// ── Checks run inside the page ──
function pageChecks(scrollOk) {
  const inScrollBox = (el) => {
    if (scrollOk.some((s) => el.closest(s))) return true;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if ((ox === 'auto' || ox === 'scroll') && p.scrollWidth > p.clientWidth) return true; // scrolls on purpose
    }
    return false;
  };
  const label = (el) => {
    const card = el.closest('section.card');
    const h = card && card.querySelector('h2');
    return `${h ? h.textContent.trim() : el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? ` (.${el.className.trim().split(/\s+/)[0]})` : ''}`;
  };
  const errors = [], warnings = [];
  const over = document.documentElement.scrollWidth - innerWidth;
  if (over > 1) errors.push(`Page scrolls sideways by ${over}px`);
  for (const t of document.querySelectorAll('table')) {
    if (!t.offsetParent || inScrollBox(t)) continue;
    const box = t.parentElement;
    const extra = t.scrollWidth - box.clientWidth;
    if (extra > 1) warnings.push(`${label(t)}: table is ${extra}px wider than its card`);
  }
  const clipped = new Map();
  for (const c of document.querySelectorAll('td, th')) {
    if (!c.offsetParent || inScrollBox(c)) continue;
    const txt = (c.innerText || '').trim();   // visible text only (skips hidden full/short name twins)
    if (c.scrollWidth > c.clientWidth + 1 && txt) {
      const key = label(c.closest('table') || c);
      if (!clipped.has(key)) clipped.set(key, []);
      clipped.get(key).push(txt.replace(/\s+/g, ' ').slice(0, 30));
    }
  }
  for (const [k, v] of clipped) warnings.push(`${k}: ${v.length} cut-off cell(s), e.g. "${v.slice(0, 3).join('", "')}"`);
  return { errors, warnings, cards: [...document.querySelectorAll('section.card h2')].map((h) => h.textContent.trim()) };
}

async function main() {
  seed();
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const port = await freePort();
  const server = spawn(process.execPath, ['scripts/dev-server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), MOCK_ESPN: STAGE, MOCK_WEEK: '4', MOCK_LSG: '1', ADMIN_PIN: '1234', DEV_STORE_FILE: STORE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));
  for (let i = 0; i < 50 && !/dev server on/.test(serverLog); i++) await new Promise((r) => setTimeout(r, 100));

  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch(chromePath() ? { executablePath: chromePath() } : {});
  let errorCount = 0, warnCount = 0;
  try {
    for (const tab of TABS) {
      for (const w of WIDTHS) {
        const page = await browser.newPage({ viewport: { width: w, height: 844 }, deviceScaleFactor: 2 });
        const errs = [];
        page.on('pageerror', (e) => errs.push(`Page error: ${e.message}`));
        page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|favicon|flag-icons|cdnjs/i.test(m.text())) errs.push(`Console: ${m.text().slice(0, 200)}`); });
        await page.addInitScript((admin) => { localStorage.setItem('gd.me', 'MK'); if (admin) localStorage.setItem('gd.adminPin', '1234'); }, tab === 'admin');
        await page.goto(`http://localhost:${port}/${ROUTES[tab] || `#/${tab}`}`, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2500);
        const r = await page.evaluate(pageChecks, SCROLL_OK);
        r.errors.unshift(...errs);
        const file = path.join(OUT, `${tab}-${w}.png`);
        await page.screenshot({ path: file, fullPage: true });
        errorCount += r.errors.length;
        warnCount += r.warnings.length;
        const status = r.errors.length ? 'FAIL' : r.warnings.length ? 'WARN' : 'ok  ';
        console.log(`${status} ${tab.padEnd(8)} ${String(w).padStart(3)}px  cards: ${r.cards.join(' · ') || '(none)'}`);
        for (const e of r.errors) console.log(`       ERROR   ${e}`);
        for (const x of r.warnings) console.log(`       warning ${x}`);
        await page.close();
      }
    }
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(`\n${errorCount} error(s), ${warnCount} warning(s). Screenshots: ${path.relative(process.cwd(), OUT)}/`);
  process.exit(errorCount ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
