import { describe, expect, it } from "vitest";
import type { SaleObservationPoint } from "@tornscope/shared";
import {
  assessSaleCoverage,
  buildCategoryHeatmap,
  buildMarketAnomalies,
  buildMarketLiquidity,
  buildMarketTrends,
  marketDayKey,
  marketMedian,
  marketTruncationDisclosures,
  marketWindowDays,
  type MarketAnalyticsInputs,
  type SalePointsByItem,
} from "../src/market-intelligence.js";

const NOW = Math.floor(Date.parse("2026-06-30T12:00:00.000Z") / 1000);
const DAY = 86_400;
const ago = (days: number) => NOW - days * DAY;

function inputs(overrides: Partial<MarketAnalyticsInputs> = {}): MarketAnalyticsInputs {
  return {
    salesByItem: new Map(),
    catalogByItem: new Map([
      [1, { itemId: 1, name: "Alpha", category: "Plushie", marketPrice: 1000, circulation: 5000 }],
      [2, { itemId: 2, name: "Beta", category: "Flower", marketPrice: 200, circulation: 100 }],
    ]),
    catalogPricesByItem: new Map(),
    window: "30d",
    nowSec: NOW,
    generatedAt: NOW * 1000,
    ...overrides,
  };
}

describe("window bounds and coverage (2.18.1)", () => {
  it("exact trailing window bounds are UTC-aligned and inclusive", () => {
    const days = marketWindowDays("7d", NOW);
    expect(days).toHaveLength(7);
    expect(days[0]).toBe("2026-06-24");
    expect(days[6]).toBe("2026-06-30");
    expect(marketWindowDays("180d", NOW)).toHaveLength(180);
    expect(marketDayKey(ago(0))).toBe("2026-06-30");
  });

  it("no observations ⇒ unsupported with explicit reason, never zero-filled", () => {
    const c = assessSaleCoverage(new Map(), "30d", NOW);
    expect(c.supported).toBe(false);
    expect(c.unsupportedReason).toBe("no_sale_observations");
    expect(c.saleDays).toBe(0);
    expect(c.noSaleDays).toBe(0);
    expect(c.freshness).toBe("unknown");
    expect(c.provenance).toBe("observed");
  });

  it("supported only when history reaches window start and meets min distinct days", () => {
    const sales: SalePointsByItem = new Map([
      [1, marketWindowDays("30d", NOW).map((day) => ({ day, salePrice: 1000, circulation: 500 }))],
    ]);
    const c30 = assessSaleCoverage(sales, "30d", NOW);
    expect(c30.supported).toBe(true);
    expect(c30.distinctDays).toBe(30);
    expect(c30.coveragePct).toBe(100);
    expect(c30.freshness).toBe("fresh");
    expect(c30.unsupportedReason).toBeNull();

    // 7d window of a 30d dataset is also supported.
    expect(assessSaleCoverage(sales, "7d", NOW).supported).toBe(true);
    // 180d window lacks its start ⇒ unsupported.
    const c180 = assessSaleCoverage(sales, "180d", NOW);
    expect(c180.supported).toBe(false);
    expect(c180.unsupportedReason).toContain("history_does_not_reach_window_start");
    // 5 distinct days in 30d ⇒ insufficient.
    const thin: SalePointsByItem = new Map([[1, marketWindowDays("30d", NOW).slice(0, 5).map((day) => ({ day, salePrice: 1000, circulation: null }))]]);
    expect(assessSaleCoverage(thin, "30d", NOW).unsupportedReason).toContain("insufficient_distinct_days:5/7");
  });

  it("tracks freshness bands and explicit no-sale days separately", () => {
    const sales: SalePointsByItem = new Map([
      [1, marketWindowDays("30d", NOW).map((day, i) => ({ day, salePrice: i % 2 === 0 ? null : 900, circulation: null }))],
    ]);
    const c = assessSaleCoverage(sales, "30d", NOW);
    expect(c.saleDays).toBe(15);
    expect(c.noSaleDays).toBe(15);
    expect(c.freshness).toBe("fresh");
  });
});

describe("metric definitions (2.18.1)", () => {
  it("marketMedian handles even/odd counts and empty input", () => {
    expect(marketMedian([])).toBeNull();
    expect(marketMedian([3, 1, 2])).toBe(2);
    expect(marketMedian([1, 2, 3, 4])).toBe(3); // house floor rounding
  });

  it("category heatmap separates sale days from no-sale days and never invents volume", () => {
    const days = marketWindowDays("30d", NOW);
    const sales: SalePointsByItem = new Map([
      [1, days.map((day, i): SaleObservationPoint => ({ day, salePrice: i % 3 === 0 ? null : 1000 + (i % 2), circulation: 500 }))],
    ]);
    const result = buildCategoryHeatmap(inputs({ salesByItem: sales }));
    expect(result.coverage.supported).toBe(true);
    const plushie = result.categories.find((c) => c.category === "Plushie")!;
    expect(plushie.observedItemCount).toBe(1);
    expect(plushie.saleDayCount).toBe(20);
    expect(plushie.noSaleDayCount).toBe(10);
    expect(plushie.medianSalePrice).toBe(1001);
    expect(plushie.activityDensityPct).toBe(66.7); // 20 / (2 items * 30d)
    expect(plushie.evidence).toContain("not sales volume");
    expect(result.disclosures.join(" ")).toContain("No sales volume");
  });

  it("market trends keep sale and catalog medians separate and deterministic", () => {
    const days = marketWindowDays("30d", NOW);
    const sales: SalePointsByItem = new Map([
      [1, days.map((day, i) => ({ day, salePrice: i < 23 ? 1000 : 1500, circulation: null }))],
    ]);
    const prices = new Map([
      [1, days.map((day, i) => ({ day, price: 900 + i }))],
    ]);
    const a = buildMarketTrends(inputs({ salesByItem: sales, catalogPricesByItem: prices }));
    const b = buildMarketTrends(inputs({ salesByItem: sales, catalogPricesByItem: prices }));
    expect(a).toEqual(b);
    expect(a.series).toHaveLength(30);
    expect(a.series[0]!.medianSalePrice).toBe(1000);
    expect(a.series[a.series.length - 1]!.medianSalePrice).toBe(1500);
    expect(a.series[a.series.length - 1]!.medianCatalogPrice).toBe(929);
    expect(a.change7dSalePct).toBeGreaterThan(0);
    expect(a.change7dCatalogPct).toBeGreaterThan(0);
    expect(a.provenance).toBe("observed");
  });

  it("liquidity reports real circulation and explicitly labels days-to-sell as estimate", () => {
    const days = marketWindowDays("30d", NOW);
    const sales: SalePointsByItem = new Map([
      [1, days.map((day, i) => ({ day, salePrice: i % 5 === 0 ? null : 1000, circulation: i === 29 ? 4321 : null }))],
    ]);
    const res = buildMarketLiquidity(inputs({ salesByItem: sales }));
    expect(res.items).toHaveLength(1);
    const it = res.items[0]!;
    expect(it.saleDays).toBe(24);
    expect(it.noSaleDays).toBe(6);
    expect(it.circulationObserved).toBe(4321);
    expect(it.inferredDaysToSell).toBe(1.3); // 30 / 24
    expect(it.evidenceClass).toBe("estimate");
    expect(it.tier).toBe("strong");
    expect(it.basis).toContain("not a predicted fill time");
  });

  it("liquidity with no sale days reports missing_information rather than 0 days-to-sell", () => {
    const days = marketWindowDays("30d", NOW);
    const sales: SalePointsByItem = new Map([[1, days.map((day) => ({ day, salePrice: null, circulation: 99 }))]]);
    const res = buildMarketLiquidity(inputs({ salesByItem: sales }));
    expect(res.items[0]!.inferredDaysToSell).toBeNull();
    expect(res.items[0]!.evidenceClass).toBe("missing_information");
    expect(res.items[0]!.tier).toBe("unknown");
  });

  it("anomalies flag misleading catalog price, sale outliers and circulation changes with evidence", () => {
    const days = marketWindowDays("30d", NOW);
    const sales: SalePointsByItem = new Map([
      [1, days.map((day, i) => ({
        day,
        salePrice: i === 29 ? 9000 : 1000,
        circulation: i === 0 ? 100 : i === 29 ? 500 : null,
      }))],
    ]);
    const catalogByItem = new Map([
      [1, { itemId: 1, name: "Alpha", category: "Plushie", marketPrice: 5000, circulation: 500 }],
      [2, { itemId: 2, name: "Beta", category: "Flower", marketPrice: 200, circulation: 100 }],
    ]);
    const res = buildMarketAnomalies(inputs({ salesByItem: sales, catalogByItem }));
    const kinds = res.anomalies.map((a) => a.kind);
    expect(kinds).toContain("misleading_catalog_price");
    expect(kinds).toContain("sale_price_spike");
    expect(kinds).toContain("circulation_change");
    expect(res.anomalies.every((a) => a.evidence.length > 20)).toBe(true);
    expect(res.anomalies.find((a) => a.kind === "misleading_catalog_price")!.misleadingCatalogPrice).toBe(true);
  });
});

describe("2.18.5 truncation disclosures", () => {
  it("appends exact per-source truncation notes to every analytics response", () => {
    const truncation = {
      truncated: true,
      catalog: { limit: 2000, returned: 2000, truncated: true, order: "circulation desc, marketPrice desc, itemId asc" },
      sales: { limit: 20_000, returned: 20_000, truncated: true, order: "newest observedDay first" },
      snapshots: { limit: 40_000, returned: 40_000, truncated: true, order: "newest observedAt first" },
    };
    const notes = marketTruncationDisclosures(truncation);
    expect(notes).toHaveLength(3);
    expect(notes.join(" ")).toContain("2000 items");
    expect(notes.join(" ")).toContain("newest 20000 rows");
    expect(notes.join(" ")).toContain("newest 40000 rows");
    expect(marketTruncationDisclosures(undefined)).toEqual([]);
    expect(marketTruncationDisclosures({ ...truncation, truncated: false })).toEqual([]);

    const base = inputs();
    const withTruncation = { ...base, truncation };
    for (const build of [buildCategoryHeatmap, buildMarketTrends, buildMarketLiquidity, buildMarketAnomalies]) {
      expect(build(withTruncation).disclosures).toEqual([...build(base).disclosures, ...notes]);
    }
  });
});
