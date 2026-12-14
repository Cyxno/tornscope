import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Queue wiring regressions (AUD-04/I-1, AUD-05/I-2) — K-4.
 *
 * BullMQ is mocked with a recording fake Queue/Worker class: constructing a
 * real Queue would try to reach Redis. The assertions pin the CONSTRUCTION
 * contract that used to diverge: the worker consumer queue must be built
 * through the shared factory defaults (attempts/backoff/retention), and the
 * failed-job handler must only count FINAL failures (attempts exhausted) —
 * a first-attempt failure that BullMQ will retry is not a DLQ event.
 */

interface FakeQueueInstance {
  name: string;
  opts: { connection?: unknown; defaultJobOptions?: Record<string, unknown> };
}

const fakeBullmq = vi.hoisted(() => {
  const queues: Array<{ name: string; opts: never }> = [];
  const workers: Array<{ name: string; handlers: Record<string, unknown> }> = [];
  class FakeQueue {
    constructor(
      public name: string,
      public opts: never,
    ) {
      queues.push({ name, opts });
    }
  }
  class FakeWorker {
    handlers: Record<string, unknown> = {};
    constructor(public name: string) {
      workers.push({ name, handlers: this.handlers });
    }
    on(event: string, fn: unknown): this {
      this.handlers[event] = fn;
      return this;
    }
  }
  return { queues, workers, FakeQueue, FakeWorker };
});

vi.mock("bullmq", () => ({
  Queue: fakeBullmq.FakeQueue,
  Worker: fakeBullmq.FakeWorker,
}));

import { SYNC_DEFAULT_JOB_OPTIONS, SYNC_QUEUE, type FailedJobsSnapshot } from "@tornscope/shared";
import { createSyncQueue, createSchedulerQueue } from "../src/queues.js";
import { createFailedJobHandler, isFinalFailure } from "../src/failed-jobs.js";

beforeEach(() => {
  fakeBullmq.queues.length = 0;
  fakeBullmq.workers.length = 0;
});

describe("worker sync queue wiring (AUD-04)", () => {
  it("builds the sync queue through the shared factory defaults", () => {
    createSyncQueue("redis://example:6379");
    expect(fakeBullmq.queues).toHaveLength(1);
    const built = fakeBullmq.queues[0] as unknown as FakeQueueInstance;
    expect(built.name).toBe(SYNC_QUEUE);
    expect(built.opts.connection).toEqual({ url: "redis://example:6379" });
    expect(built.opts.defaultJobOptions).toEqual(SYNC_DEFAULT_JOB_OPTIONS);
    // The exact defaults a manual API job must inherit too:
    expect(built.opts.defaultJobOptions?.attempts).toBe(2);
    expect(built.opts.defaultJobOptions?.backoff).toEqual({ type: "fixed", delay: 60_000 });
  });

  it("scheduler queue stays a plain queue (repeat tick carries its own opts)", () => {
    createSchedulerQueue("redis://example:6379");
    const built = fakeBullmq.queues[0] as unknown as FakeQueueInstance;
    expect(built.name).toBe("tornscope-scheduler");
  });
});

describe("failed-job handling (AUD-05)", () => {
  const job = (over: Partial<{ attemptsMade: number; attempts: number }> = {}) => ({
    id: "sync.u1.profile.1",
    queueName: "tornscope-sync",
    attemptsMade: over.attemptsMade ?? 1,
    opts: over.attempts === undefined ? {} : { attempts: over.attempts },
    data: { userId: "u1", resource: "profile" },
  });

  it("isFinalFailure: only attempts-exhausted failures are final", () => {
    expect(isFinalFailure(job({ attemptsMade: 1, attempts: 2 }))).toBe(false);
    expect(isFinalFailure(job({ attemptsMade: 2, attempts: 2 }))).toBe(true);
    expect(isFinalFailure(job({ attemptsMade: 1 }))).toBe(true); // no attempts opt -> single attempt
  });

  it("counts+persist only final failures, with structured snapshot", async () => {
    const persisted: FailedJobsSnapshot[] = [];
    const handler = createFailedJobHandler({
      persist: async (snap) => {
        persisted.push({ ...snap });
      },
      now: () => 1_700_000_123_456,
    });

    // First attempt: BullMQ will retry — no DLQ count, no persist.
    const afterRetry = await handler(job({ attemptsMade: 1, attempts: 2 }), new Error("transient"));
    expect(afterRetry.count).toBe(0);
    expect(persisted).toHaveLength(0);

    // Final attempt: counted, persisted, error captured (sec epoch).
    const afterFinal = await handler(job({ attemptsMade: 2, attempts: 2 }), new Error("deadline exceeded"));
    expect(afterFinal).toEqual({ count: 1, lastFailedAt: 1_700_000_123, lastError: "deadline exceeded" });
    expect(persisted).toEqual([afterFinal]);

    const afterSecond = await handler(job({ attemptsMade: 1 }), new Error("boom"));
    expect(afterSecond.count).toBe(2);
    expect(persisted).toHaveLength(2);
    expect(handler.snapshot().count).toBe(2);
  });

  it("persist failures never throw into the BullMQ event path", async () => {
    const handler = createFailedJobHandler({
      persist: async () => {
        throw new Error("redis down");
      },
      now: () => 1_700_000_000_000,
    });
    await expect(handler(job({ attemptsMade: 1 }), new Error("boom"))).resolves.toMatchObject({ count: 1 });
  });
});
