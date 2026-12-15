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
    // Default class for a failed-event-shaped call is "technical" (F-02).
    const afterFinal = await handler(job({ attemptsMade: 2, attempts: 2 }), new Error("deadline exceeded"));
    expect(afterFinal).toEqual({
      count: 1,
      lastFailedAt: 1_700_000_123,
      lastError: "deadline exceeded",
      // m3: the unobserved class stays null (unknown), never a false zero.
      handledCount: null,
      technicalCount: 1,
    });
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

  it("review F7: hydrate resumes cumulatively and never lowers the count", async () => {
    const handler = createFailedJobHandler({ persist: async () => undefined, now: () => 1_700_000_000_000 });
    // Legacy snapshot shape (null buckets, pre-F-02).
    handler.hydrate({ count: 7, lastFailedAt: 1_700_000_000, lastError: "earlier", handledCount: null, technicalCount: null });
    expect(handler.snapshot().count).toBe(7);
    handler.hydrate({ count: 3, lastFailedAt: 1_699_000_000, lastError: "stale", handledCount: null, technicalCount: null });
    expect(handler.snapshot().count).toBe(7);
    const after = await handler(job({ attemptsMade: 1 }), new Error("boom"));
    expect(after.count).toBe(8);
  });

  it("F-02: handled and technical classes count separately; legacy hydrate keeps splits monotonic", async () => {
    const handler = createFailedJobHandler({ persist: async () => undefined, now: () => 1_700_000_000_000 });
    await handler(job({ attemptsMade: 2, attempts: 2 }), new Error("handled boom"), { failureClass: "handled" });
    await handler(job({ attemptsMade: 2, attempts: 2 }), new Error("technical boom"), { failureClass: "technical" });
    expect(handler.snapshot()).toMatchObject({ count: 2, handledCount: 1, technicalCount: 1 });
    // A stale legacy hydrate must never lower totals or erase the split.
    handler.hydrate({ count: 1, lastFailedAt: 1, lastError: "stale", handledCount: null, technicalCount: null });
    expect(handler.snapshot()).toMatchObject({ count: 2, handledCount: 1, technicalCount: 1 });
    // A newer split snapshot adopts its (higher) buckets.
    handler.hydrate({ count: 9, lastFailedAt: 1_700_000_500, lastError: "newer", handledCount: 6, technicalCount: 3 });
    expect(handler.snapshot()).toMatchObject({ count: 9, handledCount: 6, technicalCount: 3 });
  });

  it("review F7: persists are serialized — a slow first persist cannot be overwritten by a stale snapshot", async () => {
    const persisted: FailedJobsSnapshot[] = [];
    let calls = 0;
    const handler = createFailedJobHandler({
      persist: async (snap) => {
        calls += 1;
        const mine = calls;
        await new Promise((r) => setTimeout(r, mine === 1 ? 30 : 1));
        persisted.push({ ...snap });
      },
      now: () => 1_700_000_000_000,
    });
    await Promise.all([
      handler(job({ attemptsMade: 1 }), new Error("first")),
      handler(job({ attemptsMade: 1 }), new Error("second")),
    ]);
    expect(persisted.map((p) => p.count)).toEqual([1, 2]);
  });

  it("review F2: handled-failure shape (attemptsMade == attempts) counts as final without a BullMQ failed event", async () => {
    // The processor records handled failures by calling the handler with a
    // synthetic job whose attemptsMade equals the configured attempts —
    // exactly what production index.ts now does for !ok outcomes.
    const persisted: FailedJobsSnapshot[] = [];
    const handler = createFailedJobHandler({
      persist: async (snap) => {
        persisted.push({ ...snap });
      },
      now: () => 1_700_000_000_000,
    });
    const handled = await handler(
      { id: "sync.u1.money.9", queueName: "tornscope-sync", attemptsMade: 2, opts: { attempts: 2 }, data: { userId: "u1", resource: "money_logs" } },
      new Error("torn api exploded"),
      { failureClass: "handled" }
    );
    expect(handled.count).toBe(1);
    // F-02: handled failures count in the handled bucket only — they
    // completed in BullMQ and are not failed-set entries. The technical
    // bucket stays null until a technical failure is observed (m3).
    expect(handled).toMatchObject({ handledCount: 1, technicalCount: null });
    expect(persisted).toHaveLength(1);
  });

  it("m3: boot-hydrating a legacy snapshot keeps the split unknown until each class is observed", async () => {
    const handler = createFailedJobHandler({ persist: async () => undefined, now: () => 1_700_000_000_000 });
    // Pre-F-02 legacy snapshot: total only, buckets null.
    handler.hydrate({ count: 24, lastFailedAt: 1_700_000_000, lastError: "legacy", handledCount: null, technicalCount: null });
    const after = await handler(job({ attemptsMade: 2, attempts: 2 }), new Error("handled after upgrade"), {
      failureClass: "handled",
    });
    // Total advances; technical stays null (24 legacy failures are NOT
    // retro-attributed), handled counts only post-split observations.
    expect(after).toMatchObject({ count: 25, handledCount: 1, technicalCount: null });
    const afterTechnical = await handler(job({ attemptsMade: 2, attempts: 2 }), new Error("technical after upgrade"));
    expect(afterTechnical).toMatchObject({ count: 26, handledCount: 1, technicalCount: 1 });
  });
});
