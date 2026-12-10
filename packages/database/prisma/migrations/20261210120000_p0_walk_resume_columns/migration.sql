-- Additive (review correction C2/P0-07): resumable backward-walk state.
-- When a paginated walk stops at the page cap before reaching its boundary,
-- the next run resumes below walkResumeBefore toward walkBoundary instead
-- of restarting at the newest page forever. Nullable columns only; existing
-- rows read NULL (= no walk in flight) and no existing data is touched.
ALTER TABLE "SyncState" ADD COLUMN "walkBoundary" BIGINT;
ALTER TABLE "SyncState" ADD COLUMN "walkResumeBefore" BIGINT;
ALTER TABLE "SyncState" ADD COLUMN "walkInitial" BOOLEAN;
ALTER TABLE "SyncState" ADD COLUMN "walkNewestSeen" BIGINT;

ALTER TABLE "SyncCategoryState" ADD COLUMN "walkBoundary" BIGINT;
ALTER TABLE "SyncCategoryState" ADD COLUMN "walkResumeBefore" BIGINT;
ALTER TABLE "SyncCategoryState" ADD COLUMN "walkInitial" BOOLEAN;
ALTER TABLE "SyncCategoryState" ADD COLUMN "walkNewestSeen" BIGINT;
