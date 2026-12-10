# TornScope 2.12 — UI & Experience Refresh (prototype)

Branch: `feat/ui-refresh-2.12.0-prototype` (cut from 2.11.0 `main` @ `9b836aa`).
**Status: finalized as TornScope 2.12.0 — UI Foundation** (see
`docs/RELEASE-NOTES-2.12.0.md`). This directory is retained as the audit and
migration evidence for that release. The larger visual redesign is a
separate future project (2.13.0) and is not part of this work.

| Doc | Contents |
|---|---|
| `00-BASELINE-AUDIT.md` | Verified baseline, component inventory, per-route audit (27 pages grouped by product area), cross-cutting findings, known defects |
| `01-DESIGN-SYSTEM.md` | Direction (refine v0.2 "precision calm"), color/typography/spacing foundations, v0.3 component specs |
| `02-NAVIGATION-AND-OVERVIEW.md` | Shell/navigation redesign, Overview prototype spec, mobile rules |
| `03-ROADMAP-AND-RISKS.md` | P0–P2 roadmap, risk table (source-pinned tests, ECharts rgba constraint, appearance triplication…) |
| `04-PROTOYPE-VERIFICATION.md` | What was built, exact checks run with results, screenshot index, how to reproduce locally |
| `05-P1-MIGRATION-REPORT.md` | P1 Economy + Progression migration: new shared components, per-route changes, deliberate deviations, consolidated verification |
| `06-P2-MIGRATION-REPORT.md` | P2 migration of all remaining groups (A–F): per-route record, ConfirmDialog, route inventory, consolidated verification, honest remaining-inconsistency list |
| `screenshots/before/` | 2.11.0 baseline (demo seed): 9 routes × desktop/mobile dark + Overview light/full |
| `screenshots/after/` | Prototype: same set + collapsed rail, Advanced+Compare, mobile KPI detail |
| `screenshots/p1-before/` · `p1-after/` | P1 migration before/after (8 routes, desktop/mobile, dark + light for money/progression, Compare-on, effects fixture) |
| `screenshots/p2-before/` · `p2-after/` | P2 migration before/after (18 remaining routes, desktop/mobile, light samples, ConfirmDialog fixture, faction deep-link) |

Screenshots use the built-in demo seed (DEMO_Player) against a local
embedded-Postgres stack; production was never touched.
