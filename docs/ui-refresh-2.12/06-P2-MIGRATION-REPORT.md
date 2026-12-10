# TornScope 2.12 — P2 Migration Report (all remaining groups)

Branch: `feat/ui-refresh-2.12.0-prototype` (local-only, **no commits**).
Before/after evidence: `screenshots/p2-before/` (42 shots) →
`screenshots/p2-after/` (50 shots incl. ConfirmDialog fixture + faction
`?tab=oc` deep-link shot). Demo seed on a local embedded-Postgres stack;
production untouched. Executed group-by-group (A→F), each visually
reviewed with tests before continuing.

## Every migrated route

- **P2-A Crimes & Combat** — `/crimes`: hero 40px `<dl>` → `KpiCard`
  (`valueSize="display"` added), secondary strip → `StatStrip`, skill
  table → `Panel` flush + `.tsv-table` + footer footnote (was a bespoke
  table bypassing both), jailed tile → `Notice`, zebra kept, hover
  tokenized. `/combat`: coverage tile → new shared `CoverageBanner`
  (also used by crimes), secondary strip → `StatStrip`, respect tile →
  `Notice`, directional grids fixed `grid-cols-4`→`grid-cols-2 min-[420px]:grid-cols-4`
  (were cramped on phones). Directional open columns deliberately kept
  (paired open layout, not cards — documented exception).
- **P2-B Racing & Activities** — no racing route exists in TornScope
  (nothing to migrate; noted rather than invented). `/activity`:
  KPI strip → cards, 3 section headers → `SectionHeader`, **hidden
  Items/Progression/Ledger columns unhidden** (mobile now scrolls instead
  of losing data). `/today`: hospital/jail boxes → `Notice`, stale chip
  → `chip-xs`, flight bar → `ProgressBar`, tracking normalized;
  DailySummary: error/invalid-date boxes → `Notice`, chips/tracking
  tokenized; WeeklySummary: stat grid → flat `KpiCard`s (DeltaChip slots),
  Highlights/Activity tiles → `Panel`. `/faction`: tabs →
  `SegmentedControl` + **`?tab=` URL sync** (deep links work; legacy
  subroute redirects now carry `?tab=oc|wars`, verified live 308s),
  per-tab permission blank-body fixed, overview strip → cards,
  history/current-war hand tiles → `Stat`, table headers/wrappers
  tokenized, dead `ComingSoon` stub pages + component deleted.
  `/casino`, `/rewards`, `/hunting`: KPI strips → cards, headers →
  `SectionHeader`, hidden columns unhidden. `/rewards-games`: radius
  token + `arrow-up-right` icon (was rotated chevron hack).
- **P2-C Records & Insights** — `/insights`: both filter chip groups →
  `SegmentedControl` (extended with count suffixes), headers →
  `SectionHeader`, insufficient-history banner → `Notice`, hand-copied
  "inferred" provenance → `ProvenanceBadge` (gained optional `title`
  override), chips → `chip-xs`. Record definitions, evidence selection,
  windows and coverage semantics untouched (insights-page/goals tests
  green; two source-pin assertions updated deliberately for the shared
  control contracts). `/goals`: lookback pill → `SegmentedControl`,
  error banner → `Notice`, **delete `confirm()` → new `ConfirmDialog`**
  (native `<dialog>`, focus-trapped, Esc/backdrop cancel), date inputs
  lose forced dark color-scheme, progress bar semantics kept verbatim.
- **P2-D History & Timeline** — `/timeline`: type pill →
  `SegmentedControl`, **date-range picker mounted** (the feed was always
  range-driven; the control now honestly exposes it), descriptions no
  longer dropped on mobile (second line instead of `hidden lg:inline`).
  `/logs`: load-more failure no longer replaces the loaded table
  (separate error slot + retry Notice), Summary column unhidden,
  payload-digest label tokenized.
- **P2-E Notifications & Settings** — `/alerts` + `/settings` tab rails →
  generalized `LensSwitcher` (now with `label`/`idPrefix`/`controls`
  props; proper tablist semantics + arrow-key roving, previously absent).
  Settings: message → `Notice`, four single-select chip groups →
  `SegmentedControl` (multi-toggle decision-domain chips kept — wrong
  control kind), danger zone de-nested (no Panel-in-section double
  border), new `.btn-warning` token replaces an ad-hoc warning button.
  `NotificationsSettings`: all hand inputs → `.input`, checkboxes
  `accent-teal-400` → `accent-accent` (×5+3 in AlertsRules), hand pill
  buttons → `.btn` tokens, notice → `Notice`. `AlertsChannels`: notice →
  `Notice`, delete `window.confirm` → `ConfirmDialog`. `AppearanceTab`:
  reset now includes `canvas` (was silently kept), theme preview accent
  dot follows the chosen accent. Preferences, quiet hours, unread counts
  and alert behavior are byte-identical flows (same handlers/endpoints).
- **P2-F Admin & remaining** — `/sync`: backfill `confirm()` →
  `ConfirmDialog`, notice → `Notice`, nested-table header tokenized,
  `▸` glyph → `Icon` chevron. `/system`: `rounded-xl` tiles → radius
  token. `/changelog`: label size tokenized. `/welcome`: hand-rolled
  primary buttons → `.btn .btn-primary` (onboarding logic untouched).
  `+error`: reviewed, kept (status display is intentional; no token
  violations). `MobileNav`: sheet gains Tab focus-trap + body scroll
  lock (focus return already existed).

## Shared components added/extended in P2
New: `CoverageBanner`, `ConfirmDialog`. Extended (backwards-compatible):
`LensSwitcher` (label/idPrefix/controls, readonly tabs), `SegmentedControl`
(count suffix), `ProvenanceBadge` (title override, tracking token),
`SectionHeader` (class passthrough), `StatStrip` (3-col), `KpiCard`
(display size), `Stat` (md size + inferred provenance, from P1),
`.btn-warning` CSS token. `ConfidenceBadge` chip tokenized; its comment
corrected (tooltip is supplemental, label is the accessible text — the
previous "reachable via focus" claim was false and a tabindex experiment
was reverted for a11y warnings).

## Test-pin updates (deliberate, semantics preserved)
- economy-presentation: SegmentedControl mode pill, Disclosure testid prop.
- goals-page / insights-page: accessible-group assertions now check the
  shared `SegmentedControl`/`ariaLabel` contract (rendered semantics
  unchanged: role=group + aria-pressed).
- product-finish PF-017: redirect targets now `/faction?tab=wars|oc`.

## Consolidated verification
| Check | Result |
|---|---|
| `svelte-check` | **0 errors, 0 warnings** |
| `tsc -b` | **clean** |
| `pnpm lint` | **0 errors** (49 pre-existing warnings) |
| Web suite | **491 passed (34 files)** |
| Full suite | 2020 passed, 376 skipped, **5 failed** — the known pre-existing worker travel-live-detection failures (unchanged; worker untouched) |
| Production build | **success** |
| Route inventory | 30 → 28 `+page.svelte` files; deletions are only the two unreachable ComingSoon stubs (308 redirects preserved with `?tab=` deep links, curl-verified); all 28 real pages present; nav coverage test green |

Visual: before/after desktop+mobile for every migrated route; light theme
on crimes/insights/alerts/faction/activity/money/progression samples;
Compare mode verified (progression); faction `?tab=oc` deep link verified;
ConfirmDialog verified via fixture (desktop+mobile, incl. `m-auto`
centering fix); mobile overflow reviewed per group — tables now scroll
with all columns present. Empty/permission states: exercised live where
the demo seed allows (education empty, travel incomplete, drugs unknown
provenance); permission branches are code-preserved behind the same
`StateMessage` wiring.

## Remaining inconsistencies / known exceptions (honest list)
1. Native `title=` tooltips remain everywhere (~150) — a real tooltip
   component is the one P2 roadmap item **not** done: it touches every
   page and deserves its own reviewed pass. Badges' visible labels remain
   the accessible text.
2. Combat directional columns and travel's dual table/card trip log kept
   as deliberate exceptions (documented above).
3. Some one-off densities remain: nested dense tables (`!text-xs` removed
   where noted; sync nested table keeps cell padding customs), WeeklySummary
   `!text-[15px]` heading override, LiveNow/today live-bar gradient fill
   (pre-existing conscious choice in both), rehab CSS bar trend on drugs.
4. Education's hidden date-range reload kept (documented P1 decision).
5. `+error` page unchanged beyond review.

## Coverage
All 28 user-facing pages migrated (Overview P0; Economy+Progression P1;
the remaining 18 pages + shared summaries in P2), plus shell, layout
banners and mobile nav. No backend/database/API changes, no new
dependencies, no commits. **Stop point: final UI review approval.**
