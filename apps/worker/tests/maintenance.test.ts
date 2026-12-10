import { describe, expect, it } from "vitest";
import type { PrismaClientType } from "@tornscope/database";
import { cleanupSyncRuns, isGuestCleanupEligible, SYNC_RUN_RETENTION_DAYS, syncRunCutoff } from "../src/maintenance.js";
import { checkRateLimit } from "../../api/src/ratelimit.js";

/**
 * Public deployment safety: abandoned guest profiles are cleaned up
 * conservatively (only provably-empty, stale profiles), and session abuse
 * cannot grow the users table unbounded.
 */

const DAY = 86_400_000;

describe("guest cleanup eligibility", () => {
  const base = {
    role: "user",
    isDemo: false,
    hasActiveCredential: false,
    hasTornAccount: false,
    hasAnyHistory: false,
    hasActiveSession: false,
    lastActivityAt: Date.now() - 61 * DAY,
  };

  it("an empty, stale guest profile is eligible", () => {
    expect(isGuestCleanupEligible(base, Date.now(), 60)).toBe(true);
  });

  it("recent activity keeps the profile", () => {
    expect(isGuestCleanupEligible({ ...base, lastActivityAt: Date.now() - 5 * DAY }, Date.now(), 60)).toBe(false);
  });

  it("profiles with an active credential are never deleted", () => {
    expect(isGuestCleanupEligible({ ...base, hasActiveCredential: true }, Date.now(), 60)).toBe(false);
  });

  it("profiles with a Torn account (synced identity) are never deleted", () => {
    expect(isGuestCleanupEligible({ ...base, hasTornAccount: true }, Date.now(), 60)).toBe(false);
  });

  it("profiles with any normalized history are never deleted", () => {
    expect(isGuestCleanupEligible({ ...base, hasAnyHistory: true }, Date.now(), 60)).toBe(false);
  });

  it("profiles with an active session are never deleted", () => {
    expect(isGuestCleanupEligible({ ...base, hasActiveSession: true }, Date.now(), 60)).toBe(false);
  });

  it("owner and demo profiles are never eligible", () => {
    expect(isGuestCleanupEligible({ ...base, role: "owner" }, Date.now(), 60)).toBe(false);
    expect(isGuestCleanupEligible({ ...base, isDemo: true }, Date.now(), 60)).toBe(false);
  });
});

describe("rate limiter", () => {
  it("allows up to the limit then blocks with retry-after", () => {
    const key = `test-${Math.random()}`;
    for (let i = 0; i < 3; i += 1) {
      expect(checkRateLimit("bucket", key, 3, 60_000).ok).toBe(true);
    }
    const blocked = checkRateLimit("bucket", key, 3, 60_000);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("distinct subjects have independent budgets", () => {
    const key = `iso-${Math.random()}`;
    expect(checkRateLimit("b2", `${key}-a`, 1, 60_000).ok).toBe(true);
    expect(checkRateLimit("b2", `${key}-b`, 1, 60_000).ok).toBe(true);
  });
});

describe("SyncRun retention (P0-08, Decision 2)", () => {
  const NOW = Date.UTC(2026, 11, 10);

  it("retention is 90 days — far above the 48h functional lookback", () => {
    expect(SYNC_RUN_RETENTION_DAYS).toBe(90);
  });

  it("cutoff is exactly now − retention", () => {
    expect(syncRunCutoff(NOW).getTime()).toBe(NOW - 90 * DAY);
    expect(syncRunCutoff(NOW, 30).getTime()).toBe(NOW - 30 * DAY);
  });

  it("deletes per user in batches with the cutoff, summing counts (mock DB)", async () => {
    // In-memory rows: u1 has 3 expired + 1 fresh, u2 has 2 expired.
    const rows = [
      { id: "a1", userId: "u1", startedAt: new Date(NOW - 100 * DAY) },
      { id: "a2", userId: "u1", startedAt: new Date(NOW - 95 * DAY) },
      { id: "a3", userId: "u1", startedAt: new Date(NOW - 91 * DAY) },
      { id: "a4", userId: "u1", startedAt: new Date(NOW - 10 * DAY) },
      { id: "b1", userId: "u2", startedAt: new Date(NOW - 120 * DAY) },
      { id: "b2", userId: "u2", startedAt: new Date(NOW - 92 * DAY) },
    ];
    const cutoffs: number[] = [];
    const fakeDb = {
      syncRun: {
        findMany: async (args: { distinct?: string[]; where?: { userId: string; startedAt: { lt: Date } } }) => {
          if (args.distinct) return [{ userId: "u1" }, { userId: "u2" }];
          cutoffs.push(args.where!.startedAt.lt.getTime());
          return rows.filter((r) => r.userId === args.where!.userId && r.startedAt < args.where!.startedAt.lt).slice(0, 5000).map((r) => ({ id: r.id }));
        },
        deleteMany: async (args: { where: { id: { in: string[] } } }) => {
          const ids = new Set(args.where.id.in);
          const before = rows.length;
          for (let i = rows.length - 1; i >= 0; i--) if (ids.has(rows[i]!.id)) rows.splice(i, 1);
          return { count: before - rows.length };
        },
      },
    };
    const deleted = await cleanupSyncRuns(fakeDb as unknown as PrismaClientType, 90, NOW);
    expect(deleted).toBe(5);
    expect(rows.map((r) => r.id)).toEqual(["a4"]); // only the fresh row survives
    expect(cutoffs.every((c) => c === NOW - 90 * DAY)).toBe(true);
  });

  it("no users → no deletes, zero reported", async () => {
    const fakeDb = {
      syncRun: {
        findMany: async () => [],
        deleteMany: async () => {
          throw new Error("must not be called");
        },
      },
    };
    await expect(cleanupSyncRuns(fakeDb as unknown as PrismaClientType, 90, NOW)).resolves.toBe(0);
  });

  it("one user's failure does not abort other users (M12)", async () => {
    let batchCalls = 0;
    const fakeDb = {
      syncRun: {
        findMany: async (args: { distinct?: string[] }) => {
          if (args.distinct) return [{ userId: "u1" }, { userId: "u2" }];
          batchCalls += 1;
          if (batchCalls === 1) throw new Error("transient DB failure");
          if (batchCalls === 2) return [{ id: "x1" }];
          return [];
        },
        deleteMany: async () => ({ count: 1 }),
      },
    };
    const deleted = await cleanupSyncRuns(fakeDb as unknown as PrismaClientType, 90, NOW);
    expect(deleted).toBe(1); // u2 cleaned; u1 skipped after failure (next run retries)
  });
});
