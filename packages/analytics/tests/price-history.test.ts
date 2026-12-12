import { describe, expect, it } from "vitest";
import { priceHistoryWindowStart, summarizePriceHistory } from "../src/trading.js";

/**
 * Market Intelligence (2.14.1) pure history statistics. The honesty rules
 * under test: no points ⇒ unavailable (never fabricated zeros), one point
 * ⇒ incomplete with null change, non-positive prices are not observations.
 */
describe("priceHistoryWindowStart", () => {
  const now = 1_800_000_000;
  it("maps ranges to trailing windows and unbounded for all", () => {
    expect(priceHistoryWindowStart("24h", now)).toBe(now - 86_400);
    expect(priceHistoryWindowStart("7d", now)).toBe(now - 7 * 86_400);
    expect(priceHistoryWindowStart("30d", now)).toBe(now - 30 * 86_400);
    expect(priceHistoryWindowStart("90d", now)).toBe(now - 90 * 86_400);
    expect(priceHistoryWindowStart("all", now)).toBeNull();
  });
});

describe("summarizePriceHistory", () => {
  it("empty input ⇒ unavailable with all-null stats (never zeros)", () => {
    const s = summarizePriceHistory([]);
    expect(s.availability).toBe("unavailable");
    expect(s.coverage).toEqual({ points: 0, from: null, to: null });
    expect(s.stats).toEqual({ first: null, last: null, min: null, max: null, average: null, changeAbs: null, changePct: null });
  });

  it("a single observation ⇒ incomplete, no change reported", () => {
    const s = summarizePriceHistory([{ t: 100, price: 500 }]);
    expect(s.availability).toBe("incomplete");
    expect(s.coverage).toEqual({ points: 1, from: 100, to: 100 });
    expect(s.stats.first).toBe(500);
    expect(s.stats.last).toBe(500);
    expect(s.stats.average).toBe(500);
    expect(s.stats.changeAbs).toBeNull();
    expect(s.stats.changePct).toBeNull();
  });

  it("computes first/last/min/max/average/change over observations", () => {
    const s = summarizePriceHistory([
      { t: 300, price: 9_000 },
      { t: 100, price: 10_000 },
      { t: 200, price: 12_000 },
      { t: 400, price: 11_000 },
    ]);
    expect(s.availability).toBe("ok");
    expect(s.coverage).toEqual({ points: 4, from: 100, to: 400 });
    expect(s.stats).toEqual({
      first: 10_000,
      last: 11_000,
      min: 9_000,
      max: 12_000,
      average: 10_500,
      changeAbs: 1_000,
      changePct: 10,
    });
  });

  it("negative movement and 2dp percent rounding", () => {
    const s = summarizePriceHistory([
      { t: 1, price: 12_000 },
      { t: 2, price: 11_000 },
    ]);
    expect(s.stats.changeAbs).toBe(-1_000);
    expect(s.stats.changePct).toBe(-8.33);
  });

  it("average rounds to whole dollars", () => {
    const s = summarizePriceHistory([
      { t: 1, price: 100 },
      { t: 2, price: 101 },
    ]);
    expect(s.stats.average).toBe(101); // 100.5 → 101
  });

  it("drops non-positive prices — 0 is never an observation", () => {
    const s = summarizePriceHistory([
      { t: 1, price: 0 },
      { t: 2, price: -50 },
      { t: 3, price: 700 },
      { t: 4, price: Number.NaN },
    ]);
    expect(s.coverage.points).toBe(1);
    expect(s.stats.first).toBe(700);
    expect(s.availability).toBe("incomplete");
  });

  it("duplicate timestamps keep the last value", () => {
    const s = summarizePriceHistory([
      { t: 5, price: 100 },
      { t: 5, price: 250 },
      { t: 6, price: 300 },
    ]);
    expect(s.coverage.points).toBe(2);
    expect(s.stats.first).toBe(250);
  });

  it("returns the cleaned series stats were computed over (chart == stats)", () => {
    const s = summarizePriceHistory([
      { t: 3, price: 0 },
      { t: 2, price: 200 },
      { t: 1, price: 100 },
      { t: 2, price: 250 },
      { t: 4, price: -1 },
    ]);
    expect(s.points).toEqual([
      { t: 1, price: 100 },
      { t: 2, price: 250 },
    ]);
    expect(s.coverage.points).toBe(s.points.length);
  });
});
