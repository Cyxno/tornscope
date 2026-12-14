import { clampIntEnv } from "@tornscope/shared";
import { createPhaseTracker, withDeadline } from "./sync/deadline.js";
import { logger } from "./env.js";

/**
 * Scheduler tick containment (AUD-06/I-3).
 *
 * The tick used to be one unbounded sequential chain (enqueue → maintenance
 * → snapshot → demo → notifications → alerts) with NO deadline, while a
 * setInterval wrote the Redis heartbeat every 60s regardless: one wedged
 * engine stalled all ticks invisibly and /api/ready kept reporting healthy.
 *
 * Now the whole tick runs under the same hard-deadline discipline as sync
 * jobs (`withDeadline`), and the heartbeat is written ONLY after a tick
 * COMPLETES — a wedged tick therefore goes stale in /ready within the
 * heartbeat TTL instead of masking forever. The payload also carries the
 * tick duration as a health signal:
 *
 *   tornscope:worker:heartbeat = JSON {"at": <epoch ms>, "durationMs": <n>}
 *
 * (Legacy bare-timestamp payloads remain readable in the API probe.)
 */

/** 4 min default: above any legitimate tick, below the 5-min BullMQ lock.
 *  clampIntEnv guards the NaN trap (`Number("abc")` → NaN → setTimeout≈0
 *  would deadline-fail every tick) — review minor. */
export const SCHEDULER_TICK_DEADLINE_MS = clampIntEnv(process.env.SCHEDULER_TICK_DEADLINE_MS, 4 * 60_000, 60_000, 4 * 60_000);

export const WORKER_HEARTBEAT_KEY = "tornscope:worker:heartbeat";
export const HEARTBEAT_TTL_SECONDS = 180;

export interface SchedulerTickDeps {
  // Step results are discarded by the tick; `unknown` keeps the real
  // step signatures (MaintenanceResult, EnsureSnapshotResult, …) assignable.
  enqueueDueSyncs: () => Promise<unknown>;
  runMaintenance: () => Promise<unknown>;
  ensureDailySnapshot: () => Promise<unknown>;
  topUpDemoData: () => Promise<unknown>;
  evaluateNotifications: () => Promise<unknown>;
  evaluateAlerts: () => Promise<unknown>;
  /** Writes the heartbeat payload to Redis (best-effort; see index.ts). */
  writeHeartbeat: (payload: string) => Promise<void>;
}

export interface WorkerHeartbeatPayload {
  at: number;
  durationMs: number;
}

export function buildHeartbeatPayload(atMs: number, durationMs: number): string {
  return JSON.stringify({ at: atMs, durationMs } satisfies WorkerHeartbeatPayload);
}

export interface SchedulerTickResult {
  durationMs: number;
  /** Review F5: true when this call was skipped because a previous tick
   *  is still running (deadline-zombie overlap guard). */
  skipped?: boolean;
}

/** In-process tick mutex (review F5): withDeadline is wait-only, so a
 *  wedged tick's steps can keep running after the deadline throws. Without
 *  this guard the next 60s repeat tick would start a parallel tick chain
 *  on top of the zombie. One worker process ⇒ one module flag suffices. */
let tickInFlight = false;

/**
 * Run one scheduler tick under a hard deadline. On success ONLY: measure
 * duration and write the heartbeat. On deadline/error: throw (BullMQ marks
 * the tick failed) and write NOTHING — the previous heartbeat ages out.
 */
export async function runSchedulerTick(
  deps: SchedulerTickDeps,
  opts: { deadlineMs?: number; now?: () => number } = {}
): Promise<SchedulerTickResult> {
  if (tickInFlight) {
    logger.warn({ stage: "scheduler_tick_skipped_overlap" }, "scheduler tick skipped: previous tick still running (deadline zombie guard)");
    return { durationMs: 0, skipped: true };
  }
  tickInFlight = true;
  try {
  const now = opts.now ?? Date.now;
  const deadlineMs = opts.deadlineMs ?? SCHEDULER_TICK_DEADLINE_MS;
  const tracker = createPhaseTracker("scheduler_tick:start");
  const startedAt = now();

  const step = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    tracker.phase = `scheduler_tick:${name}`;
    await fn();
  };

  const tick = (async () => {
    await step("enqueue_due_syncs", deps.enqueueDueSyncs);
    await step("daily_maintenance", deps.runMaintenance);
    await step("daily_catalog_snapshot", deps.ensureDailySnapshot);
    await step("demo_topup", deps.topUpDemoData);
    await step("notifications", deps.evaluateNotifications);
    await step("alerts", deps.evaluateAlerts);
  })();

  await withDeadline(tick, tracker, deadlineMs);

  const durationMs = Math.max(0, now() - startedAt);
  logger.debug({ durationMs, deadlineMs }, "scheduler tick completed");
  await deps.writeHeartbeat(buildHeartbeatPayload(now(), durationMs));
  return { durationMs };
  } finally {
    tickInFlight = false;
  }
}
