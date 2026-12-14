import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * API producer wiring (AUD-04/I-1) — K-4.
 *
 * The API used to construct `new Queue(SYNC_QUEUE, { connection })` with NO
 * defaultJobOptions, so every manual/init/backfill job missed the worker's
 * attempts/backoff/retention policy. BullMQ + the database/encryption
 * surfaces are mocked with recording fakes: the assertion pins the exact
 * construction contract — ONE sync queue built through the shared factory
 * defaults, and NO dead scheduler queue on the context anymore.
 */

const fakeBullmq = vi.hoisted(() => {
  const queues: Array<{ name: string; opts: { connection?: unknown; defaultJobOptions?: unknown } }> = [];
  class FakeQueue {
    constructor(
      public name: string,
      public opts: { connection?: unknown; defaultJobOptions?: unknown },
    ) {
      queues.push({ name, opts });
    }
    async add(): Promise<never> {
      return {} as never;
    }
  }
  return { queues, FakeQueue };
});

vi.mock("bullmq", () => ({ Queue: fakeBullmq.FakeQueue }));

vi.mock("@tornscope/database", () => ({
  getPrismaClient: () => ({}),
  encryptionFromEnv: () => ({
    encrypt: (plaintext: string) => ({ encryptedKey: plaintext, iv: "iv", authTag: "tag" }),
    decrypt: () => "decrypted",
  }),
  EncryptionService: class EncryptionService {},
}));

import { SYNC_DEFAULT_JOB_OPTIONS, SYNC_QUEUE } from "@tornscope/shared";
import { ApiContext } from "../src/context.js";
import { env } from "../src/env.js";

beforeEach(() => {
  fakeBullmq.queues.length = 0;
});

describe("ApiContext queue wiring (AUD-04)", () => {
  it("constructs exactly one queue: the sync queue WITH shared factory defaults", () => {
    const ctx = new ApiContext();
    expect(ctx.syncQueue).toBeDefined();
    expect(fakeBullmq.queues).toHaveLength(1);
    const built = fakeBullmq.queues[0]!;
    expect(built.name).toBe(SYNC_QUEUE);
    expect(built.opts.connection).toEqual({ url: env.redisUrl });
    expect(built.opts.defaultJobOptions).toEqual(SYNC_DEFAULT_JOB_OPTIONS);
  });

  it("no longer carries the dead schedulerQueue (zero usages; removed with AUD-04)", () => {
    const ctx = new ApiContext() as unknown as Record<string, unknown>;
    expect("schedulerQueue" in ctx).toBe(false);
  });
});
