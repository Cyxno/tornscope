import { getPrismaClient, type PrismaClientType } from "@tornscope/database";
import { getSetting, setSetting } from "@tornscope/database";
import { logger } from "./env.js";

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
  const hasAnyHistory = async (userId: string): Promise<boolean> => {
    for (const table of HISTORY_TABLES) {
      const model = dbAny[table];
      if (!model) continue;
      if ((await model.count({ where: { userId } })) > 0) return true;
    }
    // FactionMembership rows are personal projections too.
    if ((await db.factionMembership.count({ where: { userId } })) > 0) return true;
    return false;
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

  let guestsDeleted = 0;
  for (const candidate of candidates) {
    if (await hasAnyHistory(candidate.id)) continue;
    await db.userSession.deleteMany({ where: { userId: candidate.id } });
    await db.appSetting.deleteMany({ where: { userId: candidate.id } });
    await db.user.delete({ where: { id: candidate.id } });
    guestsDeleted += 1;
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
    logger.info(
      { guestsDeleted: result.guestsDeleted, sessionsDeleted: result.sessionsDeleted, syncRunsDeleted },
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
