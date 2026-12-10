# TornScope 2.12 — Design Direction & Design System (v0.3)

## 1. Direction: refine "precision calm", don't rebrand

v0.2 already embodies the brief's identity — warm graphite (never
blue-on-blue), editorial serif display + Inter UI, tonal surfaces with
hairline borders, one restrained accent, semantic color reserved for values,
tabular numerals everywhere. The 2.11.0 screenshots (`screenshots/before/`)
show a coherent product; what reads as "collection of pages" is inconsistent
*application* of the system (audit §4), not a wrong identity.

2.12 therefore:
- **Keeps** the palette, fonts, accent/canvas/density/motion preferences and
  every class/primitive name. A user's stored appearance must survive 2.12
  pixel-identically in structure.
- **Adds** the missing shared patterns (KPI cards, section headers, notices,
  generic segmented control, disclosure, progress bar, chip-xs) as *new*
  components in the same visual language — extending, never duplicating.
- **Tightens** the shell (collapsible rail, badges) and the Overview (KPI
  card row) as the reference implementation other routes migrate to.

Explicitly avoided per brief: neon/glass/gradient decoration, oversized
cards, gratuitous animation, generic-dashboard-template layout. Depth stays
tonal: canvas → surface → surface-2 → surface-3, hairline borders, one soft
panel shadow, popovers get `--shadow-pop`.

## 2. Foundations

### Color (unchanged values, formalized roles)
Dark default ("graphite"): bg `#0a0a0c`, bg-raise `#0f0f12`, surface
`#141417`, surface-2 `#1a1a1f`, surface-3 `#212128`, border `#232329`,
border-strong `#34343c`, fg `#f4f4f1`, fg-muted `#a2a2ab`, fg-faint `#7d7d87`.
Light ("paper"): bg `#f4f3ee`, surface `#fbfaf6`, surface-2 `#f1f0e9`,
fg `#26251f`, muted `#5b5a50`, faint `#83826f`, border `#dfded4`.
Semantic (never follow accent): positive `#3fd68f`/`#178a4e`, negative
`#f87171`/`#c53f3f`, warning `#f0b24a`/`#9a6a10`, info `#a78bfa`/`#6d4fd0`.
Accent default teal (main `#2dd4bf`, strong `#14b8a6`, deep `#0d9488` dark;
contrast-tuned light values) with 6 user presets. Canvas presets
(midnight/charcoal/slate dark; warm/mist light) shift only canvas/surface/
border layers.

Rules: components consume `--ds-*` via Tailwind `bg-*/text-*/border-*`
utilities only. Canvas (ECharts) colors come from `lib/charts.ts` getters —
with the standing constraint that canvas colors must use legacy comma
`rgba()` (zrender limitation, see `chart-colors.ts`).

### Typography (v0.3: formalize the de-facto scale)
Today: html 14.5px; Inter for UI; Newsreader for page titles/hero numerals;
tabular numerals via `.tnum`. Sizes are arbitrary literals ×446. v0.3 adds
`@theme` text tokens mapped to the sizes the app already uses, so migration
is search-and-replace, not redesign:

| Token | Size/leading | Use |
|---|---|---|
| `--text-display` | 32px/1.1 (serif) | PageHeader title |
| `--text-hero` | clamp(2.6rem,6vw,4.4rem) | `.hero-num` (exists) |
| `--text-kpi` | 22px/1.2 semibold | Stat/KpiCard value |
| `--text-body` | 13px/1.5 | default content |
| `--text-small` | 12px/1.45 | captions, sub-labels |
| `--text-micro` | 11px, 600, 0.14em uppercase | `.section-label` (exists) |

Labels: 11px medium fg-faint (Stat pattern). Numbers: `.tnum` always.

### Spacing, radii, controls (unchanged, now complete)
Radii: card 16px, tile 12px, control 8px, chips full. Controls: 34px
(30px small). Page rhythm: `.page-shell` max-w 80rem, padding 1rem→1.5rem,
block 2.5–2.75rem top. Density preference scales row/table padding only
(never below touch-usable heights <640px). Motion: 120ms color/border
transitions, 240ms rise-in; `prefers-reduced-motion` disables. v0.3 adds
`[data-motion="reduced"]` CSS honor (roadmap P1) and `--motion-*` tokens.

### Breakpoints
sm 640 · md 768 · lg 1024 (shell switch) · xl 1280 (rail labels).
Content max 1280px. Charts: container-clipped, `contain: inline-size`.

## 3. Component specifications (v0.3 additions in **bold**)

- **Sidebar/NavRail** — see `02-NAVIGATION-AND-OVERVIEW.md` §1.
- **PageHeader** — eyebrow dot + serif title + description + actions.
  v0.3: optional `trail` (section · page breadcrumb text in eyebrow).
- **KpiCard (new)** — card variant of `Stat`: label row (Confidence/Provenance
  badges), value (tone), delta slot (DeltaChip snippet), sub-line, optional
  footer slot (sparkline/trend), skeleton + unavailable (`—`, never fake 0)
  states. `StatStrip (new)` arranges 2–6 cards: `grid-cols-1 min-[420px]:grid-cols-2 xl:N`… (detail in §5).
- **SectionHeader (new)** — the repeated "label + right link" row:
  `.section-label` title, optional badges, right-aligned link/actions.
  Replaces ×6 hand copies on Overview alone.
- **Notice (new)** — tone banner (info/success/warning/error) with optional
  action + dismiss, `role="status|alert"`. Replaces 5 variants.
- **SegmentedControl (new)** — generic pill group: segments mode
  (`aria-pressed`, roving not required) and tabs mode (full LensSwitcher
  semantics: tablist, arrow keys, `aria-controls`). `SegmentedDateRange` and
  mode pills become instances; existing `LensSwitcher` delegates to it.
- **Disclosure (new)** — styled `<details>` with token marker/chevron,
  used by money/progression/SignalCard/WalletEquation successors.
- **ProgressBar (new)** — one bar (track `bg-surface-2`/border variants,
  accent/positive fill, optional marker), replaces 3 implementations.
- **Chip-xs (new class)** — `.chip` at 9–10px for micro status; kills the
  `!px-1.5 !text-[9px]` recipe ×12.
- **Panel / Stat / DeltaChip / badges / StateMessage** — unchanged APIs;
  `Stat` gains optional card usage via KpiCard composition, not edits.
- **Charts** — shared fragments stay. v0.3 height presets: hero 280,
  standard 260–280, compact 170, sparkline 48–56. Tooltips: `axisTimeTooltip`
  pattern (full timestamp + alternate zone) is the standard.
- **Tables** — `.tsv-table` + `overflow-x-auto` wrapper is the standard;
  v0.3 adds a column-priority rule: hide *secondary* columns <md with a
  visible "more in expanded row / desktop" affordance only where the row
  expands; otherwise scroll. Never silently drop primary data (activity/logs
  pattern is retired).
- **Dialogs/menus/tooltips** — P2: native `<dialog>`-based ConfirmDialog and
  a real tooltip (focus-reachable, touch-dismissable); native
  `confirm()/alert()` retired. Mobile sheet gains focus trap + scroll-lock.
- **Empty/loading/error** — `StateMessage` tokens unchanged; skeleton shapes
  matched to destination layout (`rows` for tables, `strip` for KPI rows).

## 4. Charts & Period-over-Period
Compare (`CompareToggle` + `?compare=prev` + `DeltaChip`) is visually
integrated as-is: delta slot in every KPI card/strip, `—` when unprovable.
No calculation changes. Sparklines reuse the series already fetched for the
page's main chart (no new endpoints).

## 5. Mobile rules (summary; detail in 02 §3)
KPI cards: 1 col <420px, 2 cols ≥420px, 4 at xl — never the fixed
`grid-cols-4`/`grid-cols-3` patterns found in combat/LiveNow. Controls wrap
full-width under titles. Tables scroll with sticky first column where
practical. Touch targets ≥44px for primary actions (tabs 56px already).
Dialogs become bottom sheets. No desktop shrink-wrap: density is designed
per pattern, per the audit's per-route notes.
