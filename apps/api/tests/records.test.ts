import { describe, expect, it, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { getPersonalRecords } from "../src/services/records.js";
import { deleteProfile } from "../src/services/me.js";

/**
 * Personal Records (C-02): all-time values from stored history, period
 * slice reuse, Torn-reported high-waters, isolation, empty-profile nulls.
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
      accessLevel: 4,
      accessType: "Full",
      logAccessAvailable: true,
      capabilities: FULL_CAPS,
      validatedAt: new Date(),
    },
  });
  await db.tornAccount.create({ data: { userId: user.id, tornId, name, level: 40, firstSeenAt: new Date(), lastSeenAt: new Date() } });
  return { id: user.id };
}

async function seedHistory(uid: string): Promise<void> {
  const at = (daysAgo: number, hour = 12) => new Date((nowSec - daysAgo * DAY + hour * 3600) * 1000);
  await db.networthSnapshot.createMany({
    data: [
      { userId: uid, capturedAt: at(30), total: 100_000_000n, wallet: 10_000_000n },
      { userId: uid, capturedAt: at(10), total: 300_000_000n, wallet: 40_000_000n },
      { userId: uid, capturedAt: at(0), total: 250_000_000n, wallet: 25_000_000n },
    ],
    skipDuplicates: true,
  });
  await db.moneyEvent.createMany({
    data: [
      { userId: uid, occurredAt: at(20), category: "salary", direction: "income", amount: 1_000_000n, source: "test", sourceRef: `rec:sal-old:${uid}` },
      { userId: uid, occurredAt: at(2), category: "salary", direction: "income", amount: 6_000_000n, source: "test", sourceRef: `rec:sal-new:${uid}` },
      { userId: uid, occurredAt: at(1), category: "bazaar", direction: "income", amount: 50_000_000n, source: "test", sourceRef: `rec:baz:${uid}` },
      { userId: uid, occurredAt: at(3), category: "gym", direction: "expense", amount: -400_000n, source: "test", sourceRef: `rec:gym:${uid}` },
    ],
    skipDuplicates: true,
  });
  await db.drugEvent.createMany({
    data: [
      { userId: uid, occurredAt: at(9), drugName: "Xanax", outcome: "success", source: "test", sourceRef: `rec:drug1:${uid}` },
      { userId: uid, occurredAt: at(8), drugName: "Xanax", outcome: "success", source: "test", sourceRef: `rec:drug2:${uid}` },
      { userId: uid, occurredAt: at(7), drugName: "Xanax", outcome: "overdose", source: "test", sourceRef: `rec:drug3:${uid}` },
      { userId: uid, occurredAt: at(2), drugName: "Xanax", outcome: "success", source: "test", sourceRef: `rec:drug4:${uid}` },
    ],
    skipDuplicates: true,
  });
  await db.personalStatSnapshot.create({
    data: {
      userId: uid,
      capturedAt: at(0, 13),
      stats: {
        battle_stats: { strength: 1, defense: 1, speed: 1, dexterity: 1, total: 4 },
        attacking: { killstreak: { best: 17 }, networth: { largest_mug: 9_876_543 } },
      },
    },
  });
}

suite("personal records (C-02)", () => {
  it("all-time records over stored history; conversions never become income records", async () => {
    const p = await makeProfile("REC-ALL");
    await seedHistory(p.id);
    const r = await getPersonalRecords(p.id, { preset: "30d" });
    expect(r.financial.highestNetWorth?.value).toBe(300_000_000);
    expect(r.financial.highestWalletBalance?.value).toBe(40_000_000);
    expect(r.financial.bestIncomeDay?.value).toBe(6_000_000); // salary day, not the $50M bazaar conversion
    expect(r.financial.largestExpenseDay?.value).toBe(400_000);
    expect(r.financial.highestDailyWealthGrowth?.value).toBe(200_000_000);
    expect(r.streaks.overall.longest).toBe(2);
    expect(r.tornHighWaters.killstreakBest?.value).toBe(17);
    expect(r.tornHighWaters.largestMug?.value).toBe(9_876_543);
    expect(r.financialWindow.kind).toBe("all_time");
    // Period slice (30d default): the $6M day is inside; bazaar still excluded.
    expect(r.periodFinancial?.records.bestIncomeDay?.value).toBe(6_000_000);
  });

  it("empty profile: records null out, streak has no last use (never zeros)", async () => {
    const p = await makeProfile("REC-EMPTY");
    const r = await getPersonalRecords(p.id, { preset: "30d" });
    expect(r.financial.highestNetWorth).toBeNull();
    expect(r.financial.bestIncomeDay).toBeNull();
    expect(r.streaks.overall.lastUseAt).toBeNull();
    expect(r.tornHighWaters.killstreakBest).toBeNull();
    expect(r.financialWindow.from).toBeNull();
  });

  it("isolation: another profile's history never leaks into records", async () => {
    const a = await makeProfile("REC-ISO-A");
    const b = await makeProfile("REC-ISO-B");
    await seedHistory(a.id);
    const rb = await getPersonalRecords(b.id, { preset: "30d" });
    expect(rb.financial.highestNetWorth).toBeNull();
    const ra = await getPersonalRecords(a.id, { preset: "30d" });
    expect(ra.financial.highestNetWorth?.value).toBe(300_000_000);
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
