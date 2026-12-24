import { z } from "zod";
import {
  MarketWindowSchema,
  PortfolioIntelligenceWindowSchema,
  type AiToolDescriptor,
  type AnalystEvidenceClass,
} from "@tornscope/shared";
import type { AnalystFact, AnalystToolResult } from "@tornscope/analytics";
import { getOpportunities } from "./dealFinder.js";
import { getMarketAnomalies, getMarketHeatmap } from "./marketIntelligence.js";
import { getPortfolioIntelligence } from "./portfolioIntelligence.js";
import { getTradingSignals, listBacktests } from "./tradingSignals.js";
import { getItemIntelligence } from "./trading.js";

/**
 * 2.18.4 — strictly read-only Zod tool registry for the AI Trading Analyst.
 * Every execution is bound to `userId` from the authenticated session
 * (never from the question or provider output), bounded by call count,
 * timeout and serialized byte budget. No mutating function exists here.
 */
export const AI_TOOL_MAX_CALLS = 4;
export const AI_TOOL_TIMEOUT_MS = 2_500;
export const AI_TOOL_MAX_OUTPUT_BYTES = 64 * 1024;

const fact = (
  metric: string,
  label: string,
  value: number | string | null,
  opts: {
    unit?: AnalystFact["unit"];
    window: string;
    asOf: number;
    source: string;
    tool: string;
    evidenceClass: AnalystEvidenceClass;
  }
): AnalystFact => ({
  metric,
  label,
  value,
  numericValue: typeof value === "number" ? value : null,
  unit: opts.unit,
  window: opts.window,
  asOf: opts.asOf,
  source: opts.source,
  tool: opts.tool,
  evidenceClass: opts.evidenceClass,
});

export interface AiToolDefinition {
  descriptor: AiToolDescriptor;
  schema: z.ZodTypeAny;
  run: (userId: string, args: never, asOfSec: number) => Promise<AnalystFact[]>;
}

const define = <S extends z.ZodTypeAny>(
  name: string,
  description: string,
  schema: S,
  run: (userId: string, args: z.infer<S>, asOfSec: number) => Promise<AnalystFact[]>
): AiToolDefinition => ({ descriptor: { name, description, readOnly: true }, schema, run: run as AiToolDefinition["run"] });

export const AI_ANALYST_TOOL_REGISTRY: Record<string, AiToolDefinition> = {
  get_portfolio_intelligence: define(
    "get_portfolio_intelligence",
    "Read-only personal portfolio performance, capital allocation, investment analysis and informational risk flags.",
    z.object({ window: PortfolioIntelligenceWindowSchema.default("90d") }).strict(),
    async (userId, args, asOfSec) => {
      const r = await getPortfolioIntelligence(userId, args.window);
      const t = "get_portfolio_intelligence";
      const w = r.window;
      const s = "authoritative_journal";
      return [
        fact("invested_cost", "Known invested cost", r.performance.investedCost, { unit: "money", window: w, asOf: asOfSec, source: s, tool: t, evidenceClass: "verified_data" }),
        fact("market_value_estimate", "Estimated market value", r.performance.marketValue, { unit: "money", window: w, asOf: asOfSec, source: "estimated_catalog_price", tool: t, evidenceClass: "estimate" }),
        fact("realized_pnl", "Realized P&L", r.performance.realizedPnl, { unit: "money", window: w, asOf: asOfSec, source: s, tool: t, evidenceClass: "calculated_metric" }),
        fact("unrealized_pnl", "Unrealized P&L (estimated)", r.performance.unrealizedPnl, { unit: "money", window: w, asOf: asOfSec, source: "estimated_catalog_price", tool: t, evidenceClass: "estimate" }),
        fact("total_return", "Total return", r.performance.totalReturn, { unit: "money", window: w, asOf: asOfSec, source: s, tool: t, evidenceClass: "calculated_metric" }),
        fact("roi_pct", "Return on invested capital", r.performance.roiPct, { unit: "pct", window: w, asOf: asOfSec, source: s, tool: t, evidenceClass: "calculated_metric" }),
        fact("cash_balance", "Journal cash balance", r.allocation.cashBalance, { unit: "money", window: w, asOf: asOfSec, source: s, tool: t, evidenceClass: "verified_data" }),
        fact("concentration_hhi", "Concentration HHI", r.allocation.hhi, { unit: "text", window: w, asOf: asOfSec, source: s, tool: t, evidenceClass: "calculated_metric" }),
        fact("unknown_basis_positions", "Positions with unknown basis", r.performance.unknownBasisPositions, { unit: "count", window: w, asOf: asOfSec, source: s, tool: t, evidenceClass: "verified_data" }),
        fact("risk_flag_count", "Informational risk flags", r.riskFlags.length, { unit: "count", window: w, asOf: asOfSec, source: "informational_evidence", tool: t, evidenceClass: "calculated_metric" }),
      ];
    }
  ),
  get_trading_signals: define(
    "get_trading_signals",
    "Read-only evidence-graded market signals and their exact sources.",
    z.object({}).strict(),
    async (_userId, _args, asOfSec) => {
      const r = await getTradingSignals(_userId);
      const t = "get_trading_signals";
      const w = "30d";
      const evidenceClass: AnalystEvidenceClass = "historical_observation";
      const out: AnalystFact[] = [
        fact("confirmed_signal_count", "Confirmed-observation signals", r.evidenceCounts.confirmed_observation, { unit: "count", window: w, asOf: asOfSec, source: "observed_series", tool: t, evidenceClass: "verified_data" }),
        fact("statistical_signal_count", "Statistical-indicator signals", r.evidenceCounts.statistical_indicator, { unit: "count", window: w, asOf: asOfSec, source: "observed_series", tool: t, evidenceClass: "calculated_metric" }),
        fact("inferred_signal_count", "Inferred-opportunity signals", r.evidenceCounts.inferred_opportunity, { unit: "count", window: w, asOf: asOfSec, source: "estimated_economics", tool: t, evidenceClass: "inference" }),
      ];
      for (const s of r.signals.slice(0, 4)) {
        const cls: AnalystEvidenceClass = s.evidenceClass === "confirmed_observation" ? "historical_observation"
          : s.evidenceClass === "statistical_indicator" ? "calculated_metric" : "inference";
        out.push(fact(`signal_${s.kind}_${s.itemId}`, `Signal ${s.kind.replaceAll("_", " ")} on item #${s.itemId}`, s.changePct ?? s.observedValue, {
          unit: s.changePct != null ? "pct" : "text", window: s.window, asOf: s.asOfSec, source: s.sources.join("+"), tool: t, evidenceClass: cls,
        }));
      }
      void evidenceClass;
      return out;
    }
  ),
  get_market_heatmap: define(
    "get_market_heatmap",
    "Read-only windowed observed sale-activity coverage by category.",
    z.object({ window: MarketWindowSchema.default("30d") }).strict(),
    async (_userId, args, asOfSec) => {
      const r = await getMarketHeatmap(args.window);
      const t = "get_market_heatmap";
      return [
        fact("sale_coverage_pct", "Observed sale-day coverage", r.coverage.coveragePct, { unit: "pct", window: r.window, asOf: asOfSec, source: "market_itemhistory_daily_average", tool: t, evidenceClass: "historical_observation" }),
        fact("sale_days_observed", "Observed sale days", r.coverage.saleDays, { unit: "count", window: r.window, asOf: asOfSec, source: "market_itemhistory_daily_average", tool: t, evidenceClass: "historical_observation" }),
        fact("no_sale_days_observed", "Explicit no-sale days", r.coverage.noSaleDays, { unit: "count", window: r.window, asOf: asOfSec, source: "market_itemhistory_daily_average", tool: t, evidenceClass: "historical_observation" }),
        fact("heatmap_categories", "Categories with observed sale data", r.categories.length, { unit: "count", window: r.window, asOf: asOfSec, source: "market_itemhistory_daily_average", tool: t, evidenceClass: "calculated_metric" }),
      ];
    }
  ),
  get_market_anomalies: define(
    "get_market_anomalies",
    "Read-only observed market anomalies with explicit evidence.",
    z.object({ window: MarketWindowSchema.default("30d") }).strict(),
    async (_userId, args, asOfSec) => {
      const r = await getMarketAnomalies(args.window);
      const t = "get_market_anomalies";
      const out: AnalystFact[] = [
        fact("anomaly_count", "Observed market anomalies", r.anomalies.length, { unit: "count", window: r.window, asOf: asOfSec, source: "market_itemhistory_daily_average", tool: t, evidenceClass: "calculated_metric" }),
      ];
      for (const a of r.anomalies.slice(0, 3)) {
        out.push(fact(`anomaly_${a.kind}_${a.itemId}`, `Anomaly ${a.kind.replaceAll("_", " ")} on item #${a.itemId}`, a.changePct, {
          unit: "pct", window: r.window, asOf: asOfSec, source: "market_itemhistory_daily_average", tool: t, evidenceClass: "historical_observation",
        }));
      }
      return out;
    }
  ),
  get_backtest_runs: define(
    "get_backtest_runs",
    "Read-only summary of this profile's simulated backtest run history (never paper/actual trades).",
    z.object({}).strict(),
    async (userId, _args, asOfSec) => {
      const runs = await listBacktests(userId);
      const t = "get_backtest_runs";
      const out: AnalystFact[] = [fact("backtest_run_count", "Saved simulated backtest runs", runs.length, { unit: "count", window: "all", asOf: asOfSec, source: "backtest_simulation", tool: t, evidenceClass: "verified_data" })];
      const latest = runs[0];
      if (latest) {
        out.push(fact("latest_backtest_return_pct", "Latest simulated backtest return", latest.metrics.totalReturnPct, { unit: "pct", window: latest.window, asOf: latest.asOfSec, source: "backtest_simulation", tool: t, evidenceClass: "calculated_metric" }));
        out.push(fact("latest_backtest_trades", "Latest simulated backtest trades", latest.metrics.trades, { unit: "count", window: latest.window, asOf: latest.asOfSec, source: "backtest_simulation", tool: t, evidenceClass: "calculated_metric" }));
        out.push(fact("latest_backtest_completeness_pct", "Latest simulated backtest day coverage", latest.metrics.completenessPct, { unit: "pct", window: latest.window, asOf: latest.asOfSec, source: "backtest_simulation", tool: t, evidenceClass: "historical_observation" }));
      }
      return out;
    }
  ),
  get_opportunities: define(
    "get_opportunities",
    "Read-only gated Deal Finder opportunities and estimated economics.",
    z.object({ limit: z.number().int().min(1).max(10).default(5) }).strict(),
    async (userId, args, asOfSec) => {
      const r = await getOpportunities(userId, { limit: args.limit });
      const t = "get_opportunities";
      const out: AnalystFact[] = [fact("opportunity_count", "Gated opportunity candidates", r.items.length, { unit: "count", window: "30d", asOf: asOfSec, source: "estimated_economics", tool: t, evidenceClass: "verified_data" })];
      const top = r.items[0];
      if (top?.intelligence?.economics) {
        out.push(fact("top_opportunity_roi_pct", `Estimated ROI for #${top.itemId}`, top.intelligence.economics.roiPct, { unit: "pct", window: "30d", asOf: asOfSec, source: "estimated_economics", tool: t, evidenceClass: "estimate" }));
        out.push(fact("top_opportunity_net_profit", `Estimated net profit for #${top.itemId}`, top.intelligence.economics.netProfit, { unit: "money", window: "30d", asOf: asOfSec, source: "estimated_economics", tool: t, evidenceClass: "estimate" }));
      }
      return out;
    }
  ),
  get_item_intelligence: define(
    "get_item_intelligence",
    "Read-only observed catalog price and personal position context for one item.",
    z.object({ itemId: z.number().int().positive().max(10_000_000) }).strict(),
    async (userId, args, asOfSec) => {
      const r = await getItemIntelligence(userId, args.itemId);
      const t = "get_item_intelligence";
      return [
        fact(`item_${args.itemId}_market_price`, `Catalog price for #${args.itemId}`, r.marketPrice, { unit: "money", window: "as_of", asOf: asOfSec, source: "torn_items_market_price", tool: t, evidenceClass: "historical_observation" }),
        fact(`item_${args.itemId}_position_quantity`, `Position quantity for #${args.itemId}`, r.position?.quantity ?? 0, { unit: "count", window: "as_of", asOf: asOfSec, source: "authoritative_journal", tool: t, evidenceClass: "verified_data" }),
      ];
    }
  ),
};

export const AI_ANALYST_TOOL_DESCRIPTORS: AiToolDescriptor[] = Object.values(AI_ANALYST_TOOL_REGISTRY).map((d) => d.descriptor);

/** Deterministic intent routing — never chosen by an untrusted provider. */
export function selectAnalystTools(question: string): Array<{ name: string; args: Record<string, unknown> }> {
  const q = question.toLowerCase();
  const tools: Array<{ name: string; args: Record<string, unknown> }> = [];
  const add = (name: string, args: Record<string, unknown> = {}) => {
    if (tools.length < AI_TOOL_MAX_CALLS && !tools.some((t) => t.name === name)) tools.push({ name, args });
  };
  const itemMatch = q.match(/#?\b(\d{3,7})\b/);
  if (/portfolio|return|pnl|p&l|performance|basis|cash|hold|invest|concentrat|hhi|risk/.test(q)) {
    add("get_portfolio_intelligence", { window: /180/.test(q) ? "180d" : /30/.test(q) ? "30d" : "90d" });
  }
  if (/signal|move|drop|spike|outlier|volatil/.test(q)) add("get_trading_signals");
  if (/market|sale|liquid|heatmap|anomal/.test(q)) {
    add("get_market_heatmap", { window: /180/.test(q) ? "180d" : /30/.test(q) ? "30d" : "90d" });
    add("get_market_anomalies", { window: /180/.test(q) ? "180d" : /30/.test(q) ? "30d" : "90d" });
  }
  if (/backtest|simulat|strateg/.test(q)) add("get_backtest_runs");
  if (/opportunit|deal|roi|arbitrage/.test(q)) add("get_opportunities", { limit: 5 });
  if (itemMatch) add("get_item_intelligence", { itemId: Number(itemMatch[1]) });
  if (tools.length === 0) {
    add("get_portfolio_intelligence", { window: "90d" });
    add("get_trading_signals");
  }
  return tools.slice(0, AI_TOOL_MAX_CALLS);
}

/** Execute one bounded read-only tool; returns null on invalid/unknown tool. */
export async function executeAnalystTool(
  userId: string,
  name: string,
  rawArgs: unknown,
  asOfSec: number
): Promise<AnalystToolResult | null> {
  const def = AI_ANALYST_TOOL_REGISTRY[name];
  if (!def) return null;
  const parsed = def.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const facts = await Promise.race([
      def.run(userId, parsed.data as never, asOfSec),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Tool timeout")), AI_TOOL_TIMEOUT_MS);
      }),
    ]);
    const serialized = JSON.stringify(facts);
    if (Buffer.byteLength(serialized, "utf8") > AI_TOOL_MAX_OUTPUT_BYTES) return null;
    return { tool: name, facts };
  } catch {
    return null; // Individual tool failures never leak details or crash the ask.
  } finally {
    if (timer) clearTimeout(timer);
  }
}
