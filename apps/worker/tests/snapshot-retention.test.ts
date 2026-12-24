import { describe, expect, it, afterAll } from "vitest";
import { getPrismaClient } from "@tornscope/database";
import {
  cleanupSnapshotRetention,
  resolveSnapshotRetentionDays,
  SNAPSHOT_CLAIM_RETENTION_DAYS,
  SNAPSHOT_RETENTION_DEFAULT_DAYS,
} from "../src/maintenance.js";

/**
 * AUD-22 (J-6): TornItemPriceSnapshot retention + snapshot_ensure claim
 * cleanup. Conservative by construction: rows older than the retention
 * window are deleted in batches EXCEPT each item's newest observation
 * overall (preserves lastObserved/_max semantics for stale items that
 * the deal finder gates on). Pure env-resolution tests need no DB; the
 * integration cases run against TEST_DATABASE_URL when present.
 */
const DAY_MS = 86_400_000;

describe("snapshot retention policy (pure)", () => {
  it("default is a generous 2 years; min clamp stays above the 30d deal window", () => {
    expect(SNAPSHOT_RETENTION_DEFAULT_DAYS).toBe(730);
    expect(resolveSnapshotRetentionDays(undefined)).toBe(730);
    expect(resolveSnapshotRetentionDays("")).toBe(730);
    expect(resolveSnapshotRetentionDays("not-a-number")).toBe(730);
    expect(resolveSnapshotRetentionDays("400")).toBe(400);
    // Below the safe floor → clamped (never under the deal-finder window).
    expect(resolveSnapshotRetentionDays("10")).toBe(90);
    expect(resolveSnapshotRetentionDays("999999")).toBe(3650);
  });

  it("claim retention is 90 days", () => {
    expect(SNAPSHOT_CLAIM_RETENTION_DAYS).toBe(90);
  });
});

const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();
const ITEM_A = 989_001;
const ITEM_B = 989_002;
const UNRELATED_ITEM = 989_003;
const now = new Date();
const daysAgo = (d: number) => new Date(now.getTime() - d * DAY_MS);
const dayOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

async function seedSnap(itemId: number, observedAt: Date, price: bigint) {
  await db.tornItemPriceSnapshot.upsert({
    where: { itemId_observedDay: { itemId, observedDay: dayOf(observedAt) } },
    create: { itemId, price, observedAt, observedDay: dayOf(observedAt), source: "torn_items_market_price" },
    update: { price, observedAt },
  });
}

afterAll(async () => {
  if (!dbUrl) return;
  await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { in: [ITEM_A, ITEM_B, UNRELATED_ITEM] } } }).catch(() => undefined);
  await db.appSetting.deleteMany({ where: { key: { startsWith: "snapshot_ensure:2099" } } }).catch(() => undefined);
});

suite("snapshot retention cleanup (DB)", () => {
  it("deletes out-of-window rows in batches but keeps each item's newest observation", async () => {
    await db.tornItemPriceSnapshot.deleteMany({ where: { itemId: { in: [ITEM_A, ITEM_B, UNRELATED_ITEM] } } });
    // Item A: two stale rows + one recent. Item B: only stale rows.
    await seedSnap(ITEM_A, daysAgo(200), 100n);
    await seedSnap(ITEM_A, daysAgo(150), 110n);
    await seedSnap(ITEM_A, daysAgo(5), 120n);
    await seedSnap(ITEM_B, daysAgo(200), 200n);
    await seedSnap(ITEM_B, daysAgo(150), 210n);
    // 2.18.9: another suite's stale row must survive a scoped fixture cleanup.
    await seedSnap(UNRELATED_ITEM, daysAgo(200), 300n);

    const scope = { retentionDays: 90, nowMs: now.getTime(), snapshotItemIds: [ITEM_A, ITEM_B], claimKeys: [] };
    const result = await cleanupSnapshotRetention(db, scope);
    // A loses 2 stale rows; B loses its older row but KEEPS its newest
    // (150d) observation so lastObserved/_max semantics survive.
    expect(result.snapshotsDeleted).toBe(3);
    const aRows = await db.tornItemPriceSnapshot.findMany({ where: { itemId: ITEM_A }, orderBy: { observedAt: "asc" }, select: { price: true } });
    expect(aRows.map((r) => r.price)).toEqual([120n]);
    const bRows = await db.tornItemPriceSnapshot.findMany({ where: { itemId: ITEM_B }, select: { price: true } });
    expect(bRows.map((r) => r.price)).toEqual([210n]);
    const unrelatedRows = await db.tornItemPriceSnapshot.findMany({ where: { itemId: UNRELATED_ITEM }, select: { price: true } });
    expect(unrelatedRows.map((r) => r.price)).toEqual([300n]);

    // Second run is a no-op.
    const again = await cleanupSnapshotRetention(db, scope);
    expect(again.snapshotsDeleted).toBe(0);
  });

  it("cleans up old snapshot_ensure claim rows, keeps recent ones", async () => {
    const oldKey = "snapshot_ensure:2099-01-01";
    const freshKey = "snapshot_ensure:2099-06-01";
    // 2.18.6: snapshot-trigger-db now cleans only its own fixed 2088 claim
    // key, so it cannot delete these 2099 fixtures; this small retry loop
    // remains harmless insurance against any other shared-DB race.
    let cleaned = false;
    for (let attempt = 0; attempt < 25 && !cleaned; attempt += 1) {
      for (const key of [oldKey, freshKey]) {
        await db.appSetting.upsert({
          where: { userId_key: { userId: "", key } },
          create: { userId: "", key, value: { state: "done", attemptId: "x", updatedAt: now.toISOString() } },
          update: { value: { state: "done", attemptId: "x", updatedAt: now.toISOString() } },
        });
      }
      // Backdate the old claim well beyond the 90d claim retention.
      await db.$executeRaw`UPDATE "AppSetting" SET "updatedAt" = ${daysAgo(200)} WHERE "userId" = '' AND "key" = ${oldKey}`;
      const result = await cleanupSnapshotRetention(db, {
        retentionDays: 90,
        nowMs: now.getTime(),
        snapshotItemIds: [],
        claimKeys: [oldKey, freshKey],
      });
      const freshSurvives = (await db.appSetting.findUnique({ where: { userId_key: { userId: "", key: freshKey } } })) !== null;
      cleaned = result.claimsDeleted >= 1 && freshSurvives;
    }
    expect(cleaned).toBe(true);
    expect(await db.appSetting.findUnique({ where: { userId_key: { userId: "", key: oldKey } } })).toBeNull();
  });
});
