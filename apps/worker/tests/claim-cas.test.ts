import { describe, expect, it } from "vitest";
import { claimResource, type PrismaClientType } from "@tornscope/database";

/**
 * Claim CAS (AUD-19/I-4).
 *
 * The old claim was check-then-update inside a transaction: read status,
 * then unconditionally update by id. Two concurrent claimers (second worker
 * replica) could both read "idle" and both claim. The fix is a
 * compare-and-swap: updateMany conditioned on the OBSERVED status (and, for
 * stale-running recovery, the observed heartbeat/started stamps). Exactly
 * one of two concurrent claims may win.
 *
 * Hermetic: an in-memory fake Prisma surface implements findUnique +
 * updateMany with real where-condition evaluation against the stored row.
 * updateMany mutates synchronously (no await between check and set), which
 * models the atomicity of the SQL UPDATE ... WHERE statement.
 */

interface Row {
  id: string;
  userId: string;
  resource: string;
  status: string;
  lastStartedAt: Date | null;
  lastAttemptAt: Date | null;
  lastHeartbeatAt: Date | null;
  updatedAt: Date | null;
  errorMessage: string | null;
  lastErrorKind: string | null;
  lastTimestamp: bigint | null;
  cursor: string | null;
  recordsCollected: number;
  frequencySeconds: number;
}

function eqDate(a: Date | null | undefined, b: Date | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  return a.getTime() === b.getTime();
}

function makeFakeDb(initial: Partial<Row> = {}) {
  const row: Row = {
    id: "state-1",
    userId: "user-1",
    resource: "money_logs",
    status: "idle",
    lastStartedAt: null,
    lastAttemptAt: null,
    lastHeartbeatAt: null,
    updatedAt: null,
    errorMessage: "previous error",
    lastErrorKind: null,
    lastTimestamp: null,
    cursor: null,
    recordsCollected: 0,
    frequencySeconds: 600,
    ...initial,
  };

  const matches = (where: Record<string, unknown>): boolean => {
    if (where.id !== undefined && where.id !== row.id) return false;
    if (where.status !== undefined && where.status !== row.status) return false;
    if ("lastHeartbeatAt" in where && !eqDate(where.lastHeartbeatAt as Date | null, row.lastHeartbeatAt)) return false;
    if ("lastStartedAt" in where && !eqDate(where.lastStartedAt as Date | null, row.lastStartedAt)) return false;
    return true;
  };

  const tx = {
    syncState: {
      findUnique: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.id !== undefined && where.id !== row.id) return null;
        if (where.userId_resource !== undefined) {
          const key = where.userId_resource as { userId: string; resource: string };
          if (key.userId !== row.userId || key.resource !== row.resource) return null;
        }
        return { ...row };
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      // Present so the OLD unconditional-update implementation can be shown
      // to double-claim against this fake (red/green contrast in review).
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (where.id !== undefined && where.id !== row.id) throw new Error("not found");
        Object.assign(row, data);
        return { ...row };
      },
    },
  };

  const db = {
    $transaction: async (fn: (txArg: typeof tx) => Promise<unknown>) => fn(tx),
  };

  return { db: db as unknown as PrismaClientType, row };
}

const NOW = new Date("2026-09-24T12:00:00.000Z");

describe("claimResource CAS (AUD-19)", () => {
  it("two concurrent claims from idle: exactly one wins", async () => {
    const fake = makeFakeDb({ status: "idle" });
    const [a, b] = await Promise.all([
      claimResource(fake.db, "user-1", "money_logs", NOW),
      claimResource(fake.db, "user-1", "money_logs", NOW),
    ]);
    expect([a.claimed, b.claimed].filter(Boolean)).toHaveLength(1);
    expect(fake.row.status).toBe("running");
    expect(fake.row.lastHeartbeatAt?.getTime()).toBe(NOW.getTime());
  });

  it("fresh running row is not claimable", async () => {
    const fake = makeFakeDb({
      status: "running",
      lastStartedAt: new Date(NOW.getTime() - 60_000),
      lastHeartbeatAt: new Date(NOW.getTime() - 60_000),
      lastAttemptAt: new Date(NOW.getTime() - 60_000),
    });
    const claim = await claimResource(fake.db, "user-1", "money_logs", NOW);
    expect(claim.claimed).toBe(false);
  });

  it("two concurrent claims on a STALE running row: exactly one wins and records worker_interrupted", async () => {
    const stale = new Date(NOW.getTime() - 20 * 60_000);
    const fake = makeFakeDb({
      status: "running",
      lastStartedAt: stale,
      lastHeartbeatAt: stale,
      lastAttemptAt: stale,
    });
    const [a, b] = await Promise.all([
      claimResource(fake.db, "user-1", "money_logs", NOW),
      claimResource(fake.db, "user-1", "money_logs", NOW),
    ]);
    expect([a.claimed, b.claimed].filter(Boolean)).toHaveLength(1);
    expect(fake.row.status).toBe("running");
    expect(fake.row.lastErrorKind).toBe("worker_interrupted");
    expect(fake.row.lastHeartbeatAt?.getTime()).toBe(NOW.getTime());
    expect(fake.row.errorMessage).toBeNull();
  });

  it("missing row: not claimed, no throw", async () => {
    const fake = makeFakeDb({});
    const claim = await claimResource(fake.db, "someone-else", "money_logs", NOW);
    expect(claim.claimed).toBe(false);
    expect(claim.state).toBeNull();
  });
});
