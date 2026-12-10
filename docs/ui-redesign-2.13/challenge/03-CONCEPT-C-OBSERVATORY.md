# Concept C — Immersive Data Observatory

Prototype: `/challenge/c` · Branch: `feat/ui-redesign-2.13.0-design-challenge` (2.12.0 base)
Screenshots: [desktop dark](screenshots/concept-c/concept-c-desktop-dark.png) ·
[desktop light](screenshots/concept-c/concept-c-desktop-light.png) ·
[mobile dark](screenshots/concept-c/concept-c-mobile-dark.png) ·
[mobile light](screenshots/concept-c/concept-c-mobile-light.png) ·
[full page](screenshots/concept-c/concept-c-desktop-dark-full.png)

## Visual identity
A dark field instrument (“wealth field” / “character field”) floating on a
near-black `#070a0c` ground with hairline `#1e2c33` structure; light mode is a
pale field `#e7eeee` with `#f8fbfb` panels. Charts are edge-to-edge on the
field (no panel card around the hero chart), annotations float on the data.

## Navigation architecture (the structural bet)
No rail, no top section tabs: a slim field bar (brand, period pills, concept
switch, sync pulse) and a **floating bottom dock** — a solid pill toolbar
(Overview/Today/Economy/Progression/Combat/Timeline/Settings) hovering over
the field on every viewport. Navigation is spatial, not structural.

## Composition & hierarchy
A shared **time spine** joins two aligned fields over the same range:
upper wealth field (380px net-worth area chart, huge tabular value, floating
NOW / Δ / PEAK annotation chips positioned on the data) → spine axis with
first/mid/last date ticks → lower character field (total battlestats area
chart from the real progression series, blue identity) so financial and
character progression are read against one timeline. Between the fields,
four drill chips (true income, true costs, cash, battlestat gain) toggle a
working drill-down strip with three real supporting figures each and ring
the related field. Bottom band: event river (activity on a connected node
line), attention instruments, live bars.

## Charts & KPIs
Charts *are* the page: full-bleed, transparent backgrounds, annotation chips
as data labels, dual-field comparison over one domain. KPIs are the floating
chips — tappable, stateful, explanatory — not tiles.

## Strengths
- The most innovative data-viz: wealth↔character alignment on one spine is a
  genuinely new TornScope idea, and the drill-down is real interaction.
- Desktop wow is high; the field/dock spatial model feels like an instrument,
  not a dashboard. Mobile fields/dock recompose sensibly.

## Trade-offs
- Highest build/maintenance complexity (viewport-aware chart heights, a
  second data fetch for the spine, floating-overlay positioning).
- The dock holds 7 destinations; ~25 routes don’t fit it — an overflow
  pattern is unproven here. The dock also floats over chart content at some
  heights.
- Operational data (live bars, attention) sits below two chart fields;
  scanning costs scroll. Light theme is the weakest of the three (washed field).
- Battlestat spine chart is steppy on sparse ranges (honest, but less pretty).

## Anti-superficial check vs 2.12.0
Nav changed (field bar + floating dock; sidebar abolished) ✓ · composition
changed (stacked fields on a spine) ✓ · hierarchy changed (charts first,
operations last) ✓ · KPIs are interactive chips ✓ · viz maximally integrated
(annotations, dual-field spine) ✓ · space used edge-to-edge ✓ · identity:
observatory instrument — distinct ✓ · mobile: own field stack + dock ✓ ·
light: designed but pale ✗/workable · “different generation?” — **yes,
immediately; the risk is that it feels like a demo of that generation**.
