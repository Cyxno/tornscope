-- TornScope 2.10.2 — notification lifecycle observability.
-- EXPAND ONLY: every column is nullable with no default that rewrites rows.
-- Existing NotificationEvent / NotificationDelivery history is untouched.
--
-- DEPLOYMENT CONTRACT (2.10.2 remediation, B4/F4): this migration MUST be
-- applied BEFORE any 2.10.2 api/worker starts. Old (2.10.1) app code can run
-- against the expanded schema, but NEW (2.10.2) app code CANNOT run against
-- the un-migrated 2.10.1 schema: the worker writes these columns on every
-- ingest and would otherwise fail (silently dropping notifications), and the
-- API history endpoint reads expiresAtReason. Both entry points now call
-- assertNotificationLifecycleSchema() at boot and fail fast with an
-- actionable message. In docker-compose.unraid.yml the one-shot `migrate`
-- service enforces this order (api/worker depend on
-- `migrate: service_completed_successfully`). A rolling deploy that mixes a
-- new worker with an un-migrated DB is NOT supported.
--
-- Rollback: the columns are nullable and unused by 2.10.1 code, so no
-- rollback SQL is shipped; see docs/RELEASE-NOTES-2.10.2.md (operator
-- runbook) for the application-only rollback plan.

-- AlterTable
ALTER TABLE "NotificationEvent"
  ADD COLUMN "detectedAt" TIMESTAMP(3),
  ADD COLUMN "scheduledAt" TIMESTAMP(3),
  ADD COLUMN "dispatchedAt" TIMESTAMP(3),
  ADD COLUMN "providerAcceptedAt" TIMESTAMP(3),
  ADD COLUMN "evaluatedAt" TIMESTAMP(3),
  ADD COLUMN "expiresAtReason" TEXT,
  ADD COLUMN "eventSource" TEXT;

-- AlterTable
ALTER TABLE "NotificationDelivery" ADD COLUMN "providerAcceptedAt" TIMESTAMP(3);

-- Index backing the 2.10.2 diagnostics aggregate (the pushHealth groupBy on
-- NotificationEvent by userId/status/detectedAt). It is NOT used by the
-- deadline scheduler (which reads NotificationState.systemState JSON).
--
-- LOCK NOTE: a plain CREATE INDEX takes a SHARE lock and briefly BLOCKS
-- INSERT/UPDATE/DELETE on NotificationEvent while it builds. It is NOT non-blocking.
-- The concurrent index variant cannot be used here because Prisma wraps
-- migrations in a transaction, where it is illegal. On a large table,
-- schedule the deploy in a LOW-TRAFFIC window.
CREATE INDEX IF NOT EXISTS "NotificationEvent_userId_status_detectedAt_idx"
  ON "NotificationEvent"("userId", "status", "detectedAt");
