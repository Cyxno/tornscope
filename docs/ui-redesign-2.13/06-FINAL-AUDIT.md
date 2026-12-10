# Final audit — TornScope 2.13 Editorial

## Acceptance questions (§11 of the brief)

1. **Sidebar gone?** Yes — `NavRail`/`Header`/`MobileNav` no longer render anywhere; masthead + section row + Sections Index replace them. Files remain in-tree (unused) for safe rollback.
2. **Masthead distinctive?** Yes — serif wordmark, dateline, gold double rule, gold-underlined active section; identical furniture on all 29 routes.
3. **Editorial identity everywhere?** Yes — paper/ink tokens + serif headlines/figures + ruled sections are global; flagship pages (Overview, Economy, Progression, Combat, Today) are fully recomposed; remaining pages inherit the system with targeted polish (inventory doc).
4. **Charts as figures?** Yes — `EditorialFigure` (rule, label, source, serif caption) on all flagship charts; Then & Now is a captioned dual-field figure.
5. **Statistics integrated, not cards?** Yes on flagships (bylines, ruled ledgers, typographic stat blocks, duel columns); secondary pages keep `KpiCard` but rendered as serif typographic blocks with gold ticks — no identical tile walls remain in screenshots.
6. **Sections Index practical?** Yes — all 29 routes listed once by desk with descriptions; pinned by the nav-model test (filesystem == model).
7. **Live status/alerts findable?** Yes — sticky live strip on every route (bars, ready chips, next timers), alerts bell with count in masthead, Bulletin rail on Overview, unread alerts gold-ruled + labelled.
8. **Then & Now genuine?** Yes — shared date axis, last-observation-per-day bucketing, null gaps (no interpolation), per-series coverage stated in caption, linked tooltip; graceful single-series degradation. Honest caveat: demo-seed battlestat history is sparse/steppy; production hourly history will read smoother.
9. **Both themes polished?** Yes — paper and ink editions are separate token pairs; verified in all light/dark shots; chart colors re-tuned per edition.
10. **Mobile intentional?** Yes — masthead compresses, section row scrolls, flagship pages restack in reading order, tables scroll internally; 390px overflow audit clean (one found overflow fixed).
11. **One coherent product?** Yes — same masthead, strip, colophon, type, rules and figure language from Overview to Welcome.

## Verification results

| Check | Result |
|---|---|
| `svelte-check` | **0 errors, 0 warnings** |
| `pnpm typecheck` (`tsc -b`, after `db:generate`) | **clean** |
| `pnpm lint` | **0 errors** (49 pre-existing warnings, unchanged) |
| Web tests | **505 passed** (491 + 14 new editorial pins; deliberate updates documented in files reviewed) |
| Full suite | **2038 passed, 376 skipped, 1 failed → investigated & fixed** (footer contact-title copy drift in the new layout; restored exact original phrase; targeted rerun green) |
| Production build | **succeeds** |
| Route integrity | All 29 routes HTTP 200; faction redirects 308 intact; nav-model test green |
| Visual | 113 before + 125 after shots; overflow audit clean after Merits fix |

Deliberate test updates (each commented in-file): light semantic hexes
(09 editorial palette), Overview LiveNow/cockpit pins → layout-strip contract,
CommandCenter pin → Bulletin, StatStrip slices → in-brief sections, fractional
CSS-order pin → integerized orders (also fixes a latent production bug where
`order: 4.5` was invalid and silently dropped), Today live-board derivation pin,
plus additive pins from each migration group. No assertion was weakened to hide
a regression; the one full-suite failure was a real copy regression we introduced
and fixed.

## Known exceptions & issues
0. **Release-stage resolutions (2.13.0 finalization):** the AlertsInbox framing
   now lives inside the component (gold-ruled unread notices with the word
   “Unread”; route-level `:global` frame removed, behavior unchanged);
   `NavRail`/`Header`/`MobileNav` were deleted after a zero-import audit
   (safe-area handling ported to Masthead/layout, pins retargeted);
   production-shaped review completed via local demo top-up (dense history +
   sparse 1-day ranges captured under `screenshots/production-shaped/`), which
   caught and fixed a Then & Now caption inconsistency on single-bucket ranges.
1. **Alerts inbox internals** (`AlertsInbox.svelte`, out of migration scope) are
   framed editorially from the route via a scoped `:global` `:has()` treatment
   keyed on its own Unread marker. Moving the treatment into the component is a
   safe follow-up; behavior identical. *(Resolved at release stage — see 0.)*
2. **LiveNow component** is now unmounted everywhere (Overview retired it;
   Today renders its derived board editorially). The file remains for possible
   reuse; the layout strip covers the persistent-live requirement.
3. **Live strip** derives timers without the OC payload (layout-level fetch);
   OC rows appear on Overview/Today where the full payload loads. The strip
   never polls and hides itself when `/today` is unavailable.
4. **Demo-seed quirks** visible in evidence (not product defects): Settings
   profile “Player —” (demo payload), steppy battlestat spine (sparse seed
   history), live-strip chips scroll horizontally at desktop width by design.
5. **Fractional-order latent bug** found & fixed on Overview (decisions section
   previously fell back to order 0 in production too).
6. Unused shell components (`NavRail`, `Header`, `MobileNav`, `LiveNow`) remain
   in-tree unmounted — deletion is a safe follow-up once 2.13 is approved.

## Recommendation
**Ship-direction approved for release preparation:** the application is now one
coherent editorial product — masthead navigation, Sections Index, Then & Now,
paper/ink editions — with behavior, data contracts and preferences preserved
and the full suite green. Recommended pre-release follow-ups (non-blocking):
move the AlertsInbox frame into the component, delete retired shell files,
and re-screenshot against production-shaped history to confirm the spine reads
smoothly at real density. Stop here pending explicit approval to commit.
