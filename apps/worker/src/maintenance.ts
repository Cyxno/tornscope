import { getPrismaClient, type PrismaClientType } from "@tornscope/database";
import { getSetting, setSetting } from "@tornscope/database";
import { logger } from "./env.js";
import { mapWithConcurrency } from "./concurrency.js";

/**
 * Deterministic maintenance: abandoned anonymous profile cleanup and
 * expired/revoked session cleanup.
 *
 * A guest profile is deleted only when ALL hold:
 *   - role "user" (never owner, never the demo dataset)
 *   - no active API credential
 *   - no Torn account (never synced anything real)
 *   - no personal history rows at all (money/drugs/travel/combat/crime/
 *     timeline/networth/consumption/rehab/stats)
 *   - no active (non-revoked) session
 *   - newest activity (session lastSeenAt / user update) older than the
 *     retention window
 *
 * Conservative by construction: any row that cannot be proven empty is kept.
 */

export interface MaintenanceOptions {
  guestRetentionDays: number;
  revokedSessionRetentionDays: number;
  maxGuestsPerRun?: number;
}

export interface MaintenanceResult {
  guestsDeleted: number;
  sessionsDeleted: number;
  skipped: boolean;
}

const HISTORY_TABLES = [
  "moneyEvents",
  "drugEvents",
  "travelEvents",
  "travelItemEvents",
  "combatEvents",
  "crimeEvents",
  "timelineEvents",
  "networthSnapshots",
  "consumptionEvents",
  "rehabEvents",
  "personalStatSnapshots",
  "factionArmoryEvents",
  "moneySnapshots",
  "educationSnapshots",
] as const;

/** Pure eligibility check shared by the worker and tests. */
export function isGuestCleanupEligible(profile: {
  role: string;
  isDemo: boolean;
  hasActiveCredential: boolean;
  hasTornAccount: boolean;
  hasAnyHistory: boolean;
  hasActiveSession: boolean;
  lastActivityAt: number;
}, nowMs: number, retentionDays: number): boolean {
  if (profile.role !== "user" || profile.isDemo) return false;
  if (profile.hasActiveCredential) return false;
  if (profile.hasTornAccount) return false;
  if (profile.hasAnyHistory) return false;
  if (profile.hasActiveSession) return false;
  return nowMs - profile.lastActivityAt >= retentionDays * 86_400_000;
}

export async function runMaintenance(opts: MaintenanceOptions): Promise<MaintenanceResult> {
  const db = getPrismaClient();

  // Expired/revoked sessions: revoke older than the retention window.
  // Idle-but-unrevoked sessions of real profiles (the owner!) must survive:
  // the owner returning after weeks away must not find their browser logged
  // out — recovery would require the recovery token. Guest idle sessions are
  // covered by profile cleanup below (it only deletes profiles with NO active
  // session and NO history).
  const sessionCutoff = new Date(Date.now() - Math.max(opts.revokedSessionRetentionDays, 1) * 86_400_000);
  const sessionsDeleted = await db.userSession.deleteMany({
    where: {
      revokedAt: { not: null, lt: sessionCutoff },
    },
  });

  const dbAny = db as unknown as Record<string, { count: (args: { where: { userId: string } }) => Promise<number> }>;
  // AUD-21 (J-5): history probes run in parallel per candidate (was up to
  // 15 sequential counts per guest); candidates themselves are pooled
  // below. Worst in-flight ≈ 4 candidates × 15 indexed counts — bounded.
  const hasAnyHistory = async (userId: string): Promise<boolean> => {
    const counts = await Promise.all([
      ...HISTORY_TABLES.map(async (table) => {
        const model = dbAny[table];
        return model ? model.count({ where: { userId } }) : 0;
      }),
      // FactionMembership rows are personal projections too.
      db.factionMembership.count({ where: { userId } }),
    ]);
    return counts.some((n) => n > 0);
  };

  const cutoff = new Date(Date.now() - opts.guestRetentionDays * 86_400_000);
  const candidates = await db.user.findMany({
    where: {
      role: "user",
      isDemo: false,
      updatedAt: { lt: cutoff },
      tornAccount: null,
      sessions: { none: { revokedAt: null } },
      apiCredential: null,
    },
    select: { id: true },
    take: opts.maxGuestsPerRun ?? 200,
  });

  // AUD-21 (J-5): bounded-parallel candidate processing (was a fully
  // sequential 15-counts-per-guest walk). Deletion eligibility is
  // unchanged — every candidate is still proven history-free first.
  const outcomes = await mapWithConcurrency(candidates, 4, async (candidate) => {
    if (await hasAnyHistory(candidate.id)) return false;
    await db.userSession.deleteMany({ where: { userId: candidate.id } });
    await db.appSetting.deleteMany({ where: { userId: candidate.id } });
    await db.user.delete({ where: { id: candidate.id } });
    return true;
  });
  const guestsDeleted = outcomes.filter((o) => o.status === "fulfilled" && o.value).length;
  for (const outcome of outcomes) {
    if (outcome.status === "rejected") {
      logger.error({ err: (outcome.reason as Error).message }, "guest cleanup failed for candidate");
    }
  }

  return { guestsDeleted, sessionsDeleted: sessionsDeleted.count, skipped: false };
}

/**
 * SyncRun retention (P0-08, Decision 2): sync-run rows are operational
 * telemetry, not player history. Every functional reader looks back at
 * most 48h (syncStatus fetches 48h for 24h incident/metrics derivation),
 * so 90 days keeps ~45x headroom for investigations while bounding the
 * ~1,477 rows/user/day append-only growth. Player-history tables are
 * never touched by retention.
 */
export const SYNC_RUN_RETENTION_DAYS = 90;

/** Pure cutoff for SyncRun retention (unit-testable without a DB). */
export function syncRunCutoff(nowMs: number, retentionDays: number = SYNC_RUN_RETENTION_DAYS): Date {
  return new Date(nowMs - retentionDays * 86_400_000);
}

/**
 * Delete SyncRun rows older than the retention window, per user so the
 * (userId, resource, startedAt) composite index serves each delete
 * (a global startedAt-only delete could not prefix-use it). Returns the
 * total deleted count. `db` is structural for mock-based unit tests.
 */
export async function cleanupSyncRuns(
  db: PrismaClientType,
  retentionDays: number = SYNC_RUN_RETENTION_DAYS,
  nowMs: number = Date.now(),
): Promise<number> {
  const cutoff = syncRunCutoff(nowMs, retentionDays);
  const users = await db.syncRun.findMany({ distinct: ["userId"], select: { userId: true } });
  let deleted = 0;
  for (const { userId } of users) {
    // M12: bounded 5k-row batches (first post-deploy backlog can be
    // multi-year); one user's failure must not abort the rest, and the
    // returned count reflects only rows actually deleted.
    try {
      for (;;) {
        const batch = await db.syncRun.findMany({
          where: { userId, startedAt: { lt: cutoff } },
          orderBy: { startedAt: "asc" },
          take: 5000,
          select: { id: true },
        });
        if (batch.length === 0) break;
        const result = await db.syncRun.deleteMany({ where: { id: { in: batch.map((r) => r.id) } } });
        deleted += result.count;
        if (result.count < batch.length) break;
      }
    } catch (err) {
      logger.warn({ userId, err: (err as Error).message }, "SyncRun retention failed for user; continuing");
    }
  }
  return deleted;
}

/* -------------------------------------------------------------------------- */
/* Price-snapshot retention (AUD-22, J-6)                                      */
/* -------------------------------------------------------------------------- */

/**
 * TornItemPriceSnapshot grows ~catalog/day forever (~350k rows/year) with
 * no retention. Policy: delete rows older than the retention window in
 * 5k batches (cleanupSyncRuns precedent), with ONE conservative carve-out
 * — each item's NEWEST observation overall is always kept, even when
 * stale. That preserves lastObserved/_max semantics exactly: the deal
 * finder gates on _max freshness (now bounded to its 30d fetch window,
 * AUD-10), and a stale item's newest row still truthfully reports its
 * last observation instead of vanishing. Coverage aggregates that count
 * all-time distinct days/items therefore shrink to the retained window —
 * disclosed here, accepted by the conservative default.
 *
 * Default 730 days (env SNAPSHOT_RETENTION_DAYS, clamped 90..3650; the
 * 90d floor stays far above the 30d deal-finder window). The observedAt
 * index already exists (schema @@index([observedAt])) — no migration.
 */
export const SNAPSHOT_RETENTION_DEFAULT_DAYS = 730;
export const SNAPSHOT_RETENTION_MIN_DAYS = 90;
export const SNAPSHOT_RETENTION_MAX_DAYS = 3650;
/** snapshot_ensure:* claim rows for past UTC days can never re-claim. */
export const SNAPSHOT_CLAIM_RETENTION_DAYS = 90;

export function resolveSnapshotRetentionDays(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return SNAPSHOT_RETENTION_DEFAULT_DAYS;
  return Math.min(SNAPSHOT_RETENTION_MAX_DAYS, Math.max(SNAPSHOT_RETENTION_MIN_DAYS, Math.round(parsed)));
}

export function snapshotRetentionCutoff(nowMs: number, retentionDays: number): Date {
  return new Date(nowMs - retentionDays * 86_400_000);
}

export interface SnapshotRetentionResult {
  snapshotsDeleted: number;
  claimsDeleted: number;
}

export interface SnapshotRetentionOptions {
  retentionDays?: number;
  claimRetentionDays?: number;
  nowMs?: number;
  /**
   * 2.18.9: optional exact item scope for targeted cleanup. Omitted means the
   * production global retention sweep across all items; an empty array is a
   * deliberate no-op for snapshot rows.
   */
  snapshotItemIds?: readonly number[];
  /**
   * Optional exact `snapshot_ensure:*` key scope for targeted cleanup.
   * Omitted means the production sweep across all snapshot-claim keys.
   */
  claimKeys?: readonly string[];
}

export async function cleanupSnapshotRetention(
  db: PrismaClientType,
  opts: SnapshotRetentionOptions = {},
): Promise<SnapshotRetentionResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const retentionDays =
    opts.retentionDays !== undefined
      ? Math.min(SNAPSHOT_RETENTION_MAX_DAYS, Math.max(SNAPSHOT_RETENTION_MIN_DAYS, Math.round(opts.retentionDays)))
      : resolveSnapshotRetentionDays(process.env.SNAPSHOT_RETENTION_DAYS);
  const cutoff = snapshotRetentionCutoff(nowMs, retentionDays);
  const snapshotScope = opts.snapshotItemIds ? { itemId: { in: [...opts.snapshotItemIds] } } : {};

  // Keep each stale item's newest observation overall (see policy above).
  const maxima = await db.tornItemPriceSnapshot.groupBy({
    by: ["itemId"],
    where: snapshotScope,
    _max: { observedAt: true },
  });
  const keepIds: string[] = [];
  for (const group of maxima) {
    const newest = group._max.observedAt;
    if (newest && newest < cutoff) {
      const latest = await db.tornItemPriceSnapshot.findFirst({
        where: { itemId: group.itemId },
        orderBy: { observedAt: "desc" },
        select: { id: true },
      });
      if (latest) keepIds.push(latest.id);
    }
  }

  let snapshotsDeleted = 0;
  for (;;) {
    const batch = await db.tornItemPriceSnapshot.findMany({
      where: {
        ...snapshotScope,
        observedAt: { lt: cutoff },
        ...(keepIds.length > 0 ? { id: { notIn: keepIds } } : {}),
      },
      orderBy: { observedAt: "asc" },
      take: 5000,
      select: { id: true },
    });
    if (batch.length === 0) break;
    const result = await db.tornItemPriceSnapshot.deleteMany({ where: { id: { in: batch.map((r) => r.id) } } });
    snapshotsDeleted += result.count;
    if (result.count < batch.length) break;
  }

  // snapshot_ensure claim cleanup: one AppSetting row per UTC day
  // accumulates forever; past-day rows older than the claim retention
  // can never be re-claimed (dayKey is date-scoped) and are deleted.
  const claimCutoff = new Date(nowMs - (opts.claimRetentionDays ?? SNAPSHOT_CLAIM_RETENTION_DAYS) * 86_400_000);
  const claimScope = opts.claimKeys
    ? {
        key: {
          in: opts.claimKeys.filter((key) => key.startsWith("snapshot_ensure:")),
        },
      }
    : { key: { startsWith: "snapshot_ensure:" } };
  let claimsDeleted = 0;
  for (;;) {
    const batch = await db.appSetting.findMany({
      where: { userId: "", ...claimScope, updatedAt: { lt: claimCutoff } },
      orderBy: { updatedAt: "asc" },
      take: 5000,
      select: { id: true },
    });
    if (batch.length === 0) break;
    const result = await db.appSetting.deleteMany({ where: { id: { in: batch.map((r) => r.id) } } });
    claimsDeleted += result.count;
    if (result.count < batch.length) break;
  }

  return { snapshotsDeleted, claimsDeleted };
}

/** Run at most once per day from the scheduler tick. */
const MAINTENANCE_FLAG = "maintenance_last_run";

export async function maybeRunDailyMaintenance(): Promise<MaintenanceResult | null> {
  const db = getPrismaClient();
  const last = await getSetting<number>(db, MAINTENANCE_FLAG, "");
  const now = Date.now();
  const lastNum = typeof last === "number" ? last : Number(last ?? 0);
  if (Number.isFinite(lastNum) && lastNum > 0 && now - lastNum < 24 * 3600_000) return null;
  await setSetting(db, MAINTENANCE_FLAG, now, "");
  try {
    const result = await runMaintenance({
      guestRetentionDays: Number(process.env.GUEST_PROFILE_RETENTION_DAYS ?? 60),
      revokedSessionRetentionDays: 7,
    });
    // Push notification retention: delivery ledger + dead subscriptions 30d;
    // logical events (the history users see) 90d.
    const notifCutoff = new Date(now - 30 * 86_400_000);
    const eventCutoff = new Date(now - 90 * 86_400_000);
    await db.notificationDelivery.deleteMany({ where: { sentAt: { lt: notifCutoff } } }).catch(() => undefined);
    await db.notificationEvent.deleteMany({ where: { createdAt: { lt: eventCutoff } } }).catch(() => undefined);
    await db.pushSubscription.deleteMany({ where: { revokedAt: { lt: notifCutoff } } }).catch(() => undefined);
    // SyncRun telemetry retention (P0-08): 90d, per-user batched; logged
    // instead of silently swallowed so first-run backlog is observable.
    const syncRunsDeleted = await cleanupSyncRuns(db).catch((err) => {
      logger.warn({ err: (err as Error).message }, "SyncRun retention cleanup failed");
      return 0;
    });
    // AUD-22 (J-6): price-snapshot retention (730d conservative default,
    // env SNAPSHOT_RETENTION_DAYS) + snapshot_ensure claim cleanup.
    const snapshotRetention = await cleanupSnapshotRetention(db).catch((err) => {
      logger.warn({ err: (err as Error).message }, "snapshot retention cleanup failed");
      return { snapshotsDeleted: 0, claimsDeleted: 0 };
    });
    logger.info(
      {
        guestsDeleted: result.guestsDeleted,
        sessionsDeleted: result.sessionsDeleted,
        syncRunsDeleted,
        snapshotsDeleted: snapshotRetention.snapshotsDeleted,
        snapshotClaimsDeleted: snapshotRetention.claimsDeleted,
      },
      "maintenance cleanup ran",
    );
    return result;
  } catch (err) {
    logger.error({ err: (err as Error).message }, "maintenance cleanup failed");
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Push notification retention                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Delivery ledger retention: keep 30 days for debugging; older rows are
 * safe to delete (dedup only needs recent history — the activation-boundary
 * cursor prevents re-sends of old events, not the ledger).
 */
export async function cleanupNotificationDeliveries(retentionDays = 30): Promise<number> {
  const db = getPrismaClient();
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
  const result = await db.notificationDelivery.deleteMany({ where: { sentAt: { lt: cutoff } } });
  // Dead subscriptions: revoked > 30 days ago can never come back.
  const dead = await db.pushSubscription.deleteMany({
    where: { revokedAt: { lt: cutoff } },
  });
  return result.count + dead.count;
}
