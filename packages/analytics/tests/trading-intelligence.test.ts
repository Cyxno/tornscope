import { describe, expect, it } from "vitest";
import { summarizeDealObservations, DEAL_SCORE_CAP_PARTIAL, DEAL_SCORE_CAP_THIN } from "../src/deal-finder.js";
import {
  assessDataQuality,
  buildOpportunityIntelligence,
  calculateOpportunityEconomics,
  classifyFreshness,
  classifyPriceOutlier,
  expectedSalePriceFromPoints,
  INTELLIGENCE_FACTOR_MAX,
  netProfitPoints,
  scoreOpportunityIntelligence,
} from "../src/trading-intelligence.js";

const NOW = 1_800_000_000;
const DAY = 86_400;
const pts = (series: readonly (readonly [daysAgo: number, price: number])[]) =>
  series.map(([d, price]) => ({ t: NOW - Math.round(d * DAY), price }));

const strongSeries = pts(
  Array.from({ length: 24 }, (_, d) => [d, 1000 + ((d % 3) - 1) * 10] as const)
);
const strongSummary = (currentPrice = 800) =>
  summarizeDealObservations({ points: strongSeries, currentPrice, nowSec: NOW });

describe("calculateOpportunityEconomics", () => {
  it("uses exact BigInt money math with floor sale fee and break-even", () => {
    const e = calculateOpportunityEconomics({
      buyPrice: 800,
      expectedSellPrice: 1000,
      sellPriceBasis: "median_30d",
      quantity: 3,
      channel: "item_market",
      otherCosts: 25,
    });
    expect(e).not.toBeNull();
    expect(e!.grossBuy).toBe(2400);
    expect(e!.grossSell).toBe(3000);
    expect(e!.saleFee).toBe(150); // floor(3000 * 500 / 10000)
    expect(e!.netProfit).toBe(3000 - 2400 - 150 - 25);
    expect(e!.netPct).toBe(17.71);
    expect(e!.roiPct).toBe(e!.netPct);
    expect(e!.capitalRequired).toBe(2400);
    expect(e!.breakEvenSellPrice).toBeGreaterThan(800);
    expect(e!.provenance).toBe("estimated");
    expect(e!.feeAssumptionNote).toContain("5%");
  });

  it("supports channel presets and explicit fee overrides", () => {
    const bazaar = calculateOpportunityEconomics({ buyPrice: 100, expectedSellPrice: 200, sellPriceBasis: "median_30d", quantity: 1, channel: "bazaar" });
    expect(bazaar!.saleFee).toBe(0);
    expect(bazaar!.netProfit).toBe(100);
    const custom = calculateOpportunityEconomics({ buyPrice: 100, expectedSellPrice: 200, sellPriceBasis: "median_30d", quantity: 1, channel: "item_market", feeBps: 1000 });
    expect(custom!.saleFee).toBe(20);
    expect(custom!.feeAssumptionNote).toContain("Custom sale fee override");
  });

  it("returns null (never rounded money) when amounts exceed safe integer range", () => {
    const e = calculateOpportunityEconomics({
      buyPrice: 1_000_000_000_000,
      expectedSellPrice: 1_000_000_000_000,
      sellPriceBasis: "median_30d",
      quantity: 10_000,
      channel: "item_market",
    });
    expect(e).toBeNull();
  });

  it("net profit bands are explicit and monotone", () => {
    expect(netProfitPoints(null)).toBe(0);
    expect(netProfitPoints(0)).toBe(0);
    expect(netProfitPoints(500)).toBe(4);
    expect(netProfitPoints(2_000)).toBe(8);
    expect(netProfitPoints(50_000)).toBe(12);
    expect(netProfitPoints(500_000)).toBe(16);
    expect(netProfitPoints(2_000_000)).toBe(INTELLIGENCE_FACTOR_MAX.netProfit);
  });
});

describe("expected sale price basis", () => {
  const p = pts([[6, 100], [5, 200], [4, 300], [3, 400], [2, 500], [1, 600], [0, 700]]);
  it("median basis uses observed 30d median; latest uses last observation", () => {
    expect(expectedSalePriceFromPoints(p, "median_30d", 400, 700)).toEqual({ price: 400, basis: "median_30d" });
    expect(expectedSalePriceFromPoints(p, "latest_observed", 400, 700)).toEqual({ price: 700, basis: "latest_observed" });
  });
  it("conservative quartile falls back to median when fewer than 4 observations", () => {
    expect(expectedSalePriceFromPoints(p, "conservative_quartile_30d", 400, 700).price).toBe(200);
    expect(expectedSalePriceFromPoints(p.slice(0, 3), "conservative_quartile_30d", 400, 700)).toEqual({ price: 400, basis: "median_30d" });
  });
});

describe("data quality, freshness and outlier detection", () => {
  it("classifies freshness bands", () => {
    expect(classifyFreshness(null)).toBe("unknown");
    expect(classifyFreshness(3600)).toBe("fresh");
    expect(classifyFreshness(86_400)).toBe("fresh");
    expect(classifyFreshness(86_401)).toBe("aging");
    expect(classifyFreshness(172_800)).toBe("aging");
    expect(classifyFreshness(172_801)).toBe("stale");
  });

  it("flags >3x / <1/3x current price vs median as outlier, without overflow", () => {
    expect(classifyPriceOutlier(3100, 1000)).toBe(true);
    expect(classifyPriceOutlier(3000, 1000)).toBe(false);
    expect(classifyPriceOutlier(330, 1000)).toBe(true);
    expect(classifyPriceOutlier(null, 1000)).toBe(false);
    expect(classifyPriceOutlier(Number.MAX_SAFE_INTEGER, 1)).toBe(true);
  });

  it("assesses insufficient / low / medium / high quality with reasons", () => {
    const thin = assessDataQuality({ summary: strongSummary(), ageSeconds: 10, outlier: false });
    expect(thin.quality).toBe("high");

    const low = assessDataQuality({ summary: strongSummary(), ageSeconds: 10, outlier: true });
    expect(low.quality).toBe("low");
    expect(low.reasons).toContain("current_price_outlier_vs_30d_median");

    const stale = summarizeDealObservations({ points: pts([[70, 1000]]), currentPrice: 800, nowSec: NOW });
    expect(assessDataQuality({ summary: stale, ageSeconds: 70 * DAY, outlier: false }).quality).toBe("insufficient");

    const partial = summarizeDealObservations({ points: pts(Array.from({ length: 10 }, (_, d) => [d, 1000] as const)), currentPrice: 800, nowSec: NOW });
    expect(assessDataQuality({ summary: partial, ageSeconds: 3600, outlier: false }).quality).toBe("low");
  });
});

describe("scoreOpportunityIntelligence", () => {
  const economics = calculateOpportunityEconomics({
    buyPrice: 800,
    expectedSellPrice: 1000,
    sellPriceBasis: "median_30d",
    quantity: 1,
    channel: "item_market",
  })!;

  it("is deterministic and every factor carries exact numeric evidence", () => {
    const input = {
      summary: strongSummary(),
      economics,
      quality: "high" as const,
      outlier: false,
      circulationObserved: 5000,
      volatility7dCv: 0.02,
      saleDaysObserved30d: 20,
      nowSec: NOW,
    };
    const a = scoreOpportunityIntelligence(input);
    const b = scoreOpportunityIntelligence(input);
    expect(a).toEqual(b);
    expect(a.score).not.toBeNull();
    expect(a.factors).toHaveLength(8);
    expect(a.factors.reduce((s, f) => s + f.max, 0)).toBe(100);
    expect(a.factors.reduce((s, f) => s + f.points, 0)).toBeGreaterThanOrEqual(a.score!);
    expect(a.factors.every((f) => f.evidence.length > 10)).toBe(true);
    expect(a.factors.find((f) => f.key === "sellingActivity")!.points).toBe(4); // 20/30*6
  });

  it("caps thin/partial coverage and low-quality/outlier evidence transparently", () => {
    const thinPts = pts(Array.from({ length: 7 }, (_, d) => [d, 1000] as const));
    const thin = summarizeDealObservations({ points: thinPts, currentPrice: 500, nowSec: NOW });
    const thinScore = scoreOpportunityIntelligence({
      summary: thin,
      economics: calculateOpportunityEconomics({ buyPrice: 500, expectedSellPrice: 1000, sellPriceBasis: "median_30d", quantity: 1, channel: "item_market" })!,
      quality: "low",
      outlier: false,
      circulationObserved: null,
      volatility7dCv: null,
      saleDaysObserved30d: null,
      nowSec: NOW,
    });
    expect(thinScore.scoreCap).toBe(DEAL_SCORE_CAP_THIN);
    expect(thinScore.score).toBeLessThanOrEqual(DEAL_SCORE_CAP_THIN);
    expect(thinScore.factors.find((f) => f.key === "sellingActivity")!.points).toBe(0);

    const outlierScore = scoreOpportunityIntelligence({
      summary: strongSummary(5000),
      economics: null,
      quality: "low",
      outlier: true,
      circulationObserved: null,
      volatility7dCv: null,
      saleDaysObserved30d: null,
      nowSec: NOW,
    });
    expect(outlierScore.scoreCap).toBe(DEAL_SCORE_CAP_PARTIAL);
    expect(outlierScore.score).toBeLessThanOrEqual(DEAL_SCORE_CAP_PARTIAL);
  });

  it("returns null score when gates fail", () => {
    const gated = scoreOpportunityIntelligence({
      summary: summarizeDealObservations({ points: [], currentPrice: 800, nowSec: NOW }),
      economics: null,
      quality: "insufficient",
      outlier: false,
      circulationObserved: null,
      volatility7dCv: null,
      saleDaysObserved30d: null,
      nowSec: NOW,
    });
    expect(gated.score).toBeNull();
  });
});

describe("buildOpportunityIntelligence", () => {
  const economics = calculateOpportunityEconomics({
    buyPrice: 800,
    expectedSellPrice: 1000,
    sellPriceBasis: "median_30d",
    quantity: 1,
    channel: "item_market",
  })!;

  it("reports provenance, observed circulation and freshness without inventing volume", () => {
    const result = buildOpportunityIntelligence({
      summary: strongSummary(),
      economics,
      quality: "high",
      qualityReasons: ["distinct_days:24/30"],
      outlier: false,
      circulationObserved: 0,
      circulationSource: "torn_items_market_price",
      volatility7dCv: 0.02,
      saleDaysObserved30d: null,
      nowSec: NOW,
    });
    expect(result.scoreVersion).toBe("2.18.0");
    expect(result.liquidityEvidence.tier).toBe("unknown"); // zero real circulation
    expect(result.liquidityEvidence.circulationObserved).toBe(0);
    expect(result.liquidityEvidence.basis).toContain("circulation 0");
    expect(result.freshness.status).toBe("fresh");
    expect(result.provenance.figures).toBe("estimated");
    expect(result.provenance.sources).toContain("torn_items_market_price");
    expect(result.factors.find((f) => f.key === "sellingActivity")!.evidence).toContain("no /market/{id}/itemhistory");
  });
});
