import { describe, expect, it, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { getDashboard } from "../src/services/dashboard.js";
import { deleteProfile } from "../src/services/me.js";

/**
 * Dashboard compare (B-01) + no-compare equivalence. DB-backed (skips
 * without TEST_DATABASE_URL, like the economy suite). Core rules:
 * widening the money fetch must not change any current-window figure,
 * and a baseline without snapshots reports unavailable — never zero.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();

const FULL_CAPS = {
  canReadUserBasic: true, canReadUserBars: true, canReadUserCooldowns: true, canReadUserEducation: true,
  canReadUserTravel: true, canReadUserMoney: true, canReadUserLogs: true, canReadUserAttacks: true,
  canReadUserNetworth: true, canReadUserEvents: true, canReadUserPersonalStats: true,
  canReadFactionBasic: false, canReadFactionMembers: false, canReadFactionRankedWars: false,
  canReadFactionChains: false, canReadFactionCrimes: false, canReadFactionArmoryNews: false,
  canReadFactionBalance: false, canReadFactionLogs: false,
};

const DAY = 86_400;
const nowSec = Math.floor(Date.now() / 1000);
const dayStart = Math.floor(nowSec / DAY) * DAY - DAY; // UTC midnight, yesterday
const range = { preset: "custom" as const, from: dayStart, to: dayStart + DAY };
const cleanupIds: string[] = [];

async function makeProfile(name: string): Promise<{ id: string }> {
  const tornId = 2_100_000_000 + Math.floor(Math.random() * 40_000_000);
  const user = await db.user.create({ data: { displayName: name, role: "user", timezone: "UTC" } });
  cleanupIds.push(user.id);
  await db.apiCredential.create({
    data: {
      userId: user.id,
      encryptedKey: randomBytes(16).toString("hex"),
      iv: randomBytes(8).toString("hex"),
      authTag: randomBytes(8).toString("hex"),
      keyPreview: "TEST",
      accessLevel: 3,
      accessType: "Limited",
      logAccessAvailable: true,
      capabilities: FULL_CAPS,
      validatedAt: new Date(),
    },
  });
  await db.tornAccount.create({ data: { userId: user.id, tornId, name, level: 40, firstSeenAt: new Date(), lastSeenAt: new Date() } });
  await db.syncState.upsert({
    where: { userId_resource: { userId: user.id, resource: "money_logs" } },
    create: {
      userId: user.id,
      resource: "money_logs",
      status: "idle",
      recordsCollected: 1000,
      stopReason: "history_boundary_reached",
      sourceEarliestAt: BigInt(dayStart - 60 * DAY),
      lastSuccessAt: new Date((nowSec - 300) * 1000),
      lastAttemptAt: new Date((nowSec - 300) * 1000),
      frequencySeconds: 600,
      nextRunAt: new Date((nowSec + 3600) * 1000),
    },
    update: { status: "idle" },
  });
  return { id: user.id };
}

async function seedSalaries(uid: string): Promise<void> {
  await db.moneyEvent.createMany({
    data: [
      {
        userId: uid, occurredAt: new Date((dayStart + 3600) * 1000), category: "salary",
        direction: "income", amount: 1_000_000n, source: "test", sourceRef: `dash:cur:${uid}`,
      },
      {
        userId: uid, occurredAt: new Date((dayStart - DAY + 3600) * 1000), category: "salary",
        direction: "income", amount: 400_000n, source: "test", sourceRef: `dash:prev:${uid}`,
      },
    ],
    skipDuplicates: true,
  });
}

suite("dashboard compare (B-01)", () => {
  it("without compare: no block, current figures from the selected range only", async () => {
    const p = await makeProfile("DASH-OFF");
    await seedSalaries(p.id);
    const s = await getDashboard(p.id, range);
    expect(s.compare).toBeUndefined();
    expect(s.income.value).toBe(1_000_000);
  });

  it("with compare=prev: baseline window + deltas; current figures unchanged", async () => {
    const p = await makeProfile("DASH-ON");
    await seedSalaries(p.id);
    const off = await getDashboard(p.id, range);
    const on = await getDashboard(p.id, range, "prev");
    expect(on.income.value).toBe(off.income.value);
    expect(on.expenses.value).toBe(off.expenses.value);
    expect(on.netCashFlow.value).toBe(off.netCashFlow.value);
    // H1 regression: wallet bridge + cash breakdown must not absorb the
    // widened previous-window fetch.
    expect(on.wallet).toEqual(off.wallet);
    expect(on.financial.cashReceived).toEqual(off.financial.cashReceived);
    expect(on.compare).toBeDefined();
    expect(on.compare!.baselineWindow).toEqual({ from: dayStart - DAY - 1, to: dayStart - 1, label: "Previous period" });
    expect(on.compare!.money.trueIncome.current).toBe(1_000_000);
    expect(on.compare!.money.trueIncome.baseline).toBe(400_000);
    expect(on.compare!.money.trueIncome.delta).toBe(600_000);
    expect(on.compare!.cashFlow.totalIncome.baseline).toBe(400_000);
    // No networth snapshots seeded → closing unavailable, never zero.
    expect(on.compare!.networth.closing.coverage).toBe("unavailable");
    expect(on.compare!.networth.closing.delta).toBeNull();
  });

  it("preset=all with compare → baselineWindow null", async () => {
    const p = await makeProfile("DASH-ALL");
    const s = await getDashboard(p.id, { preset: "all" }, "prev");
    expect(s.compare).toBeDefined();
    expect(s.compare!.baselineWindow).toBeNull();
    expect(s.compare!.money.trueIncome.delta).toBeNull();
  });

  it("AUD-08: non-compare path is capped newest-first with analysisTruncated flag", async () => {
    const p = await makeProfile("DASH-CAP");
    // 150 salary rows in range: oldest 50 @ 9999, newest 100 @ 100.
    await db.moneyEvent.createMany({
      data: Array.from({ length: 150 }, (_, i) => ({
        userId: p.id,
        occurredAt: new Date((dayStart + 60 + i * 60) * 1000),
        category: "salary",
        direction: "income",
        amount: i < 50 ? 9999n : 100n,
        source: "test",
        sourceRef: `dash-cap:${p.id}:${i}`,
      })),
      skipDuplicates: true,
    });
    const prevEnv = process.env.DASHBOARD_MAX_MONEY_ROWS;
    process.env.DASHBOARD_MAX_MONEY_ROWS = "100";
    try {
      const s = await getDashboard(p.id, range);
      // Cap keeps the NEWEST 100 rows only: 100 × 100, never the oldest 50.
      expect(s.income.value).toBe(10_000);
      expect(s.analysisTruncated).toBe(true);
      expect(s.income.availability).toBe("incomplete");
    } finally {
      if (prevEnv === undefined) delete process.env.DASHBOARD_MAX_MONEY_ROWS;
      else process.env.DASHBOARD_MAX_MONEY_ROWS = prevEnv;
    }
  });

  it("AUD-08: uncapped normal history reports analysisTruncated=false", async () => {
    const p = await makeProfile("DASH-OK");
    await seedSalaries(p.id);
    const s = await getDashboard(p.id, range);
    expect(s.analysisTruncated).toBe(false);
    expect(s.income.value).toBe(1_000_000);
  });
});

afterAll(async () => {
  for (const id of cleanupIds) {
    try {
      await deleteProfile(id);
    } catch {
      /* already gone */
    }
  }
});
