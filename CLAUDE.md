# Golf Degens (GD$)

Private weekly PGA Tour snake-draft league app for six Degens, plus a TGL side game. Vanilla HTML/CSS/JS (no build),
Vercel serverless functions in `api/`, Upstash Redis via `server/store.js`, zero npm dependencies.

**Read first:** `docs/PRODUCT.md` (league rules + principles), `docs/DESIGN.md` (how screens must look),
`docs/SECURITY.md` (threat model). Follow them; ask MK (the Commish) before changing a settled decision.

## Where things live
- `js/league.js` — PGA Tour rules engine (money, draft, results, ESPN normalizer, cut line). Pure, shared, tested.
- `js/tgl.js` — TGL rules (teams, schedule, draft, standings, alerts). `server/tgl-espn.js`, `server/tgl-stats.js` — feeds.
- `js/app.js` — the whole UI (one file). `css/app.css` — styles (later rules override earlier ones).
- `js/draft-history.js` — 2024–2026 history from the league sheets; manual corrections live here.
- `api/*.js` — endpoints; admin actions check `isAdmin` server-side.

## Working rules
- **Before every push: use the `verify` skill** (`npm test`, then `npm run verify`, then look at `.verify/*.png`).
- Push straight to `main` (Vercel deploys in ~1 min). CI runs tests + a quick low-effort Claude review on each push.
- Commit messages end with the session's attribution lines.
- Never commit secrets or `.data/`.
