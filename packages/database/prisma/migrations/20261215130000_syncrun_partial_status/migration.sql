-- TornScope reliability release (F-03) — SyncRun gains a "partial" status.
--
-- Before this migration, category-walk handlers that finished with some
-- categories failed were recorded by the worker runner as status
-- "success" (with the failure visible only in per-category state and a
-- "category walk failed; continuing" line). Run history, incident
-- derivation and success-rate metrics therefore presented partially
-- failed syncs as clean successes.
--
-- The runner now classifies every walk outcome (shared
-- classifySyncRunOutcome): success (no category failed), partial (some
-- attempted categories failed, some succeeded — successful categories'
-- records are kept, the resource cursor is not advanced), failed (every
-- attempted category failed). This migration widens the migration-41
-- CHECK constraint to admit the new terminal status. Nothing else
-- changes: no column/table/index is created, altered or removed, and no
-- row is rewritten (existing rows keep their recorded status).
--
-- EXPAND ONLY, same contract as migration 41: replacing the CHECK
-- re-validates SyncRun once under a SHARE ROW EXCLUSIVE lock (the
-- validating scan, as with migration 41's ADD CONSTRAINT statements);
-- the application writes "partial" only after this migration has run
-- (the migrate service gates worker/API startup).
--
-- Rollback: application-only. The widened constraint is harmless to
-- older code (it only ever reads the vocabulary), and removing the
-- "partial" value again would fail validation while partial rows exist
-- — never attempt it as a downgrade step.

ALTER TABLE "SyncRun"
  DROP CONSTRAINT "SyncRun_status_valid";

ALTER TABLE "SyncRun"
  ADD CONSTRAINT "SyncRun_status_valid" CHECK ("status" IN ('success', 'failed', 'skipped', 'recovered', 'partial'));
