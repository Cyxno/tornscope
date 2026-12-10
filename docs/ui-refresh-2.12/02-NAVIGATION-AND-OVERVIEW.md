# TornScope 2.12 — Navigation Redesign, Overview Specification, Mobile

## 1. Navigation redesign

**Constraint:** `lib/nav.ts` is the single semantic model, pinned by
`nav.test.ts` (every route exactly once, hub-first families, mobile groups).
Hrefs, family ids and collapse-persistence keys do not change in 2.12.

### Desktop rail (prototype implements)
- **Manual collapse toggle.** Today width is breakpoint-driven only
  (68px lg–xl, 228px ≥xl). v0.3 adds a persisted user toggle
  (`tornscope:nav-rail-collapsed`): expanded = 228px labelled at ≥xl
  (icon-only below xl as today); collapsed = 68px icon rail at every width,
  labels via `title=` tooltips (already the lg pattern). Toggle lives in the
  brand row; `aria-expanded` on the button; choice never hides the active
  family (existing auto-expand rule preserved).
- **Active state:** left accent bar + `bg-surface-2` + accent icon (exists) —
  kept. Family with active child lights up (exists).
- **Alerts unread badge on the Alerts row** (fixes dead footer code — audit
  §2): count pill at row end (labelled) / corner dot (icon-only), same
  `alertUnread` 60s poll.
- **Footer account block** (exists): sync pulse → `/sync`, identity →
  `/settings`, system-health/changelog utilities, build text. Kept; gains
  the collapse toggle. Environment chip stays under the brand.
- **Icons:** existing `Icon.svelte` set (Lucide-style paths). Add only:
  `panel-left` (toggle), `arrow-up-right` (external/attention rows, replacing
  text `↗`). No icon dependency.

### Grouping (presentation labels only — optional P1)
Current sections map to brief product areas without route changes:
Core (`/`, `/today`) = Overview · Intelligence = Records & Insights +
Notifications · Analytics families = Economy/Progression/Activities ·
Gameplay = Combat & Crimes · Specialty = Rewards & games · System footer =
Administration. Prototype keeps labels; renaming "Gameplay"→"Play" etc. is a
P1 decision for the owner (test pins ids, not display labels — verified).

### Mobile (unchanged structure, polished)
Bottom tabs (Overview/Today/Activity) + More sheet with ≤2-open accordion
(exists, good targets). Header context bar keeps brand + current-page label +
sync + identity. Prototype: bell/identity touch targets raised to ≥40px.
P2: sheet focus trap + scroll-lock; tabs gain Alerts badge.

### Page headers & breadcrumbs
`PageHeader` gains optional `trail` (e.g. "Analytics · Progression") rendered
in the eyebrow; Overview masthead (custom, greeting-led) uses the same label
style. No route invents a new header pattern after P2.

## 2. Overview redesign specification (prototype implements)

**Principle:** identical data, endpoints, calculations, zone order logic
(focus prefs), permission/empty/error behavior, and pinned markup contracts
(`<LiveNow today={today} ocs={myOcs}>`, `xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]`).
Only layout/presentation of Zone B/C changes; Zone A cockpit is untouched.

| Zone | 2.11 layout | 2.12 prototype |
|---|---|---|
| Masthead | Greeting, status line, controls (SegmentedDateRange, Compare, Last week, mode pill) | Same content; mode pill → `SegmentedControl`; controls wrap full-width <sm |
| A · Cockpit | LiveNow + Needs attention + Goals mini | **Unchanged** |
| B · Financial snapshot | Hero net-worth numeral + open `<dl>` strip (4 hand cells) | **KPI card row**: Net worth card (hero value 40px, PoP `DeltaChip` slot, extended-wealth sub-line, sparkline footer from existing `networthSeries`, ConfidenceBadge) + True income + True costs + Cash on hand cards (advanced) / Battlestats today + Training today + Cash (simple). Same figures/titles/tooltips as the `<dl>` cells |
| C · Trend | Open section, section-label header | `SectionHeader` + chart in `Panel` (flush) — chart option identical |
| C · Today story | Open section; side lenses as text rows | `SectionHeader`; content unchanged (diverging bars, three lenses) |
| C · Decision strip | Section header hand markup | `SectionHeader` |
| C · Recent activity | Hand list | `SectionHeader`; rows unchanged |
| C · Beyond money | 7 hand rows | `SectionHeader`; rows unchanged |

Hierarchy goal: greeting → live state → money at a glance (cards) → trend →
today's story → attention/activity. The user reads account development
without navigating: hero net worth + sparkline + PoP delta are visible in
Zone B, one scroll above the full trend.

**No invented metrics:** sparkline plots `data.networthSeries[].total` — the
exact series already rendered by the trend chart. Simple-mode cards reuse
`todaySummary.progression` figures already shown in the old strip.

## 3. Mobile recommendations (from audit, applied to prototype)
- KPI row: 1 col <420px → 2 cols → 4 cols xl. Values truncate compactly
  (`formatMoneyCompact` already); labels never wrap the value.
- Masthead controls: SegmentedDateRange already wraps; ensure
  Compare/mode sit on their own row full-width on phones.
- Cockpit: LiveNow stacks above attention/goals (existing); cooldown tiles
  `grid-cols-3` truncation at 320px noted for P1 (LiveNow is pinned by tests —
  change deliberately with test updates, not in prototype).
- Charts: fixed heights reviewed per chart (sparkline 48px is height-safe);
  axis `hideOverlap` already handles narrow widths.
- Tables (P1/P2 routes): scroll-with-sticky-first-column; never drop primary
  columns; expandable rows carry hidden detail on mobile.

## 4. Verification plan for prototype
Typecheck + svelte-check + lint + web tests green; build; screenshots
(desktop 1440, mobile 390; dark + light) before/after from the same demo
seed; manual pass over Overview interactions (range switch, compare toggle,
mode switch, cockpit links) with network-visible reloads.
