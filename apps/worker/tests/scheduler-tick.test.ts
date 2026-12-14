import { describe, expect, it } from "vitest";
import {
  buildHeartbeatPayload,
  runSchedulerTick,
  WORKER_HEARTBEAT_KEY,
  type SchedulerTickDeps,
} from "../src/scheduler-tick.js";
import { SyncDeadlineError } from "../src/sync/deadline.js";

/**
 * Scheduler-tick containment (AUD-06/I-3) — K-4 wiring.
 *
 * Before the fix the tick was one unbounded sequential chain and a separate
 * setInterval wrote the Redis heartbeat every 60s regardless: a wedged
 * engine stalled every tick while /ready kept reporting a healthy worker.
 * Now: the tick runs under withDeadline (like sync jobs), the heartbeat is
 * written ONLY after a completed tick, and the payload carries the tick
 * duration as a health signal. A slow-engine fixture proves the deadline
 * fires, no heartbeat is written, and the NEXT tick recovers.
 */

function makeDeps(over: Partial<SchedulerTickDeps> = {}): { deps: SchedulerTickDeps; calls: string[]; heartbeats: string[] } {
  const calls: string[] = [];
  const heartbeats: string[] = [];
  const step = (name: string) => async () => {
    calls.push(name);
  };
  const deps: SchedulerTickDeps = {
    enqueueDueSyncs: step("enqueueDueSyncs"),
    runMaintenance: step("runMaintenance"),
    ensureDailySnapshot: step("ensureDailySnapshot"),
    topUpDemoData: step("topUpDemoData"),
    evaluateNotifications: step("evaluateNotifications"),
    evaluateAlerts: step("evaluateAlerts"),
    writeHeartbeat: async (payload) => {
      heartbeats.push(payload);
    },
    ...over,
  };
  return { deps, calls, heartbeats };
}

describe("scheduler tick (AUD-06)", () => {
  it("runs every step in order and writes ONE heartbeat with duration after completion", async () => {
    const { deps, calls, heartbeats } = makeDeps();
    let nowMs = 1_000_000;
    const result = await runSchedulerTick(deps, { deadlineMs: 5_000, now: () => (nowMs += 250) });

    expect(calls).toEqual([
      "enqueueDueSyncs",
      "runMaintenance",
      "ensureDailySnapshot",
      "topUpDemoData",
      "evaluateNotifications",
      "evaluateAlerts",
    ]);
    expect(heartbeats).toHaveLength(1);
    const payload = JSON.parse(heartbeats[0]!) as { at: number; durationMs: number };
    expect(payload.at).toBe(nowMs);
    expect(payload.durationMs).toBeGreaterThan(0);
    expect(result.durationMs).toBe(payload.durationMs);
  });

  it("heartbeat payload is JSON {at, durationMs} on the existing key", () => {
    expect(WORKER_HEARTBEAT_KEY).toBe("tornscope:worker:heartbeat");
    expect(JSON.parse(buildHeartbeatPayload(123, 45))).toEqual({ at: 123, durationMs: 45 });
  });

  it("wedged step: deadline fires, NO heartbeat written, next tick recovers", async () => {
    const wedged = makeDeps({
      evaluateAlerts: () => new Promise<never>(() => undefined), // never settles
    });
    await expect(runSchedulerTick(wedged.deps, { deadlineMs: 30 })).rejects.toBeInstanceOf(SyncDeadlineError);
    expect(wedged.heartbeats).toHaveLength(0);

    // The following tick (healthy again) completes and writes the heartbeat.
    const healthy = makeDeps();
    const result = await runSchedulerTick(healthy.deps, { deadlineMs: 5_000 });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(healthy.heartbeats).toHaveLength(1);
  });

  it("overlap guard (review F5): a second tick while one is in flight is skipped, not parallel-run", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { deps, heartbeats } = makeDeps({
      enqueueDueSyncs: async () => {
        await gate;
      },
    });
    const first = runSchedulerTick(deps, { deadlineMs: 5_000 });
    const second = await runSchedulerTick(deps, { deadlineMs: 5_000 });
    expect(second.skipped).toBe(true);
    release!();
    const firstResult = await first;
    expect(firstResult.skipped).toBeUndefined();
    expect(heartbeats).toHaveLength(1);
  });

  it("a throwing step fails the tick WITHOUT writing a heartbeat", async () => {
    const { deps, heartbeats } = makeDeps({
      runMaintenance: async () => {
        throw new Error("maintenance exploded");
      },
    });
    await expect(runSchedulerTick(deps, { deadlineMs: 5_000 })).rejects.toThrow("maintenance exploded");
    expect(heartbeats).toHaveLength(0);
  });
});
