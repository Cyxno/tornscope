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

  /* AUD-47 (C-12/C-13): uniform future cleaning + outlier sanity band. */
  it("AUD-47 future-dated points are discarded when nowSec is supplied (within tolerance kept)", () => {
    const nowSec = 1_800_000_000;
    const s = summarizePriceHistory(
      [
        { t: nowSec - 200, price: 1000 },
        { t: nowSec - 100, price: 1100 },
        { t: nowSec + 299, price: 1200 }, // inside 300s tolerance: kept
        { t: nowSec + 3600, price: 999_999 }, // impossible future: dropped
      ],
      { nowSec }
    );
    expect(s.coverage.points).toBe(3);
    expect(s.stats.last).toBe(1200);
    expect(s.points.some((p) => p.price === 999_999)).toBe(false);
  });

  it("AUD-47 a lone glitch day ($1 vs ~$1000 median) is dropped from stats and series", () => {
    const points = Array.from({ length: 10 }, (_, i) => ({ t: 1000 + i * 100, price: 1000 + i }));
    points.push({ t: 2000, price: 1 });
    const s = summarizePriceHistory(points);
    expect(s.coverage.points).toBe(10);
    expect(s.stats.min).toBe(1000);
    expect(s.points.some((p) => p.price === 1)).toBe(false);
  });

  it("AUD-47 review F4: a genuine regime shift (consecutive new-regime points) is kept, newest included", () => {
    const points = [
      ...Array.from({ length: 6 }, (_, i) => ({ t: 1000 + i * 100, price: 1000 })),
      ...Array.from({ length: 3 }, (_, i) => ({ t: 1600 + i * 100, price: 50 })),
    ];
    const s = summarizePriceHistory(points);
    expect(s.coverage.points).toBe(9);
    expect(s.stats.last).toBe(50);
    expect(s.stats.min).toBe(50);
  });

  it("AUD-47 genuine moves inside the sanity band are kept", () => {
    const points = Array.from({ length: 9 }, (_, i) => ({ t: 1000 + i * 100, price: 1000 }));
    points.push({ t: 2000, price: 3000 });
    const s = summarizePriceHistory(points);
    expect(s.coverage.points).toBe(10);
    expect(s.stats.max).toBe(3000);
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
