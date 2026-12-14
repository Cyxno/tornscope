# Runbook: Production rehearsal before the CHECK-constraints migration (AUD-26 / WS8)

## Scope

Migration `20261215120000_db_check_constraints` adds 17 `CHECK`
constraints and nothing else (no column/table/index changes, no row
rewrites). Because a CHECK validates **existing** rows, a single legacy
row outside the inventoried vocabulary fails the deploy at the one-shot
`migrate` service — before any 2.16.0 app code starts (fail-fast by
design, but an operator-visible outage if unrehearsed).

## Required rehearsal (before production deploy)

1. **Backup immediately before rehearsal** (and again before the real deploy):
   ```bash
   docker exec tornscope-postgres-1 pg_dump -U tornscope -d tornscope -Fc \
     > tornscope-pre-check-$(date +%Y%m%d-%H%M%S).dump
   ```
2. **Rehearse against a production copy** (never the live database):
   ```bash
   scripts/rehearse-prod-upgrade.sh --from-prod
   ```
   This restores a `pg_dump` copy into the throwaway dev stack and runs
   `prisma migrate deploy` against it. The CHECK migration must apply
   cleanly on the genuine production-shaped data.
3. **Violation-count queries on the production copy** (each must return 0;
   analogous per constraint — full list in the migration header,
   `packages/database/prisma/migrations/20261215120000_db_check_constraints/migration.sql`):
   ```sql
   SELECT count(*) FROM "User" WHERE "role" NOT IN ('owner','user');
   SELECT count(*) FROM "SyncState" WHERE "status" NOT IN ('idle','running','failed','capability_denied','success');
   SELECT count(*) FROM "SyncState" WHERE "frequencySeconds" <= 0;
   SELECT count(*) FROM "SavedDeal" WHERE "feeBps" NOT BETWEEN 0 AND 10000;
   -- …one per constraint (SyncCategoryState.status, SyncRun.status,
   --    SavedDeal status/channel, notification/alert-delivery statuses,
   --    Goal.status, trading vocabularies).
   ```
   WS8 rehearsed this migration live on PostgreSQL 16 against an empty DB
   and a demo-seeded DB with boundary rows (feeBps 0/10000, frequency
   60/604800, every status literal) — the production-copy run above is the
   remaining, deployment-specific proof; like-for-like counts on the copy
   are mandatory, assumptions are not evidence.
4. If any count is non-zero: **stop**. Identify the writer that produced
   the legacy value (it is outside every current writer inventoried in the
   migration header), fix/remediate that row deliberately (backfill in the
   open, documented — never hand-edit silently), and re-run from step 1.

## Deploy notes

- The one-shot `migrate` service runs `prisma migrate deploy` before
  api/worker start (`service_completed_successfully`); a CHECK failure
  blocks the deploy with app containers unstarted — rollback is then
  simply "fix the data or restore the pre-deploy version pin"; the
  constraints themselves are harmless to older app code (application-only
  rollback; removing them is a forward migration if ever needed).
- For large installs, pre-build the
  `NotificationEvent(userId, status, detectedAt)` index out-of-band with
  `scripts/concurrent-index-notification-event.ts` BEFORE `migrate deploy`
  (AUD-39) — unrelated to CHECKs but part of the same deploy window.
- Full migration policy: [DATABASE-MIGRATIONS.md](../DATABASE-MIGRATIONS.md).
