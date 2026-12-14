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

  it("gate boundaries: exactly 7 observations and exactly 48h age pass; 48h+1s fails stale", () => {
    const seven: Array<readonly [number, number]> = [[6, 1000], [5, 1000], [4, 1000], [3, 1000], [2, 1000], [1, 1000], [0, 1000]];
    const exact = summarizeDealObservations({ points: pts(seven), currentPrice: 900, nowSec: NOW });
    expect(exact.gatesPassed).toBe(true);

    // Latest point sits exactly 48h ago (2 days), all timestamps distinct.
    const at48h = pts([[13, 1000], [11, 1000], [9, 1000], [7, 1000], [5, 1000], [3, 1000], [2, 1000]]);
    const exact48 = summarizeDealObservations({ points: at48h, currentPrice: 900, nowSec: NOW, lastObservedAt: NOW - 172_800 });
    expect(exact48.gatesPassed).toBe(true);

    const over48 = summarizeDealObservations({ points: at48h, currentPrice: 900, nowSec: NOW, lastObservedAt: NOW - 172_801 });
    expect(over48.gatesPassed).toBe(false);
    expect(over48.gateReasons).toContain("stale_observation");
  });

  it("absurd catalog magnitudes degrade theoreticals to null instead of throwing (scanner resilience)", () => {
    const MAX = Number.MAX_SAFE_INTEGER;
    const s = summarizeDealObservations({ points: strongSeries, currentPrice: MAX, nowSec: NOW });
    // median is 1000, current is astronomically above it: deviation is
    // computable, but the theoretical calc at these magnitudes would
    // overflow → nulls, and — critically — no throw.
    expect(s.theoreticalNetPerUnit).toBeNull();
    const s2 = summarizeDealObservations({ points: pts([[5, MAX], [4, MAX], [3, MAX], [2, MAX], [1, MAX], [0, MAX]]), currentPrice: MAX, nowSec: NOW });
    expect(s2.theoreticalNetPerUnit).toBeNull();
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

describe("2.15.2 scoring integrity", () => {
  it("distinct-days gate: many points on ONE day never pass as sufficient history", () => {
    const sameDay = Array.from({ length: 7 }, (_, i) => ({ t: NOW - i * 3600, price: 1000 }));
    const s = summarizeDealObservations({ points: sameDay, currentPrice: 500, nowSec: NOW });
    expect(s.gatesPassed).toBe(false);
    expect(s.opportunityScore).toBeNull();
    expect(s.gateReasons).toContain("insufficient_observations");
  });

  it("future points beyond tolerance are discarded (no freshness/liquidity credit)", () => {
    const s = summarizeDealObservations({
      points: [...strongSeries, { t: NOW + 86_400, price: 1 }],
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(s.median30d).toBe(1000);
    expect(s.lastObservedAt).toBe(NOW);
    // Series whose newest real point is stale must not be rescued by a future point.
    const stale = summarizeDealObservations({
      points: pts([[9, 1000], [8, 1000], [7, 1000], [6, 1000], [5, 1000], [4, 1000], [3, 1000]]),
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(s.gatesPassed).toBe(true);
    expect(stale.gatesPassed).toBe(false);
    expect(stale.gateReasons).toContain("stale_observation");
    const futureRescue = summarizeDealObservations({
      points: [...pts([[9, 1000], [8, 1000], [7, 1000], [6, 1000], [5, 1000], [4, 1000], [3, 1000]]), { t: NOW + 86_400, price: 500 }],
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(futureRescue.gatesPassed).toBe(false);
    expect(futureRescue.gateReasons).toContain("stale_observation");
  });

  it("score caps by coverage: thin (<0.25) caps at 39, partial (<0.5) at 59, complete uncapped", () => {
    const thin = summarizeDealObservations({
      points: pts([[6, 1000], [5, 1000], [4, 1000], [3, 1000], [2, 1000], [1, 1000], [0, 1000]]),
      currentPrice: 500,
      nowSec: NOW,
    });
    expect(thin.gatesPassed).toBe(true);
    const thinRaw = thin.scoreFactors.reduce((sum, f) => sum + f.points, 0);
    expect(thinRaw).toBeGreaterThan(39);
    expect(thin.opportunityScore).toBe(39);

    const partial = summarizeDealObservations({
      points: pts([[9, 1000], [8, 1000], [7, 1000], [6, 1000], [5, 1000], [4, 1000], [3, 1000], [2, 1000], [1, 1000], [0, 1000]]),
      currentPrice: 600,
      nowSec: NOW,
    });
    expect(partial.gatesPassed).toBe(true);
    expect(partial.opportunityScore).toBe(59);

    const complete = summarizeDealObservations({ points: strongSeries, currentPrice: 800, nowSec: NOW });
    expect(complete.opportunityScore).not.toBeNull();
    expect(complete.opportunityScore!).toBeGreaterThan(59);
  });
});

describe("2.16.0 AUD-02/AUD-46 summary transparency", () => {
  it("exposes distinctDays30d and scoreCap per coverage tier (cap-veld AUD-46)", () => {
    const thin = summarizeDealObservations({
      points: pts([[6, 1000], [5, 1000], [4, 1000], [3, 1000], [2, 1000], [1, 1000], [0, 1000]]),
      currentPrice: 500,
      nowSec: NOW,
    });
    expect(thin.distinctDays30d).toBe(7);
    expect(thin.scoreCap).toBe(39);

    const partial = summarizeDealObservations({
      points: pts([[9, 1000], [8, 1000], [7, 1000], [6, 1000], [5, 1000], [4, 1000], [3, 1000], [2, 1000], [1, 1000], [0, 1000]]),
      currentPrice: 600,
      nowSec: NOW,
    });
    expect(partial.distinctDays30d).toBe(10);
    expect(partial.scoreCap).toBe(59);

    const complete = summarizeDealObservations({ points: strongSeries, currentPrice: 800, nowSec: NOW });
    expect(complete.distinctDays30d).toBe(16);
    expect(complete.scoreCap).toBe(100);

    const empty = summarizeDealObservations({ points: [], currentPrice: 800, nowSec: NOW });
    expect(empty.distinctDays30d).toBe(0);
    expect(empty.scoreCap).toBe(39);
  });

  it("6-vs-7 distinct days at the EXACT 30d window boundary (AUD-02)", () => {
    const recent6: Array<{ t: number; price: number }> = pts([[25, 1000], [20, 1000], [15, 1000], [10, 1000], [5, 1000], [0, 1000]]);
    // Oldest point 1h OUTSIDE the exact trailing-30d window: only 6 distinct
    // days inside the window, so the gate must fail even though a calendar-
    // day prefilter spanning 31 UTC days could count 7.
    const outside = summarizeDealObservations({
      points: [{ t: NOW - 30 * DAY - 3600, price: 1000 }, ...recent6],
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(outside.distinctDays30d).toBe(6);
    expect(outside.gatesPassed).toBe(false);
    expect(outside.gateReasons).toContain("insufficient_observations");

    // Same point 1h INSIDE the exact window: 7 distinct days → gates pass.
    const inside = summarizeDealObservations({
      points: [{ t: NOW - 30 * DAY + 3600, price: 1000 }, ...recent6],
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(inside.distinctDays30d).toBe(7);
    expect(inside.gatesPassed).toBe(true);
  });

  it("future point on a new UTC day does not inflate distinctDays30d (AUD-02)", () => {
    const s = summarizeDealObservations({
      points: [...pts([[5, 1000], [4, 1000], [3, 1000], [2, 1000], [1, 900], [0, 800]]), { t: NOW + 2 * DAY, price: 100 }],
      currentPrice: 800,
      nowSec: NOW,
    });
    expect(s.distinctDays30d).toBe(6);
    expect(s.gatesPassed).toBe(false);
    expect(s.gateReasons).toContain("insufficient_observations");
  });

  it("caller-supplied future lastObservedAt falls back to newest cleaned point (C-11 wrinkle)", () => {
    const s = summarizeDealObservations({
      points: strongSeries,
      currentPrice: 800,
      nowSec: NOW,
      lastObservedAt: NOW + 86_400,
    });
    expect(s.lastObservedAt).toBe(NOW);
    expect(s.gatesPassed).toBe(true);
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

  it("episode identity is data-stable: lastObservedAt, not wall-clock (crash-replay safe)", () => {
    const first = selectOpportunityAlerts([{ itemId: 7, score: 80, lastObservedAt: 4242 }], 70, {}, 9999);
    expect(first.newlyTriggered).toEqual([{ itemId: 7, score: 80, sinceSec: 4242 }]);
    // Replay with identical data at a later wall-clock tick: episode kept,
    // no re-fire — and the dedupe key derived from sinceSec is identical.
    const replay = selectOpportunityAlerts([{ itemId: 7, score: 80, lastObservedAt: 4242 }], 70, first.nextEpisodes, 12_345);
    expect(replay.newlyTriggered).toEqual([]);
    expect(replay.nextEpisodes).toEqual({ "7": 4242 });
  });
});
