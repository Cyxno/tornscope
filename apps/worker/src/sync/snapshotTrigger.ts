/**
 * Early daily catalog-snapshot trigger (2.14.3, audit §9).
 *
 * Problem: the snapshot engine rides the per-user daily `torn_catalog`
 * sync, anchored to each user's last run. Right after a release the first
 * post-deploy batch can therefore wait ~15-24h, losing most of a day of
 * the 7-day evidence ramp Deal Finder needs.
 *
 * Fix: once per UTC day, on the scheduler tick, if NO snapshot exists yet
 * for today, enqueue one `torn_catalog` sync for the oldest credentialed
 * user, immediately. Safety properties:
 * - At most one forced enqueue per UTC day (DB setting flag, set only
 *   after a successful enqueue; a crash between enqueue and flag can at
 *   worst duplicate one catalog call — never a duplicate snapshot).
 * - Snapshot idempotence is unchanged: the DB unique `(itemId,
 *   observedDay)` + skipDuplicates absorb any second same-day run.
 * - The runner's per-(user,resource) claim still prevents concurrent
 *   execution with a naturally-due catalog sync.
 * - Disable with SNAPSHOT_EARLY_TRIGGER_ENABLED=false (worker env).
 * - A day with no credentialed user is skipped WITHOUT setting the flag,
 *   so adding a key later the same day still captures the observation.
 */
import type { Queue } from "bullmq";
import { getPrismaClient, getSetting, setSetting } from "@tornscope/database";
import { SYNC_JOB_NAME, buildSyncJobId, type SyncJobData } from "@tornscope/shared";
import { env, logger } from "../env.js";
import { utcDayStart } from "./priceSnapshots.js";

export interface SnapshotTriggerDeps {
  snapshotsToday(): Promise<number>;
  firstCredentialUserId(): Promise<string | null>;
  alreadyAttempted(dayKey: string): Promise<boolean>;
  markAttempted(dayKey: string): Promise<void>;
}

export function shouldEnsureDailyCatalogSnapshot(input: {
  enabled: boolean;
  snapshotsToday: number;
  attemptedToday: boolean;
}): boolean {
  return input.enabled && !input.attemptedToday && input.snapshotsToday === 0;
}

function defaultDeps(): SnapshotTriggerDeps {
  const db = getPrismaClient();
  return {
    async snapshotsToday() {
      return db.tornItemPriceSnapshot.count({ where: { observedAt: { gte: utcDayStart(new Date()) } } });
    },
    async firstCredentialUserId() {
      const cred = await db.apiCredential.findFirst({
        where: { revokedAt: null },
        orderBy: { createdAt: "asc" },
        select: { userId: true },
      });
      return cred?.userId ?? null;
    },
    async alreadyAttempted(dayKey) {
      return (await getSetting<boolean>(db, dayKey, "")) === true;
    },
    async markAttempted(dayKey) {
      await setSetting(db, dayKey, true, "");
    },
  };
}

export interface EnsureSnapshotResult {
  enqueued: boolean;
  userId?: string;
  reason: "disabled" | "already-attempted" | "already-observed" | "no-credential" | "enqueued" | "error";
}

async function markSafe(deps: SnapshotTriggerDeps, dayKey: string): Promise<void> {
  try {
    await deps.markAttempted(dayKey);
  } catch (err) {
    // A failed flag write must not re-enqueue every tick: the next tick
    // will short-circuit on snapshotsToday > 0 once the catalog lands.
    logger.warn({ err: (err as Error).message }, "snapshot trigger: could not persist daily attempt flag");
  }
}

export async function maybeEnsureDailyCatalogSnapshot(
  syncQueue: Queue<SyncJobData>,
  deps: SnapshotTriggerDeps = defaultDeps()
): Promise<EnsureSnapshotResult> {
  if (!env.snapshotEarlyTrigger.enabled) return { enqueued: false, reason: "disabled" };
  try {
    const dayKey = `snapshot_ensure:${utcDayStart(new Date()).toISOString().slice(0, 10)}`;
    const attemptedToday = await deps.alreadyAttempted(dayKey);
    const snapshotsToday = attemptedToday ? 1 : await deps.snapshotsToday();
    if (!shouldEnsureDailyCatalogSnapshot({ enabled: true, snapshotsToday, attemptedToday })) {
      if (!attemptedToday && snapshotsToday > 0) await markSafe(deps, dayKey);
      return { enqueued: false, reason: attemptedToday ? "already-attempted" : "already-observed" };
    }
    const userId = await deps.firstCredentialUserId();
    if (!userId) return { enqueued: false, reason: "no-credential" };
    await syncQueue.add(
      SYNC_JOB_NAME,
      { userId, resource: "torn_catalog", manual: true },
      { jobId: buildSyncJobId(userId, "torn_catalog", Date.now()) }
    );
    await markSafe(deps, dayKey);
    logger.info(
      { userId, resource: "torn_catalog" },
      "early daily catalog snapshot sync enqueued (no snapshot observed yet today)"
    );
    return { enqueued: true, userId, reason: "enqueued" };
  } catch (err) {
    logger.error({ err: (err as Error).message }, "early daily catalog snapshot trigger failed");
    return { enqueued: false, reason: "error" };
  }
}
