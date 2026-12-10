# TornScope 2.12.0 — UI Foundation

**Type:** minor, presentation-only release. No database schema migration, no
API changes, no data-collection changes, no new environment variables and no
new dependencies. The annotated tag `v2.12.0` points to the release commit;
the `web`, `api` and `worker` images published as `2.12.0` are built from
the same commit (multi-arch `linux/amd64` + `linux/arm64`).

**Positioning, honestly:** 2.12.0 is a UI *foundation and consistency*
release. Every route now renders on one shared design system, but this is
not the originally envisioned major visual redesign and it is not a complete
visual rebrand. The larger visual redesign with a genuine visual wow factor
is a separate future project, planned as **2.13.0 — Visual Redesign**, and
it has not been started here.

The full audit and migration evidence for this work (baseline audit, design
system, P0/P1/P2 migration reports and 175 before/after screenshots) is
retained in `docs/ui-refresh-2.12/`.

---

## 1. What changed

### P0 — Overview and application shell

- Shared primitives introduced/extended: `KpiCard`, `StatStrip`,
  `SectionHeader`, `Notice`, `SegmentedControl` (plus design-token additions
  in `app.css`; no existing token values changed).
- NavRail gained a manual collapse toggle (persisted per device, breakpoint
  defaults preserved) and the Alerts unread indicator on its nav row; header
  touch targets are now at least 40px; layout banners use the shared
  `Notice` component and the app's only native `alert()` was retired.
- Overview hero/KPI presentation moved onto KPI cards with the existing
  Period-over-Period delta slots, sub-lines and sparkline of the existing
  series — same figures, same comparisons. Zero load/data-logic changes.

### P1 — Economy and Progression

- New shared components: `Disclosure` (the one styled details element),
  `ProgressBar`, `ExpandableRow`, `AccountEffects` (combined merit +
  education effects, with effect direction now honoured in both the flat
  Education and grouped Merits variants — values unchanged, never summed)
  and `BreakdownList` (Energy sources/uses/losses, formerly three copies).
- Money, Stocks, Travel, Progression, Energy, Education, Merits and Drugs
  migrated to KPI cards/stat strips, section headers with indices, notices,
  segmented controls and tokenized chips/inputs. Drug provenance segment
  colours are now theme tokens instead of hardcoded dark hexes (identical
  hues in dark, correct in light).

### P2 — Remaining routes

- Crimes & Combat: KPI cards/stat strips, `Panel`-based skill table,
  shared `CoverageBanner`; cramped phone grids corrected. Combat's
  directional open columns are deliberately kept (paired open layout, not
  cards — documented exception).
- Activities: Activity KPI strip → cards, hidden Items/Progression/Ledger
  columns unhidden on mobile; Today/DailySummary/WeeklySummary tiles →
  cards and notices. Faction tabs → segmented control with `?tab=` URL
  sync: deep links work and the legacy organized-crimes/ranked-wars
  subroutes now 308-redirect to `/faction?tab=oc|wars` instead of rendering
  orphaned "coming soon" stubs (both stubs and the dead component deleted).
- Records & Insights: filter chip groups → segmented controls with count
  suffixes, hand-copied provenance → the shared badge, insufficient-history
  banner → notice. Record definitions, evidence selection, windows and
  coverage semantics untouched.
- History & Timeline: Timeline gained its (previously unmounted) date-range
  picker and no longer drops descriptions on mobile; Logs load-more
  failures no longer replace the loaded table (separate error + retry),
  and the Summary column is no longer hidden on mobile.
- Notifications & Settings: tab rails → generalized tablist with proper
  semantics and arrow-key roving; single-select chip groups → segmented
  controls (multi-toggle decision chips kept — wrong control kind);
  danger zone de-nested; appearance reset now includes the canvas choice
  (previously silently kept) and the theme preview accent follows the
  chosen accent.
- Admin & remaining: native `confirm()` calls (goal delete, alert-channel
  delete, sync backfill) replaced by the new shared `ConfirmDialog`
  (focus-trapped, Escape/backdrop cancel); mobile navigation sheet gained
  a Tab focus trap and body scroll lock.

### Accessibility and UX corrections (cross-cutting)

- Consistent KPI and section presentation on all 28 user-facing pages.
- Responsive tables: every column reachable on mobile (scroll instead of
  hidden), with overflow reviewed per route group.
- Keyboard navigation: real tablist semantics with arrow-key roving,
  `aria-pressed` on segmented controls, visible labels remain the
  accessible text on badges.
- Stored appearance preferences, URL state, faction deep links, Compare
  mode, filters, alerts and settings interactions keep their previous
  semantics — same handlers, same endpoints, same persisted values.

## 2. Scope and compatibility

- **Web-only diff.** Tracked changes are confined to `apps/web`
  (53 modified + 12 new component files, 4 web test files) plus
  documentation. No `apps/api`, `apps/worker`, `packages/*` or
  `packages/database` code changes; consequently no API contract, schema
  or Torn data-collection changes. Historical analytics definitions are
  untouched.
- No database migration: the production baseline stays at
  `20261210120000_p0_walk_resume_columns` (36 migrations). See
  `docs/DATABASE-MIGRATIONS.md` ("2.12.0 migration delta: none").
- No new environment variables and no Compose topology change in the
  repository. All nine workspace manifests, `.env.example`, the
  `docker-compose.yml` pin comment, `packages/shared` branding
  (`publicVersion`), README and `docs/ENVIRONMENTS.md` report `2.12.0`;
  `scripts/version-check.mjs` proves manifest coherence.
- The 2.12.0 in-app changelog entry supersedes 2.11.0 as `current`; the
  2.11.0 entry remains in history below it.
- Two route files were deleted (`faction/organized-crimes/+page.svelte`,
  `faction/ranked-wars/+page.svelte`) plus the orphaned `ComingSoon`
  component. Both subroutes still exist as `+page.ts` redirects (now with
  `?tab=` deep links), verified live; route inventory goes 30 → 28 page
  files with all real pages present.

## 3. Validation performed

Executed for this release candidate (2026-12-10), on the final tree:

- `svelte-check`: **0 errors, 0 warnings**.
- `pnpm typecheck` (`tsc -b`): **clean**.
- `pnpm lint`: **0 errors**, 49 pre-existing warnings (unchanged baseline).
- Web suite (`apps/web/tests`): **491 passed (34 files)**.
- Full suite (`pnpm test`, local, DB-backed suites skipped without
  `TEST_DATABASE_URL`): **2025 passed, 376 skipped, 0 failed** (191 files,
  2,401 tests). Note on the baseline: the P0/P1/P2 sessions recorded the
  same 2,401-test total as 2020 passed + 5 pre-existing failures in
  `apps/worker/tests/travel-live-detection-2.10.2.test.ts`, reproduced on
  clean 2.11.0 `main` at the time; in this final rerun those five passed.
  The worker is untouched by this web-only diff either way, and the hosted
  CI run on the exact release commit (full DB-backed suite) is the
  authoritative gate — no failure was relabelled or concealed.
- Production build (`pnpm build` = `tsc -b` + web adapter-node build):
  **success**.
- Route integrity (`node scripts/ci/route-integrity.mjs`): **PASS** on the
  staged tree (the shape CI checks out): all 31 route files git-tracked, no
  `.gitignore` collisions, 27 nav-config hrefs and 31 static hrefs resolve.
- `scripts/version-check.mjs`: **PASS** (all 9 manifests == 2.12.0, pnpm pin
  coherent).
- Visual verification: before/after desktop + mobile (dark, plus light
  samples) for every migrated route, Compare mode, faction `?tab=` deep
  link, and the confirmation dialog — evidence retained under
  `docs/ui-refresh-2.12/screenshots/`.
- Not runnable in the local verification container (no Docker CLI):
  `docker compose config` variants and the Docker smoke test. Those are
  validated by the hosted CI `docker` job on the release commit and by
  `docker compose config --quiet` on the Unraid host before deployment.
- Hosted GitHub Actions CI and GHCR publication run on the tag/main
  pushes; both must be green and correspond to the exact release commit
  before deployment.

## 4. Known exceptions (documented, non-blocking)

1. Native `title=` tooltips remain across the app (~150). A real tooltip
   component is the one roadmap item deliberately not done here — it
   touches every page and deserves its own reviewed pass.
2. Combat's directional columns and Travel's dual desktop-table/mobile-card
   trip log are kept as deliberate exceptions (same underlying rows from
   one helper; flattening is a later candidate).
3. Education keeps its documented hidden date-range reload (the block is
   range-independent account state; a picker would be a placebo control).
4. A few one-off densities remain (e.g. sync nested-table cell padding,
   WeeklySummary heading override, live-bar gradient fills).
5. The `+error` page was reviewed and intentionally left unchanged.

## 10. Operator upgrade runbook (Unraid production)

> Procedure only — execute under the explicit 2.12.0 release authorization.
> 2.12.0 is UI-only: **no migration runs**, PostgreSQL and Redis are never
> recreated, and only `web`/`api`/`worker` are rolled.

### 10.0 Verified topology

Active Compose: `/mnt/cache/appdata/tornscope/compose/docker-compose.yml`
with `.env` alongside it (identical content is also visible via
`/mnt/user/appdata/tornscope/compose/`; the container labels confirm the
`/mnt/cache` path is the one in effect). Project name `tornscope`. The host
uses **GHCR prebuilt images**; `TORNSCOPE_VERSION` in `.env` is the version
selector for api/migrate, while `web` and `worker` are digest-pinned lines
in the Compose file — bumping `TORNSCOPE_VERSION` alone does not move them.
PostgreSQL data stays on the direct pool path
`/mnt/cache/appdata/tornscope/postgres`; Redis has no published port.
`scripts/deploy-prod.sh` and `docker-compose.unraid.yml` describe the
retired local-build topology and MUST NOT be used on this host. Never set
`TORNSCOPE_VERSION=latest` (Watchtower runs unscoped on this host; exact
versions and digest pins are unaffected by it).

### 10.1 Pre-upgrade checks (read-only)

From the active Compose directory: `grep '^TORNSCOPE_VERSION=' .env`
(expect `2.11.0` before upgrade), `sha256sum docker-compose.yml .env`,
`docker compose -f docker-compose.yml config --quiet`,
`docker compose -f docker-compose.yml ps`, `curl -s
http://127.0.0.1:3100/api/ready` (expect ready, `x-tornscope-build` =
2.11.0 release commit `9b836aa…`), web HTTP 200, PostgreSQL migration head
(expect `20261210120000_p0_walk_resume_columns`, 36 migrations, 0 unfinished)
and a row-count baseline for a few key tables. Verify GHCR `2.12.0`
publication for all three images and that each image's
`org.opencontainers.image.revision` equals the `v2.12.0` release commit
before changing anything.

### 10.2 Backup verification (mandatory)

Take a fresh `pg_dump -Fc` of the production database into
`/mnt/user/appdata/tornscope/backups/` (timestamped `tornscope-pre-2.12.0-…`,
mode 0600, preserved — never overwrite previous dumps; verify non-empty and
readable TOC). Copy `.env` and `docker-compose.yml` to timestamped
`.bak-pre-2.12.0-…` siblings in the Compose directory. Record the current
rollback image set: api `2.11.0` (via `TORNSCOPE_VERSION`), worker
`2.11.0@sha256:40208ae939b55f061805ce64cc38657cce772769da8424ac192d1976a59e2ee8`,
web `2.11.0@sha256:bd0ef5d51d53d2bf14c2e219ad384e6744c01066f472496fb574c5f660b9ccdf`
— all still pullable from GHCR. A routine upgrade never restores the dump;
it exists for disaster recovery only.

### 10.3 Upgrade

```bash
cd /mnt/cache/appdata/tornscope/compose
TS=$(date +%Y%m%d-%H%M%S)
cp -a .env .env.bak-pre-2.12.0-$TS
cp -a docker-compose.yml docker-compose.yml.bak-pre-2.12.0-$TS
sed -i 's/^TORNSCOPE_VERSION=.*/TORNSCOPE_VERSION=2.12.0/' .env
# update the digest-pinned web/worker image lines to the verified
# 2.12.0 index digests recorded by the publish-images run
docker compose -f docker-compose.yml config --quiet
docker compose -f docker-compose.yml pull web api worker
docker compose -f docker-compose.yml up -d --no-deps web api worker
```

Expected effect: only the three application containers are recreated, on
the exact `2.12.0` images; PostgreSQL and Redis keep running untouched, no
migration executes (the schema is unchanged), and there is no
`docker compose down` at any point. If the `migrate` service were ever
recreated by Compose it would be an idempotent no-op ("No pending
migrations to apply") — still safe, still no schema change.

### 10.4 Health and verification

- `docker compose ps`: web/api healthy on `2.12.0`, worker running, no
  restart loops; postgres/redis untouched (same containers, healthy).
- `curl -s http://127.0.0.1:3100/api/ready` → ready (database/redis/worker
  ok); `x-tornscope-build` == the `v2.12.0` release commit.
- Web 200 locally and via `https://tornscope.cyxno.eu`; the in-app version
  indicator reports `2.12.0`.
- Smoke the main surfaces without triggering unnecessary Torn sync:
  Overview, Economy, Progression, Crimes, Combat, Activity, Faction
  (including `?tab=oc`/`?tab=wars` deep links and the legacy subroute
  redirects), Records/Insights, Timeline, Logs, Alerts and Settings load;
  no 500s, no migration errors, no new sync or background-processing
  errors in the first-hours logs of all three services.
- Migration inventory unchanged: still 36 applied, head
  `20261210120000_p0_walk_resume_columns`; no table row count decreased
  versus the §10.1 baseline (live sync growth only).

### 10.5 Rollback

Application-only (schema is identical, so this is always sufficient):
restore `.env` and `docker-compose.yml` from the §10.2
`.bak-pre-2.12.0-…` siblings (or set `TORNSCOPE_VERSION=2.11.0` and the
web/worker pins back to the §10.2 digests), then
`docker compose -f docker-compose.yml up -d --no-deps web api worker` and
verify `/api/ready` plus `x-tornscope-build` returns to `9b836aa…` (2.11.0).
Post-upgrade rows written by 2.12.0 (it is presentation-only, so at most
ordinary sync writes) are preserved. Restore the database dump **only**
for an independently verified data-corruption issue — never as part of a
routine rollback — accepting the loss of everything written after the
backup. Tags are never re-pointed; a broken release ships as a new patch
version.
