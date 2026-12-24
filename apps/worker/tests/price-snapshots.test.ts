import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "@tornscope/database";
import {
  PRICE_SNAPSHOT_QUALITY_OBSERVED,
  PRICE_SNAPSHOT_SOURCE,
  applyCatalogPriceSanity,
  isCatalogPriceOutlier,
  parseCatalogCirculation,
  parseCatalogMarketPrice,
  recordCatalogPriceSnapshots,
  selectPriceSnapshotRows,
  utcDayStart,
  type PriceSnapshotDb,
  type PriceSnapshotRow,
} from "../src/sync/priceSnapshots.js";

/**
 * Market Intelligence (2.14.1) collection-engine tests: pure row selection
 * (no DB) + the recording executor against an in-memory fake that honors
 * the same day-window + unique semantics as the real table.
 */
const entry = (itemId: number, marketPrice: bigint | null): CatalogEntry => ({
  itemId,
  name: `Item ${itemId}`,
  type: "Type",
  marketPrice,
});

const AT = new Date("2026-12-12T13:45:30.000Z");

describe("parseCatalogCirculation (2.18.0)", () => {
  it("accepts non-negative safe integers including 0 and rejects junk", () => {
    expect(parseCatalogCirculation(0)).toBe(0n);
    expect(parseCatalogCirculation(42)).toBe(42n);
    expect(parseCatalogCirculation(Number.MAX_SAFE_INTEGER)).toBe(BigInt(Number.MAX_SAFE_INTEGER));
    expect(parseCatalogCirculation(-1)).toBeNull();
    expect(parseCatalogCirculation(1.5)).toBeNull();
    expect(parseCatalogCirculation(Number.NaN)).toBeNull();
    expect(parseCatalogCirculation(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(parseCatalogCirculation("10")).toBeNull();
    expect(parseCatalogCirculation(null)).toBeNull();
  });
});

describe("utcDayStart", () => {
  it("truncates to UTC midnight", () => {
    expect(utcDayStart(AT).toISOString()).toBe("2026-12-12T00:00:00.000Z");
    expect(utcDayStart(new Date("2026-12-12T00:00:00.000Z")).toISOString()).toBe("2026-12-12T00:00:00.000Z");
  });
});

describe("selectPriceSnapshotRows", () => {
  it("keeps only positive prices not already observed today", () => {
    const rows = selectPriceSnapshotRows(
      [entry(1, 500n), entry(2, null), entry(3, 0n), entry(4, -9n), entry(5, 700n)],
      AT,
      new Set([5])
    );
    expect(rows).toEqual([
      {
        itemId: 1,
        price: 500n,
        observedAt: AT,
        observedDay: new Date("2026-12-12T00:00:00.000Z"),
        source: PRICE_SNAPSHOT_SOURCE,
        quality: PRICE_SNAPSHOT_QUALITY_OBSERVED,
        circulation: null,
      },
    ]);
  });

  it("carries observed circulation into snapshot rows (2.18.0)", () => {
    const rows = selectPriceSnapshotRows([{ ...entry(1, 500n), circulation: 4321n }], AT, new Set());
    expect(rows[0]!.circulation).toBe(4321n);
  });

  it("duplicate itemIds keep the first positive price once", () => {
    const rows = selectPriceSnapshotRows([entry(1, 100n), entry(1, 200n)], AT, new Set());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.price).toBe(100n);
  });

  it("a leading non-positive duplicate never suppresses a later positive price", () => {
    const rows = selectPriceSnapshotRows([entry(1, 0n), entry(1, null), entry(1, 500n)], AT, new Set());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.price).toBe(500n);
  });

  it("empty payload selects nothing", () => {
    expect(selectPriceSnapshotRows([], AT, new Set())).toEqual([]);
  });
});

/**
 * In-memory fake honoring the real table's day-window read + DB-level
 * (itemId, observedDay) uniqueness — including under "concurrent" writers
 * (two calls whose day-reads both miss still converge on one row).
 */
function fakeDb(seed: PriceSnapshotRow[] = []): { db: PriceSnapshotDb; rows: PriceSnapshotRow[]; chunkSizes: number[] } {
  const rows: PriceSnapshotRow[] = [...seed];
  const chunkSizes: number[] = [];
  return {
    rows,
    chunkSizes,
    db: {
      tornItemPriceSnapshot: {
        async findMany({ where, select }) {
          void select;
          return rows
            .filter(
              (r) =>
                r.observedAt >= where.observedAt.gte &&
                (where.observedAt.lt === undefined || r.observedAt < where.observedAt.lt) &&
                where.itemId.in.includes(r.itemId)
            )
            .map((r) => ({ itemId: r.itemId }));
        },
        async createMany({ data, skipDuplicates }) {
          chunkSizes.push(data.length);
          let count = 0;
          for (const row of data) {
            const dup = rows.some((r) => r.itemId === row.itemId && r.observedDay.getTime() === row.observedDay.getTime());
            if (dup && skipDuplicates) continue;
            rows.push(row);
            count += 1;
          }
          return { count };
        },
      },
    },
  };
}

describe("recordCatalogPriceSnapshots", () => {
  it("inserts one row per positive-priced item and counts the rest", async () => {
    const { db, rows } = fakeDb();
    const result = await recordCatalogPriceSnapshots(db, [entry(1, 500n), entry(2, null), entry(3, 0n)], AT);
    expect(result).toEqual({ inserted: 1, skippedAlreadyObservedToday: 0, skippedNoPositivePrice: 2 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ itemId: 1, price: 500n, source: PRICE_SNAPSHOT_SOURCE });
  });

  it("is idempotent within the day: a second sync (other user) inserts nothing", async () => {
    const { db, rows } = fakeDb();
    await recordCatalogPriceSnapshots(db, [entry(1, 500n)], AT);
    const later = new Date("2026-12-12T23:59:00.000Z");
    const again = await recordCatalogPriceSnapshots(db, [entry(1, 999n)], later);
    expect(again.inserted).toBe(0);
    expect(again.skippedAlreadyObservedToday).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.price).toBe(500n); // first observation of the day wins
  });

  it("a row from yesterday does not block today", async () => {
    const yesterday = new Date("2026-12-11T10:00:00.000Z");
    const { db, rows } = fakeDb([
      { itemId: 1, price: 400n, observedAt: yesterday, observedDay: utcDayStart(yesterday), source: PRICE_SNAPSHOT_SOURCE, quality: "observed" },
    ]);
    const result = await recordCatalogPriceSnapshots(db, [entry(1, 500n)], AT);
    expect(result.inserted).toBe(1);
    expect(rows).toHaveLength(2);
  });

  // AUD-47/C-15: a FUTURE-dated row must not count as "already observed
  // today" — the day window needs an upper bound, otherwise one skewed/
  // backfilled future row suppresses today's real observation for that item.
  it("a future-dated row does NOT block today (upper-bounded day window)", async () => {
    const tomorrow = new Date("2026-12-13T10:00:00.000Z");
    const { db, rows } = fakeDb([
      { itemId: 1, price: 400n, observedAt: tomorrow, observedDay: utcDayStart(tomorrow), source: PRICE_SNAPSHOT_SOURCE, quality: "observed" },
    ]);
    const result = await recordCatalogPriceSnapshots(db, [entry(1, 500n)], AT);
    expect(result.inserted).toBe(1);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ itemId: 1, price: 500n, observedDay: utcDayStart(AT) });
  });

  it("DB day-uniqueness converges even when both writers miss the day-read", async () => {
    const { db, rows } = fakeDb();
    const [a, b] = await Promise.all([
      recordCatalogPriceSnapshots(db, [entry(1, 500n)], new Date("2026-12-12T01:00:00.000Z")),
      recordCatalogPriceSnapshots(db, [entry(1, 600n)], new Date("2026-12-12T02:00:00.000Z")),
    ]);
    expect(a.inserted + b.inserted).toBe(1);
    expect(rows).toHaveLength(1);
  });

  it("writes in 400-row chunks", async () => {
    const { db, chunkSizes } = fakeDb();
    const many = Array.from({ length: 401 }, (_, i) => entry(i + 1, 100n));
    const result = await recordCatalogPriceSnapshots(db, many, AT);
    expect(result.inserted).toBe(401);
    expect(chunkSizes).toEqual([400, 1]);
  });

  it("empty payload touches nothing (no day query)", async () => {
    const { db, rows } = fakeDb();
    const result = await recordCatalogPriceSnapshots(db, [], AT);
    expect(result).toEqual({ inserted: 0, skippedAlreadyObservedToday: 0, skippedNoPositivePrice: 0 });
    expect(rows).toHaveLength(0);
  });
});

describe("AUD-47 write-side catalog price sanity (2.17.0)", () => {
  it("outlier band is strict >10x / <0.1x against the STORED catalog price only", () => {
    expect(isCatalogPriceOutlier(10_000n, 1_000n)).toBe(false); // exactly 10x writes
    expect(isCatalogPriceOutlier(10_001n, 1_000n)).toBe(true);
    expect(isCatalogPriceOutlier(100n, 1_000n)).toBe(false); // exactly 0.1x writes
    expect(isCatalogPriceOutlier(99n, 1_000n)).toBe(true);
    expect(isCatalogPriceOutlier(1_500n, 1_000n)).toBe(false); // normal move
    expect(isCatalogPriceOutlier(null, 1_000n)).toBe(false);
    expect(isCatalogPriceOutlier(5n, null)).toBe(false); // no stored price
    expect(isCatalogPriceOutlier(5n, undefined)).toBe(false); // first price ever
    expect(isCatalogPriceOutlier(5n, 0n)).toBe(false); // stored 0 = no usable price
  });

  it("glitch jump: catalog entry becomes unknown (stored price preserved by COALESCE) but the RAW snapshot evidence is unchanged", async () => {
    const raw = [entry(1, 100_000n), entry(2, 1_200n), entry(3, 50n)];
    const stored = new Map([
      [1, 1_000n],
      [2, 1_000n],
    ]);
    const sanitized = applyCatalogPriceSanity(raw, stored);
    // Item 1: 100x glitch held as unknown for the catalog. Item 2: normal
    // move writes through. Item 3: first price (no stored) writes through.
    expect(sanitized.map((e) => e.marketPrice)).toEqual([null, 1_200n, 50n]);
    // Snapshot evidence records the RAW payload, glitch included.
    const { db, rows } = fakeDb();
    const result = await recordCatalogPriceSnapshots(db, raw, AT);
    expect(result.inserted).toBe(3);
    expect(rows.find((r) => r.itemId === 1)?.price).toBe(100_000n);
    // And the raw input was not mutated by the sanity pass.
    expect(raw[0]!.marketPrice).toBe(100_000n);
  });

  it("legitimate regime jump recovers ONE sync late, corroborated by the previous raw snapshot", () => {
    const raw = [entry(1, 100_000n)];
    const stored = new Map([[1, 1_000n]]);
    // First jump sync: no corroborating snapshot yet → held.
    expect(applyCatalogPriceSanity(raw, stored)[0]!.marketPrice).toBeNull();
    // Next sync: yesterday's snapshot recorded the raw jump price, which
    // corroborates the new regime (within the same 10x band) → writes.
    const corroborating = new Map([[1, 99_000n]]);
    expect(applyCatalogPriceSanity(raw, stored, corroborating)[0]!.marketPrice).toBe(100_000n);
    // A snapshot that does NOT corroborate (still near the old price)
    // does not release the hold.
    const stale = new Map([[1, 1_100n]]);
    expect(applyCatalogPriceSanity(raw, stored, stale)[0]!.marketPrice).toBeNull();
  });

  it("downward glitch (<0.1x stored) is likewise held for the catalog only", () => {
    const raw = [entry(1, 5n)];
    const stored = new Map([[1, 1_000n]]);
    expect(applyCatalogPriceSanity(raw, stored)[0]!.marketPrice).toBeNull();
    expect(raw[0]!.marketPrice).toBe(5n);
  });
});

describe("parseCatalogMarketPrice (2.15.2 writer integrity)", () => {
  it("accepts positive integers within safe range", () => {
    expect(parseCatalogMarketPrice(1)).toBe(1n);
    expect(parseCatalogMarketPrice(850_000)).toBe(850_000n);
    expect(parseCatalogMarketPrice(Number.MAX_SAFE_INTEGER)).toBe(BigInt(Number.MAX_SAFE_INTEGER));
  });

  it("rejects zero and negatives as no-usable-price", () => {
    expect(parseCatalogMarketPrice(0)).toBeNull();
    expect(parseCatalogMarketPrice(-5)).toBeNull();
  });

  it("rejects fractional, non-finite and oversized values without rounding", () => {
    expect(parseCatalogMarketPrice(12.5)).toBeNull();
    expect(parseCatalogMarketPrice(Number.NaN)).toBeNull();
    expect(parseCatalogMarketPrice(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseCatalogMarketPrice(Number.MAX_SAFE_INTEGER + 2)).toBeNull();
  });

  it("rejects missing and non-number input", () => {
    expect(parseCatalogMarketPrice(null)).toBeNull();
    expect(parseCatalogMarketPrice(undefined)).toBeNull();
    expect(parseCatalogMarketPrice("1000")).toBeNull();
    expect(parseCatalogMarketPrice({})).toBeNull();
  });
});
