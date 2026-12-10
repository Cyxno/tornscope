# TornScope 2.13.0 — Editorial Financial Intelligence

**Type:** minor, presentation-only release. No database schema migration, no
API changes, no data-collection changes, no new environment variables and no
new dependencies. The annotated tag `v2.13.0` points to the release commit;
the `web`, `api` and `worker` images published as `2.13.0` are built from
the same commit (multi-arch `linux/amd64` + `linux/arm64`).

**Positioning:** 2.13.0 is a complete visual generation change — the
application is recomposed as a premium editorial financial publication ("a
private record of your Torn life"), not a restyled dashboard. The sidebar
architecture is gone; in its place are a newspaper masthead, a Sections
Index, serif headline figures, ruled sections, charts as captioned
analytical figures, and the signature **Then & Now** visualisation aligning
net-worth and battlestat history on one shared date axis. The full evidence
set (design system, navigation, route inventory, Then & Now details,
113 before + 125 after screenshots) lives in `docs/ui-redesign-2.13/`, with
the preceding three-concept design challenge preserved in
`docs/ui-redesign-2.13/challenge/`.

---

## 1. What changed

### Shell and navigation (new)

- The permanent sidebar, top header and bottom tab bar are replaced by an
  editorial **masthead**: dateline, player and level, environment chip,
  sync pill, alerts bell with unread count, identity, and a centered serif
  wordmark over a gold double rule and small-caps section row
  (Overview · Economy · Progression · Combat · Timeline · Today).
- **Sections Index** (`/sections`): every route listed once by desk
  (Finance, Character, Play, Record, System) with one-line descriptions —
  reachable from the masthead on every viewport, including phone width.
- A slim sticky **live-status strip** under the masthead keeps energy,
  nerve, happy, life, ready cooldowns and upcoming timers visible on every
  route (one mount fetch, no polling; hides itself when live data is
  unavailable). The footer is now a colophon.

### Flagship pages (recomposed)

- **Overview:** serif account headline and net-worth display figure with
  measured-window byline, **Then & Now** figure, drop-cap lede explaining
  why wealth moved (ledger table reconciling to today's delta), typographic
  "in brief" statistics, Bulletin rail (attention, progression essay,
  goals), recent activity and beyond-the-wallet rows. The cockpit's
  cache-first load logic is byte-identical; live status moved to the strip.
- **Economy:** balance-sheet headline (closing figure, opening→closing,
  signed change), the four lenses in reading order with figure-wrapped
  charts, and a proportional bridge bar above the exact wallet
  reconciliation. Ledger, filters, URL state and semantics untouched.
- **Progression:** total-battlestats headline figure, Then & Now, stat
  history as a captioned figure, milestone rail, energy-flow medallions.
- **Combat:** facing directional columns with share bars and a centre
  medallion, each figure stated once, figure-wrapped activity/results
  charts, opponent win-rate bars. Directions are never merged.
- **Today:** editorial day report — ruled live board first (shared
  derivation), travel as a typographic block, daily/weekly reports below.

### All remaining routes

Every other route (Energy, Education, Merits, Drugs, Stocks, Travel,
Crimes, Faction, Activity, Rewards & Games, Rewards, Casino, Hunting,
Insights, Goals, Timeline, Logs, Alerts, Settings, Sync, System,
Changelog, Welcome, error page) migrated onto the editorial system:
serif headlines and numerals, gold-rule kickers, ruled sections, captioned
figures where charts exist. Dense ledgers and settings forms deliberately
stay dense and efficient.

### Themes

- **Paper (light)** and **Ink (dark)** editions are separately designed
  token pairs (warm paper with lifted sheets; warm ink with cream type and
  gold rules) — neither is an inversion of the other. Existing appearance
  preferences (theme, accent, canvas, palette, density, motion) continue
  to work; accent choices still restyle interactive elements only.

## 2. Scope and compatibility

- Presentation only. API contracts, database schema, data collection,
  historical calculations, records definitions, provenance/coverage
  semantics, compare behaviour, URL state and filters, permissions,
  authentication, alert behaviour and quiet hours are preserved.
- No schema migration (production baseline stays at 36 migrations,
  `20261210120000_p0_walk_resume_columns`); see `docs/DATABASE-MIGRATIONS.md`
  §2.13.0 delta. Deployment recreates only `web`/`api`/`worker`; PostgreSQL
  and Redis are untouched and no migration runs.
- One new route, `/sections` (navigation only; joined to the pinned nav
  model). No other routes added, removed or renamed; faction legacy
  subroutes still 308-redirect to `?tab=` deep links.
- Retired shell components (`NavRail`, `Header`, `MobileNav`) were removed
  after a zero-import audit; their safe-area handling moved to the
  masthead/layout. `LiveNow`/`CommandCenter` remain in-tree (test-pinned,
  reusable) though unmounted by the editorial shell.
- Fixed along the way: a latent production bug where fractional CSS flex
  `order` values (e.g. `4.5`) were invalid and silently dropped (Overview
  decision-signals placement), and a mobile overflow in the shared
  AccountEffects grid.

## 3. Validation performed

- `svelte-check` 0 errors / 0 warnings; `tsc -b` clean; lint 0 errors
  (49 pre-existing warnings); production build succeeds.
- Web tests 505 passed; full suite 2039 passed, 376 skipped, 0 failed
  (one self-introduced footer-copy regression was caught by the suite,
  investigated and fixed before release — not classified as pre-existing).
- Route integrity: all 29 routes HTTP 200 locally with the demo seed;
  nav-model filesystem invariant green; faction redirects verified.
- Visual: 113 before (stock 2.12.0) + 125 after screenshots at identical
  data/viewports (1440×950, 390×844; dark + light), plus production-shaped
  evidence (dense post-top-up history and sparse 1-day ranges) under
  `docs/ui-redesign-2.13/screenshots/`. 390px overflow audit clean.
- Hosted CI on the exact release commit (verify + Docker jobs) must be
  green before images are deployed; see §10.

## 4. Known exceptions (documented, non-blocking)

- Native `title=` tooltips remain (a dedicated tooltip component is still
  deferred — carried from 2.12.0).
- The alerts inbox is framed editorially inside its own component
  (gold-ruled unread notices with the word “Unread”); its internal
  component structure is otherwise unchanged.
- The live strip derives timers without the OC payload at layout level
  (OC rows appear on Overview/Today); it never polls and hides when live
  data is unavailable.
- Then & Now on demo-seed data reads steppy because seed battlestat
  history is sparse; the figure breaks lines at gaps rather than
  interpolating, and production hourly history fills the same axes.
- `LiveNow` and `CommandCenter` components remain in-tree unmounted
  (superseded by the live strip/Bulletin and Today's editorial board);
  deletion is a safe post-release cleanup.

## 10. Operator upgrade runbook (Unraid production)

> Procedure only — execute under the explicit 2.13.0 release authorization.
> 2.13.0 is presentation-only: **no migration runs**, PostgreSQL and Redis
> are never recreated, and only `web`/`api`/`worker` are rolled.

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
(expect `2.12.0` before upgrade), `sha256sum docker-compose.yml .env`,
`docker compose -f docker-compose.yml config --quiet`,
`docker compose -f docker-compose.yml ps`, `curl -s
http://127.0.0.1:3100/api/ready` (expect ready, `x-tornscope-build` =
2.12.0 release commit `b0a8fa8…`), web HTTP 200, PostgreSQL migration head
(expect `20261210120000_p0_walk_resume_columns`, 36 migrations, 0 unfinished)
and a row-count baseline for a few key tables. Verify GHCR `2.13.0`
publication for all three images and that each image's
`org.opencontainers.image.revision` equals the `v2.13.0` release commit
before changing anything.

### 10.2 Backup verification (mandatory)

Take a fresh `pg_dump -Fc` of the production database into
`/mnt/user/appdata/tornscope/backups/` (timestamped `tornscope-pre-2.13.0-…`,
mode 0600, preserved — never overwrite previous dumps; verify non-empty and
readable TOC). Copy `.env` and `docker-compose.yml` to timestamped
`.bak-pre-2.13.0-…` siblings in the Compose directory. Record the current
rollback image set: api `2.12.0` (via `TORNSCOPE_VERSION`), worker
`2.12.0@sha256:34f861ec35fbb6a0d086d0f8b5b6ce837ac1147c8012469173650c11191b53ef`,
web `2.12.0@sha256:c256afb1d744f0da53b8dd7cac0f77de9027df3fb047f3aa357c8a865b2739db`
— all still pullable from GHCR. A routine upgrade never restores the dump;
it exists for disaster recovery only.

### 10.3 Upgrade

```bash
cd /mnt/cache/appdata/tornscope/compose
TS=$(date +%Y%m%d-%H%M%S)
cp -a .env .env.bak-pre-2.13.0-$TS
cp -a docker-compose.yml docker-compose.yml.bak-pre-2.13.0-$TS
sed -i 's/^TORNSCOPE_VERSION=.*/TORNSCOPE_VERSION=2.13.0/' .env
# update the digest-pinned web/worker image lines to the verified
# 2.13.0 index digests recorded by the publish-images run
docker compose -f docker-compose.yml config --quiet
docker compose -f docker-compose.yml pull web api worker
docker compose -f docker-compose.yml up -d --no-deps web api worker
```

Expected effect: only the three application containers are recreated, on
the exact `2.13.0` images; PostgreSQL and Redis keep running untouched, no
migration executes (the schema is unchanged), and there is no
`docker compose down` at any point. If the `migrate` service were ever
recreated by Compose it would be an idempotent no-op ("No pending
migrations to apply") — still safe, still no schema change.

### 10.4 Health and verification

- `docker compose ps`: web/api healthy on `2.13.0`, worker running, no
  restart loops; postgres/redis untouched (same containers, healthy).
- `curl -s http://127.0.0.1:3100/api/ready` → ready (database/redis/worker
  ok); `x-tornscope-build` == the `v2.13.0` release commit.
- Web 200 locally and via `https://tornscope.cyxno.eu`; the in-app version
  indicator reports `2.13.0` and the Changelog page shows the 2.13.0 entry.
- Smoke the main surfaces without triggering unnecessary Torn sync:
  `/`, `/sections`, `/money`, `/progression`, `/combat`, `/today`,
  `/alerts`, `/settings`, `/timeline`, `/faction` (+ `?tab=oc`),
  legacy `/faction/organized-crimes` → 308 `/faction?tab=oc`.
- Check logs since deploy for error-level lines and worker sync errors.

### 10.5 Rollback

Application-only (schema unchanged, so always sufficient): restore the
backed-up `.env` and Compose file from §10.2 and recreate only the three
application services:

```bash
cd /mnt/cache/appdata/tornscope/compose
cp -a .env.bak-pre-2.13.0-<TS> .env
cp -a docker-compose.yml.bak-pre-2.13.0-<TS> docker-compose.yml
docker compose -f docker-compose.yml up -d --no-deps web api worker
# verify /api/ready + x-tornscope-build == b0a8fa8… (2.12.0)
```

Previous images remain pullable: api/migrate via `TORNSCOPE_VERSION=2.12.0`,
worker `2.12.0@sha256:34f861ec…`, web `2.12.0@sha256:c256afb1…`. PostgreSQL
and Redis are never touched by rollback. Database restore only for
independently verified corruption (not expected; the dump is never restored
routinely).
