import { createHash } from "node:crypto";
import {
  MARKET_SALE_SOURCE,
  type BacktestCreateInput,
  type BacktestMetrics,
  type BacktestRunView,
  type BacktestStrategy,
  type BacktestWindow,
  type TradingSignalsResponse,
} from "@tornscope/shared";
import {
  buildIntelligenceForItem,
  loadDealScan,
  loadDealScanUncached,
} from "./dealFinder.js";
import { buildTradingSignals, runBacktest, type SignalCatalogItem, type SignalEconomics, type SignalPricePoint } from "@tornscope/analytics";
import { getPrismaClient } from "@tornscope/database";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";

/**
 * 2.18.3 Trading Signals & Backtesting — read-only rule-based signals and
 * deterministic, reproducible `asOf` simulations. All runs are scoped to the
 * session profile; foreign run IDs are 404. No personal trades or executions.
 */
const DAY = 86_400;
const WINDOW_DAYS: Record<BacktestWindow, number> = { "30d": 30, "90d": 90, "180d": 180 };
const MAX_OBSERVATIONS = 1000;
const MAX_SALE_OBSERVATIONS = 20_000;
const MAX_CIRCULATION_ROWS = 10_000;
const CIRCULATION_ORDER = "observedDay desc, itemId asc, id asc";
const MAX_COMPARE = 5;
const LIST_CAP = 50;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const safeNum = (b: bigint | null | undefined): number | null =>
  b == null || b > MAX_SAFE_BIG || b < -MAX_SAFE_BIG ? null : Number(b);
/** UTC midnight (ms) of the calendar day containing `epochSec`. */
const utcDayStartMs = (epochSec: number): number => Math.floor(epochSec / DAY) * DAY * 1000;

function canonical(value: unknown): string {
  if (value == null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}
const sha256 = (value: unknown): string => createHash("sha256").update(canonical(value)).digest("hex");

export interface CirculationEvidence {
  circByItem: Map<number, { first: number; last: number; count: number }>;
  truncation: {
    limit: number;
    returned: number;
    truncated: boolean;
    order: string;
  };
}

/**
 * 2.18.9: load the bounded newest-10,000 circulation evidence and replay it
 * per item chronologically. Exported so the DB selection contract (including
 * high-id newest rows) can be tested without depending on the global signal
 * cap or unrelated parallel fixture signals.
 */
export async function loadCirculationEvidence(nowMs: number): Promise<CirculationEvidence> {
  const db = getPrismaClient();
  const now = new Date(nowMs);
  const todayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dayFloor30 = new Date(todayStartMs - 29 * DAY * 1000); // 30 UTC calendar days inclusive
  const dayCeiling = new Date(todayStartMs);
  const circRows = await db.tornItemSaleObservation.findMany({
    where: { circulation: { not: null }, source: MARKET_SALE_SOURCE, observedDay: { gte: dayFloor30, lte: dayCeiling } },
    // 2.18.6: newest-first relevance ordering + LIMIT+1 exact truncation
    // detection. Ascending itemId/observedDay silently favored low item IDs
    // and returned older rows without disclosing the 10,000-row cap.
    orderBy: [{ observedDay: "desc" }, { itemId: "asc" }, { id: "asc" }],
    select: { id: true, itemId: true, observedDay: true, circulation: true },
    take: MAX_CIRCULATION_ROWS + 1,
  });
  const circulationTruncated = circRows.length > MAX_CIRCULATION_ROWS;
  const retainedCircRows = circRows.slice(0, MAX_CIRCULATION_ROWS);
  // Replay retained rows chronologically/deterministically per item after
  // newest-first selection (same-day sources tie-break by row id).
  retainedCircRows.sort(
    (a, b) =>
      a.itemId - b.itemId ||
      a.observedDay.getTime() - b.observedDay.getTime() ||
      a.id.localeCompare(b.id)
  );
  const circByItem = new Map<number, { first: number; last: number; count: number }>();
  for (const r of retainedCircRows) {
    const v = safeNum(r.circulation);
    if (v == null) continue;
    const cur = circByItem.get(r.itemId) ?? { first: v, last: v, count: 0 };
    cur.first = cur.count === 0 ? v : cur.first;
    cur.last = v;
    cur.count += 1;
    circByItem.set(r.itemId, cur);
  }
  return {
    circByItem,
    truncation: {
      limit: MAX_CIRCULATION_ROWS,
      returned: retainedCircRows.length,
      truncated: circulationTruncated,
      order: CIRCULATION_ORDER,
    },
  };
}

export async function getTradingSignals(userId: string): Promise<TradingSignalsResponse> {
  void userId; // Global market signals — no user identifiers in the response.
  const db = getPrismaClient();
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const scan = await loadDealScan(nowMs);
  const catalogByItem = new Map<number, SignalCatalogItem>();
  const pointsByItem = new Map<number, SignalPricePoint[]>();
  for (const [itemId, cat] of scan.catalog) {
    catalogByItem.set(itemId, {
      itemId,
      name: cat.name,
      category: cat.type,
      marketPrice: safeNum(cat.marketPrice),
      circulation: safeNum(cat.circulation),
    });
    pointsByItem.set(itemId, scan.pointsByItem.get(itemId) ?? []);
  }

  // 2.18.5: filter historical sale/circulation evidence by observedDay (the
  // historical observation date), never observedAt (the collection timestamp).
  // A single 180-day collection stamped with one observedAt must only contribute
  // days that actually fall inside the trailing 7d / 30d windows.
  const todayStartMs = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate());
  const dayFloor7 = new Date(todayStartMs - 6 * DAY * 1000);   // 7 UTC calendar days inclusive
  // Upper bound is TODAY's UTC date (inclusive), never tomorrow: a forward-
  // dated observation day must not enter a trailing window.
  const dayCeiling = new Date(todayStartMs);
  const [noSaleRows, circulation] = await Promise.all([
    db.tornItemSaleObservation.groupBy({
      by: ["itemId"],
      where: { salePrice: null, source: MARKET_SALE_SOURCE, observedDay: { gte: dayFloor7, lte: dayCeiling } },
      _count: { _all: true },
    }),
    loadCirculationEvidence(nowMs),
  ]);
  const noSaleDays7dByItem = new Map(noSaleRows.map((r) => [r.itemId, r._count._all]));
  const circByItem = circulation.circByItem;

  // Estimated opportunity economics (2.18.0) for gated items only.
  const economicsByItem = new Map<number, SignalEconomics>();
  const { summarizeDealObservations } = await import("@tornscope/analytics");
  for (const [itemId, cat] of scan.catalog) {
    const points = scan.pointsByItem.get(itemId) ?? [];
    const summary = summarizeDealObservations({
      points,
      currentPrice: safeNum(cat.marketPrice),
      nowSec,
      lastObservedAt: scan.lastByItem.get(itemId) ? Math.floor(scan.lastByItem.get(itemId)!.getTime() / 1000) : null,
    });
    if (!summary.gatesPassed || summary.opportunityScore == null) continue;
    const intel = buildIntelligenceForItem(cat, summary, points, nowSec, { saleDaysByItem: scan.saleDaysByItem });
    const netProfit = intel.economics?.netProfit;
    if (netProfit != null && netProfit > 0 && intel.provenance.sources.length > 0) {
      economicsByItem.set(itemId, {
        roiPct: intel.economics!.roiPct ?? 0,
        netProfit,
        feeAssumptionNote: intel.economics!.feeAssumptionNote,
      });
    }
  }

  return buildTradingSignals({
    pointsByItem,
    catalogByItem,
    noSaleDays7dByItem,
    circulationChangeByItem: circByItem,
    economicsByItem,
    truncation: {
      circulation: circulation.truncation,
    },
    nowSec,
    generatedAt: nowMs,
  });
}

function toRunView(row: {
  id: string;
  strategy: string;
  window: string;
  asOfSec: bigint;
  inputHash: string;
  resultHash: string;
  metrics: unknown;
  limits: unknown;
  createdAt: Date;
}): BacktestRunView {
  return {
    id: row.id,
    strategy: row.strategy as BacktestStrategy,
    window: row.window as BacktestWindow,
    asOfSec: Number(row.asOfSec),
    inputHash: row.inputHash,
    resultHash: row.resultHash,
    metrics: row.metrics as BacktestMetrics,
    limits: row.limits as BacktestRunView["limits"],
    createdAt: Math.floor(row.createdAt.getTime() / 1000),
  };
}

/** Deterministic, reproducible simulation persisted as a read-only run. */
export async function createBacktest(userId: string, input: BacktestCreateInput): Promise<BacktestRunView> {
  const limit = checkRateLimit("trading-backtest-create", userId, 20, 10 * 60_000);
  if (!limit.ok) throw errors.rateLimited("Too many backtest runs — try again later.", limit.retryAfterSeconds);

  const db = getPrismaClient();
  const nowSec = Math.floor(Date.now() / 1000);
  const asOfSec = input.asOfSec ?? nowSec;
  if (asOfSec > nowSec + 300) throw errors.validation({ asOfSec: ["asOfSec must not be in the future"] });
  const fromSec = asOfSec - WINDOW_DAYS[input.window] * DAY;
  // 2.18.7: historical backtests use an isolated uncached scan so they can
  // neither read nor overwrite/pollute the 60s live scan cache.
  const scan = await loadDealScanUncached(asOfSec * 1000);

  // Candidate set: explicit user IDs (must be priced catalog items) or the
  // top 10 priced catalog items with >=7 distinct observation days in 30d.
  let candidateIds: number[];
  if (input.itemIds) {
    const exists = await db.tornItemCatalog.findMany({ where: { itemId: { in: input.itemIds }, marketPrice: { not: null, gt: 0 } }, select: { itemId: true } });
    const found = new Set(exists.map((r) => r.itemId));
    if (exists.length !== input.itemIds.length) throw errors.notFound("Item");
    candidateIds = [...new Set(input.itemIds)].sort((a, b) => a - b);
    void found;
  } else {
    candidateIds = [...scan.catalog.keys()]
      .filter((id) => new Set((scan.pointsByItem.get(id) ?? []).filter((p) => p.t >= asOfSec - 30 * DAY && p.t <= asOfSec).map((p) => Math.floor(p.t / DAY))).size >= 7)
      .sort((a, b) => a - b)
      .slice(0, 10);
  }
  if (candidateIds.length === 0) throw errors.validation({ itemIds: ["No priced candidate items with sufficient 30d observations"] });

  const snapRows = await db.tornItemPriceSnapshot.findMany({
    where: { itemId: { in: candidateIds }, observedAt: { gte: new Date(fromSec * 1000), lte: new Date(asOfSec * 1000) }, price: { gt: 0 } },
    orderBy: [{ itemId: "asc" }, { observedAt: "asc" }],
    take: MAX_OBSERVATIONS + 1,
    select: { itemId: true, observedAt: true, price: true },
  });
  if (snapRows.length > MAX_OBSERVATIONS) {
    throw errors.validation({ observations: [`Simulation exceeds the bounded ${MAX_OBSERVATIONS}-observation budget`] });
  }
  const pointsByItem = new Map<number, Array<{ t: number; price: number }>>();
  for (const r of snapRows) {
    const list = pointsByItem.get(r.itemId) ?? [];
    list.push({ t: Math.floor(r.observedAt.getTime() / 1000), price: Number(r.price) });
    pointsByItem.set(r.itemId, list);
  }
  // 2.18.5 point-in-time sale evidence: load bounded daily observations by
  // observedDay (NOT observedAt), covering each decision day's trailing 30d
  // window. 2.18.6: daily aggregates are whole-day values, so a decision at
  // intraday timestamp t may only see strictly prior UTC days (observedDay <
  // decisionDay). The query therefore starts at day(fromSec) - 30d and stops
  // strictly before day(asOfSec); the simulator re-applies the per-decision
  // day boundary separately at every timestamp — no same-day or future
  // knowledge leaks into historical decisions. Null salePrice stays an
  // explicit no-sale day.
  const saleWindowStartMs = utcDayStartMs(fromSec) - 30 * DAY * 1000;
  const saleWindowEndMs = utcDayStartMs(asOfSec); // exclusive
  const saleRows = await db.tornItemSaleObservation.findMany({
    where: {
      itemId: { in: candidateIds },
      source: MARKET_SALE_SOURCE,
      observedDay: { gte: new Date(saleWindowStartMs), lt: new Date(saleWindowEndMs) },
    },
    orderBy: [{ itemId: "asc" }, { observedDay: "asc" }],
    take: MAX_SALE_OBSERVATIONS + 1,
    select: { itemId: true, observedDay: true, salePrice: true },
  });
  if (saleRows.length > MAX_SALE_OBSERVATIONS) {
    throw errors.validation({ observations: [`Sale observation history exceeds the bounded ${MAX_SALE_OBSERVATIONS}-row budget`] });
  }
  const saleObservationsByItem = new Map<number, Array<{ day: string; salePrice: number | null }>>();
  for (const r of saleRows) {
    const day = r.observedDay.toISOString().slice(0, 10);
    const list = saleObservationsByItem.get(r.itemId) ?? [];
    if (list.some((p) => p.day === day)) continue;
    list.push({ day, salePrice: safeNum(r.salePrice) });
    saleObservationsByItem.set(r.itemId, list);
  }

  const simInput = {
    strategy: input.strategy,
    window: input.window,
    fromSec,
    toSec: asOfSec,
    asOfSec,
    capital: input.capital,
    sizingPct: input.sizingPct,
    feeBps: input.feeBps,
    maxHoldingDays: input.maxHoldingDays,
    entryDipPct: input.entryDipPct,
    exitGainPct: input.exitGainPct,
    breakoutPct: input.breakoutPct,
    stopLossPct: input.stopLossPct,
    takeProfitPct: input.takeProfitPct,
    minSaleDays: input.minSaleDays,
    pointsByItem,
    saleObservationsByItem,
  };
  const metrics = runBacktest(simInput);
  const inputHash = sha256(simInput);
  const resultHash = sha256(metrics);
  const limits = {
    observations: snapRows.length,
    strategies: 1,
    fromSec,
    toSec: asOfSec,
    disclosures: metrics.limitations,
  };
  const row = await db.tradingBacktestRun.create({
    data: {
      userId,
      strategy: input.strategy,
      window: input.window,
      asOfSec: BigInt(asOfSec),
      inputHash,
      resultHash,
      metrics: metrics as unknown as object,
      limits,
    },
  });
  return toRunView(row);
}

export async function listBacktests(
  userId: string,
  opts: { strategy?: BacktestStrategy; window?: BacktestWindow; limit?: number } = {}
): Promise<BacktestRunView[]> {
  const db = getPrismaClient();
  const rows = await db.tradingBacktestRun.findMany({
    where: { userId, ...(opts.strategy ? { strategy: opts.strategy } : {}), ...(opts.window ? { window: opts.window } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: Math.min(LIST_CAP, Math.max(1, opts.limit ?? LIST_CAP)),
  });
  return rows.map(toRunView);
}

/** Compare 2..5 runs owned by this profile; a foreign ID is 404. */
export async function compareBacktests(userId: string, ids: readonly string[]): Promise<{
  runs: BacktestRunView[];
  disclosures: string[];
}> {
  if (ids.length < 2 || ids.length > MAX_COMPARE) throw errors.validation({ ids: [`Provide 2..${MAX_COMPARE} run IDs`] });
  const db = getPrismaClient();
  const rows = await db.tradingBacktestRun.findMany({ where: { id: { in: [...ids] }, userId } });
  if (rows.length !== new Set(ids).size) throw errors.notFound("Backtest run");
  return {
    runs: rows.map(toRunView),
    disclosures: [
      "Side-by-side simulated `backtest` metrics only — never paper or actual results, never recommendations.",
      "Compare runs with the same window, capital and fee assumption for a fair descriptive comparison.",
    ],
  };
}
