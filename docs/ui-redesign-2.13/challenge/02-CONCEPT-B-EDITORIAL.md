# Concept B — Editorial Financial Intelligence

Prototype: `/challenge/b` · Branch: `feat/ui-redesign-2.13.0-design-challenge` (2.12.0 base)
Screenshots: [desktop dark](screenshots/concept-b/concept-b-desktop-dark.png) ·
[desktop light](screenshots/concept-b/concept-b-desktop-light.png) ·
[mobile dark](screenshots/concept-b/concept-b-mobile-dark.png) ·
[mobile light](screenshots/concept-b/concept-b-mobile-light.png) ·
[full page](screenshots/concept-b/concept-b-desktop-dark-full.png)

## Visual identity
A premium financial newspaper meets wealth analytics. Warm ink-on-paper in
both themes: light = paper `#f3eee2` / `#fffdf6` with gold rule `#8a6d1f`;
dark = “ink edition” `#151310` / `#1e1b16` with cream type and gold `#c9a24b`.
Newsreader serif carries figures, headlines and the lede; Inter carries
labels and tables. Hairlines and double rules replace boxes and shadows.

## Navigation architecture (the structural bet)
**There is no sidebar.** A newspaper masthead: dateline left, centered serif
wordmark, concept switch right; a double rule; then a centered small-caps
section row (Overview/Economy/Progression/Combat/Timeline/Settings) and a
typographic period row (“The period under review” — text buttons with a gold
underline, no pills). Navigation is horizontal, textual, and calm.

## Composition & hierarchy
An asymmetric **article**, 8/4 column grid on a ~1180px measure:
kicker → 96px serif-figure net worth → italic serif signed delta with its
baseline (“since 11-11-2026”) → byline row (measured window, extended wealth,
record note) → **Fig. 1**, a full-width chart treated as a printed figure with
caption and source line → drop-cap lede (the hedged wealth-story sentence) →
“Why it moved” as a ruled ledger **table** whose footer total reconciles to
today’s delta → “The 30D in brief” typographic stat blocks separated by
vertical rules. The rail is editorial furniture: Bulletin (attention),
Progression (a two-sentence mini-essay with serif figures), Live now,
Recent activity. Footer is a colophon: “Play Torn. Track everything.
Understand your progress.”

## Charts & KPIs
One chart, treated like journalism: gold line (theme-picked), honest caption
(“the line joins sightings, it does not interpolate earnings”), source line.
Statistics are sentences and ruled rows, never tiles; semantic color appears
only on signed figures.

## Strengths
- The most ownable identity of the three: immediately *TornScope*, unmistakably
  a new generation, and it matches the product’s own “private record of your
  Torn life” promise.
- First-fold question answered with the most gravity (serif figure + baseline).
- Light theme is home turf — the paper edition is the most beautiful light
  design of the three; dark is a true second edition, not an inversion.
- Lowest implementation complexity: no new interaction patterns beyond the
  period selector; tables/figures travel well to dense pages (Economy ledger).

## Trade-offs
- Density is deliberately low: scanning many series means scrolling an article.
- The section row holds six destinations comfortably; all ~25 routes need a
  considered overflow (“Sections” index) — solvable editorially (an index
  page is a newspaper device) but unproven in this prototype.
- Mobile is a long, elegant scroll; live state is below the fold lede.

## Anti-superficial check vs 2.12.0
Nav changed (masthead + horizontal section row; sidebar abolished) ✓ ·
composition changed (asymmetric article) ✓ · hierarchy changed (figure →
story → evidence) ✓ · statistics presented as typography/tables ✓ · chart
integrated as a captioned figure ✓ · space used as a printed page ✓ ·
identity: newspaper/ledger — wholly distinct ✓ · mobile: single-column
article order (bulletin first) ✓ · light: home theme ✓ · “different
generation?” — **unmistakably yes; this is the “Wow, is this really
TornScope?” candidate**.
