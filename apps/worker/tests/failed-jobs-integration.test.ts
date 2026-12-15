import { afterAll, describe, expect, it } from "vitest";
import { Queue, Worker } from "bullmq";
import { SYNC_JOB_NAME, createSyncQueueOptions, buildSyncJobOptions, type SyncJobData } from "@tornscope/shared";
import { createFailedJobHandler, type FailedJobsSnapshot } from "../src/failed-jobs.js";

/**
 * AUD-05 real-worker integration evidence (release review Phase 2).
 *
 * The unit suites prove the handler's final-vs-retry logic with fake jobs;
 * this suite proves the actual wiring against a real Redis + BullMQ Worker:
 * a processor that always throws exhausts attempts (2, shared factory
 * defaults), BullMQ emits `failed` per attempt, and the handler counts
 * exactly one FINAL failure and persists it.
 *
 * Gated on REDIS_URL (CI sets redis://127.0.0.1:6379/15). Locally: point
 * REDIS_URL at any disposable Redis. Skips cleanly when unset.
 */
const redisUrl = process.env.REDIS_URL ?? "";
const suite = redisUrl ? describe : describe.skip;

suite("failed-job handling against real BullMQ/Redis (AUD-05)", () => {
  const persisted: FailedJobsSnapshot[] = [];
  const handler = createFailedJobHandler({
    persist: async (snap) => {
      persisted.push({ ...snap });
    },
  });
  // Dedicated queue name: the production tornscope-sync queue is shared
  // with sync-operational's retry enqueue in full-suite parallel runs —
  // a worker there would consume (and fail-count) other suites' jobs.
  const TEST_QUEUE = "tornscope-sync-failed-integration";
  let queue: Queue | undefined;
  let worker: Worker | undefined;

  afterAll(async () => {
    await worker?.close().catch(() => undefined);
    await queue?.close().catch(() => undefined);
  });

  it("an always-throwing processor ends as exactly one counted final failure", async () => {
    queue = new Queue(TEST_QUEUE, createSyncQueueOptions({ url: redisUrl }));
    worker = new Worker(TEST_QUEUE, async () => {
      throw new Error("integration boom");
    }, { connection: { url: redisUrl } });
    worker.on("failed", (job, err) => {
      // Mirrors apps/worker/src/index.ts wiring (F-02): processor-thrown
      // failures are the "technical" class.
      if (job) void handler(job as never, err, { failureClass: "technical" });
    });

    const data: SyncJobData = { userId: "u-integration", resource: "profile" };
    // Factory defaults (attempts:2) but a test-scale backoff — the final
    // failure must land inside the assertion window, not after 60s.
    const job = await queue.add(SYNC_JOB_NAME, data, {
      ...buildSyncJobOptions(`failed-integration-${Date.now()}`),
      backoff: { type: "fixed", delay: 500 },
    });

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (handler.snapshot().count >= 1) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(handler.snapshot().count).toBe(1);
    // F-02: an always-throwing processor is a TECHNICAL BullMQ failure.
    expect(handler.snapshot()).toMatchObject({ technicalCount: 1, handledCount: null });
    expect(handler.snapshot().lastError).toContain("integration boom");
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.count).toBe(1);

    // The job itself landed in BullMQ's failed set (the DLQ retention).
    const failed = await queue.getFailed();
    expect(failed.some((f) => f.id === job.id)).toBe(true);

    // Cleanup so repeated local runs stay deterministic.
    await queue.remove(job.id!).catch(() => undefined);
  }, 30_000);
});
