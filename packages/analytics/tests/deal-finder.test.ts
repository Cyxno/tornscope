import { describe, expect, it } from "vitest";
import {
  classifyLiquidity,
  selectOpportunityAlerts,
  summarizeDealObservations,
} from "../src/deal-finder.js";

/**
 * Scanner gates / scoring / liquidity (2.14.2). The honesty invariants:
 * thin or stale history can never produce a score; the three axes stay
 * separate; missing liquidity evidence scores low, never high.
 */
const NOW = 1_800_000_000;
const DAY = 86_400;
const pts = (series: readonly (readonly [daysAgo: number, price: number])[]) =>
  series.map(([d, price]) => ({ t: NOW - Math.round(d * DAY), price }));

const strongSeries = pts([
  [29, 1000], [27, 1020], [25, 990], [23, 1010], [21, 1005], [19, 995], [17, 1000], [15, 1015],
  [13, 985], [11, 1000], [9, 1010], [7, 990], [5, 1000], [3, 1005], [1, 995], [0, 1000],
]);

describe("summarizeDealObservations gates", () => {
  it("empty history ⇒ unavailable, gated out, score null", () => {
    const s = summarizeDealObservations({ points: [], currentPrice: 800, nowSec: NOW });
    expect(s.gatesPassed).toBe(false);
    expect(s.opportunityScore).toBeNull();
    expect(s.dataConfidence).toBe("unavailable");
    expect(s.liquidityTier).toBe("unknown");
    expect(s.gateReasons).toContain("insufficient_observations");
    expect(s.gateReasons).toContain("no_reference_price");
    expect(s.gateReasons).toContain("stale_observation");
  });

  it("six observations fail the ≥7 gate even when fresh and cheap", () => {
    const s = summarizeDealObservations({
      points: pts([[5, 1000], [4, 1000], [3, 1000], [2, 1000], [1, 1000], [0, 1000]]),
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(s.gatesPassed).toBe(false);
    expect(s.opportunityScore).toBeNull();
    expect(s.gateReasons).toEqual(["insufficient_observations"]);
    expect(s.dataConfidence).toBe("partial");
  });

  it("stale last observation (>48h) gates out regardless of count", () => {
    const s = summarizeDealObservations({
      points: pts([[10, 1000], [9, 1000], [8, 1000], [7, 1000], [6, 1000], [5, 1000], [4, 1000], [3, 1000]]),
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(s.gatesPassed).toBe(false);
    expect(s.gateReasons).toContain("stale_observation");
  });

  it("unpriced current (null/0) gates out with no_current_price", () => {
    for (const currentPrice of [null, 0] as const) {
      const s = summarizeDealObservations({ points: strongSeries, currentPrice, nowSec: NOW });
      expect(s.gatesPassed).toBe(false);
      expect(s.gateReasons).toContain("no_current_price");
      expect(s.currentPrice).toBeNull();
      expect(s.deviationPct).toBeNull();
    }
  });

  it("strong series + dip ⇒ gates pass, score itemised, axes separate", () => {
    const s = summarizeDealObservations({ points: strongSeries, currentPrice: 800, nowSec: NOW });
    expect(s.gatesPassed).toBe(true);
    expect(s.median30d).toBe(1000);
    expect(s.deviationPct).toBe(-20);
    // theoretical: sell at median 1000, buy 800, 5% fee → net 150 (+18.75%)
    expect(s.theoreticalNetPerUnit).toBe(150);
    expect(s.theoreticalNetPct).toBe(18.75);
    expect(s.opportunityScore).not.toBeNull();
    const factors = Object.fromEntries(s.scoreFactors.map((f) => [f.key, f.points]));
    expect(factors.deviation).toBe(24); // 20/25 × 30
    expect(factors.margin).toBe(23); // 18.75/20 × 25 = 23.44 → 23
    expect(factors.confidence).toBe(15);
    expect(factors.freshness).toBe(10);
    expect(s.scoreFactors.reduce((sum, f) => sum + f.points, 0)).toBe(s.opportunityScore);
    expect(s.scoreFactors.map((f) => f.max)).toEqual([30, 25, 15, 10, 10, 10]);
    expect(s.dataConfidence).toBe("complete");
    expect(s.liquidityTier).toBe("moderate"); // 16 pts, coverage 16/30 <80%
    expect(s.signals).toContain("below_30d_range");
  });

  it("above-median price scores zero deviation/margin points (not a deal)", () => {
    const s = summarizeDealObservations({ points: strongSeries, currentPrice: 1500, nowSec: NOW });
    expect(s.deviationPct).toBe(50);
    const factors = Object.fromEntries(s.scoreFactors.map((f) => [f.key, f.points]));
    expect(factors.deviation).toBe(0);
    expect(factors.margin).toBe(0);
    expect(s.signals).toContain("above_30d_range");
  });

  it("median of even count rounds the midpoint; volatility is population CV", () => {
    const s = summarizeDealObservations({
      points: pts([[6, 100], [5, 200], [4, 300], [3, 400], [2, 500], [1, 600], [0, 700]]),
      currentPrice: 400,
      nowSec: NOW,
    });
    expect(s.median30d).toBe(400);
    expect(s.volatilityCv30d).toBe(0.5); // stdev 200 / mean 400, exact for this series
  });

  it("sharp 7d drop is a signal, computed only from ≥2 recent points", () => {
    const s = summarizeDealObservations({
      points: pts([[20, 1000], [15, 1000], [12, 1000], [9, 1000], [7, 1000], [6, 1000], [2, 1000], [0, 800]]),
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(s.change7dPct).toBe(-20);
    expect(s.signals).toContain("sharp_7d_drop");
  });
});

describe("classifyLiquidity", () => {
  const base = { points30d: 16, distinctDays30d: 16, ageSeconds: 3600, volatilityCv30d: 0.2 };
  it("unknown: too few points or very stale", () => {
    expect(classifyLiquidity({ ...base, points30d: 2 })).toBe("unknown");
    expect(classifyLiquidity({ ...base, ageSeconds: 8 * DAY })).toBe("unknown");
    expect(classifyLiquidity({ ...base, ageSeconds: null })).toBe("unknown");
  });
  it("limited: thin coverage or >48h old", () => {
    expect(classifyLiquidity({ ...base, distinctDays30d: 5 })).toBe("limited");
    expect(classifyLiquidity({ ...base, ageSeconds: 49 * 3600 })).toBe("limited");
  });
  it("moderate: regular fresh evidence", () => {
    expect(classifyLiquidity(base)).toBe("moderate");
  });
  it("strong: dense, fresh, stable evidence", () => {
    expect(classifyLiquidity({ points30d: 25, distinctDays30d: 25, ageSeconds: 3600, volatilityCv30d: 0.1 })).toBe("strong");
    expect(classifyLiquidity({ points30d: 25, distinctDays30d: 25, ageSeconds: 3600, volatilityCv30d: 0.9 })).toBe("moderate");
    expect(classifyLiquidity({ points30d: 25, distinctDays30d: 25, ageSeconds: 3600, volatilityCv30d: null })).toBe("moderate");
  });
});

describe("selectOpportunityAlerts (per-episode dedupe)", () => {
  it("fires once on crossing, stays silent above, re-arms after dropping", () => {
    const first = selectOpportunityAlerts([{ itemId: 1, score: 80 }, { itemId: 2, score: 40 }], 70, {}, 1000);
    expect(first.newlyTriggered).toEqual([{ itemId: 1, score: 80, sinceSec: 1000 }]);
    expect(first.nextEpisodes).toEqual({ "1": 1000 });

    const second = selectOpportunityAlerts([{ itemId: 1, score: 90 }], 70, first.nextEpisodes, 2000);
    expect(second.newlyTriggered).toEqual([]);
    expect(second.nextEpisodes).toEqual({ "1": 1000 });

    const dropped = selectOpportunityAlerts([{ itemId: 1, score: 10 }], 70, second.nextEpisodes, 3000);
    expect(dropped.newlyTriggered).toEqual([]);
    expect(dropped.nextEpisodes).toEqual({});

    const rearmed = selectOpportunityAlerts([{ itemId: 1, score: 75 }], 70, dropped.nextEpisodes, 4000);
    expect(rearmed.newlyTriggered).toEqual([{ itemId: 1, score: 75, sinceSec: 4000 }]);
  });

  it("unscoreable (null) never triggers and clears episodes", () => {
    const r = selectOpportunityAlerts([{ itemId: 9, score: null }], 70, { "9": 500 }, 6000);
    expect(r.newlyTriggered).toEqual([]);
    expect(r.nextEpisodes).toEqual({});
  });
});
