# Final design system — Editorial Financial Intelligence

Mechanism unchanged from 2.12 (Tailwind v4 `@theme inline` → runtime `--ds-*`
vars; `tornscope.appearance.v1` storage; accent/canvas/palette/density/motion
preferences all preserved). What changed is the *values* and the character of
the shared components — deliberately, in one pass, so all 29 routes inherit it.

## Tokens (defaults; canvas presets midnight/charcoal/slate/warm/mist unchanged as opt-ins)

| token | Ink edition (dark) | Paper edition (light) |
|---|---|---|
| `--ds-bg` | `#16130f` warm ink | `#f1ebdd` warm paper |
| `--ds-bg-raise` | `#1c1915` | `#eae2cf` |
| `--ds-surface` | `#221e18` | `#fffdf6` (sheets lift near-white) |
| `--ds-surface-2/3` | `#29241c` / `#332d23` | `#f7f1e3` / `#efe7d3` |
| `--ds-border` / strong | `#3d372a` / `#6b6350` | `#d9cdb2` / `#b3a37f` |
| `--ds-fg` / muted / faint | `#f0e9da` / `#b3a888` / `#8a7f68` | `#211d15` / `#655c47` / `#8d8271` |
| `--ds-rule` (new) | `#c9a24b` editorial gold | `#8a6d1f` |
| semantics | positive `#6fce8a`, negative `#e08a7a`, warning `#d9a84e` | positive `#1e7a45`, negative `#b23c2a`, warning `#8a6d1f` |

Mirrors synced: `lib/charts.ts` (CANVAS_SURFACE + `ct()`), `appearance-state`
(CANVAS_CHROME), `app.html` theme-color, `packages/ui`. Semantics still never
follow the user accent; accents (7) still restyle interactive elements only —
editorial gold rules are identity constants, like semantics.

## Typography & surfaces
Newsreader serif carries headlines, figures (`.display-figure` clamp
3.4–6rem; `.serif-num` for stat blocks) and captions; Inter carries UI/data.
Radii sharpened (card 16→6px, control 8→6px): depth comes from rules, not
rounding or shadow (panel shadow reduced to a single hairline offset).
`.rule-double` (3px double border-strong) is the masthead/section device;
`.kicker` is the gold tracked eyebrow; `.fig-caption` the serif-italic caption.

## Shared components (restyled in place, APIs preserved)
`PageHeader` → serif headline + double rule + kicker · `Panel` → serif titles,
italic captions · `KpiCard`/`Stat` → serif numerals, gold tick + tracked labels ·
`SectionHeader` → serif heading with gold italic index · `SegmentedControl` /
`SegmentedDateRange` → squared editorial tracks · `.tsv-table` → firmer head rule ·
buttons/inputs inherit squared radii via tokens.

## New editorial components (`lib/components/editorial/`)
- **Masthead** — wordmark, dateline/player/level, env chip, sync pill, alerts
  bell w/ unread count, Sections button, identity; gold-underlined section row.
- **LiveStatusStrip** — sticky slim live bar (bars, ready chips, next timers);
  one mount fetch, no polling; hides itself when live data is unavailable.
- **Bulletin** — attention feed as ruled notices (priority dot + sr text).
- **EditorialSection** — kicker + serif headline + lede composition block.
- **EditorialFigure** — chart as printed figure (double rule, label, source, caption).
- **ThenNowFigure** — see `04-THEN-AND-NOW.md`.
- **SectionsIndex** — route `src/routes/sections/+page.svelte` (see `02-NAVIGATION.md`).

Retired from the shell (files remain, unused): `NavRail`, `Header`, `MobileNav`.
`LiveNow` cockpit panel is no longer mounted on Overview (live strip + Today
page carry the board); the component file is preserved for the Today report.

## Chart language
One ECharts system (`Chart.svelte` + `lib/charts.ts`), re-tuned per edition:
warm axis/tooltip colors, gold-adjacent semantics, taller figure charts
(290–340px) via `EditorialFigure`, peak/low pins + mean line on hero series,
dual-grid aligned figures for Then & Now. Battlestat identity colors unchanged.
