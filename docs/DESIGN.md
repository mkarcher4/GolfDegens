# Golf Degens — design principles

Decisions the Commish (MK) has already made. Follow them; ask before changing one.

## Layout
- **Phones first.** Check every screen at **360 px and 390 px** wide (`npm run verify`). Desktop is a bonus.
- **Tables fit one screen.** No sideways page scroll. Rebalance column widths, shorten labels, use short names
  ("S. Scheffler"), team codes or initials before anything else.
- **When a table truly can't fit** (TGL player stats), freeze the first column, let the rest swipe, and add a visible
  slider under it (iPhones hide scroll bars).
- **Names don't wrap** in standings-style tables (team name + Degen chip on one line).
- **Collapsible cards** on This Week, Stats and TGL: the title row folds the card; folded cards show only title + chevron.
- **No grey explainer notes under tables.** Put explanations in an **"ⓘ About this table"** chip at the bottom.
- **Sortable tables**: tap a header to sort; the sorted header turns navy.

## Look
- **Font:** Karla everywhere (self-hosted in `/fonts`, `size-adjust: 105%`). Even-width digits for numbers.
- **Colors:** navy headers/active state, blue table headers, gold (`#FBEFC4` / `#D4A21A`) for winners only.
- **Winners:** gold cells for the winning Degen/golfer/score — not whole rows. Gold dots = tournament wins in stats.
- **Degen badges** (CC, GW…): your own Degen is dark; others light. Undrafted shows as plain grey text.
- **Money:** `$5`, `−$5`; centered columns with even padding in money tables.
- **Header text:** "MMGW" stays "MMGW". Pot cards show label + amount only ("No FRL" in the small font).

## Behavior
- **Commish overrides** are marked subtly (✎) and always beat automatic data.
- **Push alerts:** "You're on the clock" and TGL finals. Keep them short; iOS adds "from GD$".
- **Live data** refreshes quietly (poll every 45 s; 3 s while drafting). Never block a screen on an external feed.
- **Empty states** say what will appear and when ("Shows once Round 2 scores come in").

## Naming
- Tab and section names follow the project doc `claude/GD_App_Naming_Reference.md`.
- TGL team names: Atlanta Drive, The Bay, Boston Common, Jupiter Links, Los Angeles, Motor City, New York.
