/**
 * Early daily catalog-snapshot trigger (2.14.3, audit §9; atomic claim
 * hardening on feat/snapshot-trigger-hardening).
 *
 * Problem: the snapshot engine rides the per-user daily `torn_catalog`
 * sync, anchored to each user's last run. Right after a release the first
 * post-deploy batch can therefore wait ~15-24h, losing most of a day of
 * the 7-day evidence ramp Deal Finder needs.
 *
 * Fix: once per UTC day, on the scheduler tick, if NO snapshot exists yet
 * for today, enqueue one `torn_catalog` sync for the oldest credentialed
 * user, immediately.
 *
 * Concurrency (hardening): the per-day claim is a single `AppSetting` row
 * (`snapshot_ensure:YYYY-MM-DD`, global scope) acquired with
 * `INSERT … ON CONFLICT DO NOTHING` against the table's unique
 * `(userId, key)` — atomic across processes, workers and restarts, no
 * schema change. Protocol:
 *   claimed  → exactly one caller holds the day (attemptId-scoped)
 *   enqueue fails → claim row is DELETED (own attemptId only), so the
 *                   next tick retries the same day
 *   enqueue ok / already-observed → claim finalized to `done`
 *   crash after claim → row goes stale after CLAIM_TTL_MS and a later
 *                   tick STEALS it via a conditional UPDATE rechecking
 *                   attemptId + state='claimed' + staleness (exactly
 *                   one stealer wins; a just-finalized row can never be
 *                   stolen because finalize keeps the same attemptId
 *                   but flips state — the predicate rechecks both)
 * At most one successful early enqueue per UTC day holds across
 * concurrent ticks from multiple worker processes, barring a holder
 * stalled beyond the TTL between claim and enqueue (lease semantics —
 * bounded by one extra idempotent catalog call; snapshots stay safe
 * via the DB unique `(itemId, observedDay)`, and the runner's claim
 * prevents concurrent execution of the same resource).
 *
 * Other safety properties (unchanged):
 * - Snapshot idempotence is unchanged: DB unique + skipDuplicates.
 * - The runner's per-(user,resource) claim still prevents concurrent
 *   execution with a naturally-due catalog sync.
 * - Disable with SNAPSHOT_EARLY_TRIGGER_ENABLED=false (worker env).
 * - A day with no credentialed user releases the claim WITHOUT
 *   finalizing, so adding a key later the same day still captures the
 *   observation.
 */
import { randomUUID } from "node:crypto";
import type { Queue } from "bullmq";
import { getPrismaClient } from "@tornscope/database";
import { SYNC_JOB_NAME, buildSyncJobId, type SyncJobData } from "@tornscope/shared";
import { env, logger } from "../env.js";
import { utcDayStart, utcDayWindow } from "./priceSnapshots.js";

/** A claim older than this (by row `updatedAt`) may be stolen by a later tick. */
export const SNAPSHOT_CLAIM_TTL_MS = 10 * 60_000;

export type DayClaim =
  | { outcome: "acquired"; claimId: string; attemptId: string }
  | { outcome: "held" }
  | { outcome: "done" };

export interface SnapshotTriggerDeps {
  snapshotsToday(now: Date): Promise<number>;
  firstCredentialUserId(): Promise<string | null>;
  claimDay(dayKey: string, attemptId: string, now: Date): Promise<DayClaim>;
  finalizeDay(claimId: string, attemptId: string, now: Date): Promise<void>;
  releaseDay(claimId: string, attemptId: string): Promise<void>;
}

interface ClaimValue {
  state: "claimed" | "done";
  attemptId: string;
  updatedAt: string;
}

const claimJson = (state: ClaimValue["state"], attemptId: string, now: Date): string =>
  JSON.stringify({ state, attemptId, updatedAt: now.toISOString() });

function parseClaimValue(value: unknown): ClaimValue | null {
  if (value === true) return { state: "done", attemptId: "", updatedAt: "" }; // legacy boolean flag
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  return v.state === "claimed" || v.state === "done"
    ? { state: v.state, attemptId: typeof v.attemptId === "string" ? v.attemptId : "", updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : "" }
    : null;
}

export function defaultDeps(): SnapshotTriggerDeps {
  const db = getPrismaClient();
  return {
    async snapshotsToday(now: Date) {
      // AUD-47/C-15: UPPER-bounded window — a future-dated row must not make
      // the trigger believe today is already observed (lost snapshot day).
      return db.tornItemPriceSnapshot.count({ where: { observedAt: utcDayWindow(now) } });
    },
    async firstCredentialUserId() {
      const cred = await db.apiCredential.findFirst({
        where: { revokedAt: null },
        orderBy: { createdAt: "asc" },
        select: { userId: true },
      });
      return cred?.userId ?? null;
    },
    async claimDay(dayKey, attemptId, now) {
      const claimId = randomUUID().replace(/-/g, "");
      const inserted = await db.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "AppSetting" ("id", "userId", "key", "value", "updatedAt")
        VALUES (${claimId}, '', ${dayKey}, ${claimJson("claimed", attemptId, now)}::jsonb, (to_timestamp((${now.getTime()}::double precision) / 1000.0) AT TIME ZONE 'UTC'))
        ON CONFLICT ("userId", "key") DO NOTHING
        RETURNING "id"`;
      if (inserted.length > 0) return { outcome: "acquired", claimId, attemptId };

      const existing = await db.appSetting.findUnique({
        where: { userId_key: { userId: "", key: dayKey } },
        select: { id: true, value: true, updatedAt: true },
      });
      if (!existing) return { outcome: "held" }; // deleted between insert and read — retry next tick
      const parsed = parseClaimValue(existing.value);
      if (parsed?.state === "done") return { outcome: "done" };
      if (!parsed) return { outcome: "held" }; // foreign shape — never guess-steal

      const staleBefore = new Date(now.getTime() - SNAPSHOT_CLAIM_TTL_MS);
      if (existing.updatedAt > staleBefore) return { outcome: "held" };
      // State + freshness predicates are part of the UPDATE itself (not
      // just the pre-read): under row-lock re-evaluation a holder that
      // finalized after our read makes this match 0 rows (review M1).
      const stolen = await db.$queryRaw<Array<{ id: string }>>`
        UPDATE "AppSetting"
        SET "value" = ${claimJson("claimed", attemptId, now)}::jsonb,
            "updatedAt" = (to_timestamp((${now.getTime()}::double precision) / 1000.0) AT TIME ZONE 'UTC')
        WHERE "id" = ${existing.id}
          AND "value"->>'attemptId' = ${parsed.attemptId}
          AND "value"->>'state' = 'claimed'
          AND "updatedAt" < (to_timestamp((${staleBefore.getTime()}::double precision) / 1000.0) AT TIME ZONE 'UTC')
        RETURNING "id"`;
      return stolen.length > 0 ? { outcome: "acquired", claimId: existing.id, attemptId } : { outcome: "held" };
    },
    async finalizeDay(claimId, attemptId, now) {
      await db.$executeRaw`
        UPDATE "AppSetting"
        SET "value" = ${claimJson("done", attemptId, now)}::jsonb,
            "updatedAt" = (to_timestamp((${now.getTime()}::double precision) / 1000.0) AT TIME ZONE 'UTC')
        WHERE "id" = ${claimId} AND "value"->>'attemptId' = ${attemptId}`;
    },
    async releaseDay(claimId, attemptId) {
      await db.$executeRaw`
        DELETE FROM "AppSetting"
        WHERE "id" = ${claimId} AND "value"->>'attemptId' = ${attemptId}`;
    },
  };
}

export interface EnsureSnapshotResult {
  enqueued: boolean;
  userId?: string;
  reason: "disabled" | "already-attempted" | "already-observed" | "no-credential" | "enqueued" | "error";
}

async function finalizeSafe(deps: SnapshotTriggerDeps, claim: Extract<DayClaim, { outcome: "acquired" }>, now: Date): Promise<void> {
  try {
    await deps.finalizeDay(claim.claimId, claim.attemptId, now);
  } catch (err) {
    // Claim will go stale and be stolen later; a duplicate catalog call
    // may follow, absorbed by the snapshot unique constraint.
    logger.warn({ err: (err as Error).message }, "snapshot trigger: could not finalize daily claim");
  }
}

async function releaseSafe(deps: SnapshotTriggerDeps, claim: Extract<DayClaim, { outcome: "acquired" }>): Promise<void> {
  try {
    await deps.releaseDay(claim.claimId, claim.attemptId);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "snapshot trigger: could not release daily claim (stale-steal will recover)");
  }
}

export async function maybeEnsureDailyCatalogSnapshot(
  syncQueue: Queue<SyncJobData>,
  deps: SnapshotTriggerDeps = defaultDeps(),
  opts: { now?: Date } = {}
): Promise<EnsureSnapshotResult> {
  if (!env.snapshotEarlyTrigger.enabled) return { enqueued: false, reason: "disabled" };
  const now = opts.now ?? new Date();
  const dayKey = `snapshot_ensure:${utcDayStart(now).toISOString().slice(0, 10)}`;
  let claim: DayClaim;
  try {
    claim = await deps.claimDay(dayKey, randomUUID(), now);
  } catch (err) {
    logger.error({ err: (err as Error).message }, "early daily catalog snapshot trigger: claim failed");
    return { enqueued: false, reason: "error" };
  }
  if (claim.outcome === "done") return { enqueued: false, reason: "already-attempted" };
  if (claim.outcome === "held") return { enqueued: false, reason: "already-attempted" };

  let userId: string;
  try {
    if ((await deps.snapshotsToday(now)) > 0) {
      await finalizeSafe(deps, claim, now);
      return { enqueued: false, reason: "already-observed" };
    }
    const found = await deps.firstCredentialUserId();
    if (!found) {
      await releaseSafe(deps, claim);
      return { enqueued: false, reason: "no-credential" };
    }
    userId = found;
    await syncQueue.add(
      SYNC_JOB_NAME,
      { userId, resource: "torn_catalog", manual: true },
      { jobId: buildSyncJobId(userId, "torn_catalog", Date.now()) }
    );
  } catch (err) {
    logger.error({ err: (err as Error).message }, "early daily catalog snapshot trigger failed");
    await releaseSafe(deps, claim);
    return { enqueued: false, reason: "error" };
  }
  await finalizeSafe(deps, claim, now);
  logger.info(
    { userId, resource: "torn_catalog" },
    "early daily catalog snapshot sync enqueued (no snapshot observed yet today)"
  );
  return { enqueued: true, userId, reason: "enqueued" };
}
