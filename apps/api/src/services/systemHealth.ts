import {
  buildDataFreshness,
  FAILED_JOBS_KEY,
  parseFailedJobsSnapshot,
  type SystemHealthResponse,
} from "@tornscope/shared";
import { getPrismaClient, getSyncStates } from "@tornscope/database";
import { checkReadiness, parseWorkerHeartbeat } from "./readiness.js";
import { getApiContext } from "../context.js";
import { resolveBuildIdentity } from "@tornscope/shared";
import { env } from "../env.js";
import type { SessionUser } from "../auth.js";

/**
 * System Health (2.0) — the /system page payload: service status, queue
 * state and per-domain data freshness.
 *
 * Secrets policy: the payload never carries connection strings, API keys,
 * VAPID material or topology details — statuses and timestamps only.
 * Everything derives from EXISTING health primitives (readiness probes,
 * worker heartbeat, SyncState bookkeeping) — no new probes, no Torn calls.
 */

/** Derive the Torn API service status from real sync outcomes (no probe). */
function tornApiStatus(states: Array<{ status: string; lastSuccessAt: Date | null; lastErrorKind: string | null }>, nowSec: number): { status: "ok" | "degraded" | "unknown"; lastSuccessAt: number | null; note: string } {
  const successes = states.map((s) => (s.lastSuccessAt ? Math.floor(s.lastSuccessAt.getTime() / 1000) : null)).filter((t): t is number => t !== null);
  const lastSuccessAt = successes.length > 0 ? Math.max(...successes) : null;
  if (lastSuccessAt !== null && nowSec - lastSuccessAt <= 15 * 60) {
    return { status: "ok", lastSuccessAt, note: "A sync reached Torn within the last 15 minutes." };
  }
  const failing = states.filter((s) => s.status === "failed");
  if (failing.length > 0) {
    return { status: "degraded", lastSuccessAt, note: "Recent sync attempts are failing — retries are scheduled automatically." };
  }
  return { status: "unknown", lastSuccessAt, note: "No sync has run recently — nothing conclusive about Torn reachability." };
}

/**
 * AUD-25 (E-2): the GLOBAL queue counts are operator telemetry — every
 * auto-minted guest profile must not read them. Gate lives here in the
 * service layer (the route in routes.ts is WS9's): owner → full counts;
 * anyone else → counts withheld (zero placeholders keep the response shape
 * stable; per-user sync/freshness below stays visible, and the service
 * statuses carry no secrets). The demo identity (role "owner" but isDemo)
 * never sees global counts. The explicit `queueVisible` flag (AUD-25
 * restant, WS9) travels with the payload so the UI can render "withheld"
 * instead of literal zeros.
 */
export function systemHealthQueueVisible(user: Pick<SessionUser, "role" | "isDemo">): boolean {
  return user.role === "owner" && !user.isDemo;
}

/** Build the full system-health payload for a profile. */
export async function getSystemHealth(user: SessionUser): Promise<SystemHealthResponse> {
  const db = getPrismaClient();
  const ctx = getApiContext();
  const nowSec = Math.floor(Date.now() / 1000);

  const { queueRedis } = await import("../redis.js");
  const [readiness, states, heartbeatRaw, failedJobsRaw] = await Promise.all([
    checkReadiness({
      dbPing: () => db.$queryRaw`SELECT 1`,
      withRedis: (fn) => queueRedis(ctx.syncQueue).then(fn),
    }),
    getSyncStates(db, user.id),
    queueRedis(ctx.syncQueue).then((r) => r.get("tornscope:worker:heartbeat")).catch(() => null),
    // AUD-05: aggregate final-failure snapshot written by the worker's
    // failed-job handler (no user/resource identifiers in this payload).
    queueRedis(ctx.syncQueue).then((r) => r.get(FAILED_JOBS_KEY)).catch(() => null),
  ]);
  const heartbeat = parseWorkerHeartbeat(heartbeatRaw);
  const failedJobs = parseFailedJobsSnapshot(failedJobsRaw);

  // AUD-25 gate applies to the AUD-05 fields too: non-visible profiles keep
  // the zero placeholders (finalFailedJobs is only populated in the
  // owner-visible branch below).
  const queueVisible = systemHealthQueueVisible(user);
  let queue = {
    waiting: 0,
    active: 0,
    delayed: 0,
    failed: 0,
    oldestOutstandingAt: null as number | null,
    finalFailedJobs: 0,
    lastFinalFailureAt: null as number | null,
    finalFailedHandledJobs: undefined as number | undefined,
    finalFailedTechnicalJobs: undefined as number | undefined,
    // AUD-25 restant: owner-visible=true below; withheld branch stays false.
    queueVisible: false,
  };
  // AUD-25: introspection runs only for the owner-gated audience; other
  // profiles keep the zero placeholders above (withheld global counts).
  if (queueVisible) {
    try {
      const counts = await ctx.syncQueue.getJobCounts("waiting", "active", "delayed", "failed");
      const [oldestWaiting, oldestDelayed] = await Promise.all([
        ctx.syncQueue.getJobs(["waiting"], 0, 0),
        ctx.syncQueue.getJobs(["delayed"], 0, 0),
      ]);
      const oldest = [...oldestWaiting, ...oldestDelayed].reduce<number | null>((acc, job) => {
        const ts = job.timestamp;
        return acc === null || ts < acc ? ts : acc;
      }, null);
      queue = {
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        delayed: counts.delayed ?? 0,
        failed: counts.failed ?? 0,
        oldestOutstandingAt: oldest !== null ? Math.floor(oldest / 1000) : null,
        finalFailedJobs: failedJobs.count,
        lastFinalFailureAt: failedJobs.lastFailedAt,
        // F-02: present only when the snapshot carries the split (legacy
        // snapshots keep both undefined — older clients ignore them).
        finalFailedHandledJobs: failedJobs.handledCount ?? undefined,
        finalFailedTechnicalJobs: failedJobs.technicalCount ?? undefined,
        queueVisible: true,
      };
    } catch {
      // Queue introspection is best-effort — the page shows zeros + redis status.
      // The audience is still owner-visible; only the counts failed to load.
      queue = { ...queue, queueVisible: true };
    }
  }

  const heartbeatAgeSeconds = heartbeat.at !== null ? Math.max(0, nowSec - Math.floor(heartbeat.at / 1000)) : null;
  const failingResources = states
    .filter((s) => s.status === "failed" || s.status === "capability_denied")
    .map((s) => ({ resource: s.resource, state: s.status, lastErrorKind: s.lastErrorKind }));

  const identity = resolveBuildIdentity({ version: env.build.version, gitSha: process.env.GIT_SHA ?? "dev", environment: env.build.environment });

  return {
    generatedAt: Math.floor(Date.now() / 1000),
    services: {
      api: { status: "ok", version: identity.version, gitSha: identity.gitSha, environment: identity.environment },
      database: { status: readiness.checks.database },
      redis: { status: readiness.checks.redis },
      worker: {
        status: readiness.checks.worker,
        heartbeatAgeSeconds,
        // AUD-06 (additive): duration of the last completed scheduler tick.
        lastTickDurationMs: heartbeat.durationMs,
      },
      tornApi: tornApiStatus(
        states.map((s) => ({ status: s.status, lastSuccessAt: s.lastSuccessAt, lastErrorKind: s.lastErrorKind })),
        nowSec
      ),
    },
    sync: {
      running: states.some((s) => s.status === "running"),
      failingResources,
      lastSuccessAt: states.reduce<number | null>((acc, s) => {
        const t = s.lastSuccessAt ? Math.floor(s.lastSuccessAt.getTime() / 1000) : null;
        return t !== null && (acc === null || t > acc) ? t : acc;
      }, null),
      queue,
    },
    freshness: buildDataFreshness(
      states.map((s) => ({
        resource: s.resource,
        status: s.status,
        lastAttemptAt: s.lastAttemptAt ? Math.floor(s.lastAttemptAt.getTime() / 1000) : null,
        lastSuccessAt: s.lastSuccessAt ? Math.floor(s.lastSuccessAt.getTime() / 1000) : null,
        nextRunAt: s.nextRunAt ? Math.floor(s.nextRunAt.getTime() / 1000) : null,
        frequencySeconds: s.frequencySeconds,
        errorCount: s.errorCount,
        lastErrorKind: s.lastErrorKind,
      })),
      nowSec
    ),
  };
}
