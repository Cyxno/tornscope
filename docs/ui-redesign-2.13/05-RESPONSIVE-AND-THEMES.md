# Responsive & theme decisions

## Themes (both first-class, neither inverted)
- **Paper (light):** warm `#f1ebdd` canvas, sheets lift to `#fffdf6`, ink
  `#211d15`, gold rule `#8a6d1f`. Serif figures are the loudest element;
  chart gridlines/fills re-tuned (warm cream fills, brick-red negatives).
- **Ink (dark):** warm-black field `#16130f`, cream ink `#f0e9da`, muted gold
  `#c9a24b`; chart area fills use accent alpha over ink; tooltip is sheet-colored.
- **Accent preferences** (teal/blue/indigo/violet/emerald/amber/rose) still
  drive interactive accents (links, live line, active pills) in both editions;
  editorial gold rules are identity constants. Semantics never follow accent.
- Canvas presets (midnight/charcoal/slate/warm/mist) remain available opt-ins;
  their CSS is unchanged — the new ink/paper ladders are the `graphite`/`paper`
  defaults only. Density/motion preferences untouched and honored in CSS+charts.

## Responsive decisions
- **Shell:** masthead compresses (wordmark + actions; dateline collapses;
  section row scrolls horizontally instead of shrinking text). No bottom tab
  bar anywhere; the live strip is the persistent status surface and scrolls
  horizontally on small screens (bar tracks hidden <sm, relatives <xl).
- **Pages:** flagship compositions stack in reading order (headline → figure
  → story → rail content); article measure ~1150px centers long-form pages,
  data pages keep the 1280px shell. Tables keep `overflow-x-auto` with
  min-widths where density demands it (logs, ledgers) — scroll inside the
  table region, never page-level overflow.
- **390px audit:** every shipped route measured `scrollWidth == clientWidth`
  after fixes (one real overflow found and fixed: AccountEffects grid track
  on Merits/Education). Touch targets: masthead actions ≥36–44px, section
  links ≥40px tall, table rows unchanged. Figures use clamp() so serif
  numerals shrink gracefully without wrapping mid-number.
- **Tablet (768–1024):** two-column article grids collapse below `lg`;
  masthead wordmark/actions unchanged; live strip shows tracks, hides relatives.
