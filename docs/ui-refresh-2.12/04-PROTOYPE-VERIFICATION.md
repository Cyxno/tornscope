# 2.12 Prototype — Implementation & Verification Record

## What changed (web-only, additive; no API/DB/worker/calculation changes)

**New shared components** (`apps/web/src/lib/components/`):
`KpiCard.svelte`, `StatStrip.svelte` (cols 4|5), `SectionHeader.svelte`,
`Notice.svelte`, `SegmentedControl.svelte`; `Icon` gains `panel-left`,
`arrow-up-right` (the set is custom inline SVG in Lucide style — no icon
dependency added, per "no unnecessary dependencies").

**Design tokens** (`app.css`, additive): `--text-kpi`/`--text-display` type
tokens, `--width-sidebar[-collapsed]`, `.chip-xs`, `--color-edge` alias
(fixes the undefined-token divider in AlertsInbox), `[data-motion="reduced"]`
CSS honor. No existing token values changed.

**Shell:** NavRail manual collapse toggle (persisted
`tornscope:nav-rail-collapsed`, breakpoint defaults preserved), Alerts
unread pill/dot on its nav row (was dead footer code), Header touch targets
≥40px, layout banners → `Notice` and the app's only `alert()` retired,
`SegmentedDateRange` gains `aria-pressed` and drops forced
`[color-scheme:dark]` on custom date inputs, `Panel`/`PageHeader` gain
optional `trail`.

**Overview:** Zone B hero+`<dl>` → KPI card row (Net worth hero card with
PoP delta slot, extended-wealth sub-line and a sparkline of the *existing*
`networthSeries`; income/costs/asset/cash in Advanced, battlestats/training/
cash in Simple — same figures, titles and DeltaChip comparisons); trend
chart into a flush `Panel`; all section headers → `SectionHeader`; mode
pill → `SegmentedControl`. Zero `<script>` load/data-logic changes (one new
derived sparkline option reusing the trend series). Pinned contracts kept:
`<LiveNow today={today} ocs={myOcs}>`, cockpit grid classes.

**Tests:** `economy-presentation.test.ts` updated deliberately — its two
hierarchy tests sliced the old `<dl>` strip; they now slice the StatStrip
with identical semantic assertions (tone props instead of text classes;
cash scoped to whole strip as it is now a shared card).

## Checks run (local, this machine)

| Check | Result |
|---|---|
| `pnpm --filter @tornscope/web exec svelte-check` | **0 errors, 0 warnings** |
| `pnpm typecheck` (`tsc -b`) | **clean** |
| `pnpm lint` | **0 errors** (49 pre-existing warnings in untouched files) |
| `pnpm exec vitest run apps/web/tests` | **491 passed (34 files)** |
| `pnpm test` (full suite) | 2020 passed, 376 skipped, **5 failed — pre-existing**: all in `apps/worker/tests/travel-live-detection-2.10.2.test.ts`; reproduced identically on clean 2.11.0 `main` (stash-verified), unrelated to this web-only diff; hosted CI was green at 2.11.0 publication |
| `pnpm --filter @tornscope/web build` | **success** (adapter-node) |

## Visual verification (demo seed, local stack)
- Before/after desktop (1440) + mobile (390) dark for Overview, Money,
  Progression, Today, Crimes, Timeline, Insights, Alerts, Settings;
  Overview light desktop+mobile; Overview full-page.
- Prototype extras: collapsed rail at desktop width, Advanced mode with
  Compare on (PoP deltas visible in KPI cards), mobile KPI-card stack,
  mobile light theme.
- Interactions exercised in-browser: date-range presets render, Compare
  toggle refetches with deltas, Simple/Advanced switch, sidebar toggle
  persists, cockpit/navigation links intact.
- Note: headless Chromium in this container dies ~5s after load (missing
  system services); screenshots use a fresh browser per shot inside that
  window. Chart rendering verified in every captured frame.

## Reproduce locally
```bash
# Postgres (any instance), then:
DATABASE_URL=postgresql://… pnpm --filter @tornscope/database exec prisma migrate deploy
DATABASE_URL=postgresql://… pnpm --filter @tornscope/database seed:demo
# API on :3100 (API_PORT/API_HOST/ALLOWED_ORIGINS/APP_BASE_URL per .env.dev.example),
# web: pnpm --filter @tornscope/web build && API_BASE_URL=http://127.0.0.1:3100 \
#      PORT=5173 HOST=127.0.0.1 ORIGIN=http://127.0.0.1:5173 node apps/web/build/index.js
# Browser: open /, POST /api/demo-view {"enabled":true} (or use the welcome flow).
```

## Stop point
Boundary honored: no commits/push/tag/GHCR/production changes. Branch is
local-only, diff = 9 modified files + 5 new components + tests + these docs.
Awaiting approval before P1 (see `03-ROADMAP-AND-RISKS.md`).
