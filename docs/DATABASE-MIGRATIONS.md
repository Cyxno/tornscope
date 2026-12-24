# Database migrations: rules, release strategy and the upgrade rehearsal

Production (`main`) and development (`develop`) databases diverge between
releases — that is expected and fine. What keeps that divergence safe is a
single rule:

> **Every schema change ships as a committed Prisma migration.**
> A production upgrade must always be reproducible by running
> `prisma migrate deploy` against a copy of the real production schema.

**Current production baseline (verified read-only against production,
2026-12-24; TornScope 2.17.0 deployed and verified 2026-12-15):** latest
applied `20261215130000_syncrun_partial_status` (42 migrations, TornScope
2.17.0 — see
[2.17.0-RELEASE-EXECUTION-REPORT.md](releases/2.17.0-RELEASE-EXECUTION-REPORT.md)).
Migrations 43–47 (`20261224120000_trading_intelligence_circulation` through
`20261229120000_trading_intelligence_user_cascades`) are committed and
inventoried below but are **not** applied to production; migration 47
remains gated on the production-copy rehearsal checklist below. **2.18.11
adds no migration**, so the production baseline stays at 42 migrations.

Historical baseline (verified read-only against production, 2026-12-10):
latest applied `20261210120000_p0_walk_resume_columns` (36 migrations,
TornScope 2.11.0 — deployed and verified 2026-12-10). The 2.11.0 delta —
`20261210090000_p0_money_education_snapshots`
and `20261210120000_p0_walk_resume_columns` — is inventoried below.
Rehearsal against a genuine production copy (2026-12-10): both migrations applied
cleanly, every pre-existing row count identical, new tables empty, walk
columns NULL, second `migrate deploy` a no-op. The production baseline stayed
at 36 migrations through 2.13.3; 2.17.0 then applied migration 42 (with 41
applied before it).

## The rules

- Never manually change the production schema. No hand-run `ALTER TABLE`, no
  `prisma db push` against production or dev.
- Every schema change is made in `packages/database/prisma/schema.prisma` and
  captured with `prisma migrate dev --name <change>` **on develop**, and the
  generated SQL in `packages/database/prisma/migrations/` is committed.
- Do not assume an empty database. Migrations run against a production-size,
  production-shaped database — design for it.
- Never edit or delete an already-merged migration; add a new one.

## Expand / migrate / contract

Prefer three-phase changes so production keeps working at every point:

1. **Expand** — add new nullable columns, tables and indexes alongside the old
   structure. Old code keeps working; nothing existing breaks.
2. **Migrate** — switch code over to the new structure and backfill existing
   rows safely (batched updates inside the migration or a follow-up migration).
   Verify consistency.
3. **Contract** — only drop old columns/tables once no supported release still
   reads them. This phase usually lands late in the cycle or in the next
   release.

Avoid during 0.2.x development: dropping columns production still uses,
destructive renames without a backfill/compat step, destructive early cleanup
"because dev no longer needs it".

What moves from `develop` to `main` at release time: application code, the
Prisma schema, the migration files, and any backfill logic. **The dev database
itself never moves anywhere.**

## The required pre-release upgrade rehearsal

Before promoting `develop` -> `main` for a release, prove the migrations
against a copy of the real production database:

```bash
# from the develop checkout
scripts/rehearse-prod-upgrade.sh --from-prod
```

The script:

1. Reads a `pg_dump` from the running production container (read-only;
   production is never written to).
2. Restores it into a throwaway `postgres:16-alpine` container on a
   localhost-only port (default 5433).
3. Applies all migrations from the current branch with
   `prisma migrate deploy`.
4. Compares table row counts before/after and flags any data loss.
5. Optionally (`START_API=1`) boots the built API image against the upgraded
   copy and probes `/api/ready`.
6. Tears everything down (`KEEP=1` keeps it for inspection).

Only if that rehearsal passes may production be upgraded — and production
should get a fresh backup taken immediately before the real deploy (see
"Backup and restore" below).

Note on encrypted data: stored Torn API keys are encrypted with
`API_KEY_ENCRYPTION_KEY`. A production copy restored into the dev stack can
only decrypt its keys with the **production** key; dev's own data uses dev's
key. Keep the two keys distinct and never persist the production key in the
dev env file — the rehearsal script passes it through to the throwaway API
container only, in memory, for the duration of the test.

## CI coverage: two paths that must both work

- **Clean install** — an empty database receives all migrations in order and
  ends up at the current schema. This is what CI's `verify` job proves on
  every push/PR (fresh Postgres service → `prisma migrate deploy` → tests).
- **Upgrade** — a realistic production database receives only the *new*
  migrations and ends up at the same schema. This cannot be meaningfully done
  with a committed fixture without shipping production data into the repo, so
  it is covered by the rehearsal script above, run from the server where the
  real dump lives. Run it before every release promotion.

`packages/database/tests/migration-safety.test.ts` adds standing regression
coverage for both: a destructive-operation guard over every migration added
after the production baseline (each future destructive change must be
allow-listed with a written compatibility plan or the suite fails), a
nullable-or-defaulted check for every added column, an inventory check that
pending-since-production migrations are listed here, and — when
`TEST_DATABASE_URL` points at a throwaway database — live `migrate deploy`
(idempotence) and `prisma validate` runs.

## v0.2 migration inventory (production 0.1.x → 0.2.0)

Production 0.1.x baseline = 20 migrations, latest applied
`20260909120000_sync_state_last_heartbeat_at` (verified read-only against the
production `_prisma_migrations` table). The complete v0.2 delta is:

| Migration | Classification | Notes |
|---|---|---|
| `20260909130000_sync_state_last_error_kind` | SAFE EXPAND | Adds nullable `SyncState.lastErrorKind` (machine reason of the last failure). No default, no backfill, no data touched — existing rows keep NULL ("unknown reason") until their next run writes a code. Operational-state derivation treats NULL as "no recorded reason". |
| `20260910200000_bars_snapshots` | SAFE EXPAND | Adds the new `BarsSnapshot` table (energy/happy bar history — Torn exposes bars live-only, so this history must be captured going forward). New table only: no existing table, column, or row is touched; fully additive. See docs/PROGRESSION-ENERGY.md. |
| `20260911180000_notification_events` | SAFE EXPAND | Notification platform v2 (roadmap #7): new `NotificationEvent` table (profile-level dedupe + quiet-hours deferral queue), nullable `NotificationDelivery` lifecycle columns (`eventId`, `reason`, `attempts`, `nextAttemptAt`, `lastError`), defaulted `NotificationPreference.bypassCritical` (true) + nullable `typeConfig`, nullable `NotificationState.systemState`. All additions: existing rows keep working unchanged. See docs/NOTIFICATIONS.md. |

| `20260911200000_user_role_default_user` | SAFE DEFAULT CHANGE | `User.role` default flips `owner` → `user` (fail-safe: a future `user.create` without an explicit role can no longer silently mint an owner). All runtime paths already pass explicit roles; existing rows are untouched. See docs/HOSTED-SECURITY.md. |
| `20260913180000_today_last_known` | SAFE EXPAND | New `TodayLastKnown` table (one cached live-status payload per profile) so `GET /api/today` can serve cold page loads immediately (stale-while-revalidate) instead of blocking on the serialized upstream Torn refresh. New standalone table only: no existing table, column, or row is touched; profile deletion cascades to the cached payload via FK `ON DELETE CASCADE`. |

| `20260928180000_goals` | SAFE EXPAND | New `Goal` table for TornScope 2.0 personal goals (metric/target/note/targetDate/status/achievedAt, BigInt target). New standalone table only: no existing table, column, or row is touched; profile deletion cascades via FK `ON DELETE CASCADE`. Goal analytics read EXISTING snapshot tables (`NetworthSnapshot`, `PersonalStatSnapshot`, `UserSnapshot`) — the table stores only user intent, never derived data. |

## 2.0 migration delta (1.0.4 production → 2.0.0)

One migration: `20260928180000_goals` (SAFE EXPAND, classified in the v0.2
inventory above). There are **no destructive, rename, type-rewrite or
NOT NULL-tightening operations** in the 2.0 delta. The migration is trivially
backward-compatible — the 1.0.x application never reads `Goal` — so rolling
back the app image after deploying the migration needs no data migration.

There are **no destructive, rename, type-rewrite or NOT NULL-tightening
operations** in the v0.2 delta. `packages/database/tests/migration-safety.test.ts`
enforces that classification automatically for every future migration.

Pre-0.2 baseline history (all shipped to production between 2026-09-04 and
2026-09-09, all applied and verified there): `20260904000000_init` through
`20260909120000_sync_state_last_heartbeat_at` — see the migrations directory
for the full list; each was applied to production by its corresponding
production deploy.

## Demo data lifecycle

The public demo (`demo@tornscope.local`, `isDemo = true`, user-scoped
`source='demo'` rows only) has two distinct paths:

- **Full seed** — `pnpm demo:seed` (database: `seed:demo`). Destructive:
  deletes and recreates the demo profile with 180 days of synthetic history,
  the signature day, faction/OC fixtures and the demo notification ledger.
  For initial setup and manual recovery only.
- **Incremental top-up** — `pnpm demo:topup` (database: `topup:demo`,
  `--force` ignores the throttle) and automatic in the worker's scheduler
  tick. Non-destructive: preserves the demo profile and extends history
  toward now.

Top-up properties:

- deterministic per UTC day bucket (hash-seeded RNG per family + day — no
  sequential state), so the same day generates identical rows in any window;
- idempotent: every row dedupes on its unique sourceRef / snapshot key;
  safe to run repeatedly; interrupted runs converge on rerun;
- self-throttled to once per 6 hours via the
  `demo_topup_watermark_at` AppSetting on the demo user; catch-up is
  bounded to 45 days (beyond that the log says a manual reseed is required);
  a current demo is a cheap no-op (two reads);
- pure DB generation: never calls the Torn API (guard-tested), never writes
  notifications/push, never touches real users or the global item catalog;
- wallet-ledger coherent: tracked wallet cash is derived from the recorded
  synthetic ledger (plus the demo's small documented drift), with bank
  withdrawals recorded in the ledger when cash would run dry;
- after success it refreshes the demo's synthetic SyncState health
  timestamps (deliberate: keeps the demo UI healthy; no real sync is
  implied) and advances the watermark.

## Dev data policy

- Dev/staging normally runs demo/synthetic data (`pnpm seed:demo`).
- A production copy may be restored into the dev stack **temporarily** for
  migration testing. Mark it clearly, keep the NPM access list on the dev
  domain, never let the dev worker sync these accounts against the live Torn
  API, and drop/reseed the dev database afterwards.
- The live production database is never a playground: no dev code, no dev
  worker, no experiments against it.

## Backup and restore

- Before every production deploy: `docker exec tornscope-postgres-1 pg_dump -U tornscope -d tornscope -Fc > /mnt/user/backups/tornscope/tornscope-pre-$(date +%Y%m%d-%H%M%S).dump`
- Restore drill (any dump): `pg_restore -U tornscope -d <target-db> --no-owner <dump>` — the same
  command path the rehearsal script uses, so restore capability is exercised
  regularly, not just assumed.
- Postgres data lives in `/mnt/cache/appdata/tornscope/postgres` (direct pool path, shfs bypassed — see docs/ENVIRONMENTS.md storage policy) and is covered
  by normal appdata backups. There is no permanent dev stack; if a temporary
  environment is created for migration testing, its data directory is
  disposable and must be destroyed with the rest of that environment.

## 2.2/2.3 migration deltas (2.1.0 production → 2.3.1)

| Migration | Classification | Notes |
|---|---|---|
| `20261001196000_timeline_log_type_index` | SAFE EXPAND (index-only) | Composite index `TimelineEvent(userId, type, occurredAt)` for the Log Explorer and deep-analytics evidence queries. |
| `20261005175053_activity_events` | SAFE EXPAND | New `ActivityEvent` table (2.4.0 Activity & Rewards): semantic casino/openable activity normalization; no existing column or row is touched and profile deletion cascades via FK. Also three schema-convergence statements the generator produced against the declared Prisma schema: `ApiCredential.logAccessAvailable` drops its residual default (schema declares none), `NotificationDelivery.subscriptionId` gains its declared FK to `PushSubscription` (declared since 2.2 but never materialized), and the delivery unique index is renamed to Prisma's identifier (PostgreSQL had truncated the 2.2 name differently). All three are metadata-only, no data is read or rewritten. |
| `20261008200000_activity_event_other_rewards` | SAFE EXPAND (nullable add) | Adds nullable JSONB `ActivityEvent.otherRewards` (2.7.0 generic non-cash reward components). Additive only: no existing column, row or constraint is touched; existing rows read NULL until the `repair:reward-components` backfill stamps them (raw archive stays read-only). |
| `20261101120000_alerts` | SAFE EXPAND | Proactive Alerts engine (2.9.0): four NEW tables — `AlertRule` (one rule per trigger type per account, `(userId, triggerType)` unique), `AlertChannel` (encrypted Discord webhook target), `AlertDelivery` (logical alert + in-app inbox row, `(userId, dedupeKey)` unique = engine idempotency) and `AlertChannelDelivery` (per-channel delivery + bounded-retry ledger, `(channelId, deliveryId)` unique). All FKs cascade from `User`; rule deletion cascades deliveries; channel deletion cascades channel deliveries — no orphans. No existing table, column, row or constraint is touched. |
| `20261124180000_alert_provenance` | SAFE EXPAND (nullable add) | Adds nullable JSONB `AlertDelivery.provenance` (2.10.0): every committed alert carries where its fact came from (confidence, sources, observed window, honest caveats). Additive only: no existing column, row or constraint is touched; pre-2.10 rows read NULL and the UI renders that as unavailable ("—"), never as a fabricated empty object. |
| `20261124191555_alert_rule_snooze` | SAFE EXPAND (nullable add) | Adds nullable `AlertRule.snoozedUntil` (2.10.0): user snooze per rule. While in the future the engine skips the rule WITHOUT touching `lastState`, so snoozing never resets transition/episode memory. Additive only: no existing column, row or constraint is touched; all pre-2.10 rules read NULL = not snoozed. |
| `20261124203000_alert_delivery_deferred` | SAFE EXPAND (nullable add) | Adds nullable `AlertDelivery.deferredUntil` (2.10.0): quiet-hours alerts are DEFERRED (channel rows pending with `nextAttemptAt` = quiet end) instead of suppressed, and the inbox can show "deferred until …". Additive only: no existing column, row or constraint is touched; all pre-2.10 rows read NULL = never deferred. |

## 2.1 migration delta (2.0.7 production → 2.1.0)

One migration: `20261001196000_timeline_log_type_index` (SAFE EXPAND, index-only):

| Migration | Classification | Notes |
|---|---|---|
| `20261001196000_timeline_log_type_index` | SAFE EXPAND (index-only) | Adds composite index `TimelineEvent(userId, type, occurredAt)` backing the 2.1.0 Log Explorer and the deep-analytics evidence queries (filter + date range over the raw log archive). Pure `CREATE INDEX` — no table, column or row is touched; safe to build on production size. Every deep-analytics read path was measured on production data before release (page queries ≤0.25 ms at 30D/1Y/ALL; evidence queries ≤8 ms at 1Y). |

There are **no destructive, rename, type-rewrite or NOT NULL-tightening
operations** in the 2.1 delta.

## 2.5.0 migration delta (2.4.0 → 2.5.0)

None. The value-coverage expansion is schema-additive in the ActivityEvent
`metadata` JSON only: new domains (hunting/missions/racing/bounties/
education) and legacy casino rows store their payload and parsed extras in
the existing `metadata` column; no table, column or migration changes.

## 2.5.1 migration delta (2.5.0 → 2.5.1)

None. The hardening pass changes aggregation semantics, parsing guards and
diagnostics only — no schema change.

## 2.10.2 migration delta (2.10.1 → 2.10.2)

| Migration | Classification | Notes |
|---|---|---|
| `20261207120000_notification_event_lifecycle` | SAFE EXPAND (nullable add + index) | Notification reliability & observability (2.10.2). Adds nullable lifecycle timestamps to `NotificationEvent` (`detectedAt`, `scheduledAt`, `evaluatedAt`, `dispatchedAt`, `providerAcceptedAt`), a machine-readable `expiresAtReason` / `eventSource`, and a nullable `NotificationDelivery.providerAcceptedAt`. Adds a non-unique `(userId, status, detectedAt)` index for the diagnostics aggregate. **Additive only**: no existing column, row, default or constraint is touched; all pre-2.10.2 rows read NULL. Deadline schedules, stable timer occurrence ids and diagnostics counters live in the EXISTING `NotificationState.systemState` JSON — no further schema change. |

## 2.11.0 migration delta (2.10.3 → 2.11.0; Phase 0 historical collection closure + walk-resume)

| Migration | Classification | Notes |
|---|---|---|
| `20261210090000_p0_money_education_snapshots` | SAFE EXPAND (new tables only) | Historical Progression Phase 0 (P0-01/P0-02). Adds `MoneySnapshot` (hourly `/user/money` positions, poll-time `capturedAt`, nullable city-bank/faction columns mirroring the endpoint) and `EducationSnapshot` (change-gated `/user/education` state; `complete` JSON + current course). **Additive only**: no existing table, column or row is touched; both tables start empty (snapshot history is from deploy — never fabricated retroactively). SQL verified statement-set identical to `prisma migrate diff` output against the 2.10.2 schema. |
| `20261210120000_p0_walk_resume_columns` | SAFE EXPAND (nullable adds) | Review correction C2/P0-07: adds nullable `walkBoundary`/`walkResumeBefore`/`walkInitial`/`walkNewestSeen` to `SyncState` and `SyncCategoryState` so page-capped backward walks resume segment-by-segment instead of restarting at the newest page (chain-global newest drives the completion cursor). Existing rows read NULL (= no walk in flight); no data touched. |

**2.11.0 deployment contract (migrate-first).** Both migrations are
EXPAND-only, so the previous 2.10.3 application code tolerates the expanded
schema (it ignores the new tables and columns), while 2.11.0 code requires
them (snapshot writers and walk-resume state). The one-shot `migrate`
service (`prisma migrate deploy`) therefore still runs before api/worker
start in every Compose variant; never start 2.11.0 api/worker against an
un-migrated database, and never hand-edit `_prisma_migrations`.

**2.11.0 rollback.** Preferred rollback is application-only: restore the
previous image references (`.env` backup) and leave the expanded schema in
place — the extra tables remain empty/unused and the nullable walk columns
remain NULL for rows written by the older worker. Snapshot rows collected
after the upgrade are preserved (they are simply no longer read). Restoring
the pre-upgrade database dump is a last resort (e.g. migration corruption):
it also reverts `_prisma_migrations` consistently, but discards every row
written after the backup — including post-upgrade snapshots and sync
history. No rollback SQL is shipped; removing the added tables/columns
would require a separate, explicitly reviewed destructive migration.

**Deployment contract (migrate-first, enforced at startup).** Old (2.10.1)
app code CAN run against the expanded schema, but NEW (2.10.2) app code
CANNOT run against the un-migrated 2.10.1 schema: the worker writes the new
columns on every `ingest()` (an unknown-column error there used to be
swallowed as a duplicate, silently dropping notifications), and the API
history endpoint reads `expiresAtReason`. Both entry points now call
`assertNotificationLifecycleSchema()` at boot and fail fast with an
actionable error listing the missing columns. In
`docker-compose.unraid.yml` the one-shot `migrate` service enforces the
order (`api` / `worker` depend on `migrate: service_completed_successfully`).
**A rolling deploy mixing a new worker with an un-migrated DB is NOT
supported** — see the operator runbook in `docs/RELEASE-NOTES-2.10.2.md`
for the controlled stop-and-upgrade sequence. A 2.10.2 web build is tolerant
of a 2.10.1 API (all 11 new `pushHealth` fields are optional), but all app
containers should come from the same commit.

**Deployment:** `prisma migrate deploy` is idempotent (a second run is a
no-op). No data backfill: historical events legitimately have no lifecycle
timeline and are rendered as "not recorded" rather than fabricated. **No
replay of historical notifications occurs** — the worker's first observation
for a profile establishes the timeline cursor at the current high-water mark
without interpreting existing timeline rows as new (2.10.2 B2/F1 fix,
covered by a real-PostgreSQL regression test).

**Index lock:** the plain `CREATE INDEX` takes a `SHARE` lock and briefly
blocks writes on `NotificationEvent` while it builds. It is NOT
non-blocking; the concurrent variant cannot run inside Prisma's migration
transaction. Schedule the deploy in a LOW-TRAFFIC window.

**Rollback:** no rollback SQL is shipped. The added columns are nullable and
read-only for 2.10.1 code; if a rollback of the application is required,
leaving the columns in place is harmless (they remain NULL for any row
written by the older worker). Removing them would require a separate,
explicitly reviewed destructive migration — deliberately out of scope for
this release.

## 2.10.3 migration delta (2.10.2 → 2.10.3)

None. 2.10.3 only changes how the worker reads a live travel selection; it
reuses the 2.10.2 schema unchanged. No migration directory is added and no
data backfill is required. The one-shot `migrate` service still runs
`prisma migrate deploy` before the app containers start: on an already-migrated
2.10.2 database that is an idempotent no-op ("No pending migrations to apply").

## 2.12.0 migration delta (2.11.0 → 2.12.0; UI Foundation)

None. 2.12.0 is a presentation-only release: the diff touches only
`apps/web` (routes, components, styles and web tests) plus documentation.
No migration directory is added, `packages/database` is unchanged, and no
data backfill is required. The production baseline therefore stays at
`20261210120000_p0_walk_resume_columns` (36 migrations). Deployment does
not run the `migrate` service: only the `web`, `api` and `worker` services
are recreated (`docker compose up -d --no-deps web api worker`), leaving
PostgreSQL and Redis untouched. Rollback is application-only (restore the
previous version pin and web/worker digest pins); because the schema is
unchanged, no database restore is ever needed for this release.

## 2.13.3 migration delta (2.13.2 → 2.13.3; Quality, Notifications & Live UX)

None. 2.13.3 changes notification detection/composition in the worker and
shared packages, web routing/presentation (Live-first landing, hotbar
wrap), PWA icon assets and version references. No migration directory is
added, the Prisma schema is unchanged and no data backfill is required —
the persisted travel-deadline JSON tolerates the new optional destination
field, and older schedules without it compose the generic wording. The
production baseline stays at 36 migrations. Deployment follows §10 of
RELEASE-NOTES-2.13.3.md (application services only, `--no-deps`, no
migration run).

## 2.13.2 migration delta (2.13.1 → 2.13.2; Live & Today)

None. 2.13.2 is a presentation-only release scoped to the Today route: the
diff touches `apps/web` (the Today page, two new live-dashboard components
and web tests), documentation and version references. No migration
directory is added, `packages/database` schema is unchanged, and no data
backfill is required. The production baseline therefore stays at
`20261210120000_p0_walk_resume_columns` (36 migrations). Deployment
follows §10 of RELEASE-NOTES-2.13.2.md (application services only,
`--no-deps`, no migration run).

## 2.13.1 migration delta (2.13.0 → 2.13.1)

None. 2.13.1 is a test-pin-only patch on the 2.13.0 editorial release
(no runtime code changes). No migration directory is added and the
production baseline stays at `20261210120000_p0_walk_resume_columns`
(36 migrations). Deployment follows §10 of RELEASE-NOTES-2.13.1.md
(application services only, `--no-deps`, no migration run).

## 2.13.0 migration delta (2.12.0 → 2.13.0; Editorial Financial Intelligence)

None. 2.13.0 is a presentation-only release: the diff touches `apps/web`
(routes, components, styles and web tests), the shared UI token mirror in
`packages/ui`, and documentation. No migration directory is added,
`packages/database` schema is unchanged, and no data backfill is required.
The production baseline therefore stays at
`20261210120000_p0_walk_resume_columns` (36 migrations). Deployment does
not run the `migrate` service: only the `web`, `api` and `worker` services
are recreated (`docker compose up -d --no-deps web api worker`), leaving
PostgreSQL and Redis untouched. Rollback is application-only (restore the
previous version pin and image pins); because the schema is unchanged, no
database restore is ever needed for this release.

## 2.14.0 migration delta (Trading Foundation)

One additive migration: `20261212140000_trading_foundation` (37th). Creates
four new tables only — `TradingWatchlistItem`, `TradingPriceTarget`,
`TradingPosition`, `TradingTransaction` — each user-scoped with an
`ON DELETE CASCADE` foreign key to `User`, plus their indexes/uniques. No
existing table, column or index is altered, dropped or renamed; no backfill
is required (new tables start empty, positions are built by replaying
user-entered transactions). Production baseline after this release:
`20261212140000_trading_foundation` (37 migrations). Rollback before any
user data exists is drop-table; after data exists, roll forward only.
Details: `docs/TRADING.md` §2–3.

## 2.14.1 migration delta (Market Intelligence)

One additive migration: `20261212150000_market_price_snapshots` (38th).
Creates one new table only — `TornItemPriceSnapshot` (global, no userId,
no foreign keys) with a unique `(itemId, observedDay)` constraint (the
≤1-observation-per-item-per-UTC-day guarantee, enforced by the database)
plus `(itemId, observedAt)` and `(observedAt)` indexes. No existing table,
column or index is altered, dropped or renamed; **no backfill** — the
table starts empty and the worker's catalog sync begins recording
one observation per item per UTC day from the first post-deploy sync.
Production baseline after this release: `20261212150000_market_price_snapshots`
(38 migrations). Rollback is application-only before first collection;
after snapshots exist, roll forward only (history is irreplaceable).
Details: `docs/TRADING.md` §7–8.

## 2.14.2 migration delta (Deal Finder)

One additive migration: `20261212160000_saved_deals` (39th). Creates one new
table only — `SavedDeal` (user-scoped, `ON DELETE CASCADE` FK to `User`,
`(userId, createdAt)` and `(userId, status)` indexes) storing Deal Finder
plans with their at-save calculator expectations. No existing table is
altered; no backfill. Saved deals are deliberately separate from the
trading journal: they never create positions or affect realized figures.
Production baseline after this release: `20261212160000_saved_deals`
(39 migrations). Details: `docs/TRADING.md` §9.

## 2.14.3 migration delta (Trading Companion)

One additive migration: `20261212171745_companion_tokens` (40th).
Creates one new table only — `CompanionToken` (user-scoped,
`ON DELETE CASCADE` FK to `User`, unique index on `tokenHash`, index on
`userId`) storing ONLY the SHA-256 hash of pairing tokens for the
browser userscript, plus label, scopes (JSON), creation/last-used/
expiry/revocation timestamps. No existing table, column or index is
altered (the generator's spurious pre-existing-drift `DROP FOREIGN KEY`
on `AlertChannelDelivery` was removed by hand before commit — the
migration is purely additive). No backfill; existing users are
unaffected until they create a token. Rollback is application-only
(drop the table) while no tokens exist; afterwards roll forward.
Details: `docs/TRADING-COMPANION.md` §3.

## 2.16.0 migration delta (AUD-12/26/39 — WS8)

One additive migration: `20261215120000_db_check_constraints` (41st).
Adds 17 `CHECK` constraints and nothing else — no column, table or
index is created, altered or removed; no row is rewritten. The checks
pin the inventoried writer vocabularies to the database: `User.role`,
`SyncState`/`SyncCategoryState`/`SyncRun` statuses (+ positive
`frequencySeconds`), `SavedDeal` status/channel and `feeBps` 0–10000,
`NotificationEvent`/`NotificationDelivery` statuses, `Goal.status`,
trading type/source/quantity-source/direction vocabularies, and
alert-delivery statuses. Deliberately NOT constrained: any quantity
bound (signed adjustment quantity / zero-quantity cash movements are
design, C-06), `NotificationEvent.expiresAt` ordering (a hard deadline
may already have elapsed at creation), `CompanionToken` expiry ordering
(backdating `expiresAt` is a legitimate elapsed-token path; proven
unsafe against the full live suite), and Torn-provided open
vocabularies. Rehearsed live on PostgreSQL 16 against an empty database
and a demo-seeded database loaded with boundary rows for every allowed
value; before a production deploy, run the per-constraint violation
count queries from the migration header on a production copy (all must
be 0). Drift guard: `migration-safety.test.ts` also pins the SQL-only
partial unique index `TornAccount_tornId_real_key`
(`WHERE "isDemo" = false`, migration
`20260907090000_torn_identity_uniqueness`) in the migration SQL, the
schema anchor comments, and live `pg_indexes`/`pg_constraint` when
`TEST_DATABASE_URL` is set (AUD-12). For large installs, pre-build the
`NotificationEvent(userId, status, detectedAt)` index out-of-band with
`scripts/concurrent-index-notification-event.ts` BEFORE
`prisma migrate deploy` so the lifecycle migration's index step no-ops
instead of locking writers (AUD-39); do not add concurrent builds to
migrations (Prisma runs them in a transaction).

**Lock window (review F6):** the 17 validating `ADD CONSTRAINT … CHECK`
statements in migration 41 each scan their table under a
`SHARE ROW EXCLUSIVE` lock (sequential, inside Prisma's migration
transaction), so writers to those tables block for the scan duration.
On production-scale tables (`SyncRun`, `NotificationEvent`) this is a
brief low-traffic window, not an instantaneous metadata-only change —
schedule the deploy accordingly (the deploy gate already stops writers
via the migrate-first boot order) and rehearse on a production copy with
production-like row counts before scheduling.

## Reliability release migration delta (F-03)

One additive migration: `20261215130000_syncrun_partial_status` (42nd).
Widens the migration-41 `SyncRun_status_valid` CHECK constraint from
`('success', 'failed', 'skipped', 'recovered')` to also admit
`'partial'` — the new terminal status for runs that completed with
some due categories failed (successful categories' records are kept;
the resource cursor is not advanced). No column, table or index is
created, altered or removed; no row is rewritten. The widened
constraint re-validates `SyncRun` once (SHARE ROW EXCLUSIVE lock, same deploy-window
considerations as above; the migrate-first boot order gates writers).
Rollback is application-only: the widened constraint is harmless to
older code, and narrowing it again would fail validation while partial
rows exist. Pinned by `migration-safety.test.ts` (static file pin +
live accept/reject proof). Lock class follows migration 41:
SHARE ROW EXCLUSIVE for the validating scan.

## 2.18.0 Trading Intelligence migration delta

One additive migration: `20261224120000_trading_intelligence_circulation` (43rd). Adds nullable `circulation BIGINT` to `TornItemCatalog` and `TornItemPriceSnapshot`, capturing Torn's real `/torn/items?cat=All` circulation from the existing daily catalog sync (zero marginal Torn API calls). No row is rewritten, no index or constraint is changed; pre-2.18.0 rows read as unknown (`null`), never `0`. Both columns are metadata-only `ADD COLUMN` (brief ACCESS EXCLUSIVE metadata lock, no table rewrite). Rollback is application-only (ADR-0001): older code ignores the new columns; do not drop them during rollback.

## 2.18.5 Critical Correctness & Security Remediation migration delta

One additive migration: `20261229120000_trading_intelligence_user_cascades`
(47th). Adds two real `userId -> User.id` foreign keys to
`TradingBacktestRun` (45th) and `AiAnalystQuery` (46th), closing the
orphaned-audit-row gap found in the 2.18.x release audit (previously loose
`String` user IDs):

- `TradingBacktestRun_userId_fkey` — `FOREIGN KEY ("userId") REFERENCES
  "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`.
- `AiAnalystQuery_userId_fkey` — same definition.

No table, column, index, existing constraint, or row is dropped or rewritten;
both statements are additive FK constraints. Existing user-owned rows remain
unchanged and are linked to their existing `User` rows. The earlier
`(userId, ...)` indexes on both tables already exist, so no new index is
created.

### Orphan check and remediation (mandatory before deploy)

The FK addition validates existing rows and **fails fast** if any referencing
row has no matching `"User"` row. It never deletes or rewrites history to make
validation pass. Pre-deploy rehearsal must count orphans in both tables:

```sql
SELECT count(*)
FROM "TradingBacktestRun" t
LEFT JOIN "User" u ON u.id = t."userId"
WHERE u.id IS NULL;
-- must be 0

SELECT count(*)
FROM "AiAnalystQuery" a
LEFT JOIN "User" u ON u.id = a."userId"
WHERE u.id IS NULL;
-- must be 0
```

To inspect any non-zero orphans, group by user ID and timestamp before deciding:

```sql
SELECT t."userId", count(*) AS orphan_rows, min(t."createdAt") AS first_seen, max(t."createdAt") AS last_seen
FROM "TradingBacktestRun" t
LEFT JOIN "User" u ON u.id = t."userId"
WHERE u.id IS NULL
GROUP BY t."userId"
ORDER BY orphan_rows DESC;

SELECT a."userId", count(*) AS orphan_rows, min(a."createdAt") AS first_seen, max(a."createdAt") AS last_seen
FROM "AiAnalystQuery" a
LEFT JOIN "User" u ON u.id = a."userId"
WHERE u.id IS NULL
GROUP BY a."userId"
ORDER BY orphan_rows DESC;
```

If either count is non-zero:

1. **Do not deploy migration 47 and do not edit the migration to delete audit
   rows silently.** The migration has no data-cleanup step by design.
2. Determine with the release owner whether the orphaned backtest runs and AI
   audit metadata must be retained, reattached, or may be deleted:
   - **Retain:** stop the deploy and retain the rows for a separately reviewed
     data-remediation plan (for example, evidence of deleted profiles or
     archival export). Migration 47 cannot be applied until every orphan has a
     valid parent or a new, explicitly reviewed migration removes the FK
     requirement.
   - **Delete:** export the exact orphan rows for the audit record, record
     release-owner approval of the retention decision, and delete only the
     orphaned rows in a separate, explicit pre-migration remediation step.
     Re-run both orphan counts and confirm `0` before deploying.
3. Record the counts, sample orphan IDs, decision, approver, and backup/export
   reference in the release record. No automatic or scripted orphan deletion
   is part of 2.18.6.

### Locks, blocking and cascade semantics

`prisma migrate deploy` runs the migration in a transaction. In the local
PostgreSQL 19 probe, `ALTER TABLE ... ADD CONSTRAINT FOREIGN KEY` acquired
`SHARE ROW EXCLUSIVE` locks on each referencing audit table and on `"User"`
(plus row-share/row locks while validating), and held them until transaction
commit. This blocks concurrent writes (`INSERT`/`UPDATE`/`DELETE`) touching
`TradingBacktestRun`, `AiAnalystQuery`, and `"User"` for the duration of the
migration, while plain `SELECT` reads can continue. On other PostgreSQL
versions or depending on concurrent activity, `ALTER TABLE` may wait for or
escalate to stronger locks (including `ACCESS EXCLUSIVE` on the audit tables),
so reads of those tables can also queue. Schedule the deploy with the release
owner in a low-traffic window; drain or avoid concurrent profile deletion and
audit-writing activity. FK validation scans each audit table once; migration
time scales with existing `TradingBacktestRun` and `AiAnalystQuery` row counts,
so record those counts during rehearsal. If lock acquisition waits or times out
(for example through an operator/session `lock_timeout`), the migration
transaction rolls back cleanly and can be retried; do not use `NOT VALID` or
manual constraint edits outside this reviewed migration.

`ON DELETE CASCADE` changes deletion behavior: after migration 47, deleting a
`"User"` row also deletes all of that user's `TradingBacktestRun` and
`AiAnalystQuery` rows in the same transaction. This closes the orphan gap but
makes deletion of those audit/history rows irreversible and automatic. The
release owner must explicitly approve this cascade retention policy before
deploy. `ON UPDATE CASCADE` updates the two `"userId"` columns if a `User.id`
changes (primary keys are normally immutable). Deleting or updating one audit
row does not affect a `User` or the other audit table. The migration itself
does not delete any rows.

### Rollback

Rollback is **application-only** (ADR-0001): revert application code to the
previous release and leave the two FK constraints in place. Older code
tolerates them and existing reads/writes continue to work. Database-level
cascade deletion remains active after an application rollback because the
constraints remain; old code can again attempt inserting audit rows without a
DB-enforced parent, which the constraints may reject where relevant. Do not
drop the constraints during rollback: dropping them would reintroduce the
orphan gap and requires a separate, reviewed forward migration. Roll forward
to restore the matching application behavior.

Migration timestamp note: the `20261229...` prefix is a **release-sequence
ordering marker**, not a scheduled deployment date (the 2.18.x series uses
`20261224`, `20261225`, `20261227`, `20261228` for 2.18.0/2.18.1/2.18.3/2.18.4).
It must sort after `20261228120000_ai_analyst_audit` because the two foreign
keys reference tables created by those earlier migrations; changing it to a
12/24 timestamp would invert migration order and fail on a clean install.
Pinned by `migration-safety.test.ts` (static SQL/schema pin + live
cascade-delete proof).

### Production-copy rehearsal checklist (mandatory; not yet performed)

Migration 47 remains **awaiting production-copy rehearsal and release-owner
approval** through 2.18.6. Local verification used only a throwaway test
database and is **not** a production-copy rehearsal. Before any production
deploy, an authorized reviewer and the release owner must:

1. Restore a recent production backup into an isolated production-copy
   database (same PostgreSQL major version, no production credentials or
   traffic). Never run rehearsal or remediation against production directly.
2. Confirm migration 46 is applied and migration 47 is not; record row counts
   for `TradingBacktestRun`, `AiAnalystQuery`, and `User`, plus current
   settings (`TimeZone`, `lock_timeout`, `statement_timeout`).
3. Run both orphan count queries above on the copy and record the exact
   results. If non-zero, run the inspection queries and apply the orphan
   remediation decision process: obtain release-owner retention and deletion
   approval (or stop), back up/export affected rows, remediate separately, and
   re-check both counts are `0`.
4. Obtain and record release-owner approval for (a) orphan handling and
   (b) the `ON DELETE CASCADE` retention behavior for the two audit tables.
5. Schedule a low-traffic window; monitor `pg_stat_activity`, `pg_locks`, and
   blocking sessions during migration; use a session-level `lock_timeout` in
   the deployment job if available. Run `prisma migrate deploy` against the
   copy and record wall-clock duration and any lock waits.
6. Verify success: both constraints exist with `confdeltype = 'c'` and
   `confupdtype = 'c'`, table row counts are otherwise unchanged, and a second
   `prisma migrate deploy` is a no-op.
7. With a disposable test user on the copy, insert one `TradingBacktestRun` and
   one `AiAnalystQuery`, delete that user, and verify both rows are gone while
   another user's rows remain. Also verify deleting/updating a single audit row
   does not affect `User`.
8. Verify application-only rollback: deploy the previous application version
   (or exercise the rollback procedure) with constraints still present, confirm
   reads/writes work, and confirm the constraints were not dropped.
9. Record the rehearsal transcript, counts, timings, orphan decision, cascade
   approval, rollback result and release-owner sign-off in the release record.
   Until all steps are complete, migration 47 is **gated** and 2.18.6 is not
   production-ready.

## 2.18.4 AI Trading Analyst migration delta

One additive migration: `20261228120000_ai_analyst_audit` (46th). Creates
`AiAnalystQuery` plus two non-unique indexes for a bounded audit log of
optional AI Trading Analyst asks: SHA-256 hash of the normalized question,
tool names, evidence-class counts, citation count, status and duration.
**Never** raw prompts, provider keys, credentials, personal journal rows or
trade instructions. No existing table, column, constraint or row is touched;
the table starts empty. Rollback is application-only (ADR-0001): older code
ignores the new table; never drop it during rollback.

## 2.18.3 Trading Signals & Backtesting migration delta

One additive migration: `20261227120000_trading_backtest_runs` (45th). Creates
`TradingBacktestRun` plus two non-unique indexes for read-only, reproducible
backtest run history (canonical SHA-256 input/result hashes, window/strategy,
summary metrics and disclosures). Stores **no** personal trades, orders,
executions, credentials or prompts. No existing table, column, constraint or row
is touched; the table starts empty. Rollback is application-only (ADR-0001):
older code ignores the new table; never drop it during rollback.

## 2.18.1 Market Intelligence Expansion migration delta

One additive migration: `20261225120000_market_sale_observations` (44th). Creates `TornItemSaleObservation` (plus one unique and two non-unique indexes) for real daily sale observations from Torn's public `/market/{id}/itemhistory` (Unstable, opt-in, bounded, 24h-cached). `salePrice BIGINT` is nullable: `NULL` is an explicit "no sales that day" observation, never a $0 sale. No existing table, column, constraint or row is touched; collection is explicit user action only, never background-polled. Rollback is application-only (ADR-0001): older code ignores the new table; do not drop it during rollback.
