import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  maybeEnsureDailyCatalogSnapshot,
  SNAPSHOT_CLAIM_TTL_MS,
  type DayClaim,
  type SnapshotTriggerDeps,
} from "../src/sync/snapshotTrigger.js";

/**
 * Early daily snapshot trigger (2.14.3 §9 + atomic-claim hardening).
 * Hermetic unit layer: an in-memory claim store whose claimDay performs
 * its check-and-set synchronously (mirroring the DB unique-constraint
 * atomicity for same-process calls; cross-process atomicity is proven
 * against real PostgreSQL in snapshot-trigger-db.test.ts).
 * Invariants: at most one successful enqueue per UTC day; enqueue
 * failure RELEASES the claim (retry next tick); no credential releases
 * without finalizing; a crashed claim goes stale and is stolen.
 */

interface FakeRow {
  state: "claimed" | "done";
  claimId: string;
  attemptId: string;
  updatedAtMs: number;
}

function fakeDeps(opts: {
  snapshotsByDay?: Map<string, number>;
  credentialUserId?: string | null;
  failEnqueue?: boolean;
} = {}) {
  const store = new Map<string, FakeRow>();
  const snapshotsByDay = opts.snapshotsByDay ?? new Map<string, number>();
  const deps: SnapshotTriggerDeps = {
    async snapshotsToday(now: Date) {
      return snapshotsByDay.get(now.toISOString().slice(0, 10)) ?? 0;
    },
    async firstCredentialUserId() {
      return opts.credentialUserId === undefined ? "user-1" : opts.credentialUserId;
    },
    // NOTE: no await before the mutation — atomic within the JS event loop,
    // like INSERT … ON CONFLICT DO NOTHING is in PostgreSQL.
    async claimDay(dayKey, attemptId, now): Promise<DayClaim> {
      const existing = store.get(dayKey);
      if (!existing) {
        const claimId = randomUUID();
        store.set(dayKey, { state: "claimed", claimId, attemptId, updatedAtMs: now.getTime() });
        return { outcome: "acquired", claimId, attemptId };
      }
      if (existing.state === "done") return { outcome: "done" };
      if (now.getTime() - existing.updatedAtMs >= SNAPSHOT_CLAIM_TTL_MS) {
        existing.attemptId = attemptId;
        existing.updatedAtMs = now.getTime();
        return { outcome: "acquired", claimId: existing.claimId, attemptId };
      }
      return { outcome: "held" };
    },
    async finalizeDay(claimId, attemptId, now) {
      for (const row of store.values()) {
        if (row.claimId === claimId && row.attemptId === attemptId) {
          row.state = "done";
          row.updatedAtMs = now.getTime();
        }
      }
    },
    async releaseDay(claimId, attemptId) {
      for (const [key, row] of store.entries()) {
        if (row.claimId === claimId && row.attemptId === attemptId) store.delete(key);
      }
    },
  };
  return { deps, store, snapshotsByDay };
}

function fakeQueue(shouldFail = false) {
  return { add: vi.fn(async () => { if (shouldFail) throw new Error("redis down"); return { id: "job-1" }; }) };
}

const DAY1 = new Date("2026-12-12T08:00:00.000Z");

describe("maybeEnsureDailyCatalogSnapshot (atomic claim)", () => {
  it("enqueues torn_catalog once for the first credentialed user and finalizes the day", async () => {
    const { deps, store } = fakeDeps();
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps, { now: DAY1 });
    expect(res).toEqual({ enqueued: true, userId: "user-1", reason: "enqueued" });
    expect(queue.add).toHaveBeenCalledTimes(1);
    const [name, data] = queue.add.mock.calls[0] as unknown as [string, { userId: string; resource: string; manual?: boolean }];
    expect(name).toBe("sync-resource");
    expect(data).toMatchObject({ userId: "user-1", resource: "torn_catalog", manual: true });
    expect([...store.values()][0]?.state).toBe("done");

    const again = await maybeEnsureDailyCatalogSnapshot(fakeQueue() as never, deps, { now: DAY1 });
    expect(again.reason).toBe("already-attempted");
  });

  it("concurrent burst in one process enqueues exactly once", async () => {
    const { deps } = fakeDeps();
    const queues = Array.from({ length: 5 }, () => fakeQueue());
    const results = await Promise.all(queues.map((q) => maybeEnsureDailyCatalogSnapshot(q as never, deps, { now: DAY1 })));
    expect(results.filter((r) => r.enqueued)).toHaveLength(1);
    expect(queues.reduce((n, q) => n + q.add.mock.calls.length, 0)).toBe(1);
  });

  it("held claim (fresh, other worker) skips without enqueueing", async () => {
    const { deps } = fakeDeps();
    await deps.claimDay("snapshot_ensure:2026-12-12", "other-attempt", DAY1);
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps, { now: DAY1 });
    expect(res.reason).toBe("already-attempted");
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("stale claim (crashed worker) is stolen after the TTL", async () => {
    const { deps, store } = fakeDeps();
    await deps.claimDay("snapshot_ensure:2026-12-12", "dead-attempt", DAY1);
    const later = new Date(DAY1.getTime() + SNAPSHOT_CLAIM_TTL_MS + 1000);
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps, { now: later });
    expect(res.enqueued).toBe(true);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect([...store.values()][0]?.attemptId).not.toBe("dead-attempt");
  });

  it("already observed today finalizes without enqueueing", async () => {
    const { deps, store } = fakeDeps({ snapshotsByDay: new Map([["2026-12-12", 934]]) });
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps, { now: DAY1 });
    expect(res.reason).toBe("already-observed");
    expect(queue.add).not.toHaveBeenCalled();
    expect([...store.values()][0]?.state).toBe("done");
  });

  it("no credential releases the claim (adding a key later today still counts)", async () => {
    const { deps, store } = fakeDeps({ credentialUserId: null });
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps, { now: DAY1 });
    expect(res.reason).toBe("no-credential");
    expect(queue.add).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it("enqueue failure releases the claim; the next tick retries successfully", async () => {
    const { deps, store } = fakeDeps();
    const bad = await maybeEnsureDailyCatalogSnapshot(fakeQueue(true) as never, deps, { now: DAY1 });
    expect(bad.reason).toBe("error");
    expect(store.size).toBe(0);
    const goodQueue = fakeQueue();
    const retry = await maybeEnsureDailyCatalogSnapshot(goodQueue as never, deps, { now: DAY1 });
    expect(retry.enqueued).toBe(true);
    expect(goodQueue.add).toHaveBeenCalledTimes(1);
  });

  it("a failing finalize after enqueue still reports enqueued (stale-steal recovers)", async () => {
    const { deps } = fakeDeps();
    const failing = {
      ...deps,
      finalizeDay: async () => { throw new Error("db write failed"); },
    };
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, failing, { now: DAY1 });
    expect(res).toEqual({ enqueued: true, userId: "user-1", reason: "enqueued" });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("UTC day boundary: a new day claims anew", async () => {
    const { deps } = fakeDeps();
    const beforeMidnight = new Date("2026-12-12T23:59:59.000Z");
    const afterMidnight = new Date("2026-12-13T00:00:00.000Z");
    const q1 = fakeQueue();
    const q2 = fakeQueue();
    expect((await maybeEnsureDailyCatalogSnapshot(q1 as never, deps, { now: beforeMidnight })).enqueued).toBe(true);
    expect((await maybeEnsureDailyCatalogSnapshot(q2 as never, deps, { now: beforeMidnight })).enqueued).toBe(false);
    expect((await maybeEnsureDailyCatalogSnapshot(q2 as never, deps, { now: afterMidnight })).enqueued).toBe(true);
  });
});
