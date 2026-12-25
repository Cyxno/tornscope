import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { getPrismaClient, upsertCatalogEntries } from "../src/index.js";

/**
 * Item-valuation integrity:
 * - the TornItemCatalog is GLOBAL (shared by every profile), so the demo
 *   seed must never write to it — a demo fixture price (Xanax $45k) once
 *   overwrote the real market price for ALL production analytics;
 * - a catalog upsert with a missing price must never wipe a stored price
 *   (COALESCE guard).
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;

const db = getPrismaClient();

const TEST_ITEM = 9_999_001;
const TZ_ITEM = 9_999_002;

beforeAll(async () => {
  // Start from a known price.
  await upsertCatalogEntries(db, [{ itemId: TEST_ITEM, name: "Valuation Test Item", type: "Other", marketPrice: BigInt(850_000) }]);
});

afterAll(async () => {
  if (dbUrl) {
    await db.tornItemCatalog.deleteMany({ where: { itemId: { in: [TEST_ITEM, TZ_ITEM] } } }).catch(() => undefined);
    await db.$disconnect();
  }
});

suite("catalog price integrity", () => {
  it("a null source price never wipes a stored market price", async () => {
    await upsertCatalogEntries(db, [{ itemId: TEST_ITEM, name: "Valuation Test Item", type: "Other", marketPrice: null }]);
    const row = await db.tornItemCatalog.findUnique({ where: { itemId: TEST_ITEM } });
    expect(row?.marketPrice).toBe(850_000n);
  });

  it("2.15.2: a zero or negative source price never wipes a stored market price", async () => {
    await upsertCatalogEntries(db, [{ itemId: TEST_ITEM, name: "Valuation Test Item", type: "Other", marketPrice: BigInt(850_000) }]);
    await upsertCatalogEntries(db, [{ itemId: TEST_ITEM, name: "Valuation Test Item", type: "Other", marketPrice: 0n }]);
    let row = await db.tornItemCatalog.findUnique({ where: { itemId: TEST_ITEM } });
    expect(row?.marketPrice).toBe(850_000n);
    await upsertCatalogEntries(db, [{ itemId: TEST_ITEM, name: "Valuation Test Item", type: "Other", marketPrice: -5n }]);
    row = await db.tornItemCatalog.findUnique({ where: { itemId: TEST_ITEM } });
    expect(row?.marketPrice).toBe(850_000n);
  });

  it("a fresh source price replaces the stored one and bumps freshness", async () => {
    const before = await db.tornItemCatalog.findUnique({ where: { itemId: TEST_ITEM } });
    await new Promise((r) => setTimeout(r, 20));
    await upsertCatalogEntries(db, [{ itemId: TEST_ITEM, name: "Valuation Test Item", type: "Other", marketPrice: BigInt(900_000) }]);
    const after = await db.tornItemCatalog.findUnique({ where: { itemId: TEST_ITEM } });
    expect(after?.marketPrice).toBe(900_000n);
    expect(after!.updatedAt.getTime()).toBeGreaterThanOrEqual(before!.updatedAt.getTime());
  });

  it("2.18.6: writes UTC updatedAt even on a non-UTC PostgreSQL session timezone", async () => {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'Europe/Amsterdam'");
      const before = Date.now();
      await upsertCatalogEntries(tx, [
        { itemId: TZ_ITEM, name: "Timezone Test Item", type: "Other", marketPrice: BigInt(123_456) },
      ]);
      const row = await tx.tornItemCatalog.findUnique({ where: { itemId: TZ_ITEM } });
      const after = Date.now();
      expect(row).not.toBeNull();
      // Pre-2.18.6 raw `now()` stored Amsterdam local wall time into a
      // timestamp-without-time-zone column, so Prisma read it up to +1/+2h
      // in the future. UTC wall time stays within the insert window.
      expect(row!.updatedAt.getTime()).toBeGreaterThanOrEqual(before - 5_000);
      expect(row!.updatedAt.getTime()).toBeLessThanOrEqual(after + 5_000);
      await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'Europe/Amsterdam'");
      const beforeUpdate = Date.now();
      await upsertCatalogEntries(tx, [
        { itemId: TZ_ITEM, name: "Timezone Test Item", type: "Other", marketPrice: BigInt(123_457) },
      ]);
      const updated = await tx.tornItemCatalog.findUnique({ where: { itemId: TZ_ITEM } });
      const afterUpdate = Date.now();
      expect(updated!.marketPrice).toBe(123_457n);
      expect(updated!.updatedAt.getTime()).toBeGreaterThanOrEqual(beforeUpdate - 5_000);
      expect(updated!.updatedAt.getTime()).toBeLessThanOrEqual(afterUpdate + 5_000);
    });
    await db.tornItemCatalog.deleteMany({ where: { itemId: TZ_ITEM } });
  });

  it("the demo seed never writes to the shared catalog (source-level guard)", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const seedSource = readFileSync(fileURLToPath(new URL("../src/seed/demo.ts", import.meta.url)), "utf8");
    expect(seedSource).not.toMatch(/upsertCatalogEntries\s*\(/);
    expect(seedSource).toContain("ISOLATION");
  });
});
