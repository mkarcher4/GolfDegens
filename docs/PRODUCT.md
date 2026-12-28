# Golf Degens (GD$) — product principles

GD$ is a private app for one league: six friends ("Degens") who snake-draft PGA Tour golfers every week
and settle side bets. It replaces a Google Sheet. Everything should feel like the group chat, not a sportsbook.

The Degens: **CC** Carlton · **GW** Garrett · **JR** Joey · **JS** Justin · **MK** Matt (the Commish) · **MM** Mason.

## Principles

1. **The league's rules are the spec.** When a rule is unclear, ask the Commish; don't invent one. Rules live in
   `js/league.js` (PGA Tour) and `js/tgl.js` (TGL) as pure functions shared by the browser and the server, with tests.
2. **The Commish always wins.** Anything the app works out automatically (ESPN results, WDs, TGL results, champions)
   can be overridden by the Commish, and an override is never overwritten by a later sync.
3. **Money must always balance.** Every pot is zero-sum across the six Degens. If a change breaks that, it's a bug.
4. **Automatic first, manual fallback.** Pull from ESPN / tglgolf.com / Losing Strokes Gained when possible; when a
   feed is missing or wrong, the app keeps working and the Commish can fill the gap.
5. **Unofficial feeds break.** Read every external field defensively; a bad feed hides a section, never breaks the app.
6. **History is sacred.** 2024–2026 come from the league sheets (`js/draft-history.js`); manual corrections are recorded
   there with a comment (e.g. Koivun 3M 2026, Campbell Mexico 2025).
7. **Phones first.** Everyone uses it as an iPhone Home Screen app (named "GD$"). See DESIGN.md.

## League rules (PGA Tour)

- **Draft:** snake draft each week in the Commish's order. Rounds depend on the event (more for majors/Players).
  The Degen on the clock gets a push alert. At East Lake (TOUR Championship) the snake continues into a **DFL** round.
- **Tournament win:** the Degen who drafted the winner collects the tier stake from each other Degen.
  Stakes are per tier, set on the Commish page. An undrafted winner pays nobody.
- **FRL (first-round leader):** pot starts at `frlBase` per Degen ($5) and grows by `frlStep` ($1) each week it isn't
  won by a drafted golfer. Ties split. Multi-course weeks have **no FRL**: the pot carries unchanged.
  The R1 leaderboard still shows on no-FRL weeks (no money).
- **MMGW:** best combined team score each week. Always tracked; money only when the Commish sets a side pot ($5/$10).
- **DFL (East Lake only):** dead-last side pot (`dflStake`, $5) from the DFL round.
- **HIO fund:** an ace by a Degen's **regular** pick (not DFL) pays that Degen $1/$2/$3/$4 per other Degen for
  rounds 1–4. Counts the moment it happens.
- **Cut line:** by event (Masters 50, Genesis/API/Memorial 50+10, U.S. Open 60, Open/PGA 70, else 65; AmEx after R3;
  no-cut events listed in `cutRuleFor`).
- **WD/DQ:** sort last. Detected from ESPN (both feeds) with a fallback; the Commish can mark WDs by name.
- **Stats:** Golfer Draft History, Degen Profiles (career; win rate = wins ÷ drafts; "% of drafts"), Past Winners,
  Season Records, Hole In Ones.

## TGL mode (separate game, separate money)

- Each Degen drafts one TGL team (one round, Commish's order). The 7th team goes **undrafted**.
- **$5 per match** between two Degens' teams (Commish can change). Matches vs the undrafted team count for W/L, no bet.
- **Standings:** 3 points per regular-season win. Playoff matches count for money, not points.
- **SoFi Cup:** champion's Degen collects the Tier 1 stake from each other Degen. Undrafted champion pays nobody.
- **All TGL money stays on the TGL tab** — never in the Season Money Leaderboard.
- Results sync from ESPN; stats from tglgolf.com (see the project doc `claude/TGL_Stats_Source.md`).
  Final alerts go to the winning and losing Degens.

## Not goals

- Real-money handling, payments, or odds for betting. Money is a ledger the Degens settle themselves.
- Accounts beyond the league PIN / Commish PIN. Six known people.
