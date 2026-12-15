import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 2.13.3 regression coverage for the canonical goals/OC producers
 * (apps/worker/src/notifications/goals.ts) — previously ZERO direct tests.
 *
 *  - Goal achievement must NOT be consumed while its toggle is off: the
 *    goal stays active so opting in later still delivers the notification
 *    (before 2.13.3 the status flipped unconditionally and only ACTIVE
 *    goals are ever queried again).
 *  - OC-soon body states minute-honest remaining time (a 20-minute OC
 *    must not read "in about 1h").
 *
 * DB + ingest + view derivation are mocked at the module seams the
 * producer itself uses; the registry/labels under test are the real ones.
 */

const NOW = 1_800_000_000;

const { ingestMock, goalFindMany, goalUpdateMany, ocFindMany, accountFindUnique } = vi.hoisted(() => ({
  ingestMock: vi.fn(async () => "created" as const),
  goalFindMany: vi.fn(),
  goalUpdateMany: vi.fn(async () => ({ count: 1 })),
  ocFindMany: vi.fn(),
  accountFindUnique: vi.fn(),
}));

vi.mock("@tornscope/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tornscope/database")>();
  return {
    ...actual,
    getGoalFacts: async () => ({}),
    getPrismaClient: () => ({
      goal: { findMany: goalFindMany, updateMany: goalUpdateMany },
      tornAccount: { findUnique: accountFindUnique },
      organizedCrime: { findMany: ocFindMany },
    }),
  };
});

vi.mock("@tornscope/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tornscope/analytics")>();
  return {
    ...actual,
    // Pretend every goal is at/above target; the producer logic under test
    // (toggle gating + status flipping) is what matters here.
    buildGoalView: () => ({ currentValue: 100, progress: 1 }),
  };
});

// AUD-37 (2.17.0): goals.ts now imports ingest from ingest.ts (cycle
// broken) — mock that seam. The IngestContext type below still comes
// from engine.js, proving the compatibility re-export works.
vi.mock("../src/notifications/ingest.js", () => ({
  ingest: ingestMock,
}));

import { evaluateGoalsProducer, evaluateOcProducer } from "../src/notifications/goals.js";
import type { IngestContext } from "../src/notifications/engine.js";

function ctx(over: Partial<IngestContext> = {}): IngestContext {
  return {
    userId: "u1",
    timezone: "UTC",
    toggles: {},
    sensitiveDetails: false,
    quiet: { startMin: null, endMin: null, bypassCritical: true },
    enabledAtSec: NOW - 3600,
    capabilities: {},
    config: {
      nearFullThreshold: 135, cashThreshold: 1, networthThreshold: 1, summaryTimeMin: 480,
      ocSoonMinutes: 720, travelPreMin: 2, drugPreMin: 2, boosterPreMin: 0, medicalPreMin: 0,
      ocPreMin: 5, bankPreMin: 10,
    },
    ...over,
  } as IngestContext;
}

const reachedGoalRow = {
  id: "goal-1",
  metric: "networth",
  target: 100,
  note: null,
  createdAt: new Date((NOW - 86400) * 1000),
  targetDate: null,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW * 1000));
  ingestMock.mockClear();
  goalUpdateMany.mockClear();
  goalFindMany.mockResolvedValue([reachedGoalRow]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("evaluateGoalsProducer — achievement toggle gating (2.13.3)", () => {
  it("toggle OFF: goal is NOT flipped to achieved and nothing is ingested", async () => {
    await evaluateGoalsProducer(ctx({ toggles: { goal_achieved: false, goal_milestone: false } }), null, async () => undefined);
    expect(ingestMock).not.toHaveBeenCalled();
    expect(goalUpdateMany).not.toHaveBeenCalled();
  });

  it("toggle ON: ingests goal_achieved once and flips the status", async () => {
    await evaluateGoalsProducer(ctx({ toggles: { goal_achieved: true, goal_milestone: false } }), null, async () => undefined);
    expect(ingestMock).toHaveBeenCalledTimes(1);
    expect(ingestMock.mock.calls[0]![1]).toMatchObject({ type: "goal_achieved", dedupeKey: "goal:achieved:goal-1" });
    expect(goalUpdateMany).toHaveBeenCalledTimes(1);
  });
});

describe("evaluateOcProducer — minute-honest remaining time (2.13.3)", () => {
  beforeEach(() => {
    accountFindUnique.mockResolvedValue({ tornId: 777 });
    ocFindMany.mockResolvedValue([
      { ocId: 5, name: "Bank Job", readyAt: new Date((NOW + 20 * 60) * 1000), slots: [{ user: { id: 777 } }] },
    ]);
  });

  it("a 20-minute OC reads 'about 20 minutes', never 'about 1h'", async () => {
    await evaluateOcProducer(ctx({ toggles: { oc_ready_soon: true } }), null, async () => undefined);
    expect(ingestMock).toHaveBeenCalledTimes(1);
    expect(ingestMock.mock.calls[0]![1]).toMatchObject({
      type: "oc_ready_soon",
      title: "OC almost ready: Bank Job",
      body: "Your organized crime becomes ready in about 20 minutes.",
    });
  });

  it("stays silent when the toggle is off (no ingest, no announcement consumed)", async () => {
    const patches: unknown[] = [];
    await evaluateOcProducer(ctx({ toggles: { oc_ready_soon: false } }), null, async (p) => { patches.push(p); });
    expect(ingestMock).not.toHaveBeenCalled();
  });
});
