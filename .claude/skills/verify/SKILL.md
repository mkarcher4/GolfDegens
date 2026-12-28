---
name: verify
description: Check Golf Degens changes end to end before pushing — run the tests, then open every tab on phone-sized screens with demo data and look for crashes, sideways scrolling and cut-off text. Use after any change to js/, css/, api/ or server/, and whenever asked to check how something looks.
---

# Verify a Golf Degens change

Do all three steps before you push. Fix what they find, then run them again.

## 1. Tests
```bash
npm test
```
All must pass. If you changed a rule (money, wins, cut, HIO, TGL bets/standings/stats), add or update a test in
`test/` — money must always balance across the six Degens.

## 2. Every tab on a phone
```bash
npm run verify                          # all tabs, 360 + 390 px, mock round 2
npm run verify -- --stage final         # r1 | r2 | r3 | final (round-leader cards, winner gold, cut line)
npm run verify -- --tabs tgl --widths 360,375,390,414
```
It seeds its own data (`.data/verify-store.json` — your dev data is untouched): a demo week with a 12-pick draft,
a drafted TGL league with results and stats, mock ESPN and mock skill ratings, Commish PIN `1234`.

- **ERROR** (exit code 1): page crash, console error, the page scrolls sideways. Must fix.
- **warning**: a table wider than its card (outside an intentional scroll box) or cut-off cells.
  Fix it if it's on a screen you touched; DESIGN.md says tables fit one phone screen.
  Known and accepted: a golfer with an FRL badge on the Degen Leaderboard can clip at 360 px.

Needs Playwright (`npm i -g playwright`) and Chrome or Playwright's Chromium (`CHROME_PATH` to override).

## 3. Look at the screenshots
`.verify/<tab>-<width>.png` (full page). Open the ones for the screens you changed and check against
`docs/DESIGN.md`: one-line names, centered money columns, gold only on winner cells, About chips, Karla font.

For a specific interaction (sorting, a sheet, the draft), write a short Playwright script against
`node scripts/dev-server.js` with the same env vars `scripts/verify.mjs` uses.

## Live sites
To inspect ESPN / tglgolf.com / Losing Strokes Gained, use Claude in Chrome if it's connected (the sandbox can't
reach them). Close the tabs you open.
