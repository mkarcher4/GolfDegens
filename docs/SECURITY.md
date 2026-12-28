# Golf Degens — threat model

Small, private, low-stakes. Be practical: protect what matters, don't over-engineer the rest.

## What we're protecting
| Asset | Why it matters | How it's protected |
|---|---|---|
| **Commish powers** (results, overrides, draft order, undo, TGL results/champion, stakes) | They move league money | `ADMIN_PIN` (Vercel env var) checked server-side on every admin action (`isAdmin`) |
| **Draft picks** | Picking for someone else changes the week | Only the Degen on the clock (or the Commish) can pick; optional `LEAGUE_PIN` |
| **Push subscriptions + VAPID keys** (`gd:push`, `gd:vapid`) | Could be used to spam the Degens | Stored server-side in Redis only; never sent to the browser except the public key |
| **Secrets**: `ADMIN_PIN`, `LEAGUE_PIN`, Redis tokens, `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` | Full control | Env vars / GitHub secrets only. Never in code, commits, logs, URLs or API responses |

## What we're NOT protecting
- **Public sports data** (ESPN, tglgolf.com, Losing Strokes Gained). Reading it is fine; be polite (cache, throttle,
  one request a day for LSG, ≥10 min between TGL/ESPN syncs).
- **League standings and history.** Visible to anyone with the app URL; that's acceptable.
- **Degen identity.** "Who am I" is a local choice on each phone (no accounts). Trust the six people.

## Rules for code
1. Every write that changes money, results or the draft must check `isAdmin` or the on-the-clock rule **on the server**.
   Client-side checks are only for the UI.
2. Never return a PIN, token or key in any API response or error message.
3. External fetches: timeout (10–15 s), no credentials, parse defensively, never `eval`.
4. Sync endpoints (`/api/tgl?sync=1`, `/api/skills`) are public but **throttled**; `force` requires the Commish PIN.
5. Pushes go only to Degens in `config.degens`; prune dead subscriptions (404/410).
6. Keep zero npm dependencies on the server unless there's a strong reason.
