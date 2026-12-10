# TornScope 2.12 — Implementation Roadmap & Risk Assessment

## Roadmap

### P0 — Prototype (this branch, awaiting approval before merge)
Shell + Overview reference implementation, additive only:
1. `app.css` v0.3 additions: type-scale tokens, `.chip-xs`, sidebar width
   tokens, `[data-motion]` groundwork. No existing utility changes.
2. New components: `KpiCard`, `StatStrip`, `SectionHeader`, `Notice`,
   `SegmentedControl`; `Icon` gains `panel-left`, `arrow-up-right`.
3. `NavRail`: persisted manual collapse toggle, Alerts unread badge on its
   row (dead-code fix), tooltips in icon mode (already present).
4. `+layout`: demo/API banners → `Notice` (same copy/actions).
5. `Header`: touch targets ≥40px on bell/identity.
6. `SegmentedDateRange`: `aria-pressed` on segments; drop forced
   `[color-scheme:dark]` on its custom inputs (inherits theme).
7. Overview: Zone B `<dl>` strip → KPI cards (+ net-worth sparkline from
   existing series); section headers → `SectionHeader`; mode pill →
   `SegmentedControl`. Script/data logic untouched.
8. Docs (this folder) + before/after screenshots.

### P1 — Shared-pattern migration (after approval, per group)
- Economy: `/money` (KpiCard/StatStrip everywhere, Disclosure ×3, hardcoded
  donut hex → theme tokens), `/progression` (SectionHeader A–E, DeltaChip
  parity, sessions-table mobile strategy, `text-warn` fix), `/energy`
  (BreakdownList ×3→1), `/drugs` (provenance palette → `ct()` tokens,
  CompositionBar), `/education` (visible range note or drop hidden range
  dependency — owner decision; AccountEffects shared with merits),
  `/stocks`+`/merits` (ExpandableLedgerRow), `/travel` (single trip-log
  rendering, ProgressBar).
- Records & insights: `/insights` (reuse ProvenanceBadge), `/goals`
  (ProgressBar, ConfirmDialog begins), `/alerts` + settings tabs →
  `SegmentedControl` tabs mode; `border-edge` token fix; checkbox accent
  tokenization (`accent-teal-400` ×9 → `accent-accent`).
- Activities/history: `/activity` (stop dropping columns), `/timeline`
  (SegmentedControl pill, visible description strategy), `/logs`
  (load-more error slot), `/today` (StatusBanner/LiveBarRow; LiveNow
  cooldown grid — deliberate test updates).
- Combat & crimes: shared CoverageBanner + KpiStrip for both; crimes skill
  table → `.tsv-table`; combat KPI grid 4→2 cols on phones.
- Faction: URL-synced tabs (`?tab=`), delete dead stubs with redirect
  carrying the tab, PillTabs → SegmentedControl.
- System/admin: `/sync` ConfirmDialog, `/system` Panel cards, settings
  chip-toggle groups → SegmentedControl, `data-motion` CSS honor,
  Appearance reset-canvas fix, ConfidenceBadge `tabindex`.

### P2 — Platform completeness
Real tooltip component (replace 150× `title=`), ConfirmDialog everywhere
(native confirm/alert/format retired), MobileNav focus trap + scroll-lock,
table column-priority wrapper, `+error` → StateMessage, welcome button
tokens, type-token sweep (`text-[…]` → scale) route by route with screenshot
diffs. Each group ships with tests + before/after screenshots; no big-bang.

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Source-pinned tests (18 files grep `.svelte` sources) | Markup edits silently fail CI | Inventory pinned strings before each route migration (Overview: LiveNow mount + cockpit grid classes — preserved in P0); update tests *deliberately* in the same commit as intentional contract changes; run full web suite per phase |
| Nav model contract (`nav.test.ts`) | Renaming ids/hrefs breaks coverage test + persisted collapse keys | P0 changes presentation only; labels-only renames deferred to P1 owner decision |
| Appearance triplication (CSS ⇄ `chart-colors.ts` ⇄ `chart-palettes.ts` ⇄ bootstrap JS) | Color drift between canvas and DOM | P0 adds no colors; any future palette change edits all copies + unit tests (`appearance.test`, `chart-colors.test`) |
| ECharts canvas color parsing (legacy `rgba()` only) | Hover crashes blank charts (1.0.1 bug) | All new canvas colors via `charts.ts`/`chart-colors.ts` helpers; sparkline uses existing `tealArea()`/`C.accent` |
| Hydration/no-flash appearance bootstrap | Theme flash or SSR mismatch | No changes to bootstrap/storage keys in P0; `[data-motion]` CSS is additive and keyed off existing attribute |
| iOS stale-canvas page widening | Horizontal page scroll on phones | Keep `Chart.svelte` containment untouched; sparkline reuses the same wrapper |
| Overview load-guard/cache-first logic is subtle (2.0.7/2.6.2 bug history) | Regressions freeze or falsify the cockpit | P0 touches zero `<script>` logic on Overview; verified by existing overview/cockpit tests + demo-seed screenshots |
| Scope creep into all routes | Unreviewable diff | P0 isolated to shell + Overview + additive CSS/components; everything else is spec-only until approval |
| Light theme regression | Dark-only polish breaks paper theme | Light screenshots in every verification set; all new styles consume dual-theme tokens (spot-checked: `--ds-*` only) |

## Boundaries honored in P0
No commits/push/tag/deploy (branch is local only), no API/DB/worker changes,
no new dependencies, no route removals, no calculation changes. Stop point:
approval of this prototype before P1.
