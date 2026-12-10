# TornScope 2.12 — P1 Route Migration Report (Economy + Progression)

Branch: `feat/ui-refresh-2.12.0-prototype` (still local-only; **no commits**).
Baseline for before/after: P0 prototype state (new shell, unmigrated routes).
Screenshots: `screenshots/p1-before/` (22) → `screenshots/p1-after/` (24,
incl. Progression Compare-on and the AccountEffects fixture verification).
All shots: demo seed on a local embedded-Postgres stack; production untouched.

## New shared components (compatibly extended existing ones)
- `Disclosure.svelte` — the one styled `<details>` (money ×3, EconomySimple
  cash details, travel coverage/unmatched). Optional `summaryRight` slot
  and `testId` passthrough (source-pinned test).
- `ProgressBar.svelte` — thin data bar (money consumption/conversion,
  travel haul, education categories, merits concentration).
- `ExpandableRow.svelte` — stocks/merits accordion row (toggle semantics
  shared once; header/detail stay page snippets).
- `AccountEffects.svelte` — combined merit+education effects list in flat
  (Education) and grouped (Merits) variants. Fixes drift found in audit:
  the Merits copy hardcoded education contributions as positive; direction
  is now honored in both (values unchanged, never summed).
- `BreakdownList.svelte` — energy Sources/Uses/Losses rows (were ×3 copies).
- Extensions: `StatStrip` cols 4|5|**6**; `KpiCard` `flat` (in-Panel use)
  and `sub: string | null`; `Stat` gains `valueSize="md"` and both accept
  `provenance="inferred"`; `SectionHeader` gains `index` (lens/section
  numerals); `PageHeader` `trail` (P0).

## Economy (completed first, visually reviewed, then Progression)
- **/money**: four lens KPI strips → `StatStrip`+`KpiCard` (DeltaChip slots
  preserved); position/estimated-context/sales/transfers hand tiles →
  `KpiCard`; lens headers → `SectionHeader` with index; stale-cash and
  interest-incomplete banners → `Notice`; three `<details>` → `Disclosure`;
  Simple/Advanced pill → `SegmentedControl`; `!`-chip/input overrides →
  `chip-xs`/plain `.input`; consumption + conversion bars → `ProgressBar`.
  All copy, calculations, URL/lens state, permission and empty states
  preserved (economy-copy/benefit tests green; two assertions updated
  deliberately for the SegmentedControl/Disclosure contracts).
- **/stocks**: view chips → `SegmentedControl`; ledger shell → `Panel`;
  rows → `ExpandableRow`; status chips → `chip-xs`; sort select tokenized.
- **/travel**: KPI `<dl>` → 5 `KpiCard`s; coverage + unmatched-purchase
  disclosures → `Disclosure` (summary-right spend figure preserved);
  stale banner → `Notice`; destinations header → `SectionHeader`; haul
  bars → `ProgressBar` (palette colors via fill style); chips tokenized.
  Deliberate deviation: the dual desktop-table/mobile-card trip log is
  **kept** — the mobile cards are better than a 9-column scroll and no
  information is duplicated incorrectly today (both render the same haul
  rows from one helper). Flattening it is a P2 candidate, not P1.
- **EconomySimple**: cash-details → `Disclosure` (`data-testid` preserved
  via prop), inline text buttons → `.text-link` tokens, label tracking
  normalized to the section-label token.

## Progression
- **/progression**: section headers A–E → `SectionHeader` (index prop);
  chart-mode pill → `SegmentedControl`; Training strip → `KpiCard`s;
  normal-vs-jump tiles → flat `KpiCard`s; reconciliation tiles → flat
  `KpiCard`s; happy-jump detail tiles → `Stat` (the component they
  duplicated); dead `text-warn` class fixed → `text-warning`;
  account-counters "More" disclosure given the shared chevron/marker
  treatment. **Kept deliberately:** the conditional summary grid stays
  `Stat` cells — its 1–5 variable composition is test-pinned
  (`{#each summaryCards…}`, `summaryGridClass`) and is exactly `Stat`'s
  use case; the gain card's PoP delta stays in its sub-line (same pinned
  composition). No currency formatters added (semantic-units green).
- **/energy**: balance `<dl>` → 5 `KpiCard`s (provenance badges now in the
  card header, same levels incl. inferred); coverage tile → `Notice`;
  Sources/Uses/Losses → one `BreakdownList`; intelligence strip → flat
  `KpiCard`s.
- **/education**: effects list → shared `AccountEffects` (flat);
  category bars → `ProgressBar`; filter pills → `SegmentedControl`;
  search input → `.input`. **Decision (documented):** the hidden
  date-range reload dependency is **kept unchanged** — the education block
  is range-independent account state (page copy already says so), and
  adding a picker would be a placebo control; removing the reload is a
  data-fetch change outside a presentation migration. Revisit in P2.
  Demo seed carries no education block, so the flat variant was verified
  via a temporary fixture route (screenshot in `p1-after/effects-check*.png`,
  route deleted after capture; grouped variant verified live on Merits).
- **/merits**: effects → `AccountEffects` (grouped); ledger → `Panel` +
  `ExpandableRow`; filter chips → `SegmentedControl`; concentration bars
  → `ProgressBar` (label column widened at sm+); inputs tokenized.
- **/drugs**: KPI `<dl>` → 6 `KpiCard`s; **provenance segment colors
  tokenized** (were hardcoded dark hexes): faction→`ct().positive`,
  personal→`ct().accent`, other→`ct().inflowRamp[4]`, opening→`ct().warning`,
  unknown→neutral palette slot — identical hues in dark, correct in light;
  stale banner → `Notice`; rehab stat tiles → flat `KpiCard`s with
  `grid-cols-1 min-[420px]:grid-cols-3` (was cramped fixed 3-col <360px);
  filter chips tokenized (multi-select — `SegmentedControl` is
  single-select, so hand chips remain by design).

## Consolidated verification (§8 gates)
| Check | Result |
|---|---|
| `svelte-check` | **0 errors, 0 warnings** |
| `tsc -b` (typecheck) | **clean** |
| `pnpm lint` | **0 errors** (49 pre-existing warnings, untouched files) |
| Web suite (`apps/web/tests`) | **491 passed (34 files)** |
| Full suite (`pnpm test`) | 2020 passed, 376 skipped, **5 failed** — the known pre-existing worker travel-live-detection failures (stash-verified on clean 2.11.0 in P0; worker untouched, tracked separately per instruction) |
| Production build (`@tornscope/web build`) | **success** |

Visual: before/after for all 8 routes, desktop+mobile dark; money +
progression light desktop+mobile; money/progression full-page; Progression
Compare-on (delta in gain-card sub-line); chart interactions exercised via
render (dataZoom charts on energy/drugs unchanged); no horizontal overflow
in mobile frames. Empty/incomplete states: demo seed exercises several
live (travel incomplete profit, drugs unknown provenance, education empty
state in both before/after); permission states are code-preserved behind
the same `StateMessage` wiring (not reproducible with full-access demo).

## Boundaries honored
Presentation only: no API/DB/worker/calculation/PoP/record changes; no new
dependencies; no commits/push/deploy. Routes migrated: money, stocks,
travel, progression, energy, education, merits, drugs (+ EconomySimple).
Stop point: approval before the remaining groups (Activities, Combat &
Crimes, Records & Insights, History, Notifications/Settings, Admin).
