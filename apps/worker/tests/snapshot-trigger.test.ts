import { describe, expect, it, vi } from "vitest";
import {
  maybeEnsureDailyCatalogSnapshot,
  shouldEnsureDailyCatalogSnapshot,
  type SnapshotTriggerDeps,
} from "../src/sync/snapshotTrigger.js";

/**
 * Early daily snapshot trigger (2.14.3 §9). Hermetic: injected deps +
 * fake queue, no DB/Redis. The invariants: at most one forced enqueue
 * per UTC day; never when today is already observed; never without a
 * credentialed user; failure to enqueue does not mark the day attempted
 * (the flag is only set after a successful add or an observed day).
 */

function fakeDeps(overrides: Partial<SnapshotTriggerDeps> = {}): SnapshotTriggerDeps {
  return {
    snapshotsToday: vi.fn(async () => 0),
    firstCredentialUserId: vi.fn(async () => "user-1"),
    alreadyAttempted: vi.fn(async () => false),
    markAttempted: vi.fn(async () => undefined),
    ...overrides,
  };
}

function fakeQueue() {
  return { add: vi.fn(async () => ({ id: "job-1" })) };
}

describe("shouldEnsureDailyCatalogSnapshot (pure decision)", () => {
  it("fires only when enabled, unattempted, and unobserved", () => {
    expect(shouldEnsureDailyCatalogSnapshot({ enabled: true, snapshotsToday: 0, attemptedToday: false })).toBe(true);
    expect(shouldEnsureDailyCatalogSnapshot({ enabled: false, snapshotsToday: 0, attemptedToday: false })).toBe(false);
    expect(shouldEnsureDailyCatalogSnapshot({ enabled: true, snapshotsToday: 5, attemptedToday: false })).toBe(false);
    expect(shouldEnsureDailyCatalogSnapshot({ enabled: true, snapshotsToday: 0, attemptedToday: true })).toBe(false);
  });
});

describe("maybeEnsureDailyCatalogSnapshot", () => {
  it("enqueues torn_catalog once for the first credentialed user and marks the day", async () => {
    const deps = fakeDeps();
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps);
    expect(res).toEqual({ enqueued: true, userId: "user-1", reason: "enqueued" });
    expect(queue.add).toHaveBeenCalledTimes(1);
    const [name, data] = queue.add.mock.calls[0] as unknown as [string, { userId: string; resource: string; manual?: boolean }];
    expect(name).toBe("sync-resource");
    expect(data).toMatchObject({ userId: "user-1", resource: "torn_catalog", manual: true });
    expect(deps.markAttempted).toHaveBeenCalledTimes(1);
  });

  it("skips when the day was already attempted (no queue call, no recount)", async () => {
    const deps = fakeDeps({ alreadyAttempted: vi.fn(async () => true) });
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps);
    expect(res.reason).toBe("already-attempted");
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("skips and marks attempted when today is already observed", async () => {
    const deps = fakeDeps({ snapshotsToday: vi.fn(async () => 934) });
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps);
    expect(res.reason).toBe("already-observed");
    expect(queue.add).not.toHaveBeenCalled();
    expect(deps.markAttempted).toHaveBeenCalledTimes(1);
  });

  it("skips WITHOUT marking attempted when no credential exists (adding a key later today still counts)", async () => {
    const deps = fakeDeps({ firstCredentialUserId: vi.fn(async () => null) });
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps);
    expect(res.reason).toBe("no-credential");
    expect(queue.add).not.toHaveBeenCalled();
    expect(deps.markAttempted).not.toHaveBeenCalled();
  });

  it("a failing markAttempted after a successful enqueue still reports enqueued (no per-tick re-enqueue loop)", async () => {
    const deps = fakeDeps({
      markAttempted: vi.fn(async () => {
        throw new Error("db write failed");
      }),
    });
    const queue = fakeQueue();
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps);
    expect(res).toEqual({ enqueued: true, userId: "user-1", reason: "enqueued" });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("enqueue failure does not mark the day attempted (next tick may retry)", async () => {
    const deps = fakeDeps();
    const queue = { add: vi.fn(async () => { throw new Error("redis down"); }) };
    const res = await maybeEnsureDailyCatalogSnapshot(queue as never, deps);
    expect(res.reason).toBe("error");
    expect(deps.markAttempted).not.toHaveBeenCalled();
  });
});
