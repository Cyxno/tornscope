# 2.13 Design Challenge — Comparison & Recommendation

Branch `feat/ui-redesign-2.13.0-design-challenge` · base: 2.12.0 `main` (`b0a8fa8`) ·
routes: `/challenge/a` `/challenge/b` `/challenge/c` (isolated; production shell
bypassed only there). Same demo player, dataset, 30D range, viewports
(1440×950 / 390×844), Advanced mode for every shot.

## Evidence — look first, read second

| | Desktop dark | Desktop light | Mobile dark | Mobile light | Full page |
|---|---|---|---|---|---|
| **Baseline 2.12.0** | [view](screenshots/baseline-2.12/overview-desktop-dark.png) | [view](screenshots/baseline-2.12/overview-desktop-light.png) | [view](screenshots/baseline-2.12/overview-mobile-dark.png) | [view](screenshots/baseline-2.12/overview-mobile-light.png) | [view](screenshots/baseline-2.12/overview-desktop-dark-full.png) |
| Graphite Ledger prototype (previous round) | [screenshots/graphite-ledger/overview-desktop-dark.png](screenshots/graphite-ledger/overview-desktop-dark.png) | [screenshots/graphite-ledger/overview-desktop-light.png](screenshots/graphite-ledger/overview-desktop-light.png) | [screenshots/graphite-ledger/overview-mobile-dark.png](screenshots/graphite-ledger/overview-mobile-dark.png) | [screenshots/graphite-ledger/overview-mobile-light.png](screenshots/graphite-ledger/overview-mobile-light.png) | [screenshots/graphite-ledger/overview-desktop-dark-full.png](screenshots/graphite-ledger/overview-desktop-dark-full.png) |
| **A · Command Center** | [view](screenshots/concept-a/concept-a-desktop-dark.png) | [view](screenshots/concept-a/concept-a-desktop-light.png) | [view](screenshots/concept-a/concept-a-mobile-dark.png) | [view](screenshots/concept-a/concept-a-mobile-light.png) | [view](screenshots/concept-a/concept-a-desktop-dark-full.png) · [rail expanded](screenshots/concept-a/concept-a-rail-expanded.png) |
| **B · Editorial** | [view](screenshots/concept-b/concept-b-desktop-dark.png) | [view](screenshots/concept-b/concept-b-desktop-light.png) | [view](screenshots/concept-b/concept-b-mobile-dark.png) | [view](screenshots/concept-b/concept-b-mobile-light.png) | [view](screenshots/concept-b/concept-b-desktop-dark-full.png) |
| **C · Observatory** | [view](screenshots/concept-c/concept-c-desktop-dark.png) | [view](screenshots/concept-c/concept-c-desktop-light.png) | [view](screenshots/concept-c/concept-c-mobile-dark.png) | [view](screenshots/concept-c/concept-c-mobile-light.png) | [view](screenshots/concept-c/concept-c-desktop-dark-full.png) |

All 21 challenge shots: no horizontal overflow, no page errors (fresh browser
per shot, headless-shell Chromium, local demo stack).

## Comparison matrix

Scores: ● excellent ◐ good ○ weak — judged on the screenshots + code.

| Criterion | A · Command | B · Editorial | C · Observatory |
|---|---|---|---|
| Visual impact | ◐ striking console, familiar genre | ● masthead + serif figure stops the scroll | ● edge-to-edge fields, floating dock |
| Originality vs 2.12 | ◐ rail→hover-rail, workspace+inspector IA | ● sidebar abolished; article composition | ● dock + time-spine fields |
| Information hierarchy | ● strip→chart→worksheets; live in inspector | ● figure→story→evidence; baseline stated | ◐ charts first; ops below the fold |
| Data visualization | ◐ stats-header chart, sparkline cell | ◐ captioned gold figure, ledger table | ● dual-field spine, annotations, drill chips |
| Usability (all ~25 routes) | ● rail model already proven at this IA size | ◐ section row needs an index overflow design | ○ 7-slot dock cannot hold the route set |
| Information density | ● highest | ○ deliberately low | ◐ medium (fields + chips) |
| Desktop experience | ● workspace efficiency | ● composed, calm, premium | ● immersive |
| Mobile experience | ● proven tab pattern, 2×2 strip | ◐ elegant article scroll; long | ◐ fields stack; dock truncates labels at 390 |
| Dark/light consistency | ● both designed (cool console pair) | ● both designed (paper / ink editions) | ◐ dark strong, light washed |
| Implementation complexity | ◐ medium (rail state, inspector) | ● lowest (static composition, tables travel) | ● highest (viewport charts, 2nd fetch, overlays) |
| Long-term identity fit | ◐ “better monitoring tool” trajectory | ● “private record of your Torn life” — ownable | ◐ memorable, trend-exposed |

## Anti-superficial test (per concept, vs 2.12.0)

| # | Test | A | B | C |
|---|---|---|---|---|
| 1 | Navigation architecture changed meaningfully | ✓ icon rail + push-expand + command bar | ✓ masthead abolishes sidebar | ✓ field bar + floating dock |
| 2 | Page composition changed | ✓ workspace + inspector | ✓ asymmetric article 8/4 | ✓ stacked fields on a spine |
| 3 | Information hierarchy changed | ✓ live exiled to inspector | ✓ headline→story→evidence | ✓ viz first, operations last |
| 4 | Statistics presented differently | ✓ divided mono strip | ✓ typography + ruled tables | ✓ interactive drill chips |
| 5 | Visualizations more integrated | ✓ stats header + mean/pins | ✓ captioned figure w/ source line | ✓ annotations + dual-field spine |
| 6 | Screen space used differently | ✓ console grid | ✓ printed page measure | ✓ edge-to-edge field |
| 7 | Distinct visual identity | ◐ genre-familiar console | ✓ newspaper/ledger | ✓ observatory instrument |
| 8 | Mobile genuinely different | ✓ own tabs + strip | ✓ article order (bulletin first) | ✓ field stack + dock |
| 9 | Light intentionally designed | ✓ cool console | ✓ paper home theme | ◐ pale field |
| 10 | 2.12 user: “different generation?” | ✓ operationally | ✓✓ immediately, by brand | ✓ immediately, by novelty |

No concept fails the test; they fail *differently* — A on identity ownership,
C on route-scale usability and build risk, B on density/route-overflow design.

## Recommendation: **B — Editorial Financial Intelligence**, with one borrowed instrument

**Adopt Concept B as the 2.13 identity and composition system**, and borrow
exactly one element from C — the **shared time spine** — recast in B’s own
language: a “Then & Now” double figure on Overview/Progression (wealth chart
with the total-battlestats chart aligned beneath it on one date axis,
captioned like Fig. 1 / Fig. 2). That is coherent, not collage: then/now
alignment *is* an editorial device, and B already proved the figure+caption
discipline. Nothing is borrowed from A: its command-bar density would break
the masthead’s calm, and its best idea (persistent live/attention visibility)
survives in B as the rail’s Bulletin + Live now blocks.

Why B, fundamentally different from 2.12.0:

1. **The sidebar is gone.** 2.12/Graphite-Ledger kept the rail — the single
   most recognizable piece of the old generation. B replaces it with a
   masthead + section row; the app’s silhouette changes completely.
2. **The page is a composed article, not a dashboard.** One serif figure,
   one captioned chart, one story, one evidence table — hierarchy is
   narrative, not grid-position.
3. **Statistics became typography.** Ruled ledger tables and byline rows
   replace KPI tiles; semantics survive intact (signs, baselines, transport
   notes) in prose form.
4. **Both editions are designed.** Paper (light) is the home theme; ink
   (dark) is a second edition with gold rules — neither is an inversion.
5. **It is ownable.** “TornScope — Play Torn. Track everything. Understand
   your progress.” as a colophon is a brand a competitor cannot copy by
   reskinning a template — unlike A (console idiom) or C (instrument idiom).

Honest costs of B (accepted, with mitigations):
- **Route overflow:** design a “Sections index” (a newspaper-style contents
  page listing all ~25 routes by desk: Finance / Character / Play / Record /
  System) before migrating routes; keep the six primary links in the masthead.
- **Density:** B pages will scroll further. Mitigate with the A-lesson
  (sticky mini-headline bar on scroll) only if usability testing demands it.
- **Live visibility:** timers move below the lede. Mitigate: Bulletin rail is
  first on mobile (already), and a one-line live strip under the masthead is
  available if needed — decide in the migration phase, not by default.

Why not A or C as the base: A is the best *evolution* of 2.12 (and the safest
route-migration), but the brief asked for reinvention — A’s silhouette still
reads “analytics admin” to a first-time viewer. C contains the best single
interaction idea (the spine) and the riskiest shell (dock at 25 routes,
overlay fragility, highest build cost); borrowing the idea keeps the value
without the risk.

## Implementation footprint & checks

New files only, plus a 6-line bypass in the root layout (challenge routes
render bare; all pinned layout strings preserved):

- `apps/web/src/lib/challenge/OverviewData.svelte` — shared loader (same data for all three)
- `apps/web/src/lib/challenge/concepts.css` — per-concept dark/light token scopes
- `apps/web/src/routes/challenge/{a,b,c}/+page.svelte` — the three concepts (429 / 710 / 839 lines)
- `apps/web/src/routes/challenge/+layout.svelte`, `+layout.svelte` bypass comment

Checks: `svelte-check` **0 errors, 0 warnings** · web tests **491 passed**
(unchanged) · `lint` **0 errors** (49 pre-existing warnings) · `tsc -b` fails
only on pre-existing worker errors in this fresh worktree (missing Prisma
generate; unrelated files) · web build succeeds. No commits/push — awaiting
approval (see §13 of the brief). The previous Graphite Ledger prototype remains
untouched on `feat/ui-redesign-2.13.0-prototype` in its own worktree.

**Next step on approval:** build the B system properly (masthead, section
index, figure/table components, Then&Now spine figure) and migrate routes in
order: Overview → Progression → Economy → Combat → the long tail.
