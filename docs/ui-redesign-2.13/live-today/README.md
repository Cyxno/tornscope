# TornScope Live & Today Redesign — compact operations dashboard

Branch: `feat/live-today-compact-dashboard` (based on 2.13.1 production, `bc7136d`).
Status: implemented, visually reviewed, **not committed** — awaiting approval.
Scope: the Today route only. No backend, API, shared-contract, or database changes.

Overview tells the story of your Torn life. Today tells you what is happening right now.

## TL;DR

The live section of Today was re-laid-out, not re-thought: same payload, same
canonical derivation (`deriveLiveBoard`, shared with Overview), same polling/
stale semantics — presented as compact resource tiles, a cooldown ledger,
and a travel band instead of four-line editorial rows and oversized type.

Measured on the reference payload (390×844 mobile, 1280×800 desktop):

| Metric (px from page top) | Before | After | Δ |
| --- | --- | --- | --- |
| Mobile: first resource label | 373 | 304 | −69 |
| Mobile: first cooldown row | 854 (below 844 fold) | 552 | −302, now in first viewport |
| Mobile: travel section | 1041 | 841 | −200, at the fold |
| Mobile: upcoming list | 3028 | 975 | −2053 |
| Mobile: total page height | 3603 | 2840 | −763 |
| Desktop: travel section | 837 | 450 | −387 |
| Desktop: upcoming list | 2303 | 584 | −1719 |
| Desktop: total page height | 2852 | 1992 | −860 |

No horizontal overflow at 390px or 1280px in any scenario/theme.
Raw data: `screenshots/before/metrics-before.json`, `screenshots/after/metrics-after.json`.

## 1. Data audit (what actually exists)

One payload feeds Today: `GET /api/today` → `TodayResponse`
(`packages/shared/src/today.ts`). Everything below is already in it; nothing
was invented, and no field is fetched from a new source except the Overview's
pre-existing OC endpoint (decision D-3).

| UI need | Source field(s) | Semantics preserved |
| --- | --- | --- |
| Energy / Nerve / Happy / Life | `bars.{energy,nerve,happy,life}` (`LiveBar`, nullable per bar) | `current` may exceed `max` (stacking, never clamped); fill % derived from current/max at render time (`barFillPct`), cached `percent` never trusted; `fullAt` absolute unix sec; countdown only while genuinely regenerating |
| "Full" state | `current >= max` via `barFullDisplay` | current < max is **never** Full (2.6.2 invariant) — cached `regenState:"full"` or an expired `fullAt` renders "—" (regen unknown), no invented timer |
| Stacked (e.g. 400/150) | `overCap > 0` | Real numbers + "Stacked · +N over cap", no countdown (regen stopped) |
| Drug / Booster / Medical cooldowns | `cooldowns.{drug,booster,medical}` (`CooldownState`, nullable) | `state:"ready"` or expired `endsAt` ⇒ Ready (`cooldownDisplay`); null = unavailable, rendered as such |
| Travel | `travel` (`state`, `country`, `direction`, `departedAt`, `landsAt`, `durationSeconds`, `syncedAt`, `requiredAccess`) | Page keeps its own headline/progress derivation verbatim (incl. unavailable reason); flight progress clamped 0–100, null without both timestamps |
| Bank investment | `bank` (`state`, `amount`=expected payout, `principal`, `profit`, `maturesAt`, …) | `mature` ⇒ "Ready to collect" (warning); active shows payout + profit in the ledger detail |
| Education | `education` (`state`, `courseName`, `categoryName`, `completesAt`) | Active countdown; complete ⇒ "Complete"; none/unavailable stated honestly |
| Hospital / jail | `hospital` / `jail` notices | Priority notices unchanged (reason + release countdown) |
| Organized Crime | **not in TodayResponse** — `GET /api/faction/organized-crimes` (existing endpoint, Overview's cockpit fetch) | Best-effort, non-blocking; participating+active rows only; a failed fetch shows one honest "Unavailable" row instead of silence |
| Upcoming | `upcoming` (server-merged, soonest first, max 12) | Unchanged list, tighter rows |
| Sync/staleness | `fetchedAt` (ms), `stale` (SWR flag), `demo` | Skew-corrected clock (`plausibleClockOffsetMs`), stale chip, suppressed "updated" label while stale, 4s stale recheck — all unchanged |
| Identity/status | `player.name/level/status`, profile timezone (`/api/me`) | Greeting in display zone from skew-corrected server time — unchanged |

Mapping to the new UI: bars → `ResourceBars` tiles (via the canonical board);
cooldowns + OC + education + bank → `TimerLedger` rows in fixed logical order;
travel → compact travel band; hospital/jail → priority notices (unchanged);
upcoming → attention list; daily/weekly summary → preserved below (D-2).

## 2. Why the old page was tall (before-evidence)

- Each resource row stacked label / value / countdown on **four separate
  lines** on mobile (`flex-col` editorial rows, `py-3.5` each).
- Serif section titles (28–38px) and page `space-y-8/10` rhythm pushed live
  data down; the first cooldown started at 854px — just below a phone fold.
- Travel was a `text-3xl` headline block; bank payout was a 32px figure in
  its own two-column block below the entire daily report.
- Desktop rows stretched label→bar→value across the full 1280px article width.

## 3. Design decisions

- **D-1 — Same derivation, new projection.** All state decisions still come
  from `deriveLiveBoard` (`$lib/live-now.ts`), the Overview's canonical
  board. New `$lib/live-today.ts` only projects/orders: tile views, ledger
  assembly, detail lines, flight-progress math (moved verbatim from the page).
- **D-2 — Daily/Weekly report preserved, demoted.** The account record
  (`DailySummary`/`WeeklySummary`, incl. `?date=`/`?week=` deep links and
  pickers) stays on Today below the live dashboard under a compact gold-ruled
  header. It is the only below-the-fold content left; removing it would be a
  feature removal, out of scope for a presentation redesign.
- **D-3 — OC row added via the existing endpoint.** Today passed `null` for
  OCs before, so OC participation never showed here. The page now makes the
  same best-effort `factionOcs({preset:"30d"})` call as Overview (fire-and-
  forget alongside `/today`; never blocks/errors the payload; kept across
  polls once loaded). The invariant-test pin was updated from
  `deriveLiveBoard(data, null, …)` to `deriveLiveBoard(data, ocs, …)` — the
  derivation and its invariants are unchanged. A failed first fetch renders
  an "Organized crime — Unavailable" ledger row rather than silently omitting.
- **D-4 — Honest synthesized rows.** The board omits null cooldowns and
  none/unavailable/complete bank+education. The ledger synthesizes one row
  each ("Unavailable", "None active", "Requires Limited", Ready-chip
  "Complete") so missing timers are visible as missing. Partial bar loss
  keeps the old note ("Some bars unavailable — Minimal access key").
- **D-5 — Bank/education detail folds into the ledger.** The two oversized
  blocks below the daily report are replaced by ledger detail lines
  (payout + projected profit; course + category) plus TornScope links
  (Money / Education). Principal, return %, annualized % and invested-at
  remain on the Money page via its link — a deliberate demotion, see
  Limitations.
- **D-6 — Resources are Torn-linked tiles, scope links stay secondary.**
  Tiles keep the existing whole-tile Torn.com links (gym/crimes/items) and
  `progressbar` semantics. Ledger rows keep Torn as primary; TornScope detail
  links (Faction, Education, Money, Travel history) are small secondary
  links. No nested anchors.
- **D-7 — Travel keeps page semantics.** Headline/sub/progress computation
  is byte-for-byte the old logic; only the presentation shrank (21px serif
  headline inline with the clock countdown, thin progress bar with a
  surface-3 track for paper contrast). Home/abroad/unavailable collapse to
  one line.
- **D-8 — Editorial identity kept, operational density added.** Gold rules
  (`.rule-gold`/`.kicker`) and serif numerals lead; row heights, tile type
  and section gaps are operational. Paper and Ink both come from the
  existing `--ds-*` tokens — no new colors, no framework, no dependencies.

## 4. Component changes

| File | Change |
| --- | --- |
| `apps/web/src/routes/today/+page.svelte` | Rewritten composition: slim masthead (24–30px greeting), resources → cooldowns/travel/upcoming grid → preserved daily/weekly report. Script logic preserved (poll 45s, visibility pause/resume, stale recheck, skew offset); OC fetch added (D-3). ~150 lines shorter than before. |
| `apps/web/src/lib/live-today.ts` (new) | Pure projections: `resourceTileView`, `ledgerTimersFor`, `ledgerDetail`, `readyText`, `scopeLinkFor`, `timerLabel`, `flightProgressPct`. |
| `apps/web/src/lib/components/ResourceBars.svelte` (new) | 2×2 mobile / 4-across desktop tiles; partial/full bar-unavailable notes. |
| `apps/web/src/lib/components/TimerLedger.svelte` (new) | Compact ruled ledger (~44px rows): Ready/collect/Complete chips, countdown + absolute time, honest fallback states, secondary scope links. |
| `apps/web/tests/live-today.test.ts` (new, 16 tests) | Tile semantics (full/stacked/unknown), ledger order + synthesized rows, bank/education detail, flight progress, page-composition and live-behavior pins. |
| `apps/web/tests/live-state-invariants.test.ts` | One pin updated for `ocs` (D-3); rationale commented in-test. |

Untouched: `live-now.ts`, `live.ts`, shared contracts, API/worker/database,
all other routes, the global shell/masthead/live strip.

## 5. Screenshots

Captured with `capture-screenshots.mjs` (this folder): the real web app in
headless Chromium with only its existing JSON endpoints intercepted by
clock-relative, schema-shaped mock payloads — three scenarios × mobile/
desktop × dark/light. Tooling note: needs `playwright-core` + Chromium
(`PLAYWRIGHT_MODULE`/`PLAYWRIGHT_CHROMIUM`, `LD_LIBRARY_PATH` for distro libs;
see header comment). Re-run: start `pnpm --filter @tornscope/web exec vite dev
--port 5199 --host 127.0.0.1`, then
`node docs/ui-redesign-2.13/live-today/capture-screenshots.mjs --label after`.

| Set | Files |
| --- | --- |
| Before (2.13.1) | `screenshots/before/today-traveling-{mobile,desktop}-{dark,light}.png` (+`-full.png`), `…-home-ready-mobile-{dark,light}.png`, `…-stale-unavailable-mobile-{dark,light}.png` |
| After | `screenshots/after/` same names |

Scenarios: **traveling** (mixed bars incl. one Full, drug+medical active,
booster ready, OC Planning, education active, bank active, flight to Japan);
**home-ready** (stacked Energy 400/150, all cooldowns Ready, bank mature,
education complete, at home); **stale-unavailable** (stale payload, Energy
bar null, booster null, travel/bank unavailable, education none).

Visual review notes: first mobile viewport now contains the masthead, all
four resources with countdowns, and every cooldown row; travel lands at the
fold. READY chips and the warning "Ready to collect" are instantly distinct.
Both themes use the 2.13.1 tokens only. No horizontal overflow anywhere.

## 6. Test results

- New: `live-today.test.ts` — 16/16 pass.
- Related suites (live-now items, state invariants, cooldown-stale, travel
  freshness, product-finish, economy-presentation) — pass (151 tests with the new file).
- Full suite: **2055 passed, 376 skipped, 0 failed** (149 files).
- `pnpm typecheck` clean; `svelte-check` 0 errors/0 warnings;
  `pnpm lint` 0 errors (49 pre-existing warnings in untouched files);
  `pnpm --filter @tornscope/web build` succeeds.

## 7. Acceptance criteria

1. ✅ Four resources immediately scannable — tiles, values obvious (`112 / 150 · 75%`).
2. ✅ Current/max obvious, real values incl. stacking.
3. ✅ Full-recovery countdowns clear (countdown + absolute "at HH:MM"; Full/stacked/unknown honest).
4. ✅ Cooldowns compact, fixed logical grouping (drug, booster, medical, OC, education, bank).
5. ✅ Ready states unmistakable (positive chips; bank collect = warning chip).
6. ✅ Travel understandable in one line + progress bar; inactive = one line.
7. ✅ Activity accessible (OC row, upcoming list, scope links to /faction, /education, /money, /travel).
8. ✅ Substantially less scrolling (table above; live section ≈ first viewport on mobile).
9. ✅ Both themes match 2.13.1 (existing tokens, gold rules, serif numerals, restrained teal/semantics).
10. ✅ No live behavior/data semantics changed — same endpoint, same derivation, same poll/stale/clock rules; diff touches no backend/shared/database code.

## 8. Known limitations

- **Total page height still includes the preserved daily/weekly report**
  (D-2). The live dashboard itself now fits ~one phone viewport; the record
  below is unchanged editorial content. If product wants Today to be
  live-only, that is a follow-up decision, not a presentation tweak.
- **Bank secondary economics demoted** (D-5): principal, return %,
  annualized % and invested date moved off Today to the Money page (linked
  from the row). Payout + projected profit remain on Today.
- **OC row timing**: it appears when the best-effort faction fetch resolves
  (typically within the first load); before that, no OC row is shown, and a
  failed fetch shows "Unavailable". Torn.com remains the OC action surface.
- **Travel freshness copy** is the page's pre-existing derivation (raw
  fields), not the Overview's `deriveTravelStatus` stale/landing states —
  preserved deliberately to avoid semantics change in this redesign.
- Screenshots use intercepted mock payloads (documented above), not a live
  production session; countdowns were clock-relative so they tick honestly.

## 9. Not done (per scope)

No commit, push, merge, release, Docker publish, or deployment. Branch
`feat/live-today-compact-dashboard` is ready for review; production 2.13.1
(`main`) is untouched.
