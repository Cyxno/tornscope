import { describe, expect, it } from "vitest";
import {
  buildSyncJobId,
  parseSyncJobId,
  SYNC_QUEUE,
  deriveSetupPhase,
  SYNC_DEFAULT_JOB_OPTIONS,
  createSyncQueueOptions,
  buildSyncJobOptions,
  FAILED_JOBS_KEY,
  parseFailedJobsSnapshot,
  SystemHealthResponseSchema,
} from "../src/index.js";

describe("queue ids", () => {
  it("builds job ids without ':' (BullMQ rejects colons in custom ids)", () => {
    const id = buildSyncJobId("cmto6576q0000p5019uqrbsko", "money_logs", 1788600513763);
    expect(id).not.toContain(":");
    expect(id).toMatch(/^sync\./);
  });

  it("round-trips through parseSyncJobId", () => {
    const id = buildSyncJobId("user1", "profile", "init123");
    expect(parseSyncJobId(id)).toEqual({ userId: "user1", resource: "profile", attempt: "init123" });
    expect(parseSyncJobId("scheduler-tick")).toBeNull();
  });

  it("keeps the shared queue name stable", () => {
    expect(SYNC_QUEUE).toBe("tornscope-sync");
  });
});

// AUD-04 (I-1): the shared factory is the single source of retry/retention
// defaults for BOTH producers (worker consumer queue + API manual/init jobs).
// These assertions fail if either producer stops routing through the factory
// defaults (attempts/backoff/removal retention must never silently vanish).
describe("shared sync queue factory (AUD-04)", () => {
  it("defines attempts/backoff/retention defaults once", () => {
    expect(SYNC_DEFAULT_JOB_OPTIONS.attempts).toBe(2);
    expect(SYNC_DEFAULT_JOB_OPTIONS.backoff).toEqual({ type: "fixed", delay: 60_000 });
    expect(SYNC_DEFAULT_JOB_OPTIONS.removeOnComplete).toEqual({ count: 500 });
    expect(SYNC_DEFAULT_JOB_OPTIONS.removeOnFail).toEqual({ count: 500 });
  });

  it("createSyncQueueOptions carries connection + defaults verbatim", () => {
    const connection = { url: "redis://example:6379" };
    expect(createSyncQueueOptions(connection)).toEqual({
      connection,
      defaultJobOptions: SYNC_DEFAULT_JOB_OPTIONS,
    });
  });

  it("buildSyncJobOptions gives every producer add() the same retry policy", () => {
    expect(buildSyncJobOptions("sync.u.profile.1")).toEqual({
      jobId: "sync.u.profile.1",
      attempts: 2,
      backoff: { type: "fixed", delay: 60_000 },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 500 },
    });
  });
});

// AUD-05 (I-2): the worker persists a final-failure snapshot in Redis and the
// API health service reads it through this parser (defensive: any garbage
// degrades to the zero snapshot, never a throw into the health payload).
describe("failed-jobs snapshot (AUD-05)", () => {
  it("keeps the redis key stable", () => {
    expect(FAILED_JOBS_KEY).toBe("tornscope:worker:failed-jobs");
  });

  it("parses a valid snapshot", () => {
    // Legacy (pre-F-02) payload without split buckets: buckets stay null
    // (unknown split) while the total remains authoritative.
    expect(parseFailedJobsSnapshot(JSON.stringify({ count: 3, lastFailedAt: 1_700_000_000, lastError: "boom" }))).toEqual({
      count: 3,
      lastFailedAt: 1_700_000_000,
      lastError: "boom",
      handledCount: null,
      technicalCount: null,
    });
  });

  it("parses split buckets (F-02) and nulls invalid bucket values", () => {
    expect(
      parseFailedJobsSnapshot(JSON.stringify({ count: 5, lastFailedAt: 1_700_000_000, lastError: "x", handledCount: 4, technicalCount: 1 }))
    ).toEqual({
      count: 5,
      lastFailedAt: 1_700_000_000,
      lastError: "x",
      handledCount: 4,
      technicalCount: 1,
    });
    expect(parseFailedJobsSnapshot(JSON.stringify({ count: 5, handledCount: "many", technicalCount: -1 }))).toMatchObject({
      handledCount: null,
      technicalCount: null,
    });
  });

  it("degrades missing/garbage/partial payloads to safe defaults", () => {
    const zero = { count: 0, lastFailedAt: null, lastError: null, handledCount: 0, technicalCount: 0 };
    expect(parseFailedJobsSnapshot(null)).toEqual(zero);
    expect(parseFailedJobsSnapshot(undefined)).toEqual(zero);
    expect(parseFailedJobsSnapshot("not-json")).toEqual(zero);
    expect(
      parseFailedJobsSnapshot(JSON.stringify({ count: "x", lastFailedAt: "y", lastError: 7 }))
    ).toEqual({ count: 0, lastFailedAt: null, lastError: null, handledCount: null, technicalCount: null });
    expect(parseFailedJobsSnapshot(JSON.stringify({ count: 2 }))).toEqual({
      count: 2,
      lastFailedAt: null,
      lastError: null,
      handledCount: null,
      technicalCount: null,
    });
  });
});

// AUD-05/06: health DTO extensions are ADDITIVE — old payloads (without the
// new fields) and new payloads (with them) must both validate.
describe("SystemHealthResponse additive fields (AUD-05/06)", () => {
  const base = {
    generatedAt: 1_700_000_000,
    services: {
      api: { status: "ok", version: "2.15.2", gitSha: "abc", environment: "test" },
      database: { status: "ok" },
      redis: { status: "ok" },
      worker: { status: "ok", heartbeatAgeSeconds: 42 },
      tornApi: { status: "ok", lastSuccessAt: 1_700_000_000, note: "fine" },
    },
    sync: {
      running: false,
      failingResources: [],
      lastSuccessAt: null,
      queue: { waiting: 0, active: 0, delayed: 0, failed: 0, oldestOutstandingAt: null },
    },
    freshness: [],
  };

  it("accepts a legacy payload without the new fields", () => {
    expect(SystemHealthResponseSchema.safeParse(base).success).toBe(true);
  });

  it("accepts final-failure counter + last tick duration", () => {
    const payload = structuredClone(base);
    payload.services.worker = { ...payload.services.worker, lastTickDurationMs: 1234 };
    payload.sync.queue = { ...payload.sync.queue, finalFailedJobs: 2, lastFinalFailureAt: 1_700_000_100 };
    const parsed = SystemHealthResponseSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.services.worker.lastTickDurationMs).toBe(1234);
      expect(parsed.data.sync.queue.finalFailedJobs).toBe(2);
      expect(parsed.data.sync.queue.lastFinalFailureAt).toBe(1_700_000_100);
    }
  });
});

describe("deriveSetupPhase", () => {
  const res = (over: Partial<{ status: string; lastSuccessAt: number | null; lastAttemptAt: number | null }> = {}) => ({
    status: "idle",
    lastSuccessAt: null,
    lastAttemptAt: null,
    ...over,
  });

  it("no_key without a credential", () => {
    expect(deriveSetupPhase({ hasApiKey: false, resources: [] })).toBe("no_key");
    expect(deriveSetupPhase({ hasApiKey: false, resources: [res({ lastSuccessAt: 1 })] })).toBe("no_key");
  });

  it("queued before the first attempt", () => {
    expect(deriveSetupPhase({ hasApiKey: true, resources: [] })).toBe("queued");
    expect(deriveSetupPhase({ hasApiKey: true, resources: [res()] })).toBe("queued");
  });

  it("syncing while any resource is running", () => {
    expect(
      deriveSetupPhase({
        hasApiKey: true,
        resources: [res({ lastSuccessAt: 100 }), res({ status: "running", lastAttemptAt: 200 })],
      })
    ).toBe("syncing");
  });

  it("partial when some succeeded and others never ran", () => {
    expect(
      deriveSetupPhase({
        hasApiKey: true,
        resources: [res({ lastSuccessAt: 100 }), res()],
      })
    ).toBe("partial");
  });

  it("caught_up when everything succeeded", () => {
    expect(
      deriveSetupPhase({
        hasApiKey: true,
        resources: [res({ lastSuccessAt: 100 }), res({ lastSuccessAt: 200 })],
      })
    ).toBe("caught_up");
  });

  it("failed when only failures exist", () => {
    expect(deriveSetupPhase({ hasApiKey: true, resources: [res({ status: "failed", lastAttemptAt: 50 })] })).toBe("failed");
  });
});
