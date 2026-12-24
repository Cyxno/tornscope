import { describe, expect, it } from "vitest";
import { buildTradingSignals, type SignalCatalogItem, type SignalPricePoint } from "../src/trading-signals.js";

const NOW = Math.floor(Date.parse("2026-06-30T12:00:00.000Z") / 1000);
const DAY = 86_400;
const ago = (d: number) => NOW - d * DAY;
const ITEM = 1;
const cat: SignalCatalogItem = { itemId: ITEM, name: "Alpha", category: "Plushie", marketPrice: 800, circulation: 5000 };

function series(pricesByDaysAgo: readonly (readonly [number, number])[]): SignalPricePoint[] {
  return pricesByDaysAgo.map(([d, price]) => ({ t: ago(d), price }));
}

const stable30 = series(Array.from({ length: 24 }, (_, d) => [d, 1000] as const));

describe("buildTradingSignals (2.18.3)", () => {
  it("is deterministic, requires >=7 distinct days and fresh <=48h observations", () => {
    const input = {
      pointsByItem: new Map([[ITEM, stable30]]),
      catalogByItem: new Map([[ITEM, cat]]),
      nowSec: NOW,
    };
    expect(buildTradingSignals(input)).toEqual(buildTradingSignals(input));
    expect(buildTradingSignals(input).signals).toHaveLength(0);

    const stale = { ...input, pointsByItem: new Map([[ITEM, stable30.map((p) => ({ ...p, t: p.t - 5 * DAY }))]]) };
    expect(buildTradingSignals(stale).signals).toHaveLength(0);

    const thin = { ...input, pointsByItem: new Map([[ITEM, stable30.slice(0, 6)]]) };
    expect(buildTradingSignals(thin).signals).toHaveLength(0);
  });

  it("classifies sharp price moves as confirmed_observation with exact evidence", () => {
    const drop = series([...Array.from({ length: 23 }, (_, d) => [d + 7, 1000] as const), [6, 990], [3, 970], [0, 700]]);
    const res = buildTradingSignals({ pointsByItem: new Map([[ITEM, drop]]), catalogByItem: new Map([[ITEM, cat]]), nowSec: NOW });
    const sig = res.signals.find((s) => s.kind === "sharp_price_drop")!;
    expect(sig).toBeDefined();
    expect(sig.evidenceClass).toBe("confirmed_observation");
    expect(sig.severity).toBe("high");
    expect(sig.changePct).toBe(-30);
    expect(sig.evidence).toContain("observed catalog price fell");
    expect(sig.sources).toContain("TornItemPriceSnapshot");
    expect(res.evidenceCounts.confirmed_observation).toBeGreaterThan(0);

    const rise = series([...Array.from({ length: 23 }, (_, d) => [d + 7, 1000] as const), [6, 1010], [3, 1100], [0, 1300]]);
    expect(buildTradingSignals({ pointsByItem: new Map([[ITEM, rise]]), catalogByItem: new Map([[ITEM, cat]]), nowSec: NOW })
      .signals.some((s) => s.kind === "sharp_price_rise")).toBe(true);
  });

  it("detects statistical outlier and 7d volatility expansion separately", () => {
    const flat30 = series([...Array.from({ length: 23 }, (_, d) => [d + 1, 1000 + (d % 2) * 2] as const), [0, 1500]]);
    const res = buildTradingSignals({ pointsByItem: new Map([[ITEM, flat30]]), catalogByItem: new Map([[ITEM, cat]]), nowSec: NOW });
    expect(res.signals.some((s) => s.kind === "price_outlier_vs_30d_median")).toBe(true);

    const mixed = series([...Array.from({ length: 20 }, (_, d) => [d + 7, 1000 + (d % 3) * 2] as const), [5, 800], [3, 1250], [1, 750], [0, 1300]]);
    const r2 = buildTradingSignals({ pointsByItem: new Map([[ITEM, mixed]]), catalogByItem: new Map([[ITEM, cat]]), nowSec: NOW });
    expect(r2.signals.some((s) => s.kind === "volatility_expansion" && s.evidenceClass === "statistical_indicator")).toBe(true);
  });

  it("uses real itemhistory observations only for no-sale streaks, circulation change and inferred ROI", () => {
    const strong = buildTradingSignals({
      pointsByItem: new Map([[ITEM, stable30]]),
      catalogByItem: new Map([[ITEM, cat]]),
      noSaleDays7dByItem: new Map([[ITEM, 5]]),
      circulationChangeByItem: new Map([[ITEM, { first: 100, last: 600, count: 8 }]]),
      economicsByItem: new Map([[ITEM, { roiPct: 25, netProfit: 200, feeAssumptionNote: "5% sale-fee assumption" }]]),
      nowSec: NOW,
    });
    expect(strong.signals.some((s) => s.kind === "no_sale_streak" && s.sources.includes("market_itemhistory_daily_average"))).toBe(true);
    expect(strong.signals.some((s) => s.kind === "circulation_change")).toBe(true);
    const inferred = strong.signals.find((s) => s.kind === "potential_roi_opportunity")!;
    expect(inferred.evidenceClass).toBe("inferred_opportunity");
    expect(inferred.evidence).toContain("5% sale-fee assumption");
    expect(inferred.evidence).toContain("not a guaranteed fill");
  });

  it("ignores future-dated observations", () => {
    const withFuture = [...stable30, { t: NOW + DAY, price: 1 }];
    const res = buildTradingSignals({ pointsByItem: new Map([[ITEM, withFuture]]), catalogByItem: new Map([[ITEM, cat]]), nowSec: NOW });
    expect(res.signals).toHaveLength(0);
    expect(res.asOfSec).toBe(NOW);
  });

  it("2.18.7: evidenceCounts and truncation metadata describe only returned signals after the 100 cap", () => {
    const drop = series([...Array.from({ length: 23 }, (_, d) => [d + 7, 1000] as const), [6, 990], [3, 970], [0, 700]]);
    const pointsByItem = new Map<number, SignalPricePoint[]>();
    const catalogByItem = new Map<number, SignalCatalogItem>();
    const noSaleDays7dByItem = new Map<number, number>();
    const circulationChangeByItem = new Map<number, { first: number; last: number; count: number }>();
    const economicsByItem = new Map<number, { roiPct: number; netProfit: number; feeAssumptionNote: string }>();
    for (let itemId = 1; itemId <= 30; itemId += 1) {
      pointsByItem.set(itemId, drop);
      catalogByItem.set(itemId, { ...cat, itemId, name: `Item ${itemId}` });
      noSaleDays7dByItem.set(itemId, 5);
      circulationChangeByItem.set(itemId, { first: 100, last: 600, count: 8 });
      economicsByItem.set(itemId, { roiPct: 25, netProfit: 200, feeAssumptionNote: "flat fee assumption" });
    }
    const res = buildTradingSignals({
      pointsByItem,
      catalogByItem,
      noSaleDays7dByItem,
      circulationChangeByItem,
      economicsByItem,
      nowSec: NOW,
    });
    expect(res.signals).toHaveLength(100);
    expect(res.truncation?.signals).toMatchObject({ limit: 100, returned: 100, truncated: true });
    expect(res.truncation?.signals?.produced).toBeGreaterThan(100);
    expect(res.disclosures.join(" ")).toContain("evidenceCounts cover only the returned signals");
    const recomputed = {
      confirmed_observation: 0,
      statistical_indicator: 0,
      inferred_opportunity: 0,
    };
    for (const signal of res.signals) recomputed[signal.evidenceClass] += 1;
    expect(res.evidenceCounts).toEqual(recomputed);
    expect(Object.values(res.evidenceCounts).reduce((a, b) => a + b, 0)).toBe(100);
  });
});
