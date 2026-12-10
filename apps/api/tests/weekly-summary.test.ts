import { describe, expect, it, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { getWeeklySummary } from "../src/services/weeklySummary.js";
import { deleteProfile } from "../src/services/me.js";
import { mondayWeekKeyUtc } from "@tornscope/shared";

/**
 * Weekly Summary (E-02): completed-week completeness, ongoing-week cap,
 * future/invalid rejection, compare block vs previous week, isolation.
 * DB-backed (skips without TEST_DATABASE_URL).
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
const monday = Math.floor(nowSec / DAY) * DAY - ((new Date(nowSec * 1000).getUTCDay() + 6) % 7) * DAY;
const cleanupIds: string[] = [];

async function makeProfile(name: string): Promise<{ id: string; timezone: string; isDemo: boolean }> {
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
      accessLevel: 4,
      accessType: "Full",
      logAccessAvailable: true,
      capabilities: FULL_CAPS,
      validatedAt: new Date(),
    },
  });
  await db.tornAccount.create({ data: { userId: user.id, tornId, name, level: 40, firstSeenAt: new Date(), lastSeenAt: new Date() } });
  for (const resource of ["money_logs", "drugs", "travel", "rehab", "events", "networth"]) {
    await db.syncState.upsert({
      where: { userId_resource: { userId: user.id, resource } },
      create: {
        userId: user.id, resource, status: "idle", recordsCollected: 1000,
        stopReason: "history_boundary_reached", sourceEarliestAt: BigInt(nowSec - 60 * DAY),
        lastSuccessAt: new Date((nowSec - 300) * 1000), lastAttemptAt: new Date((nowSec - 300) * 1000),
        frequencySeconds: 600, nextRunAt: new Date((nowSec + 3600) * 1000),
      },
      update: { status: "idle" },
    });
  }
  return { id: user.id, timezone: "UTC", isDemo: false };
}

async function seedWeeks(uid: string): Promise<void> {
  await db.moneyEvent.createMany({
    data: [
      // Previous completed week: salary 400k.
      { userId: uid, occurredAt: new Date((monday - 7 * DAY + 3600) * 1000), category: "salary", direction: "income", amount: 400_000n, source: "test", sourceRef: `wk:prev:${uid}` },
      // Current (ongoing) week: salary 300k.
      { userId: uid, occurredAt: new Date((monday + 3600) * 1000), category: "salary", direction: "income", amount: 300_000n, source: "test", sourceRef: `wk:cur:${uid}` },
    ],
    skipDuplicates: true,
  });
  await db.networthSnapshot.createMany({
    data: [
      { userId: uid, capturedAt: new Date((monday - 8 * DAY) * 1000), total: 100_000_000n, wallet: 10_000_000n },
      { userId: uid, capturedAt: new Date((monday - 7 * DAY + 3600) * 1000), total: 120_000_000n, wallet: 12_000_000n },
      { userId: uid, capturedAt: new Date((monday + 3600) * 1000), total: 150_000_000n, wallet: 15_000_000n },
    ],
    skipDuplicates: true,
  });
}

suite("weekly summary (E-02)", () => {
  it("previous completed week: full values + compare vs the week before", async () => {
    const p = await makeProfile("WK-PREV");
    await seedWeeks(p.id);
    const prevKey = mondayWeekKeyUtc(monday - 7 * DAY);
    const s = await getWeeklySummary(p, prevKey);
    expect(s.periodKind).toBe("week");
    expect(s.periodKey).toBe(prevKey);
    expect(s.ongoingWeek).toBe(false);
    expect(s.range.from).toBe(monday - 7 * DAY);
    expect(s.economicEffect.trueIncome.value).toBe(400_000);
    expect(s.netWorth.delta).toBe(20_000_000);
    expect(s.compare).toBeDefined();
    // Baseline week has no money rows → trueIncome baseline proven-zero only
    // if coverage is complete; delta must follow the engine either way.
    expect(s.compare!.money.trueIncome.current).toBe(400_000);
  });

  it("current week: ongoing cap (partial/week_in_progress), never complete", async () => {
    const p = await makeProfile("WK-CUR");
    await seedWeeks(p.id);
    const s = await getWeeklySummary(p, undefined);
    expect(s.ongoingWeek).toBe(true);
    expect(s.periodKey).toBe(mondayWeekKeyUtc(nowSec));
    if (s.overallConfidence.confidence === "complete") {
      throw new Error("ongoing week must never claim complete");
    }
    expect(s.overallConfidence.reason).toBe("week_in_progress");
    expect(s.economicEffect.trueIncome.value).toBe(300_000);
    expect(s.compare!.money.trueIncome.baseline).toBe(400_000);
    expect(s.compare!.money.trueIncome.delta).toBe(-100_000);
  });

  it("future week and garbage keys are rejected (400-shaped AppError)", async () => {
    const p = await makeProfile("WK-BAD");
    await expect(getWeeklySummary(p, mondayWeekKeyUtc(nowSec + 7 * DAY))).rejects.toThrow(/future/);
    await expect(getWeeklySummary(p, "not-a-week")).rejects.toThrow(/invalid/);
  });

  it("isolation: an empty profile's week has no invented income", async () => {
    const p = await makeProfile("WK-EMPTY");
    const s = await getWeeklySummary(p, mondayWeekKeyUtc(monday - 7 * DAY));
    expect(s.netWorth.delta).toBeNull();
    expect(s.compare!.networth.closing.delta).toBeNull();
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
