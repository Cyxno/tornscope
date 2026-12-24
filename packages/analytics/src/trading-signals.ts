/**
 * Trading Signals pure analytics (2.18.3).
 *
 * Deterministic, rule-based, evidence-classified signals over separate
 * observed series (catalog price snapshots, real itemhistory sale/circulation
 * observations, and 2.18.0 estimated economics). No ML, no wall-clock reads
 * (nowSec passed in), no look-ahead, no recommendations or invented volume.
 *
 * Evidence classes:
 *   confirmed_observation   — directly observed Torn facts
 *   statistical_indicator   — robust statistic over observed series
 *   inferred_opportunity    — model-derived estimate with explicit assumptions
 */
import type {
  SignalEvidenceClass,
  SignalKind,
  TradingSignalView,
  TradingSignalsResponse,
  TradingSignalsTruncation,
} from "@tornscope/shared";
import { marketMedian } from "./market-intelligence.js";

export interface SignalPricePoint {
  t: number;
  price: number;
}

export interface SignalCatalogItem {
  itemId: number;
  name: string;
  category: string;
  marketPrice: number | null;
  circulation: number | null;
}

export interface SignalEconomics {
  roiPct: number;
  netProfit: number;
  feeAssumptionNote: string;
}

export interface TradingSignalsInput {
  pointsByItem: ReadonlyMap<number, readonly SignalPricePoint[]>;
  catalogByItem: ReadonlyMap<number, SignalCatalogItem>;
  /** Explicit no-sale days in trailing 7d from real itemhistory (null = unobserved). */
  noSaleDays7dByItem?: ReadonlyMap<number, number>;
  /** First/last real circulation observations in 30d (from itemhistory). */
  circulationChangeByItem?: ReadonlyMap<number, { first: number; last: number; count: number }>;
  /** 2.18.0 estimated economics for gated items (explicitly inferred). */
  economicsByItem?: ReadonlyMap<number, SignalEconomics>;
  /** 2.18.6 bounded circulation-read metadata (explicit truncation disclosure). */
  truncation?: TradingSignalsTruncation;
  nowSec: number;
  generatedAt?: number;
}

const DAY = 86_400;
const WINDOW_30D = 30 * DAY;
const WINDOW_7D = 7 * DAY;
const FRESH_SEC = 48 * 3600;
const SIGNAL_CAP = 100;
const round2 = (v: number) => Math.round(v * 100) / 100;
const pctChange = (num: number, den: number): number | null => (den > 0 ? round2(((num - den) / den) * 100) : null);

function cv(values: readonly number[]): number | null {
  const pos = values.filter((v) => v > 0);
  if (pos.length < 2) return null;
  const mean = pos.reduce((a, b) => a + b, 0) / pos.length;
  if (mean <= 0) return null;
  return Math.sqrt(pos.reduce((a, b) => a + (b - mean) ** 2, 0) / pos.length) / mean;
}

function mad(values: readonly number[], median: number): number {
  if (values.length === 0) return 0;
  return marketMedian(values.map((v) => Math.abs(v - median))) ?? 0;
}

/**
 * Evaluate all rules against points with `t <= nowSec` only.
 * Every signal carries its exact evidence, sources and evidence class.
 */
export function buildTradingSignals(input: TradingSignalsInput): TradingSignalsResponse {
  const { pointsByItem, catalogByItem, noSaleDays7dByItem, circulationChangeByItem, economicsByItem, nowSec } = input;
  const signals: TradingSignalView[] = [];

  const push = (
    item: SignalCatalogItem,
    kind: SignalKind,
    evidenceClass: SignalEvidenceClass,
    severity: "medium" | "high",
    asOfSec: number,
    window: "7d" | "30d",
    observedValue: number,
    referenceValue: number | null,
    changePct: number | null,
    evidence: string,
    sources: string[]
  ) => {
    signals.push({
      id: `${item.itemId}:${kind}:${asOfSec}`,
      kind,
      evidenceClass,
      severity,
      itemId: item.itemId,
      name: item.name,
      category: item.category,
      asOfSec,
      window,
      observedValue,
      referenceValue,
      changePct,
      evidence,
      sources,
    });
  };

  for (const [itemId, cat] of [...catalogByItem].sort(([a], [b]) => a - b)) {
    const clean = (pointsByItem.get(itemId) ?? [])
      .filter((p) => p.t <= nowSec && p.price > 0)
      .sort((a, b) => a.t - b.t || a.price - b.price);
    const p30 = clean.filter((p) => p.t >= nowSec - WINDOW_30D);
    const p7 = clean.filter((p) => p.t >= nowSec - WINDOW_7D);
    const distinctDays30 = new Set(p30.map((p) => Math.floor(p.t / DAY))).size;
    const last = p30.at(-1) ?? null;
    if (last == null || distinctDays30 < 7 || nowSec - last.t > FRESH_SEC) continue;
    const prices30 = p30.map((p) => p.price);
    const median30 = marketMedian(prices30)!;

    // 1. Sharp 7d move (confirmed observed catalog-price snapshots).
    if (p7.length >= 2) {
      const first7 = p7[0]!;
      const change = pctChange(last.price, first7.price);
      if (change != null && change <= -15) {
        push(cat, "sharp_price_drop", "confirmed_observation", change <= -25 ? "high" : "medium", last.t, "7d", last.price, first7.price, change,
          `observed catalog price fell ${change}% in 7d ($${first7.price} → $${last.price}) across ${p7.length} observation(s); ${distinctDays30}/30 distinct days`,
          ["torn_items_market_price", "TornItemPriceSnapshot"]);
      } else if (change != null && change >= 20) {
        push(cat, "sharp_price_rise", "confirmed_observation", change >= 40 ? "high" : "medium", last.t, "7d", last.price, first7.price, change,
          `observed catalog price rose ${change}% in 7d ($${first7.price} → $${last.price}) across ${p7.length} observation(s)`,
          ["torn_items_market_price", "TornItemPriceSnapshot"]);
      }
    }

    // 2. Robust price outlier vs 30d median (statistical indicator).
    if (prices30.length >= 10) {
      const scale = 1.4826 * mad(prices30, median30);
      if (scale > 0 && Math.abs(last.price - median30) > 3 * scale) {
        push(cat, "price_outlier_vs_30d_median", "statistical_indicator", "medium", last.t, "30d", last.price, median30,
          pctChange(last.price - median30, median30),
          `latest observed price $${last.price} differs from 30d median $${median30} by more than 3 × 1.4826 × MAD (${round2(scale)}) across ${prices30.length} points`,
          ["torn_items_market_price", "TornItemPriceSnapshot"]);
      }
    }

    // 3. Volatility expansion of 7d CV vs 30d CV.
    const cv30 = cv(prices30);
    const cv7 = cv(p7.map((p) => p.price));
    if (cv30 != null && cv7 != null && prices30.length >= 5 && p7.length >= 5 && cv7 > cv30 * 1.5) {
      push(cat, "volatility_expansion", "statistical_indicator", cv7 > cv30 * 2.5 ? "high" : "medium", last.t, "30d",
        round2(cv7), round2(cv30), pctChange(cv7 - cv30, cv30),
        `7d coefficient of variation ${round2(cv7)} is ${round2(cv7 / cv30)}× the 30d CV ${round2(cv30)} (${p7.length} / ${prices30.length} points)`,
        ["torn_items_market_price", "TornItemPriceSnapshot"]);
    }

    // 4. Explicit no-sale streak from real itemhistory observations.
    const noSale7 = noSaleDays7dByItem?.get(itemId) ?? 0;
    if (noSale7 >= 3) {
      push(cat, "no_sale_streak", "confirmed_observation", noSale7 >= 5 ? "high" : "medium", nowSec, "7d", noSale7, null, null,
        `${noSale7} explicit no-sale day(s) in trailing 7d from /market/{id}/itemhistory (Torn reported price=null); not a $0 sale or sales volume`,
        ["market_itemhistory_daily_average"]);
    }

    // 5. Real circulation change from itemhistory.
    const cc = circulationChangeByItem?.get(itemId);
    if (cc && cc.count >= 2 && cc.first > 0 && (cc.last >= cc.first * 1.5 || cc.last <= cc.first * 0.5)) {
      push(cat, "circulation_change", "confirmed_observation", cc.last >= cc.first * 3 || cc.last <= cc.first / 3 ? "high" : "medium", nowSec, "30d",
        cc.last, cc.first, pctChange(cc.last - cc.first, cc.first),
        `Torn-reported circulation changed ${cc.first} → ${cc.last} across ${cc.count} observed day(s) (a reported item count, not sales volume)`,
        ["market_itemhistory_daily_average"]);
    }

    // 6. Estimated opportunity ROI from 2.18.0 (explicitly inferred).
    const econ = economicsByItem?.get(itemId);
    if (econ && econ.roiPct >= 10 && econ.netProfit > 0) {
      push(cat, "potential_roi_opportunity", "inferred_opportunity", econ.roiPct >= 40 ? "high" : "medium", last.t, "30d",
        econ.roiPct, median30, econ.roiPct,
        `estimated net profit $${econ.netProfit} (ROI ${econ.roiPct}%) vs 30d median $${median30}; ${econ.feeAssumptionNote} Assumes sale at the observed median — not a guaranteed fill or profit`,
        ["torn_items_market_price", "TornItemPriceSnapshot", "trading_intelligence_2.18.0"]);
    }
  }

  const order: Record<SignalEvidenceClass, number> = {
    confirmed_observation: 0,
    statistical_indicator: 1,
    inferred_opportunity: 2,
  };
  signals.sort((a, b) =>
    (b.severity === "high" ? 1 : 0) - (a.severity === "high" ? 1 : 0) ||
    order[a.evidenceClass] - order[b.evidenceClass] ||
    a.itemId - b.itemId ||
    a.kind.localeCompare(b.kind)
  );
  const returnedSignals = signals.slice(0, SIGNAL_CAP);
  // 2.18.7: counts always describe the signals actually returned after the
  // 100-signal cap, never excluded tail entries.
  const evidenceCounts: Record<SignalEvidenceClass, number> = {
    confirmed_observation: 0,
    statistical_indicator: 0,
    inferred_opportunity: 0,
  };
  for (const signal of returnedSignals) evidenceCounts[signal.evidenceClass] += 1;
  const signalsTruncated = signals.length > SIGNAL_CAP;
  const signalTruncation = signalsTruncated
    ? {
        limit: SIGNAL_CAP,
        produced: signals.length,
        returned: returnedSignals.length,
        truncated: true,
        order: "severity desc, evidence class asc, itemId asc, kind asc",
      }
    : undefined;
  const truncation: TradingSignalsTruncation | undefined =
    input.truncation || signalTruncation
      ? {
          ...(input.truncation ?? {}),
          ...(signalTruncation ? { signals: signalTruncation } : {}),
        }
      : undefined;
  const circTruncation = input.truncation?.circulation;
  return {
    generatedAt: input.generatedAt ?? nowSec * 1000,
    asOfSec: nowSec,
    evidenceCounts,
    signals: returnedSignals,
    ...(truncation ? { truncation } : {}),
    disclosures: [
      "Rule-based descriptive signals only — never recommendations, probabilities of profit or live executable listings.",
      "Prices are Torn-reported catalog market_price observations (never sales); null sale days and circulation come only from explicitly collected /market/{id}/itemhistory.",
      "Each signal is graded confirmed_observation, statistical_indicator or inferred_opportunity with exact numeric evidence and its source series.",
      "History is forward-only and fresh (<=48h) with >=7 distinct days in 30d; missing evidence produces no signal rather than a guessed one.",
      ...(circTruncation?.truncated
        ? [`Circulation observations were truncated to the newest ${circTruncation.limit} rows across all items (${circTruncation.order}); earlier circulation observations in the 30d window are excluded, so circulation-change signals may be incomplete.`]
        : []),
      ...(signalTruncation
        ? [`Signals were truncated to the first ${SIGNAL_CAP} after deterministic ordering; ${signalTruncation.produced - signalTruncation.returned} qualifying signal(s) are excluded and evidenceCounts cover only the returned signals.`]
        : []),
    ],
  };
}
