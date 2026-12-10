# TornScope 2.13.0 — Editorial Financial Intelligence (final redesign)

Branch: `feat/ui-redesign-2.13.0-editorial` (based on 2.12.0 `main`).
Working tree only — not committed/pushed. Production remains 2.12.0.
Approved direction: Concept B from the design challenge (`challenge/` — preserved intact).

| Document | Contents |
|---|---|
| `01-FINAL-DESIGN-SYSTEM.md` | Editorial tokens (paper/ink), typography, surfaces, chart language |
| `02-NAVIGATION.md` | Masthead, Sections Index desks, mobile navigation |
| `03-ROUTE-MIGRATION-INVENTORY.md` | Every route: before → after status by group |
| `04-THEN-AND-NOW.md` | The signature dual-series figure: bucketing, honesty rules, coverage |
| `05-RESPONSIVE-AND-THEMES.md` | Mobile/tablet decisions, dark/light editions, accent compatibility |
| `06-FINAL-AUDIT.md` | Acceptance answers, checks, exceptions, known issues, recommendation |
| `screenshots/before/` | 2.12.0 baseline, all 28 pre-existing routes × desktop/mobile × dark/light (+ Overview full) |
| `screenshots/after/` | Editorial build, all 29 routes × desktop/mobile × dark/light (+ flagship full pages) |

Screenshots: identical demo-seed data and viewports (1440×950 / 390×844)
before and after; “before” captured from a stock 2.12.0 build in the
challenge worktree. Reproduce: build web, serve against a demo-seeded API
(`pnpm --filter @tornscope/database seed:demo`), open `/`, `/sections`, etc.
