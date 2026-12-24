/**
 * trading routes (AUD-37/A1 domain split of registerRoutes). Registration
 * order vs. the original single file: see routes.ts composer note.
 */
import type { FastifyInstance } from "fastify";
import { currentUser, idParam, itemIdParam } from "./helpers.js";
import { errors } from "../errors.js";
import { checkRateLimit } from "../ratelimit.js";
import { createSavedDeal, deleteSavedDeal, getItemAnalysis, getMarketOverview, getOpportunities, listSavedDeals, updateSavedDeal } from "../services/dealFinder.js";
import { createPriceTarget, createTransaction, createWatchlistItem, deletePriceTarget, deleteTransaction, deleteWatchlistItem, getItemIntelligence, getItemPriceHistory, getTradingOverview, listPortfolio, listPriceTargets, listTransactions, listWatchlist, searchTradingCatalog, updatePositionNote, updatePriceTarget, updateTransaction, updateWatchlistItem } from "../services/trading.js";
import { DEFAULT_TRADING_PRICE_HISTORY_RANGE, DealStatusSchema, IntelligenceChannelsSchema, IntelligenceSellPriceBasisSchema, SavedDealCreateInputSchema, SavedDealUpdateInputSchema, TradingPositionUpdateInputSchema, TradingPriceHistoryRangeSchema, TradingPriceTargetCreateInputSchema, TradingPriceTargetUpdateInputSchema, TradingTransactionCreateInputSchema, TradingTransactionTypeSchema, TradingWatchlistCreateInputSchema, TradingWatchlistUpdateInputSchema } from "@tornscope/shared";
import { getIntelligenceDashboard } from "../services/tradingIntelligence.js";
import { collectSaleHistory, getMarketAnomalies, getMarketExpansion, getMarketHeatmap, getMarketLiquidity, getMarketTrends } from "../services/marketIntelligence.js";
import { getPortfolioIntelligence } from "../services/portfolioIntelligence.js";
import { compareBacktests, createBacktest, getTradingSignals, listBacktests } from "../services/tradingSignals.js";
import { BacktestCreateInputSchema, BacktestStrategySchema, BacktestWindowSchema, CollectSaleHistoryInputSchema, MarketWindowSchema, PortfolioIntelligenceWindowSchema } from "@tornscope/shared";
import { FastifyRequest } from "fastify";
import { z } from "zod";

export function registerTradingRoutes(app: FastifyInstance): void {
  /* --------------------- 2.14.0: Trading Foundation ---------------------- */

  // All trading routes scope to the session profile; writes are rate-limited
  // like goals. Money math lives server-side (analytics replay) — clients
  // only send intended transactions and render the computed figures.
  const tradingWrite = (req: FastifyRequest) => {
    const limit = checkRateLimit("trading-write", currentUser(req).id, 60, 10 * 60_000);
    if (!limit.ok) throw errors.rateLimited("Too many trading changes — try again later.", limit.retryAfterSeconds);
  };
  // idParam/itemIdParam: shared helpers (AUD-37) — see helpers.ts.

  app.get("/api/trading/overview", async (req) => getTradingOverview(currentUser(req).id));

  app.get("/api/trading/catalog", async (req) => {
    const query = z
      .object({ q: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(50).optional() })
      .safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    return searchTradingCatalog(currentUser(req).id, query.data.q ?? "", query.data.limit ?? 20);
  });

  app.get("/api/trading/watchlist", async (req) => listWatchlist(currentUser(req).id));
  app.post("/api/trading/watchlist", async (req, reply) => {
    tradingWrite(req);
    const body = TradingWatchlistCreateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return reply.code(201).send(await createWatchlistItem(currentUser(req).id, body.data));
  });
  app.patch("/api/trading/watchlist/:id", async (req) => {
    tradingWrite(req);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    const body = TradingWatchlistUpdateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return updateWatchlistItem(currentUser(req).id, params.data.id, body.data);
  });
  app.delete("/api/trading/watchlist/:id", async (req) => {
    tradingWrite(req);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    return deleteWatchlistItem(currentUser(req).id, params.data.id);
  });

  app.get("/api/trading/targets", async (req) => {
    const query = z.object({ itemId: z.coerce.number().int().positive().max(2_147_483_647).optional() }).safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    return listPriceTargets(currentUser(req).id, query.data.itemId);
  });
  app.post("/api/trading/targets", async (req, reply) => {
    tradingWrite(req);
    const body = TradingPriceTargetCreateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return reply.code(201).send(await createPriceTarget(currentUser(req).id, body.data));
  });
  app.patch("/api/trading/targets/:id", async (req) => {
    tradingWrite(req);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    const body = TradingPriceTargetUpdateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return updatePriceTarget(currentUser(req).id, params.data.id, body.data);
  });
  app.delete("/api/trading/targets/:id", async (req) => {
    tradingWrite(req);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    return deletePriceTarget(currentUser(req).id, params.data.id);
  });

  app.get("/api/trading/portfolio", async (req) => listPortfolio(currentUser(req).id));
  app.patch("/api/trading/portfolio/:itemId", async (req) => {
    tradingWrite(req);
    const params = itemIdParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    const body = TradingPositionUpdateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return updatePositionNote(currentUser(req).id, params.data.itemId, body.data.note ?? null);
  });

  app.get("/api/trading/transactions", async (req) => {
    const query = z
      .object({
        itemId: z.coerce.number().int().positive().max(2_147_483_647).optional(),
        type: TradingTransactionTypeSchema.optional(),
        from: z.coerce.number().int().positive().optional(),
        to: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        cursor: z.string().max(256).optional(),
      })
      .safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    return listTransactions(currentUser(req).id, { ...query.data, limit: query.data.limit ?? 50 });
  });
  app.post("/api/trading/transactions", async (req, reply) => {
    tradingWrite(req);
    const body = TradingTransactionCreateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return reply.code(201).send(await createTransaction(currentUser(req).id, body.data));
  });
  app.patch("/api/trading/transactions/:id", async (req) => {
    tradingWrite(req);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    const body = TradingTransactionCreateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return updateTransaction(currentUser(req).id, params.data.id, body.data);
  });
  app.delete("/api/trading/transactions/:id", async (req) => {
    tradingWrite(req);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    return deleteTransaction(currentUser(req).id, params.data.id);
  });

  app.get("/api/trading/items/:itemId", async (req) => {
    const params = itemIdParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    return getItemIntelligence(currentUser(req).id, params.data.itemId);
  });

  // Market Intelligence (2.14.1): forward-only daily observations of
  // Torn's reported market price. Global reference data; the range query
  // is validated, unknown ranges answer 400 — never a guessed window.
  app.get("/api/trading/items/:itemId/price-history", async (req) => {
    const params = itemIdParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    const query = z
      .object({ range: TradingPriceHistoryRangeSchema.optional() })
      .safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    return getItemPriceHistory(
      currentUser(req).id,
      params.data.itemId,
      query.data.range ?? DEFAULT_TRADING_PRICE_HISTORY_RANGE
    );
  });

  /* --------------------- 2.14.2: Deal Finder ---------------------- */

  // Scanner computes on read from snapshots (hard data gates inside the
  // service); saved deals are personal plans, never journal entries.
  // 2.15.2 Market Overview: global coverage + catalog-wide movers + top signals.
  app.get("/api/trading/market/overview", async (req) => {
    return getMarketOverview(currentUser(req).id);
  });

  // 2.18.2 Portfolio Intelligence: journal-authoritative as-of replays,
  // capital allocation, investment analysis and informational risk flags.
  app.get("/api/trading/portfolio/intelligence", async (req) => {
    const q = z.object({ window: PortfolioIntelligenceWindowSchema.default("90d") }).safeParse(req.query);
    if (!q.success) throw errors.validation(q.error.flatten());
    return getPortfolioIntelligence(currentUser(req).id, q.data.window);
  });

  // 2.18.3 Trading Signals & Backtesting: deterministic rule-based signals
  // and reproducible `asOf` simulations persisted as read-only run history.
  app.get("/api/trading/signals", async (req) => getTradingSignals(currentUser(req).id));
  app.post("/api/trading/backtests", async (req, reply) => {
    const body = BacktestCreateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return reply.code(201).send(await createBacktest(currentUser(req).id, body.data));
  });
  app.get("/api/trading/backtests", async (req) => {
    const query = z
      .object({
        strategy: BacktestStrategySchema.optional(),
        window: BacktestWindowSchema.optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
      })
      .safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    return listBacktests(currentUser(req).id, query.data);
  });
  app.get("/api/trading/backtests/compare", async (req) => {
    const query = z.object({ ids: z.string().min(1).max(600) }).safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    const ids = query.data.ids.split(",").map((s) => s.trim()).filter(Boolean);
    return compareBacktests(currentUser(req).id, ids);
  });

  // 2.18.1 Market Intelligence Expansion: window-bounded read endpoints;
  // unsupported windows are disclosed, never extrapolated. All market
  // observations are global data (no user identifiers in any response).
  const windowQuery = (req: FastifyRequest): import("@tornscope/shared").MarketWindow => {
    const q = z.object({ window: MarketWindowSchema.default("30d") }).safeParse(req.query);
    if (!q.success) throw errors.validation(q.error.flatten());
    return q.data.window;
  };

  app.get("/api/trading/market/heatmap", async (req) => getMarketHeatmap(windowQuery(req)));
  app.get("/api/trading/market/trends", async (req) => getMarketTrends(windowQuery(req)));
  app.get("/api/trading/market/liquidity", async (req) => {
    const q = z.object({ window: MarketWindowSchema.default("30d"), items: z.coerce.number().int().min(1).max(200).default(50) }).safeParse(req.query);
    if (!q.success) throw errors.validation(q.error.flatten());
    return getMarketLiquidity(q.data.window, q.data.items);
  });
  app.get("/api/trading/market/anomalies", async (req) => getMarketAnomalies(windowQuery(req)));
  // 2.18.5: single snapshot for all four Market Expansion views (3 DB reads
  // instead of 12); the four individual endpoints remain for API consumers.
  app.get("/api/trading/market/expansion", async (req) => {
    const q = z.object({ window: MarketWindowSchema.default("30d"), items: z.coerce.number().int().min(1).max(200).default(50) }).safeParse(req.query);
    if (!q.success) throw errors.validation(q.error.flatten());
    return getMarketExpansion(q.data.window, q.data.items);
  });

  // Opt-in, explicitly user-triggered Torn itemhistory collection (<=5 items).
  app.post("/api/trading/market/collect-sale-history", async (req) => {
    const body = CollectSaleHistoryInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return collectSaleHistory(currentUser(req).id, body.data);
  });

  // 2.18.0 Trading Intelligence: additive filters/options on the same
  // scanner + a coherent dashboard over the same 60s cached market scan.
  app.get("/api/trading/intelligence/dashboard", async (req) => {
    const query = z
      .object({
        channel: IntelligenceChannelsSchema.optional(),
        quantity: z.coerce.number().int().min(1).max(10_000).optional(),
        feeBps: z.coerce.number().int().min(0).max(10_000).optional(),
        sellPriceBasis: IntelligenceSellPriceBasisSchema.optional(),
      })
      .safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    return getIntelligenceDashboard(currentUser(req).id, query.data);
  });

  app.get("/api/trading/deals/opportunities", async (req) => {
    const query = z
      .object({
        q: z.string().max(80).optional(),
        minMarginPct: z.coerce.number().min(-100).max(10_000).optional(),
        minScore: z.coerce.number().int().min(0).max(100).optional(),
        maxBuyPrice: z.coerce.number().int().positive().max(1_000_000_000_000_000).optional(),
        minConfidence: z.enum(["complete", "partial"]).optional(),
        watchlistOnly: z.enum(["true", "false"]).optional(),
        portfolioOnly: z.enum(["true", "false"]).optional(),
        sort: z.enum(["score", "margin", "deviation", "freshness", "roi", "netProfit"]).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(512).optional(),
        minNetProfit: z.coerce.number().int().min(-1_000_000_000_000_000).max(1_000_000_000_000_000).optional(),
        minRoiPct: z.coerce.number().min(-100).max(10_000).optional(),
        channel: IntelligenceChannelsSchema.optional(),
        quantity: z.coerce.number().int().min(1).max(10_000).optional(),
        feeBps: z.coerce.number().int().min(0).max(10_000).optional(),
        sellPriceBasis: IntelligenceSellPriceBasisSchema.optional(),
      })
      .safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    const d = query.data;
    return getOpportunities(currentUser(req).id, {
      q: d.q,
      minMarginPct: d.minMarginPct,
      minScore: d.minScore,
      maxBuyPrice: d.maxBuyPrice,
      minConfidence: d.minConfidence,
      watchlistOnly: d.watchlistOnly === "true",
      portfolioOnly: d.portfolioOnly === "true",
      sort: d.sort,
      limit: d.limit ?? 25,
      cursor: d.cursor,
      minNetProfit: d.minNetProfit,
      minRoiPct: d.minRoiPct,
      channel: d.channel,
      quantity: d.quantity,
      feeBps: d.feeBps,
      sellPriceBasis: d.sellPriceBasis,
    });
  });

  app.get("/api/trading/items/:itemId/analysis", async (req) => {
    const params = itemIdParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    return getItemAnalysis(currentUser(req).id, params.data.itemId);
  });

  app.get("/api/trading/deals", async (req) => {
    const query = z
      .object({
        status: DealStatusSchema.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(512).optional(),
      })
      .safeParse(req.query);
    if (!query.success) throw errors.validation(query.error.flatten());
    return listSavedDeals(currentUser(req).id, { status: query.data.status, limit: query.data.limit ?? 50, cursor: query.data.cursor });
  });

  app.post("/api/trading/deals", async (req, reply) => {
    tradingWrite(req);
    const body = SavedDealCreateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return reply.code(201).send(await createSavedDeal(currentUser(req).id, body.data));
  });

  app.patch("/api/trading/deals/:id", async (req) => {
    tradingWrite(req);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    const body = SavedDealUpdateInputSchema.safeParse(req.body);
    if (!body.success) throw errors.validation(body.error.flatten());
    return updateSavedDeal(currentUser(req).id, params.data.id, body.data);
  });

  app.delete("/api/trading/deals/:id", async (req) => {
    tradingWrite(req);
    const params = idParam.safeParse(req.params);
    if (!params.success) throw errors.validation(params.error.flatten());
    return deleteSavedDeal(currentUser(req).id, params.data.id);
  });

}
