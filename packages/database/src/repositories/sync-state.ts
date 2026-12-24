import type { PrismaClientType } from "../client.js";
import type { SyncResource } from "@tornscope/shared";
import { DEFAULT_SYNC_FREQUENCIES_SECONDS, SYNC_HEALTH_POLICY } from "@tornscope/shared";

/**
 * Sync state repository. The worker claims resources through this table to
 * prevent overlapping runs; the API reads it for the Sync Status page.
 */

export type SyncStateRow = {
  resource: string;
  status: string;
  lastAttemptAt: Date | null;
  lastStartedAt: Date | null;
  /** Liveness heartbeat for the current run (claim + progress writes only). */
  lastHeartbeatAt: Date | null;
  lastCompletedAt: Date | null;
  lastSuccessAt: Date | null;
  nextRunAt: Date | null;
  lastTimestamp: bigint | null;
  cursor: string | null;
  recordsCollected: number;
  errorCount: number;
  errorMessage: string | null;
  /** Machine reason code of the last failure (null when last run succeeded). */
  lastErrorKind: string | null;
  /** Why the last backward (history) walk stopped; null = never walked. */
  stopReason: string | null;
  /** Oldest source timestamp observed during the last backward walk. */
  sourceEarliestAt: bigint | null;
  /** Torn API pages fetched by the last sync. */
  lastWalkPages: number | null;
  /** Resumable-walk state (P0-07). */
  walkBoundary: bigint | null;
  walkResumeBefore: bigint | null;
  walkInitial: boolean | null;
  walkNewestSeen: bigint | null;
  frequencySeconds: number;
  /** Last write to this row — the liveness heartbeat for stale detection. */
  updatedAt: Date | null;
};

/** Ensure sync_state rows exist for every resource of a user. */
export async function ensureSyncStates(db: PrismaClientType, userId: string, frequencies?: Partial<Record<SyncResource, number>>): Promise<void> {
  const defaults = { ...DEFAULT_SYNC_FREQUENCIES_SECONDS, ...frequencies };
  // Single atomic INSERT ... ON CONFLICT DO NOTHING: concurrent callers for
  // the same user (e.g. saveApiKey racing the scheduler's first tick) must
  // not fail with a unique-constraint error or overwrite existing state.
  await db.syncState.createMany({
    data: Object.entries(defaults).map(([resource, frequencySeconds]) => ({
      userId,
      resource,
      frequencySeconds,
    })),
    skipDuplicates: true,
  });
}

/** Read stale "running" states: no progress for this long = crashed worker. */
export const RUNNING_STALE_AFTER_MS = SYNC_HEALTH_POLICY.RUNNING_STALE_AFTER_SECONDS * 1000;

export interface ClaimResult {
  claimed: boolean;
  state: SyncStateRow | null;
}

/**
 * Atomically claim a resource for syncing (guards against overlapping jobs
 * and recovers after crashes by treating stale runs as failed).
 *
 * Staleness is measured against `lastHeartbeatAt`, which ONLY the claim and
 * the progress heartbeat write. Generic bookkeeping updates (e.g. the
 * scheduler advancing `nextRunAt`, which auto-touches `updatedAt`) can never
 * make a dead run look alive again — previously a scheduler update landing
 * between the enqueue and the claim reset the staleness window on every
 * recovery attempt, leaving crashed runs stuck in "running" forever. The
 * `lastStartedAt`/`updatedAt` fallbacks keep pre-migration rows recoverable.
 */
function runLivenessMs(state: { lastHeartbeatAt: Date | null; lastStartedAt: Date | null; updatedAt: Date | null }): number {
  return state.lastHeartbeatAt?.getTime() ?? state.lastStartedAt?.getTime() ?? state.updatedAt?.getTime() ?? 0;
}

export async function claimResource(db: PrismaClientType, userId: string, resource: SyncResource, now = new Date()): Promise<ClaimResult> {
  return db.$transaction(async (tx) => {
    const state = await tx.syncState.findUnique({
      where: { userId_resource: { userId, resource } },
    });
    if (!state) return { claimed: false, state: null };

    // AUD-19 (I-4): compare-and-swap claim. The previous check-then-update
    // (read status, then unconditional update by id) let two concurrent
    // claimers — e.g. a second worker replica — both win. Every transition
    // below is an updateMany CONDITIONED on the observed row state, so
    // exactly one claimant can move the row; the loser re-reads and backs
    // off. Prerequisite for any worker-replica scaling.
    if (state.status === "running") {
      if (now.getTime() - runLivenessMs(state) < RUNNING_STALE_AFTER_MS) {
        return { claimed: false, state };
      }
      // Stale run from a crashed worker - recover, but ONLY if the row is
      // still the exact stale snapshot we observed (status + heartbeat +
      // started stamps). The interruption is recorded as the machine reason
      // of record (surface in Sync Status as "worker interrupted", never as
      // raw internals) — same final row the old two-write recovery produced.
      const recovered = await tx.syncState.updateMany({
        where: { id: state.id, status: "running", lastHeartbeatAt: state.lastHeartbeatAt, lastStartedAt: state.lastStartedAt },
        data: { status: "running", lastStartedAt: now, lastAttemptAt: now, lastHeartbeatAt: now, errorMessage: null, lastErrorKind: "worker_interrupted" },
      });
      if (recovered.count !== 1) {
        // Another claimer recovered/moved the row first.
        return { claimed: false, state: await tx.syncState.findUnique({ where: { id: state.id } }) };
      }
      return { claimed: true, state: await tx.syncState.findUnique({ where: { id: state.id } }) };
    }

    const claimed = await tx.syncState.updateMany({
      where: { id: state.id, status: state.status },
      data: { status: "running", lastStartedAt: now, lastAttemptAt: now, lastHeartbeatAt: now, errorMessage: null },
    });
    if (claimed.count !== 1) {
      // Status moved under us (concurrent claim won) — back off.
      return { claimed: false, state: await tx.syncState.findUnique({ where: { id: state.id } }) };
    }
    return { claimed: true, state: await tx.syncState.findUnique({ where: { id: state.id } }) };
  });
}

/**
 * Live progress heartbeat for a running sync: refreshes `lastHeartbeatAt` so
 * the run is not considered stale, and records records processed so far.
 * Called on EVERY progress report (even zero-record pages) — liveness is
 * time-based: a long quiet walk (everything deduplicated) must not read as a
 * dead worker. Safe batches — the cursor never advances past stored data.
 */
export async function progressResource(db: PrismaClientType, userId: string, resource: SyncResource, recordsDelta: number): Promise<void> {
  if (recordsDelta < 0) return;
  await db.syncState.updateMany({
    where: { userId, resource, status: "running" },
    data: {
      recordsCollected: recordsDelta > 0 ? { increment: recordsDelta } : undefined,
      lastHeartbeatAt: new Date(),
    },
  });
}

export interface CompletionUpdate {
  success: boolean;
  recordsCollected?: number;
  errorMessage?: string | null;
  lastTimestamp?: bigint | null;
  cursor?: string | null;
  /** Why the historical backward walk stopped (null clears: full re-sync). */
  stopReason?: string | null;
  /** Oldest source timestamp seen during the backward walk. */
  sourceEarliestAt?: bigint | null;
  /** Torn API pages fetched during this sync. */
  lastWalkPages?: number | null;
  nextRunAt?: Date | null;
  /** Override the terminal status (defaults: success ? "idle" : "failed").
   * "capability_denied" marks resources the key cannot access at all. */
  status?: string;
  /** Machine reason code of the failure (torn kind or operational reason).
   * Cleared automatically on success; ignored on success paths. */
  errorKind?: string | null;
  /** Resumable-walk state (P0-07): set on incomplete walks, null clears on
   *  completion, undefined leaves untouched (snapshot handlers). */
  walkBoundary?: bigint | null;
  walkResumeBefore?: bigint | null;
  walkInitial?: boolean | null;
  walkNewestSeen?: bigint | null;
  now?: Date;
}

export async function completeResource(db: PrismaClientType, userId: string, resource: SyncResource, update: CompletionUpdate): Promise<void> {
  const now = update.now ?? new Date();
  // Torn availability only shrinks over time: keep the DEEPEST oldest-source
  // observation ever made (incremental walks see only recent pages and would
  // otherwise overwrite the true retention floor with a recent timestamp).
  let sourceEarliest = update.sourceEarliestAt;
  if (sourceEarliest !== undefined) {
    const current = await db.syncState.findUnique({
      where: { userId_resource: { userId, resource } },
      select: { sourceEarliestAt: true },
    });
    const existing = current?.sourceEarliestAt;
    if (existing !== null && existing !== undefined && (sourceEarliest === null || sourceEarliest === undefined || existing < sourceEarliest)) {
      sourceEarliest = existing;
    }
  }
  await db.syncState.update({
    where: { userId_resource: { userId, resource } },
    data: {
      status: update.status ?? (update.success ? "idle" : "failed"),
      lastCompletedAt: now,
      lastSuccessAt: update.success ? now : undefined,
      recordsCollected: update.recordsCollected ? { increment: update.recordsCollected } : undefined,
      errorMessage: update.success ? null : (update.errorMessage ?? "unknown error"),
      errorCount: update.success ? 0 : { increment: 1 },
      lastErrorKind: update.success ? null : (update.errorKind ?? undefined),
      lastTimestamp: update.lastTimestamp ?? undefined,
      cursor: update.cursor ?? undefined,
      stopReason: update.stopReason !== undefined ? update.stopReason : undefined,
      sourceEarliestAt: sourceEarliest,
      lastWalkPages: update.lastWalkPages !== undefined ? update.lastWalkPages : undefined,
      walkBoundary: update.walkBoundary,
      walkResumeBefore: update.walkResumeBefore,
      walkInitial: update.walkInitial,
      walkNewestSeen: update.walkNewestSeen,
      nextRunAt: update.nextRunAt ?? undefined,
    },
  });
}

export async function recordSyncRun(
  db: PrismaClientType,
  userId: string,
  resource: SyncResource,
  run: { startedAt: Date; finishedAt: Date | null; status: string; recordsCollected: number; errorMessage?: string | null; stats?: Record<string, unknown> }
): Promise<void> {
  await db.syncRun.create({
    data: {
      userId,
      resource,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      status: run.status,
      recordsCollected: run.recordsCollected,
      errorMessage: run.errorMessage ?? null,
      stats: (run.stats ?? undefined) as never,
    },
  });
}

export async function getSyncStates(db: PrismaClientType, userId: string): Promise<SyncStateRow[]> {
  const rows = await db.syncState.findMany({ where: { userId }, orderBy: { resource: "asc" } });
  return rows.map((r) => ({
    resource: r.resource,
    status: r.status,
    lastAttemptAt: r.lastAttemptAt,
    lastStartedAt: r.lastStartedAt,
    lastHeartbeatAt: r.lastHeartbeatAt,
    lastCompletedAt: r.lastCompletedAt,
    lastSuccessAt: r.lastSuccessAt,
    nextRunAt: r.nextRunAt,
    lastTimestamp: r.lastTimestamp,
    cursor: r.cursor,
    recordsCollected: r.recordsCollected,
    errorCount: r.errorCount,
    errorMessage: r.errorMessage,
    lastErrorKind: r.lastErrorKind,
    stopReason: r.stopReason,
    sourceEarliestAt: r.sourceEarliestAt,
    lastWalkPages: r.lastWalkPages,
    walkBoundary: r.walkBoundary,
    walkResumeBefore: r.walkResumeBefore,
    walkInitial: r.walkInitial,
    walkNewestSeen: r.walkNewestSeen,
    frequencySeconds: r.frequencySeconds,
    updatedAt: r.updatedAt,
  }));
}

/** Update schedule frequencies from user settings. */
export async function updateSyncFrequencies(db: PrismaClientType, userId: string, frequencies: Partial<Record<SyncResource, number>>): Promise<void> {
  await db.$transaction(
    Object.entries(frequencies).map(([resource, seconds]) =>
      db.syncState.updateMany({
        where: { userId, resource },
        data: { frequencySeconds: Math.max(60, Math.min(86_400 * 7, seconds ?? 600)) },
      })
    )
  );
}

/* -------------------------------------------------------------------------- */
/* Per-category incremental cursors                                            */
/* -------------------------------------------------------------------------- */

export interface SyncCategoryStateRow {
  resource: string;
  categoryId: number;
  categoryTitle: string | null;
  status: string;
  lastTimestamp: bigint | null;
  lastSuccessAt: Date | null;
  lastWalkPages: number | null;
  lastRecordsInserted: number | null;
  sourceEarliestAt: bigint | null;
  errorMessage: string | null;
  nextRunAt: Date | null;
  frequencySeconds: number | null;
  lastActivityAt: Date | null;
  consecutiveEmptyRuns: number;
  /** Resumable-walk state (P0-07). */
  walkBoundary: bigint | null;
  walkResumeBefore: bigint | null;
  walkInitial: boolean | null;
  walkNewestSeen: bigint | null;
  updatedAt: Date | null;
}

function toCategoryRow(row: {
  resource: string;
  categoryId: number;
  categoryTitle: string | null;
  status: string;
  lastTimestamp: bigint | null;
  lastSuccessAt: Date | null;
  lastWalkPages: number | null;
  lastRecordsInserted: number | null;
  sourceEarliestAt: bigint | null;
  errorMessage: string | null;
  nextRunAt: Date | null;
  frequencySeconds: number | null;
  lastActivityAt: Date | null;
  consecutiveEmptyRuns: number;
  walkBoundary: bigint | null;
  walkResumeBefore: bigint | null;
  walkInitial: boolean | null;
  walkNewestSeen: bigint | null;
  updatedAt: Date;
}): SyncCategoryStateRow {
  return {
    resource: row.resource,
    categoryId: row.categoryId,
    categoryTitle: row.categoryTitle,
    status: row.status,
    lastTimestamp: row.lastTimestamp,
    lastSuccessAt: row.lastSuccessAt,
    lastWalkPages: row.lastWalkPages,
    lastRecordsInserted: row.lastRecordsInserted,
    sourceEarliestAt: row.sourceEarliestAt,
    errorMessage: row.errorMessage,
    nextRunAt: row.nextRunAt,
    frequencySeconds: row.frequencySeconds,
    lastActivityAt: row.lastActivityAt,
    consecutiveEmptyRuns: row.consecutiveEmptyRuns,
    walkBoundary: row.walkBoundary,
    walkResumeBefore: row.walkResumeBefore,
    walkInitial: row.walkInitial,
    walkNewestSeen: row.walkNewestSeen,
    updatedAt: row.updatedAt,
  };
}

export async function getSyncCategoryState(db: PrismaClientType, userId: string, resource: string, categoryId: number): Promise<SyncCategoryStateRow | null> {
  const row = await db.syncCategoryState.findUnique({
    where: { userId_resource_categoryId: { userId, resource, categoryId } },
  });
  return row ? toCategoryRow(row) : null;
}

export async function getSyncCategoryStates(db: PrismaClientType, userId: string, resource: string): Promise<SyncCategoryStateRow[]> {
  const rows = await db.syncCategoryState.findMany({
    where: { userId, resource },
    orderBy: { categoryId: "asc" },
  });
  return rows.map(toCategoryRow);
}

export interface SyncCategoryStatePatch {
  categoryTitle?: string | null;
  status?: string;
  lastTimestamp?: bigint | null;
  lastSuccessAt?: Date | null;
  lastWalkPages?: number | null;
  lastRecordsInserted?: number | null;
  sourceEarliestAt?: bigint | null;
  errorMessage?: string | null;
  nextRunAt?: Date | null;
  frequencySeconds?: number | null;
  lastActivityAt?: Date | null;
  consecutiveEmptyRuns?: number;
  /** Resumable-walk state (P0-07): null clears (walk completed),
   *  undefined leaves untouched. */
  walkBoundary?: bigint | null;
  walkResumeBefore?: bigint | null;
  walkInitial?: boolean | null;
  walkNewestSeen?: bigint | null;
}

/**
 * Create-or-update one category's cursor state (created lazily on first walk).
 * sourceEarliestAt keeps the DEEPEST observation ever made for the category:
 * Torn availability only shrinks, and incremental walks see only recent pages.
 */
export async function upsertSyncCategoryState(db: PrismaClientType, userId: string, resource: string, categoryId: number, patch: SyncCategoryStatePatch): Promise<void> {
  const existing = await db.syncCategoryState.findUnique({
    where: { userId_resource_categoryId: { userId, resource, categoryId } },
    select: { sourceEarliestAt: true },
  });
  let sourceEarliestAt = patch.sourceEarliestAt;
  if (sourceEarliestAt !== undefined && sourceEarliestAt !== null && existing?.sourceEarliestAt != null && existing.sourceEarliestAt < sourceEarliestAt) {
    sourceEarliestAt = existing.sourceEarliestAt;
  }
  await db.syncCategoryState.upsert({
    where: { userId_resource_categoryId: { userId, resource, categoryId } },
    create: {
      userId,
      resource,
      categoryId,
      categoryTitle: patch.categoryTitle ?? null,
      status: patch.status ?? "active",
      lastTimestamp: patch.lastTimestamp ?? null,
      lastSuccessAt: patch.lastSuccessAt ?? null,
      lastWalkPages: patch.lastWalkPages ?? null,
      lastRecordsInserted: patch.lastRecordsInserted ?? null,
      sourceEarliestAt: sourceEarliestAt ?? null,
      errorMessage: patch.errorMessage ?? null,
      nextRunAt: patch.nextRunAt ?? null,
      frequencySeconds: patch.frequencySeconds ?? null,
      lastActivityAt: patch.lastActivityAt ?? null,
      consecutiveEmptyRuns: patch.consecutiveEmptyRuns ?? 0,
      walkBoundary: patch.walkBoundary ?? null,
      walkResumeBefore: patch.walkResumeBefore ?? null,
      walkInitial: patch.walkInitial ?? null,
      walkNewestSeen: patch.walkNewestSeen ?? null,
    },
    update: {
      categoryTitle: patch.categoryTitle ?? undefined,
      status: patch.status ?? undefined,
      lastTimestamp: patch.lastTimestamp ?? undefined,
      lastSuccessAt: patch.lastSuccessAt ?? undefined,
      lastWalkPages: patch.lastWalkPages ?? undefined,
      lastRecordsInserted: patch.lastRecordsInserted ?? undefined,
      sourceEarliestAt: sourceEarliestAt,
      errorMessage: patch.errorMessage ?? undefined,
      nextRunAt: patch.nextRunAt ?? undefined,
      frequencySeconds: patch.frequencySeconds ?? undefined,
      lastActivityAt: patch.lastActivityAt ?? undefined,
      consecutiveEmptyRuns: patch.consecutiveEmptyRuns ?? undefined,
      // Direct assignment (not ?? undefined): null CLEARS resume state on
      // completed walks; undefined leaves it untouched.
      walkBoundary: patch.walkBoundary,
      walkResumeBefore: patch.walkResumeBefore,
      walkInitial: patch.walkInitial,
      walkNewestSeen: patch.walkNewestSeen,
    },
  });
}
