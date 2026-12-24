<script lang="ts">
  import { onMount } from "svelte";
  import {
    formatDate,
    formatDateTime,
    formatDecimal,
    formatMoneyCompact,
    formatMoneyFull,
    formatNumberCompact,
    formatSignedMoneyCompact,
    sentimentFor,
    type DealEvaluationView,
    type DealItemAnalysis,
    type SavedDealCreateInput,
    type SavedDealUpdateInput,
    type SavedDealView,
    type TradingCatalogItem,
    type TradingItemIntelligence,
    type TradingItemPriceHistory,
    type TradingOverview,
    type TradingPortfolioResponse,
    type TradingPriceHistoryRange,
    type TradingPriceTargetView,
    type TradingTransactionView,
    type TradingWatchlistItemView,
    type MarketOverviewResponse,
    type IntelligenceDashboard,
    type MarketWindow,
    type MarketHeatmapResponse,
    type MarketTrendsResponse,
    type MarketLiquidityResponse,
    type MarketAnomaliesResponse,
    type CollectSaleHistoryResponse,
    type PortfolioIntelligenceResponse,
    type PortfolioIntelligenceWindow,
    type TradingSignalsResponse,
    type BacktestCreatePayload,
    type BacktestRunView,
    type AiAnalystStatusResponse,
    type AnalystAnswer,
  } from "@tornscope/shared";
  import { endpoints, ApiClientError } from "$lib/api";
  import { formatRelative } from "$lib/reltime";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import KpiCard from "$lib/components/KpiCard.svelte";
  import SegmentedControl from "$lib/components/SegmentedControl.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";
  import ConfirmDialog from "$lib/components/ConfirmDialog.svelte";
  import SectionHeader from "$lib/components/SectionHeader.svelte";
  import ItemPicker from "$lib/components/trading/ItemPicker.svelte";
  import TransactionForm from "$lib/components/trading/TransactionForm.svelte";
  import PriceHistoryChart from "$lib/components/trading/PriceHistoryChart.svelte";
  import DealCalculator from "$lib/components/trading/DealCalculator.svelte";
  import SavedDealsPanel from "$lib/components/trading/SavedDealsPanel.svelte";
  import MarketOverviewPanel from "$lib/components/trading/MarketOverviewPanel.svelte";
  import IntelligenceDashboardPanel from "$lib/components/trading/IntelligenceDashboardPanel.svelte";
  import MarketExpansionPanel from "$lib/components/trading/MarketExpansionPanel.svelte";
  import PortfolioIntelligencePanel from "$lib/components/trading/PortfolioIntelligencePanel.svelte";
  import TradingSignalsPanel from "$lib/components/trading/TradingSignalsPanel.svelte";
  import BacktestingPanel from "$lib/components/trading/BacktestingPanel.svelte";
  import AnalystPanel from "$lib/components/trading/AnalystPanel.svelte";
  import {
    TX_TYPE_LABELS,
    PRICE_HISTORY_RANGE_OPTIONS,
    DEAL_SORT_OPTIONS,
    availabilityLabel,
    dealConfidenceLabel,
    dealGateReasonLabel,
    dealSignalLabel,
    formatChangePct,
    liquidityTierLabel,
    intInputValue,
    type DealSegment,
    localInputToUnix,
    moneyInputValue,
    parseItemId,
    parseTradingTab,
    sortPortfolio,
    targetState,
    tradingHref,
    type PortfolioSortKey,
    type TradingTab,
  } from "$lib/trading-view";

  /**
   * Trading (2.14.0) — one hub page with tabs (nav IA caps routes at one
   * level). All money math is server-side (analytics replay); this page only
   * renders computed figures, labels estimates, and never shows an unknown
   * value as zero. See docs/TRADING.md.
   */

  let overview = $state<TradingOverview | null>(null);
  let watchlist = $state<TradingWatchlistItemView[]>([]);
  let portfolio = $state<TradingPortfolioResponse | null>(null);
  let transactions = $state<TradingTransactionView[]>([]);
  let intel = $state<TradingItemIntelligence | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let loadSeq = 0;

  let tab = $state<TradingTab>("overview");
  let itemId = $state<number | null>(null);

  let actionError = $state<string | null>(null);
  let busy = $state(false);
  let confirmDeleteTx = $state(false);
  let confirmDeleteWatch = $state(false);

  // Transaction form state.
  let showTxForm = $state(false);
  let editingTx = $state<TradingTransactionView | null>(null);
  let txBusy = $state(false);
  let deleteTx = $state<TradingTransactionView | null>(null);
  let txTypeFilter = $state("");
  let txItemFilter = $state<TradingCatalogItem | null>(null);
  let txFromDate = $state("");
  let txToDate = $state("");

  // Watchlist add/edit state.
  let watchPick = $state<TradingCatalogItem | null>(null);
  let watchBuy = $state("");
  let watchSell = $state("");
  let watchNote = $state("");
  let watchError = $state<string | null>(null);
  let addingWatch = $state(false);
  let editWatchId = $state<string | null>(null);
  let editBuy = $state("");
  let editSell = $state("");
  let editMin = $state("");
  let editMax = $state("");
  let editNote = $state("");
  let deleteWatch = $state<TradingWatchlistItemView | null>(null);

  // Watchlist display filters.
  let watchSearch = $state("");
  let watchActiveOnly = $state(false);
  let watchSort = $state<"name" | "priceAsc" | "priceDesc">("name");

  // Portfolio display.
  let portfolioSort = $state<PortfolioSortKey>("value");
  let hideClosed = $state(true);

  // Item-tab target form.
  let targetDirection = $state<"below" | "above">("below");
  let targetThreshold = $state("");
  let targetNote = $state("");
  let targetError = $state<string | null>(null);
  let intelNoteDraft = $state("");
  let intelNoteSavedTick = $state(0);

  // AI Trading Analyst (2.18.4) state — optional, disabled by default.
  let analystStatus = $state<AiAnalystStatusResponse | null>(null);
  let analystStatusError = $state<string | null>(null);
  let analystAnswer = $state<AnalystAnswer | null>(null);
  let analystAsking = $state(false);
  let analystError = $state<string | null>(null);

  // Trading Signals & Backtesting (2.18.3) state.
  let signals = $state<TradingSignalsResponse | null>(null);
  let signalsLoading = $state(false);
  let signalsError = $state<string | null>(null);
  let signalsSeq = 0;
  let backtestRuns = $state<BacktestRunView[]>([]);
  let backtestSelected = $state<BacktestRunView | null>(null);
  let backtestLoading = $state(false);
  let backtestRunning = $state(false);
  let backtestError = $state<string | null>(null);
  let backtestSeq = 0;
  let compareIds = $state<string[]>([]);
  let backtestComparison = $state<{ runs: BacktestRunView[]; disclosures: string[] } | null>(null);

  // Portfolio Intelligence (2.18.2) state.
  let portfolioIntelWindow = $state<PortfolioIntelligenceWindow>("90d");
  let portfolioIntel = $state<PortfolioIntelligenceResponse | null>(null);
  let portfolioIntelLoading = $state(false);
  let portfolioIntelError = $state<string | null>(null);
  let portfolioIntelSeq = 0;

  // Market Intelligence Expansion (2.18.1) sale-observation state.
  let marketWindow = $state<MarketWindow>("30d");
  let marketHeatmap = $state<MarketHeatmapResponse | null>(null);
  let marketTrends = $state<MarketTrendsResponse | null>(null);
  let marketLiquidity = $state<MarketLiquidityResponse | null>(null);
  let marketAnomalies = $state<MarketAnomaliesResponse | null>(null);
  let marketExpansionLoading = $state(false);
  let marketExpansionError = $state<string | null>(null);
  let marketExpansionSeq = 0;
  let collectingSales = $state(false);
  let collectSaleResult = $state<CollectSaleHistoryResponse | null>(null);
  let collectSaleError = $state<string | null>(null);

  // Market Intelligence (2.14.1) price-history state.
  let priceRange = $state<TradingPriceHistoryRange>("30d");
  let priceHistory = $state<TradingItemPriceHistory | null>(null);
  let priceHistoryLoading = $state(false);
  let priceHistorySeq = 0;

  // Trading Intelligence (2.18.0) dashboard state.
  let intelDashboard = $state<IntelligenceDashboard | null>(null);
  let intelLoading = $state(false);
  let intelError = $state<string | null>(null);
  let intelSeq = 0;
  let intelChannel = $state<"item_market" | "item_market_anonymous" | "bazaar" | "direct_trade">("item_market");
  let intelQuantityText = $state("1");
  let intelSellBasis = $state<"median_30d" | "conservative_quartile_30d">("median_30d");

  // Deal Finder (2.14.2) state.
  let dealSegment = $state<DealSegment>("opportunities");
  let opps = $state<DealEvaluationView[]>([]);
  let oppsCursor = $state<string | null>(null);
  let oppsLoading = $state(false);
  let oppQ = $state("");
  let oppMinScoreText = $state("");
  let oppMinMarginText = $state("");
  let oppMaxBuyText = $state("");
  let oppMinNetProfitText = $state("");
  let oppMinRoiText = $state("");
  let oppMinConfidence = $state("");
  let oppWatchOnly = $state(false);
  let oppPortOnly = $state(false);
  let oppSort = $state("score");
  let oppSeq = 0;
  let analysisPick = $state<TradingCatalogItem | null>(null);
  let analysis = $state<DealItemAnalysis | null>(null);
  let analysisLoading = $state(false);
  let analysisSeq = 0;
  let savedDeals = $state<SavedDealView[]>([]);
  let savedCursor = $state<string | null>(null);
  let savedLoading = $state(false);
  let savedSeq = 0;
  let marketOverview = $state<MarketOverviewResponse | null>(null);
  let marketLoading = $state(false);
  let marketError = $state<string | null>(null);
  let marketSeq = 0;
  let calcPreset = $state<{ item: TradingCatalogItem | null; buy: number | null; sell: number | null }>({
    item: null,
    buy: null,
    sell: null,
  });

  const TABS = [
    { value: "overview", label: "Overview" },
    { value: "intelligence", label: "Intelligence" },
    { value: "market", label: "Market" },
    { value: "signals", label: "Signals" },
    { value: "backtests", label: "Backtesting" },
    { value: "analyst", label: "Analyst" },
    { value: "watchlist", label: "Watchlist" },
    { value: "portfolio", label: "Portfolio" },
    { value: "transactions", label: "Transactions" },
    { value: "item", label: "Item intelligence" },
    { value: "deals", label: "Deal Finder" },
  ];

  const DEAL_SEGMENT_OPTIONS = [
    { value: "opportunities", label: "Opportunities" },
    { value: "analysis", label: "Item Analysis" },
    { value: "calculator", label: "Calculator" },
    { value: "saved", label: "Saved Deals" },
  ];

  const isEmpty = $derived(
    overview != null && overview.positionCount === 0 && overview.activeWatchlistCount === 0 && transactions.length === 0 && watchlist.length === 0
  );

  const shownWatchlist = $derived.by(() => {
    const q = watchSearch.trim().toLowerCase();
    let rows = watchlist.filter((w) => (!watchActiveOnly || w.active) && (!q || (w.name ?? "").toLowerCase().includes(q)));
    rows = [...rows].sort((a, b) => {
      if (watchSort === "name") return (a.name ?? "").localeCompare(b.name ?? "");
      const pa = a.marketPrice;
      const pb = b.marketPrice;
      if (pa == null && pb == null) return 0;
      if (pa == null) return 1;
      if (pb == null) return -1;
      return watchSort === "priceAsc" ? pa - pb : pb - pa;
    });
    return rows;
  });

  const shownPositions = $derived.by(() => {
    const rows = (portfolio?.positions ?? []).filter((p) => !hideClosed || p.quantity !== 0);
    return sortPortfolio(rows, portfolioSort, portfolioSort === "name" ? 1 : -1);
  });

  async function loadAll() {
    const seq = ++loadSeq;
    loading = true;
    error = null;
    try {
      const [ov, wl, pf, tx] = await Promise.all([
        endpoints.tradingOverview(),
        endpoints.tradingWatchlist(),
        endpoints.tradingPortfolio(),
        endpoints.tradingTransactions({
          limit: 100,
          type: txTypeFilter || undefined,
          itemId: txItemFilter?.itemId,
          from: txFromDate ? localInputToUnix(`${txFromDate}T00:00`) ?? undefined : undefined,
          to: txToDate ? (localInputToUnix(`${txToDate}T00:00`) ?? 0) + 86_399 : undefined,
        }),
      ]);
      if (seq !== loadSeq) return;
      overview = ov;
      watchlist = wl;
      portfolio = pf;
      transactions = tx.items;
      if (tab === "item" && itemId != null) await loadIntel(itemId, seq);
    } catch (err) {
      if (seq !== loadSeq) return;
      error = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  async function loadIntel(id: number, seq = ++loadSeq) {
    try {
      const res = await endpoints.tradingItem(id);
      if (seq !== loadSeq) return;
      intel = res;
      intelNoteDraft = res.position?.note ?? "";
      priceHistory = null;
      if (res.priceHistoryAvailable) void loadPriceHistory(id, priceRange);
    } catch (err) {
      if (seq !== loadSeq) return;
      actionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    }
  }

  async function loadPriceHistory(id: number, range: TradingPriceHistoryRange) {
    const seq = ++priceHistorySeq;
    priceHistoryLoading = true;
    try {
      const res = await endpoints.tradingItemPriceHistory(id, range);
      if (seq !== priceHistorySeq) return;
      priceHistory = res;
    } catch (err) {
      if (seq !== priceHistorySeq) return;
      priceHistory = null;
      actionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === priceHistorySeq) priceHistoryLoading = false;
    }
  }

  function setPriceRange(next: string) {
    priceRange = next as TradingPriceHistoryRange;
    priceHistory = null;
    if (itemId != null) void loadPriceHistory(itemId, priceRange);
  }

  /* Deal Finder (2.14.2) loaders — same seq-guard pattern as loadIntel. */

  const oppNum = (text: string): number | undefined => {
    const t = text.trim();
    if (t === "") return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  };

  async function loadOpportunities(reset: boolean) {
    const seq = ++oppSeq;
    oppsLoading = true;
    try {
      const minScoreRaw = oppMinScoreText.trim() === "" ? null : intInputValue(oppMinScoreText);
      const maxBuyRaw = oppMaxBuyText.trim() === "" ? null : moneyInputValue(oppMaxBuyText);
      const minNetProfitRaw = oppMinNetProfitText.trim() === "" ? null : moneyInputValue(oppMinNetProfitText);
      const minRoiRaw = oppNum(oppMinRoiText);
      const res = await endpoints.tradingOpportunities({
        q: oppQ.trim() || undefined,
        minMarginPct: oppNum(oppMinMarginText),
        minScore: minScoreRaw != null && !Number.isNaN(minScoreRaw) ? minScoreRaw : undefined,
        maxBuyPrice: maxBuyRaw != null && !Number.isNaN(maxBuyRaw) ? maxBuyRaw : undefined,
        minNetProfit: minNetProfitRaw != null && !Number.isNaN(minNetProfitRaw) ? minNetProfitRaw : undefined,
        minRoiPct: minRoiRaw ?? undefined,
        minConfidence: oppMinConfidence || undefined,
        watchlistOnly: oppWatchOnly,
        portfolioOnly: oppPortOnly,
        sort: oppSort,
        limit: 25,
        cursor: reset ? undefined : (oppsCursor ?? undefined),
      });
      if (seq !== oppSeq) return;
      opps = reset ? res.items : [...opps, ...res.items];
      oppsCursor = res.nextCursor;
    } catch (err) {
      if (seq !== oppSeq) return;
      actionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === oppSeq) oppsLoading = false;
    }
  }

  async function loadAnalysis(id: number) {
    const seq = ++analysisSeq;
    analysisLoading = true;
    try {
      const res = await endpoints.tradingItemAnalysis(id);
      if (seq !== analysisSeq) return;
      analysis = res;
    } catch (err) {
      if (seq !== analysisSeq) return;
      analysis = null;
      actionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === analysisSeq) analysisLoading = false;
    }
  }

  function openDealAnalysis(pick: TradingCatalogItem) {
    analysisPick = pick;
    analysis = null;
    dealSegment = "analysis";
    void loadAnalysis(pick.itemId);
  }

  function openOppAnalysis(o: DealEvaluationView) {
    openDealAnalysis({
      itemId: o.itemId,
      name: o.name ?? `Item #${o.itemId}`,
      type: o.type ?? "",
      marketPrice: o.currentPrice,
      // Last OBSERVED time is not a catalog-update time — leave unknown
      // rather than dressing observation time up as price-update time.
      priceUpdatedAt: null,
    });
  }

  function setDealSegment(next: string) {
    dealSegment = next as DealSegment;
    // Leaving the calculator clears any one-shot preset so a later remount
    // cannot snap the pick back to a stale "calculate with this item".
    if (dealSegment !== "calculator") calcPreset = { item: null, buy: null, sell: null };
    if (dealSegment === "saved") void loadSavedDeals(true);
    if (dealSegment === "opportunities" && opps.length === 0) void loadOpportunities(true);
  }

  async function loadSavedDeals(reset: boolean) {
    const seq = ++savedSeq;
    savedLoading = true;
    try {
      const res = await endpoints.tradingDeals({ limit: 50, cursor: reset ? undefined : (savedCursor ?? undefined) });
      if (seq !== savedSeq) return;
      savedDeals = reset ? res.items : [...savedDeals, ...res.items];
      savedCursor = res.nextCursor;
    } catch (err) {
      if (seq !== savedSeq) return;
      actionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === savedSeq) savedLoading = false;
    }
  }

  async function saveDealFromCalc(input: SavedDealCreateInput) {
    busy = true;
    actionError = null;
    try {
      await endpoints.tradingCreateDeal(input);
      calcPreset = { item: null, buy: null, sell: null };
      dealSegment = "saved";
      await loadSavedDeals(true);
    } catch (err) {
      actionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      busy = false;
    }
  }

  function updateSavedDeal(id: string, patch: SavedDealUpdateInput) {
    void act(async () => {
      await endpoints.tradingUpdateDeal(id, patch);
    }).then(() => void loadSavedDeals(true));
  }

  function deleteSavedDeal(id: string) {
    void act(async () => {
      await endpoints.tradingDeleteDeal(id);
    }).then(() => void loadSavedDeals(true));
  }

  async function loadMarketOverview() {
    const seq = ++marketSeq;
    marketLoading = true;
    marketError = null;
    try {
      const data = await endpoints.tradingMarketOverview();
      if (seq === marketSeq) marketOverview = data;
    } catch (err) {
      if (seq === marketSeq) marketError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === marketSeq) marketLoading = false;
    }
  }

  async function loadAnalystStatus() {
    analystStatusError = null;
    try {
      analystStatus = await endpoints.aiAnalystStatus();
    } catch (err) {
      analystStatusError = err instanceof ApiClientError ? err.message : (err as Error).message;
    }
  }

  async function askAnalyst(question: string) {
    analystAsking = true;
    analystError = null;
    try {
      analystAnswer = await endpoints.aiAnalystAsk(question);
    } catch (err) {
      analystError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      analystAsking = false;
    }
  }

  async function loadSignals() {
    const seq = ++signalsSeq;
    signalsLoading = true;
    signalsError = null;
    try {
      const data = await endpoints.tradingSignals();
      if (seq === signalsSeq) signals = data;
    } catch (err) {
      if (seq === signalsSeq) signalsError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === signalsSeq) signalsLoading = false;
    }
  }

  async function loadBacktests() {
    const seq = ++backtestSeq;
    backtestLoading = true;
    backtestError = null;
    try {
      const data = await endpoints.tradingListBacktests();
      if (seq === backtestSeq) {
        backtestRuns = data;
        if (!backtestSelected && data.length > 0) backtestSelected = data[0]!;
      }
    } catch (err) {
      if (seq === backtestSeq) backtestError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === backtestSeq) backtestLoading = false;
    }
  }

  async function runBacktest(input: BacktestCreatePayload) {
    backtestRunning = true;
    backtestError = null;
    backtestComparison = null;
    try {
      const created = await endpoints.tradingRunBacktest(input);
      backtestSelected = created;
      backtestRuns = [created, ...backtestRuns.filter((r) => r.id !== created.id)];
    } catch (err) {
      backtestError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      backtestRunning = false;
    }
  }

  async function compareSelectedBacktests() {
    backtestError = null;
    try {
      backtestComparison = await endpoints.tradingCompareBacktests(compareIds);
    } catch (err) {
      backtestError = err instanceof ApiClientError ? err.message : (err as Error).message;
    }
  }

  async function loadPortfolioIntelligence() {
    const seq = ++portfolioIntelSeq;
    portfolioIntelLoading = true;
    portfolioIntelError = null;
    try {
      const data = await endpoints.tradingPortfolioIntelligence(portfolioIntelWindow);
      if (seq === portfolioIntelSeq) portfolioIntel = data;
    } catch (err) {
      if (seq === portfolioIntelSeq) portfolioIntelError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === portfolioIntelSeq) portfolioIntelLoading = false;
    }
  }

  async function loadMarketExpansion() {
    const seq = ++marketExpansionSeq;
    marketExpansionLoading = true;
    marketExpansionError = null;
    try {
      const [heatmap, trends, liquidity, anomalies] = await Promise.all([
        endpoints.tradingMarketHeatmap(marketWindow),
        endpoints.tradingMarketTrends(marketWindow),
        endpoints.tradingMarketLiquidity(marketWindow),
        endpoints.tradingMarketAnomalies(marketWindow),
      ]);
      if (seq === marketExpansionSeq) {
        marketHeatmap = heatmap;
        marketTrends = trends;
        marketLiquidity = liquidity;
        marketAnomalies = anomalies;
      }
    } catch (err) {
      if (seq === marketExpansionSeq) marketExpansionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === marketExpansionSeq) marketExpansionLoading = false;
    }
  }

  async function collectSaleHistory(itemIds: number[]) {
    collectingSales = true;
    collectSaleError = null;
    collectSaleResult = null;
    try {
      collectSaleResult = await endpoints.tradingCollectSaleHistory(itemIds);
      await loadMarketExpansion();
    } catch (err) {
      collectSaleError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      collectingSales = false;
    }
  }

  async function loadIntelligenceDashboard() {
    const seq = ++intelSeq;
    intelLoading = true;
    intelError = null;
    try {
      const qty = intInputValue(intelQuantityText);
      const data = await endpoints.tradingIntelligenceDashboard({
        channel: intelChannel,
        quantity: qty != null && !Number.isNaN(qty) && qty > 0 ? qty : 1,
        sellPriceBasis: intelSellBasis,
      });
      if (seq === intelSeq) intelDashboard = data;
    } catch (err) {
      if (seq === intelSeq) intelError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      if (seq === intelSeq) intelLoading = false;
    }
  }

  onMount(() => {
    tab = parseTradingTab(window.location.search);
    itemId = parseItemId(window.location.search);
    void loadAll();
    if (tab === "deals") void loadOpportunities(true);
    if (tab === "market") {
      void loadMarketOverview();
      void loadMarketExpansion();
    }
    if (tab === "intelligence") void loadIntelligenceDashboard();
    if (tab === "portfolio") void loadPortfolioIntelligence();
    if (tab === "signals") void loadSignals();
    if (tab === "backtests") void loadBacktests();
    if (tab === "analyst") void loadAnalystStatus();
  });

  function setTab(next: TradingTab, item?: number) {
    tab = next;
    if (item != null) itemId = item;
    if (next === "item" && itemId != null) void loadIntel(itemId);
    if (next === "deals" && opps.length === 0) void loadOpportunities(true);
    if (next === "market") {
      if (marketOverview == null) void loadMarketOverview();
      if (marketHeatmap == null) void loadMarketExpansion();
    }
    if (next === "intelligence" && intelDashboard == null) void loadIntelligenceDashboard();
    if (next === "portfolio" && portfolioIntel == null) void loadPortfolioIntelligence();
    if (next === "signals" && signals == null) void loadSignals();
    if (next === "backtests" && backtestRuns.length === 0) void loadBacktests();
    if (next === "analyst" && analystStatus == null) void loadAnalystStatus();
    window.history.replaceState(null, "", tradingHref(next, next === "item" ? itemId : null));
  }

  function openItem(id: number) {
    itemId = id;
    setTab("item", id);
  }

  async function act(fn: () => Promise<void>) {
    busy = true;
    actionError = null;
    try {
      await fn();
      await loadAll();
      if (tab === "portfolio") void loadPortfolioIntelligence();
    } catch (err) {
      actionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function submitTx(payload: Record<string, unknown>) {
    txBusy = true;
    actionError = null;
    try {
      if (editingTx) await endpoints.tradingUpdateTransaction(editingTx.id, payload);
      else await endpoints.tradingCreateTransaction(payload);
      editingTx = null;
      showTxForm = false;
      await loadAll();
      void loadPortfolioIntelligence();
    } catch (err) {
      actionError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      txBusy = false;
    }
  }

  async function addWatch() {
    watchError = null;
    if (!watchPick) {
      watchError = "Pick an item from the catalog first.";
      return;
    }
    const buy = moneyInputValue(watchBuy);
    const sell = moneyInputValue(watchSell);
    if ((buy != null && Number.isNaN(buy)) || (sell != null && Number.isNaN(sell))) {
      watchError = "Desired prices must be whole-dollar amounts.";
      return;
    }
    addingWatch = true;
    try {
      await endpoints.tradingCreateWatchlist({
        itemId: watchPick.itemId,
        note: watchNote.trim() || null,
        desiredBuyPrice: buy,
        desiredSellPrice: sell,
      });
      watchPick = null;
      watchBuy = "";
      watchSell = "";
      watchNote = "";
      await loadAll();
    } catch (err) {
      watchError = err instanceof ApiClientError ? err.message : (err as Error).message;
    } finally {
      addingWatch = false;
    }
  }

  function startEditWatch(w: TradingWatchlistItemView) {
    editWatchId = w.id;
    editBuy = w.desiredBuyPrice != null ? String(w.desiredBuyPrice) : "";
    editSell = w.desiredSellPrice != null ? String(w.desiredSellPrice) : "";
    editMin = w.minPrice != null ? String(w.minPrice) : "";
    editMax = w.maxPrice != null ? String(w.maxPrice) : "";
    editNote = w.note ?? "";
  }

  async function saveWatch(w: TradingWatchlistItemView) {
    const vals = { buy: moneyInputValue(editBuy), sell: moneyInputValue(editSell), min: moneyInputValue(editMin), max: moneyInputValue(editMax) };
    if (Object.values(vals).some((v) => v != null && Number.isNaN(v))) {
      actionError = "Prices must be whole-dollar amounts (blank clears a price).";
      return;
    }
    await act(async () => {
      await endpoints.tradingUpdateWatchlist(w.id, {
        desiredBuyPrice: vals.buy,
        desiredSellPrice: vals.sell,
        minPrice: vals.min,
        maxPrice: vals.max,
        note: editNote.trim() || null,
      });
      editWatchId = null;
    });
  }

  async function addTarget() {
    targetError = null;
    if (itemId == null) return;
    const id = itemId;
    const threshold = moneyInputValue(targetThreshold);
    if (threshold == null || Number.isNaN(threshold) || threshold <= 0) {
      targetError = "Threshold must be a whole-dollar amount above zero.";
      return;
    }
    await act(async () => {
      await endpoints.tradingCreateTarget({ itemId: id, direction: targetDirection, thresholdPrice: threshold, note: targetNote.trim() || null });
      targetThreshold = "";
      targetNote = "";
    });
  }

  function moneyOrDash(v: number | null | undefined, signed = false): string {
    if (v == null) return "—";
    return signed ? formatSignedMoneyCompact(v) : formatMoneyCompact(v);
  }

  function pctLabel(p: number | null): string {
    if (p == null) return "—";
    const pct = p * 100;
    return `${pct > 0 ? "+" : ""}${formatDecimal(pct)}%`;
  }

  function figureTone(meaning: "economic" | "valuation", v: number | null): "positive" | "negative" | "neutral" {
    return sentimentFor(meaning, v);
  }
</script>

<PageHeader
  eyebrow="Trading"
  title="Trading"
  description="Your personal trading journal: what you hold, what it cost, what you realized, and what you are watching. Buys are conversions and proceeds are not profit — only realized P&L counts as earnings; market values are estimates."
>
  {#snippet actions()}
    <button class="btn btn-accent" onclick={() => { editingTx = null; showTxForm = true; setTab("transactions"); }}>Record transaction</button>
  {/snippet}
</PageHeader>

<div class="mt-4">
  <SegmentedControl options={TABS} value={tab} onchange={(v) => setTab(v as TradingTab)} ariaLabel="Trading sections" />
</div>

{#if actionError}
  <div class="mt-4"><Notice tone="error" onDismiss={() => (actionError = null)}>{actionError}</Notice></div>
{/if}

{#if loading && !overview}
  <StateMessage state="loading" title="Loading trading" />
{:else if error && !overview}
  <StateMessage state="error" title="Could not load trading" hint={error} action={{ label: "Retry", run: () => void loadAll() }} />
{:else}
  {#if tab === "overview" && overview}
    {#if isEmpty}
      <div class="mt-6">
        <StateMessage
          state="empty"
          title="No trading activity yet"
          hint="Record a buy, sell or adjustment to start your portfolio — or add items to your watchlist to track their prices."
          action={{ label: "Record your first transaction", run: () => { editingTx = null; showTxForm = true; setTab("transactions"); } }}
        />
      </div>
    {:else}
      <div class="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-7">
        <KpiCard label="Portfolio value" value={moneyOrDash(overview.portfolioValue.value)} provenance={overview.portfolioValue.value != null ? "estimated" : undefined} sub={`${availabilityLabel(overview.portfolioValue)} · ${overview.coverage.pricedPositions}/${overview.coverage.totalPositions} priced`} />
        <KpiCard label="Invested (known basis)" value={moneyOrDash(overview.investedValue.value)} sub={`${availabilityLabel(overview.investedValue)} · ${overview.coverage.knownBasisPositions} positions`} />
        <KpiCard label="Realized P&L" value={overview.realizedPnl.value != null ? formatSignedMoneyCompact(overview.realizedPnl.value) : "—"} tone={figureTone("economic", overview.realizedPnl.value)} sub={overview.realizedPnl.availability === "ok" ? "complete" : "partial — unknown-basis sales excluded"} />
        <KpiCard label="Unrealized P&L" value={moneyOrDash(overview.unrealizedPnl.value, true)} tone={figureTone("valuation", overview.unrealizedPnl.value)} provenance={overview.unrealizedPnl.value != null ? "estimated" : undefined} sub={`valuation today · ${availabilityLabel(overview.unrealizedPnl)}`} />
        <KpiCard label="Holdings" value={formatNumberCompact(overview.heldPositionCount)} sub={`${overview.positionCount} positions recorded`} />
        <KpiCard label="Watchlist" value={formatNumberCompact(overview.activeWatchlistCount)} sub="active items watched" />
        <KpiCard label="Targets satisfied" value={formatNumberCompact(overview.targetsSatisfiedNow)} sub={`${overview.enabledTargetCount} enabled targets`} />
      </div>

      {#if overview.portfolioValue.availability !== "ok" || overview.investedValue.availability !== "ok" || overview.realizedPnl.availability !== "ok" || overview.unrealizedPnl.availability !== "ok"}
        <div class="mt-4">
          <Notice tone="warning">
            Some figures are partial: {overview.coverage.pricedPositions} of {overview.coverage.totalPositions} positions have a catalog price, and
            {overview.coverage.knownBasisPositions} have a known cost basis. Unknowns are shown as “—”, never as $0.
          </Notice>
        </div>
      {/if}

      <div class="mt-6 grid gap-4 lg:grid-cols-2">
        <Panel title="Best performers" caption="Unrealized at current catalog prices (estimate)">
          {#if overview.bestPerformers.length === 0}
            <StateMessage state="empty" compact title="No valued positions yet" hint="Unrealized P&L needs both a known cost basis and a current catalog price." />
          {:else}
            <ul class="divide-y divide-border">
              {#each overview.bestPerformers as p (p.itemId)}
                <li class="flex items-center justify-between py-2">
                  <button class="text-left font-medium hover:underline" onclick={() => openItem(p.itemId)}>{p.name ?? `Item #${p.itemId}`}</button>
                  <span class="tnum text-positive">{formatSignedMoneyCompact(p.unrealizedPnl)} <span class="text-fg-faint">({pctLabel(p.unrealizedPct)})</span></span>
                </li>
              {/each}
            </ul>
          {/if}
        </Panel>
        <Panel title="Worst performers" caption="Unrealized at current catalog prices (estimate)">
          {#if overview.worstPerformers.length === 0}
            <StateMessage state="empty" compact title="No valued positions yet" hint="Unrealized P&L needs both a known cost basis and a current catalog price." />
          {:else}
            <ul class="divide-y divide-border">
              {#each overview.worstPerformers as p (p.itemId)}
                <li class="flex items-center justify-between py-2">
                  <button class="text-left font-medium hover:underline" onclick={() => openItem(p.itemId)}>{p.name ?? `Item #${p.itemId}`}</button>
                  <span class="tnum text-negative">{formatSignedMoneyCompact(p.unrealizedPnl)} <span class="text-fg-faint">({pctLabel(p.unrealizedPct)})</span></span>
                </li>
              {/each}
            </ul>
          {/if}
        </Panel>
      </div>

      {#if overview.watchlistMovers.length > 0}
        <div class="mt-4">
          <Panel title="Watchlist movers" caption="Largest observed price movements over the last 7 days (daily observations of Torn's reported price)">
            <ul class="divide-y divide-border">
              {#each overview.watchlistMovers as m (m.itemId)}
                <li class="flex items-center justify-between py-2">
                  <button class="text-left font-medium hover:underline" onclick={() => openItem(m.itemId)}>{m.name ?? `Item #${m.itemId}`}</button>
                  <span class="tnum {m.changeAbs >= 0 ? 'text-positive' : 'text-negative'}">~{formatMoneyFull(m.lastPrice)} · {formatSignedMoneyCompact(m.changeAbs)} ({formatChangePct(m.changePct)})</span>
                </li>
              {/each}
            </ul>
          </Panel>
        </div>
      {/if}

      <div class="mt-4">
        <Panel title="Recent transactions">
          {#snippet actions()}<button class="btn btn-sm" onclick={() => setTab("transactions")}>View all</button>{/snippet}
          {#if overview.recentTransactions.length === 0}
            <StateMessage state="empty" compact title="No transactions yet" />
          {:else}
            <div class="overflow-x-auto">
              <table class="tsv-table w-full">
                <thead><tr><th>Date</th><th>Type</th><th>Item</th><th class="text-right">Qty</th><th class="text-right">Total</th></tr></thead>
                <tbody>
                  {#each overview.recentTransactions as t (t.id)}
                    <tr>
                      <td class="whitespace-nowrap">{formatDate(t.occurredAt)}</td>
                      <td>{TX_TYPE_LABELS[t.type]}</td>
                      <td>{t.itemName ?? (t.itemId != null ? `#${t.itemId}` : "Cash")}</td>
                      <td class="tnum text-right">{t.itemId != null ? formatNumberCompact(t.quantity) : "—"}</td>
                      <td class="tnum text-right">{t.totalValue != null ? formatMoneyFull(t.totalValue) : "—"}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </Panel>
      </div>
    {/if}
  {/if}

  {#if tab === "intelligence"}
    <Panel title="Opportunity assumptions" caption="All net-profit, ROI and score figures on the Intelligence dashboard use these explicit assumptions — never a guaranteed sale price">
      <div class="grid gap-3 sm:grid-cols-3">
        <div>
          <label class="section-label" for="intel-channel">Sale channel (fee preset)</label>
          <select id="intel-channel" class="input w-full" bind:value={intelChannel} onchange={() => void loadIntelligenceDashboard()}>
            <option value="item_market">Item Market (5% assumption)</option>
            <option value="item_market_anonymous">Anonymous listing (15% assumption)</option>
            <option value="bazaar">Own Bazaar (0% assumption)</option>
            <option value="direct_trade">Direct trade (0% assumption)</option>
          </select>
        </div>
        <div>
          <label class="section-label" for="intel-qty">Quantity</label>
          <input id="intel-qty" class="input tnum w-full" type="text" inputmode="numeric" bind:value={intelQuantityText} onchange={() => void loadIntelligenceDashboard()} />
        </div>
        <div>
          <label class="section-label" for="intel-basis">Expected sale price basis</label>
          <select id="intel-basis" class="input w-full" bind:value={intelSellBasis} onchange={() => void loadIntelligenceDashboard()}>
            <option value="median_30d">30-day median (observed)</option>
            <option value="conservative_quartile_30d">Lower quartile (conservative)</option>
          </select>
        </div>
      </div>
    </Panel>
    <IntelligenceDashboardPanel
      data={intelDashboard}
      loading={intelLoading}
      error={intelError}
      onRetry={() => void loadIntelligenceDashboard()}
      onInspectItem={(id) => openItem(id)}
    />
  {/if}

  {#if tab === "market"}
    <MarketOverviewPanel data={marketOverview} loading={marketLoading} error={marketError} onRetry={() => void loadMarketOverview()} />
    <MarketExpansionPanel
      window={marketWindow}
      coverage={marketHeatmap?.coverage ?? null}
      heatmap={marketHeatmap}
      trends={marketTrends}
      liquidity={marketLiquidity}
      anomalies={marketAnomalies}
      loading={marketExpansionLoading}
      error={marketExpansionError}
      collecting={collectingSales}
      collectResult={collectSaleResult}
      collectError={collectSaleError}
      onWindowChange={(w) => { marketWindow = w; void loadMarketExpansion(); }}
      onCollect={(ids) => void collectSaleHistory(ids)}
    />
  {/if}

  {#if tab === "signals"}
    <div class="mt-6">
      <TradingSignalsPanel data={signals} loading={signalsLoading} error={signalsError} onRetry={() => void loadSignals()} />
    </div>
  {/if}

  {#if tab === "backtests"}
    <div class="mt-6">
      <BacktestingPanel
        runs={backtestRuns}
        selected={backtestSelected}
        comparison={backtestComparison}
        {compareIds}
        loading={backtestLoading}
        running={backtestRunning}
        error={backtestError}
        onRun={(input) => void runBacktest(input)}
        onSelect={(r) => (backtestSelected = r)}
        onToggleCompare={(id) => {
          compareIds = compareIds.includes(id) ? compareIds.filter((x) => x !== id) : [...compareIds, id].slice(0, 5);
          backtestComparison = null;
        }}
        onCompare={() => void compareSelectedBacktests()}
        onClearCompare={() => { compareIds = []; backtestComparison = null; }}
        onRetry={() => void loadBacktests()}
      />
    </div>
  {/if}

  {#if tab === "analyst"}
    <AnalystPanel
      status={analystStatus}
      answer={analystAnswer}
      statusError={analystStatusError}
      asking={analystAsking}
      error={analystError}
      onAsk={(q) => void askAnalyst(q)}
      onRetryStatus={() => void loadAnalystStatus()}
    />
  {/if}

  {#if tab === "watchlist"}
    <div class="mt-6 space-y-4">
      <Panel title="Add an item" caption="Prices come from the Torn catalog (current price only)">
        <div class="grid gap-3 md:grid-cols-[2fr_1fr_1fr_2fr_auto] md:items-end">
          <ItemPicker value={watchPick} disabled={addingWatch} onchange={(v) => (watchPick = v)} />
          <div>
            <label class="section-label" for="watch-buy">Desired buy ≤</label>
            <input id="watch-buy" class="input tnum mt-1 w-full" type="text" inputmode="numeric" placeholder="optional" bind:value={watchBuy} disabled={addingWatch} />
          </div>
          <div>
            <label class="section-label" for="watch-sell">Desired sell ≥</label>
            <input id="watch-sell" class="input tnum mt-1 w-full" type="text" inputmode="numeric" placeholder="optional" bind:value={watchSell} disabled={addingWatch} />
          </div>
          <div>
            <label class="section-label" for="watch-note">Note</label>
            <input id="watch-note" class="input mt-1 w-full" type="text" maxlength="280" placeholder="Why are you watching this?" bind:value={watchNote} disabled={addingWatch} />
          </div>
          <button class="btn btn-accent" disabled={addingWatch} onclick={() => void addWatch()}>{addingWatch ? "Adding…" : "Add to watchlist"}</button>
        </div>
        {#if watchError}<div class="mt-3"><Notice tone="error">{watchError}</Notice></div>{/if}
      </Panel>

      <Panel title="Your watchlist" caption={`${shownWatchlist.length} shown`}>
        {#snippet actions()}
          <div class="flex flex-wrap items-center gap-2">
            <input class="input" type="search" placeholder="Filter by name…" bind:value={watchSearch} aria-label="Filter watchlist by name" />
            <label class="flex items-center gap-1.5 text-sm text-fg-muted">
              <input type="checkbox" bind:checked={watchActiveOnly} /> Active only
            </label>
            <select class="input" bind:value={watchSort} aria-label="Sort watchlist">
              <option value="name">Name</option>
              <option value="priceAsc">Price ↑</option>
              <option value="priceDesc">Price ↓</option>
            </select>
          </div>
        {/snippet}
        {#if shownWatchlist.length === 0}
          <StateMessage state="empty" compact title={watchlist.length === 0 ? "Nothing watched yet" : "No items match these filters"} hint="Search the catalog above and add your first item." />
        {:else}
          <div class="overflow-x-auto">
            <table class="tsv-table w-full">
              <thead><tr><th>Item</th><th class="text-right">Market ~</th><th class="text-right">Desired buy</th><th class="text-right">Desired sell</th><th>Range</th><th>Price targets</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {#each shownWatchlist as w (w.id)}
                  <tr class={!w.active ? "opacity-60" : ""}>
                    <td>
                      <button class="font-medium hover:underline" onclick={() => openItem(w.itemId)}>{w.name ?? `Item #${w.itemId}`}</button>
                      <span class="block text-xs text-fg-faint">{w.type ?? "unknown type"}{w.note ? ` · ${w.note}` : ""}</span>
                    </td>
                    <td class="tnum text-right">{w.marketPrice != null ? `~${formatMoneyFull(w.marketPrice)}` : "—"}<span class="block text-xs text-fg-faint">{w.marketPrice != null && w.priceUpdatedAt ? formatRelative(w.priceUpdatedAt) : ""}</span></td>
                    <td class="tnum text-right">{w.desiredBuyPrice != null ? formatMoneyFull(w.desiredBuyPrice) : "—"}</td>
                    <td class="tnum text-right">{w.desiredSellPrice != null ? formatMoneyFull(w.desiredSellPrice) : "—"}</td>
                    <td class="tnum whitespace-nowrap">{w.minPrice != null || w.maxPrice != null ? `${w.minPrice != null ? formatMoneyFull(w.minPrice) : "—"} – ${w.maxPrice != null ? formatMoneyFull(w.maxPrice) : "—"}` : "—"}</td>
                    <td>
                      {#if w.targets.length === 0}
                        <span class="text-fg-faint">none</span>
                      {:else}
                        {#each w.targets as t (t.id)}
                          <span class="chip {t.satisfiedNow ? "chip-positive" : ""}" title={targetState(t)}>{t.direction} {formatMoneyCompact(t.thresholdPrice)}</span>
                        {/each}
                      {/if}
                    </td>
                    <td>
                      <button class="chip {w.active ? "chip-accent" : "chip-quiet"}" disabled={busy} onclick={() => void act(() => endpoints.tradingUpdateWatchlist(w.id, { active: !w.active }).then(() => {}))}>{w.active ? "active" : "inactive"}</button>
                    </td>
                    <td class="whitespace-nowrap">
                      <button class="btn btn-sm" onclick={() => startEditWatch(w)}>Edit</button>
                      <button class="btn btn-sm btn-danger" onclick={() => { deleteWatch = w; confirmDeleteWatch = true; }}>Remove</button>
                    </td>
                  </tr>
                  {#if editWatchId === w.id}
                    <tr>
                      <td colspan="8" class="bg-surface-2">
                        <div class="grid gap-3 py-2 sm:grid-cols-5">
                          <div><label class="section-label" for={`ew-buy-${w.id}`}>Desired buy ≤</label><input id={`ew-buy-${w.id}`} class="input tnum mt-1 w-full" type="text" inputmode="numeric" bind:value={editBuy} /></div>
                          <div><label class="section-label" for={`ew-sell-${w.id}`}>Desired sell ≥</label><input id={`ew-sell-${w.id}`} class="input tnum mt-1 w-full" type="text" inputmode="numeric" bind:value={editSell} /></div>
                          <div><label class="section-label" for={`ew-min-${w.id}`}>Min price</label><input id={`ew-min-${w.id}`} class="input tnum mt-1 w-full" type="text" inputmode="numeric" bind:value={editMin} /></div>
                          <div><label class="section-label" for={`ew-max-${w.id}`}>Max price</label><input id={`ew-max-${w.id}`} class="input tnum mt-1 w-full" type="text" inputmode="numeric" bind:value={editMax} /></div>
                          <div><label class="section-label" for={`ew-note-${w.id}`}>Note</label><input id={`ew-note-${w.id}`} class="input mt-1 w-full" type="text" maxlength="280" bind:value={editNote} /></div>
                        </div>
                        <div class="flex gap-2 pb-2">
                          <button class="btn btn-accent btn-sm" disabled={busy} onclick={() => void saveWatch(w)}>Save</button>
                          <button class="btn btn-sm" onclick={() => (editWatchId = null)}>Cancel</button>
                        </div>
                      </td>
                    </tr>
                  {/if}
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </Panel>
    </div>
  {/if}

  {#if tab === "portfolio"}
    <div class="mt-6 space-y-4">
      {#if showTxForm && !editingTx}
        <Panel title="Record a transaction">
          <TransactionForm busy={txBusy} onsubmit={(p) => void submitTx(p)} oncancel={() => (showTxForm = false)} />
        </Panel>
      {/if}
      <Panel title="Portfolio" caption="Positions are the replay of your transaction journal; market values are catalog estimates">
        {#snippet actions()}
          <div class="flex flex-wrap items-center gap-2">
            <label class="flex items-center gap-1.5 text-sm text-fg-muted"><input type="checkbox" bind:checked={hideClosed} /> Hide closed</label>
            <select class="input" bind:value={portfolioSort} aria-label="Sort portfolio">
              <option value="value">Market value</option>
              <option value="unrealized">Unrealized P&L</option>
              <option value="realized">Realized P&L</option>
              <option value="quantity">Quantity</option>
              <option value="name">Name</option>
            </select>
            <button class="btn btn-sm btn-accent" onclick={() => { editingTx = null; showTxForm = true; }}>Record transaction</button>
          </div>
        {/snippet}
        {#if shownPositions.length === 0}
          <StateMessage state="empty" compact title="No positions yet" hint="Record a buy or an adjustment to create your first position. Held stock is never guessed from Torn data." />
        {:else}
          <div class="overflow-x-auto">
            <table class="tsv-table w-full">
              <thead><tr><th>Item</th><th class="text-right">Qty</th><th class="text-right">Avg cost</th><th class="text-right">Cost basis</th><th class="text-right">Market ~</th><th class="text-right">Value ~</th><th class="text-right">Unrealized ~</th><th class="text-right">Realized</th></tr></thead>
              <tbody>
                {#each shownPositions as p (p.itemId)}
                  <tr>
                    <td>
                      <button class="font-medium hover:underline" onclick={() => openItem(p.itemId)}>{p.name ?? `Item #${p.itemId}`}</button>
                      <span class="block text-xs text-fg-faint">{p.type ?? ""}{p.quantitySource !== "manual" ? ` · ${p.quantitySource} entries` : ""}</span>
                    </td>
                    <td class="tnum text-right">{formatNumberCompact(p.quantity)}</td>
                    <td class="tnum text-right">{p.averageCost != null ? formatMoneyFull(Math.round(p.averageCost)) : "unknown basis"}</td>
                    <td class="tnum text-right">{p.totalCostBasis != null ? formatMoneyFull(p.totalCostBasis) : "unknown"}</td>
                    <td class="tnum text-right">{p.marketPrice != null ? `~${formatMoneyFull(p.marketPrice)}` : "unpriced"}</td>
                    <td class="tnum text-right">{p.marketValue != null ? formatMoneyFull(p.marketValue) : "—"}</td>
                    <td class="tnum text-right {p.unrealizedPnl != null ? (p.unrealizedPnl >= 0 ? "text-positive" : "text-negative") : "text-fg-faint"}">{p.unrealizedPnl != null ? `${formatSignedMoneyCompact(p.unrealizedPnl)} (${pctLabel(p.unrealizedPct)})` : "—"}</td>
                    <td class="tnum text-right {p.realizedPnl >= 0 ? "text-positive" : "text-negative"}">{formatSignedMoneyCompact(p.realizedPnl)}{p.realizedPnlComplete ? "" : "*"}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <p class="mt-2 text-xs text-fg-faint">* Realized excludes sales whose cost basis was unknown — shown incomplete, never estimated. ~ = valued at the current catalog price.</p>
        {/if}
      </Panel>
      <PortfolioIntelligencePanel
        data={portfolioIntel}
        window={portfolioIntelWindow}
        loading={portfolioIntelLoading}
        error={portfolioIntelError}
        onWindowChange={(w) => { portfolioIntelWindow = w; void loadPortfolioIntelligence(); }}
        onRetry={() => void loadPortfolioIntelligence()}
      />
    </div>
  {/if}

  {#if tab === "transactions"}
    <div class="mt-6 space-y-4">
      {#if showTxForm || editingTx}
        <Panel title={editingTx ? "Edit transaction" : "Add transaction"} caption="Positions recompute from the full journal — edits and deletes stay consistent">
          <TransactionForm initial={editingTx} busy={txBusy} submitLabel={editingTx ? "Save changes" : "Add transaction"} onsubmit={(p) => void submitTx(p)} oncancel={() => { editingTx = null; showTxForm = false; }} />
        </Panel>
      {/if}
      <Panel title="Transaction journal">
        {#snippet actions()}
          <div class="flex flex-wrap items-center gap-2">
            <select class="input" bind:value={txTypeFilter} onchange={() => void loadAll()} aria-label="Filter by type">
              <option value="">All types</option>
              {#each Object.entries(TX_TYPE_LABELS) as [value, label] (value)}<option {value}>{label}</option>{/each}
            </select>
            <ItemPicker label="Item filter" value={txItemFilter} onchange={(v) => { txItemFilter = v; void loadAll(); }} placeholder="All items…" />
            <input class="input" type="date" bind:value={txFromDate} onchange={() => void loadAll()} aria-label="Transactions from date" />
            <input class="input" type="date" bind:value={txToDate} onchange={() => void loadAll()} aria-label="Transactions to date" />
            <button class="btn btn-sm btn-accent" onclick={() => { editingTx = null; showTxForm = true; }}>Add transaction</button>
          </div>
        {/snippet}
        {#if transactions.length === 0}
          <StateMessage state="empty" compact title="No transactions match" hint="Add a buy, sell, adjustment, deposit or withdrawal to start the journal." />
        {:else}
          <div class="overflow-x-auto">
            <table class="tsv-table w-full">
              <thead><tr><th>Date</th><th>Type</th><th>Item</th><th class="text-right">Qty</th><th class="text-right">Each</th><th class="text-right">Total</th><th class="text-right">Fee</th><th>Note</th><th>Source</th><th>Actions</th></tr></thead>
              <tbody>
                {#each transactions as t (t.id)}
                  <tr>
                    <td class="whitespace-nowrap">{formatDateTime(t.occurredAt)}</td>
                    <td><span class="chip {t.type === "sell" ? "chip-positive" : t.type === "buy" ? "chip-accent" : "chip-quiet"}">{TX_TYPE_LABELS[t.type]}</span></td>
                    <td>{t.itemName ?? (t.itemId != null ? `#${t.itemId}` : "Cash")}</td>
                    <td class="tnum text-right">{t.itemId != null ? formatNumberCompact(t.quantity) : "—"}</td>
                    <td class="tnum text-right">{t.unitPrice != null ? formatMoneyFull(t.unitPrice) : "unknown"}</td>
                    <td class="tnum text-right">{t.totalValue != null ? formatMoneyFull(t.totalValue) : "—"}</td>
                    <td class="tnum text-right">{t.fee ? formatMoneyFull(t.fee) : "—"}</td>
                    <td class="max-w-40 truncate">{t.note ?? ""}</td>
                    <td class="capitalize">{t.source}</td>
                    <td class="whitespace-nowrap">
                      <button class="btn btn-sm" onclick={() => { editingTx = t; showTxForm = false; }}>Edit</button>
                      <button class="btn btn-sm btn-danger" onclick={() => { deleteTx = t; confirmDeleteTx = true; }}>Delete</button>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </Panel>
    </div>
  {/if}

  {#if tab === "item"}
    <div class="mt-6 space-y-4">
      {#if itemId == null}
        <Panel title="Item intelligence" caption="Pick any catalog item to see your position, targets and journal for it">
          <ItemPicker value={null} onchange={(v) => { if (v) openItem(v.itemId); }} />
        </Panel>
      {:else if !intel}
        <StateMessage state="loading" title="Loading item" />
      {:else}
        {@const it = intel}
        <Panel title={it.name ?? `Item #${it.itemId}`} caption={it.type ?? "unknown type"}>
          {#snippet actions()}
            <div class="text-right">
              <p class="tnum text-xl font-semibold">{it.marketPrice != null ? `~${formatMoneyFull(it.marketPrice)}` : "unpriced"}</p>
              <p class="text-xs text-fg-faint">
                {it.marketPrice != null && it.priceUpdatedAt ? `catalog updated ${formatRelative(it.priceUpdatedAt)} (last sync touch)` : "no catalog price — never guessed"}
              </p>
            </div>
          {/snippet}
          {#if !it.priceHistoryAvailable}
            <Notice tone="info">No price observations recorded yet for this item. TornScope collects one daily observation of Torn's reported market price with each catalog sync — history builds forward from first collection and is never reconstructed from today's price.</Notice>
          {/if}
        </Panel>

        <Panel title="Price history" caption="Daily observations of Torn's reported market price, collected by TornScope — not your trades and not current listings">
          {#snippet actions()}
            {#if it.priceHistoryAvailable}
              <SegmentedControl options={PRICE_HISTORY_RANGE_OPTIONS} value={priceRange} onchange={(v) => setPriceRange(v)} ariaLabel="Price history period" />
            {/if}
          {/snippet}
          {#if !it.priceHistoryAvailable}
            <StateMessage state="empty" compact title="No observations yet" hint="History starts at the first catalog sync after Market Intelligence was enabled. Unobserved days stay absent — they are never drawn as $0." />
          {:else if priceHistoryLoading && !priceHistory}
            <StateMessage state="loading" compact title="Loading price history" />
          {:else if priceHistory}
            {@const ph = priceHistory}
            <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
              <div><dt class="text-fg-faint">Last observed</dt><dd class="tnum font-medium">{ph.stats.last != null ? `~${formatMoneyFull(ph.stats.last)}` : "—"}</dd><dd class="text-xs text-fg-faint">{ph.lastObservedAt ? formatRelative(ph.lastObservedAt) : ""}</dd></div>
              <div><dt class="text-fg-faint">Minimum</dt><dd class="tnum font-medium">{ph.stats.min != null ? formatMoneyFull(ph.stats.min) : "—"}</dd></div>
              <div><dt class="text-fg-faint">Maximum</dt><dd class="tnum font-medium">{ph.stats.max != null ? formatMoneyFull(ph.stats.max) : "—"}</dd></div>
              <div><dt class="text-fg-faint">Average</dt><dd class="tnum font-medium">{ph.stats.average != null ? formatMoneyFull(ph.stats.average) : "—"}</dd></div>
              <div><dt class="text-fg-faint">Change</dt><dd class="tnum font-medium {ph.stats.changeAbs != null ? (ph.stats.changeAbs >= 0 ? 'text-positive' : 'text-negative') : ''}">{ph.stats.changeAbs != null ? `${formatSignedMoneyCompact(ph.stats.changeAbs)} (${formatChangePct(ph.stats.changePct)})` : "—"}</dd></div>
              <div><dt class="text-fg-faint">Observations</dt><dd class="tnum font-medium">{ph.coverage.points}</dd><dd class="text-xs text-fg-faint">{ph.coverage.from && ph.coverage.to ? `${formatDate(ph.coverage.from)} – ${formatDate(ph.coverage.to)}` : ""}</dd></div>
            </dl>
            {#if ph.points.length > 0}
              <div class="mt-4"><PriceHistoryChart points={ph.points} /></div>
            {:else}
              <div class="mt-4">
                <StateMessage state="empty" compact title="No observations in this period yet" hint={ph.lastObservedAt ? `Most recent observation ${formatRelative(ph.lastObservedAt)} — try a longer period.` : "Observations are collected daily with the catalog sync."} />
              </div>
            {/if}
            {#if ph.availability === "incomplete"}
              <p class="mt-2 text-xs text-fg-faint">Only one observation in this period — a price change needs at least two.</p>
            {/if}
            {#if ph.truncated}
              <p class="mt-2 text-xs text-fg-faint">Showing the most recent {ph.points.length} observations; statistics describe the shown series.</p>
            {/if}
          {:else}
            <StateMessage state="empty" compact title="No price history loaded" hint="Reopen this item to retry." />
          {/if}
        </Panel>

        <div class="grid gap-4 lg:grid-cols-2">
          <Panel title="Your position">
            {#if !it.position}
              <StateMessage state="empty" compact title="No recorded holdings" hint="Record a buy or an adjustment for this item to create a position. Stock is never inferred from Torn data." />
            {:else}
              <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                <div><dt class="text-fg-faint">Quantity</dt><dd class="tnum font-medium">{formatNumberCompact(it.position.quantity)}</dd></div>
                <div><dt class="text-fg-faint">Average cost</dt><dd class="tnum font-medium">{it.position.averageCost != null ? formatMoneyFull(Math.round(it.position.averageCost)) : "unknown basis"}</dd></div>
                <div><dt class="text-fg-faint">Total basis</dt><dd class="tnum font-medium">{it.position.totalCostBasis != null ? formatMoneyFull(it.position.totalCostBasis) : "unknown"}</dd></div>
                <div><dt class="text-fg-faint">Market value ~</dt><dd class="tnum font-medium">{it.position.marketValue != null ? formatMoneyFull(it.position.marketValue) : "unpriced"}</dd></div>
                <div><dt class="text-fg-faint">Unrealized ~</dt><dd class="tnum font-medium {it.position.unrealizedPnl != null ? (it.position.unrealizedPnl >= 0 ? "text-positive" : "text-negative") : ""}">{it.position.unrealizedPnl != null ? `${formatSignedMoneyCompact(it.position.unrealizedPnl)} (${pctLabel(it.position.unrealizedPct)})` : "unknown"}</dd></div>
                <div><dt class="text-fg-faint">Realized</dt><dd class="tnum font-medium">{formatSignedMoneyCompact(it.position.realizedPnl)}{it.position.realizedPnlComplete ? "" : " (partial)"}</dd></div>
                <div><dt class="text-fg-faint">Entries</dt><dd class="capitalize">{it.position.quantitySource}</dd></div>
              </dl>
              <div class="mt-4 flex items-end gap-2">
                <div class="flex-1">
                  <label class="section-label" for="pos-note">Position note</label>
                  <input id="pos-note" class="input mt-1 w-full" type="text" maxlength="280" placeholder="e.g. holding for next dump" bind:value={intelNoteDraft} />
                </div>
                <button class="btn btn-sm" disabled={busy} onclick={() => void act(async () => { await endpoints.tradingUpdatePosition(it.itemId, { note: intelNoteDraft.trim() || null }); intelNoteSavedTick += 1; })}>Save note</button>
              </div>
              {#if intelNoteSavedTick > 0}<p class="mt-1 text-xs text-positive">Note saved.</p>{/if}
            {/if}
          </Panel>

          <Panel title="Watchlist &amp; targets">
            {#if it.watchlist}
              <p class="text-sm text-fg-muted">
                On your watchlist{it.watchlist.active ? " (active)" : " (inactive)"}
                {it.watchlist.desiredBuyPrice != null ? ` · buy ≤ ${formatMoneyFull(it.watchlist.desiredBuyPrice)}` : ""}
                {it.watchlist.desiredSellPrice != null ? ` · sell ≥ ${formatMoneyFull(it.watchlist.desiredSellPrice)}` : ""}
              </p>
              {#if it.watchlist.note}<p class="mt-1 text-sm">“{it.watchlist.note}”</p>{/if}
              <div class="mt-3 flex gap-2">
                <button class="btn btn-sm" onclick={() => setTab("watchlist")}>Manage in watchlist</button>
                <button class="btn btn-sm btn-danger" disabled={busy} onclick={() => { if (it.watchlist) { deleteWatch = it.watchlist; confirmDeleteWatch = true; } }}>Remove from watchlist</button>
              </div>
            {:else}
              <p class="text-sm text-fg-muted">Not on your watchlist yet.</p>
              <button class="btn btn-sm btn-accent mt-2" disabled={busy} onclick={() => void act(async () => { await endpoints.tradingCreateWatchlist({ itemId: it.itemId }); })}>Add to watchlist</button>
            {/if}

            <SectionHeader title="Price targets" />
            {#if it.targets.length === 0}
              <p class="text-sm text-fg-muted">No price targets. Targets are evaluated against the current catalog price; firing alerts arrives in a later 2.14.x release.</p>
            {:else}
              <ul class="divide-y divide-border">
                {#each it.targets as t (t.id)}
                  <li class="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span>
                      {t.direction === "below" ? "≤" : "≥"} <span class="tnum font-medium">{formatMoneyFull(t.thresholdPrice)}</span>
                      <span class="text-fg-faint">· now {t.currentPrice != null ? `~${formatMoneyFull(t.currentPrice)}` : "unpriced"} · {targetState(t)}{t.enabled ? "" : " · disabled"}</span>
                      {#if t.note}<span class="block text-xs text-fg-faint">“{t.note}”</span>{/if}
                    </span>
                    <span class="flex gap-1">
                      <button class="btn btn-sm" disabled={busy} onclick={() => void act(() => endpoints.tradingUpdateTarget(t.id, { enabled: !t.enabled }).then(() => {}))}>{t.enabled ? "Disable" : "Enable"}</button>
                      <button class="btn btn-sm btn-danger" disabled={busy} onclick={() => void act(() => endpoints.tradingDeleteTarget(t.id).then(() => {}))}>Delete</button>
                    </span>
                  </li>
                {/each}
              </ul>
            {/if}
            <div class="mt-3 grid gap-2 sm:grid-cols-[auto_1fr_2fr_auto] sm:items-end">
              <div>
                <label class="section-label" for="tgt-dir">When price is</label>
                <select id="tgt-dir" class="input mt-1 w-full" bind:value={targetDirection}>
                  <option value="below">at or below</option>
                  <option value="above">at or above</option>
                </select>
              </div>
              <div>
                <label class="section-label" for="tgt-threshold">Threshold $</label>
                <input id="tgt-threshold" class="input tnum mt-1 w-full" type="text" inputmode="numeric" placeholder="e.g. 9000" bind:value={targetThreshold} />
              </div>
              <div>
                <label class="section-label" for="tgt-note">Note (optional)</label>
                <input id="tgt-note" class="input mt-1 w-full" type="text" maxlength="280" bind:value={targetNote} />
              </div>
              <button class="btn btn-accent" disabled={busy} onclick={() => void addTarget()}>Add target</button>
            </div>
            {#if targetError}<div class="mt-2"><Notice tone="error">{targetError}</Notice></div>{/if}
          </Panel>
        </div>

        <Panel title="Transactions for this item">
          {#snippet actions()}
            <button class="btn btn-sm btn-accent" onclick={() => { editingTx = null; showTxForm = true; }}>{showTxForm || editingTx ? "Close form" : "Record transaction"}</button>
          {/snippet}
          {#if showTxForm || editingTx}
            <div class="mb-4">
              <TransactionForm
                initial={editingTx}
                presetItem={{ itemId: it.itemId, name: it.name ?? `Item #${it.itemId}`, type: it.type ?? "", marketPrice: it.marketPrice, priceUpdatedAt: it.priceUpdatedAt }}
                busy={txBusy}
                submitLabel={editingTx ? "Save changes" : "Add transaction"}
                onsubmit={(p) => void submitTx(p)}
                oncancel={() => { editingTx = null; showTxForm = false; }}
              />
            </div>
          {/if}
          {#if it.recentTransactions.length === 0}
            <StateMessage state="empty" compact title="No transactions for this item yet" />
          {:else}
            <div class="overflow-x-auto">
              <table class="tsv-table w-full">
                <thead><tr><th>Date</th><th>Type</th><th class="text-right">Qty</th><th class="text-right">Each</th><th class="text-right">Total</th><th class="text-right">Fee</th><th>Note</th><th>Actions</th></tr></thead>
                <tbody>
                  {#each it.recentTransactions as t (t.id)}
                    <tr>
                      <td class="whitespace-nowrap">{formatDateTime(t.occurredAt)}</td>
                      <td>{TX_TYPE_LABELS[t.type]}</td>
                      <td class="tnum text-right">{formatNumberCompact(t.quantity)}</td>
                      <td class="tnum text-right">{t.unitPrice != null ? formatMoneyFull(t.unitPrice) : "unknown"}</td>
                      <td class="tnum text-right">{t.totalValue != null ? formatMoneyFull(t.totalValue) : "—"}</td>
                      <td class="tnum text-right">{t.fee ? formatMoneyFull(t.fee) : "—"}</td>
                      <td>{t.note ?? ""}</td>
                      <td class="whitespace-nowrap">
                        <button class="btn btn-sm" onclick={() => { editingTx = t; showTxForm = false; }}>Edit</button>
                        <button class="btn btn-sm btn-danger" onclick={() => { deleteTx = t; confirmDeleteTx = true; }}>Delete</button>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </Panel>
      {/if}
    </div>
  {/if}

  {#if tab === "deals"}
    <div class="mt-6 space-y-4">
      <SegmentedControl options={DEAL_SEGMENT_OPTIONS} value={dealSegment} onchange={(v) => setDealSegment(v)} ariaLabel="Deal Finder sections" />

      {#if dealSegment === "opportunities"}
        <Panel title="Opportunities" caption="Only items passing every data gate appear — at least 7 daily observations in 30 days and one from the last 48 hours. The score is an explainable 0–100 ranking of theoretical candidates, not a profit probability.">
          <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label class="section-label" for="opp-q">Search</label>
              <input id="opp-q" class="input w-full" type="text" placeholder="Item name…" bind:value={oppQ} />
            </div>
            <div>
              <label class="section-label" for="opp-minscore">Minimum score</label>
              <input id="opp-minscore" class="input tnum w-full" type="text" inputmode="numeric" placeholder="any" bind:value={oppMinScoreText} />
            </div>
            <div>
              <label class="section-label" for="opp-minmargin">Minimum margin %</label>
              <input id="opp-minmargin" class="input tnum w-full" type="text" inputmode="decimal" placeholder="any" bind:value={oppMinMarginText} />
            </div>
            <div>
              <label class="section-label" for="opp-maxbuy">Maximum buy $</label>
              <input id="opp-maxbuy" class="input tnum w-full" type="text" inputmode="numeric" placeholder="any" bind:value={oppMaxBuyText} />
            </div>
            <div>
              <label class="section-label" for="opp-minnet">Minimum net profit $</label>
              <input id="opp-minnet" class="input tnum w-full" type="text" inputmode="numeric" placeholder="any" bind:value={oppMinNetProfitText} />
            </div>
            <div>
              <label class="section-label" for="opp-minroi">Minimum ROI %</label>
              <input id="opp-minroi" class="input tnum w-full" type="text" inputmode="decimal" placeholder="any" bind:value={oppMinRoiText} />
            </div>
            <div>
              <label class="section-label" for="opp-conf">Data confidence</label>
              <select id="opp-conf" class="input w-full" bind:value={oppMinConfidence}>
                <option value="">Any passing gates</option>
                <option value="complete">Complete only</option>
              </select>
            </div>
            <div>
              <label class="section-label" for="opp-sort">Sort by</label>
              <select id="opp-sort" class="input w-full" bind:value={oppSort} onchange={() => void loadOpportunities(true)}>
                {#each DEAL_SORT_OPTIONS as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
              </select>
            </div>
            <label class="flex items-end gap-2 pb-1 text-sm">
              <input type="checkbox" bind:checked={oppWatchOnly} onchange={() => void loadOpportunities(true)} /> Watchlist only
            </label>
            <label class="flex items-end gap-2 pb-1 text-sm">
              <input type="checkbox" bind:checked={oppPortOnly} onchange={() => void loadOpportunities(true)} /> In portfolio only
            </label>
          </div>
          <div class="mt-3">
            <button class="btn btn-sm btn-accent" disabled={oppsLoading} onclick={() => void loadOpportunities(true)}>Scan</button>
          </div>

          {#if oppsLoading && opps.length === 0}
            <div class="mt-4"><StateMessage state="loading" compact title="Scanning observed prices" /></div>
          {:else if opps.length === 0}
            <div class="mt-4">
              <StateMessage
                state="empty"
                compact
                title="No opportunities right now"
                hint="An opportunity needs at least 7 daily observations in 30 days and a fresh one from the last 48 hours. Price history collects forward from first sync — an empty list is the honest result while coverage builds, thin data is never dressed up as a deal, and widening the filters above may reveal more."
              />
            </div>
          {:else}
            <div class="mt-4 overflow-x-auto">
              <table class="tsv-table w-full">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th class="text-right">Current ~</th>
                    <th class="text-right">Median 30d</th>
                    <th class="text-right">Deviation</th>
                    <th class="text-right">Theoretical net*</th>
                    <th class="text-right">Score (v1 / v2)</th>
                    <th>Data conf.</th>
                    <th>Liquidity</th>
                    <th>Last obs.</th>
                  </tr>
                </thead>
                <tbody>
                  {#each opps as o (o.itemId)}
                    <tr>
                      <td>
                        <button class="font-medium hover:underline" onclick={() => openOppAnalysis(o)}>{o.name ?? `Item #${o.itemId}`}</button>
                        <span class="block text-xs text-fg-faint">
                          {o.type ?? ""}{o.onWatchlist ? " · Watchlist" : ""}{o.inPortfolio ? " · Portfolio" : ""}{o.targetMatches ? " · Target met" : ""}
                          {#each o.signals as s (s)} · {dealSignalLabel(s)}{/each}
                        </span>
                        {#if o.intelligence}
                          {@const intel = o.intelligence}
                          <details class="mt-1 text-xs">
                            <summary class="cursor-pointer text-fg-faint">Score breakdown &amp; evidence</summary>
                            <div class="mt-1 max-w-md rounded border border-[var(--ts-border)] p-2 text-left">
                              <p class="font-medium">v2 score {intel.score ?? "—"} / cap {intel.scoreCap} · {intel.dataQuality} quality · {intel.freshness.status}</p>
                              {#if intel.economics}
                                <p class="text-fg-faint">Est. net {formatMoneyFull(intel.economics.netProfit)} · ROI {formatChangePct(intel.economics.roiPct)} · sell basis {intel.economics.sellPriceBasis} · {intel.economics.feeBps} bps fee</p>
                              {/if}
                              <p class="text-fg-faint">Liquidity: {liquidityTierLabel(intel.liquidityEvidence.tier)} · circulation {intel.liquidityEvidence.circulationObserved ?? "unknown"}</p>
                              <ul class="mt-1 list-disc pl-4">
                                {#each intel.factors as factor (factor.key)}
                                  <li><strong>{factor.label}</strong> {factor.points}/{factor.max} — {factor.evidence}</li>
                                {/each}
                              </ul>
                              {#if intel.qualityReasons.length > 0}<p class="mt-1 text-fg-faint">Quality: {intel.qualityReasons.join(", ")}</p>{/if}
                            </div>
                          </details>
                        {/if}
                      </td>
                      <td class="tnum text-right">{o.currentPrice != null ? `~${formatMoneyFull(o.currentPrice)}` : "—"}</td>
                      <td class="tnum text-right">{o.referencePrice != null ? formatMoneyFull(o.referencePrice) : "—"}</td>
                      <td class="tnum text-right {o.deviationPct != null && o.deviationPct < 0 ? 'text-positive' : o.deviationPct != null && o.deviationPct > 0 ? 'text-negative' : ''}">{formatChangePct(o.deviationPct)}</td>
                      <td class="tnum text-right">{o.theoreticalNetPerUnit != null ? `${formatSignedMoneyCompact(o.theoreticalNetPerUnit)} (${formatChangePct(o.theoreticalNetPct)})` : "—"}</td>
                      <td class="tnum text-right font-medium" title={o.scoreFactors.map((f) => `${f.label}: ${f.points}/${f.max}`).join(" · ")}>{o.opportunityScore ?? "—"} / {o.intelligence?.score ?? "—"}</td>
                      <td>{dealConfidenceLabel(o.dataConfidence)}</td>
                      <td>{liquidityTierLabel(o.liquidityTier)}</td>
                      <td class="whitespace-nowrap">{o.lastObservedAt ? formatRelative(o.lastObservedAt) : "—"}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <p class="mt-2 text-xs text-fg-faint">*Theoretical per-unit margin if bought at the current catalog price and sold at the 30-day median observation, after the standard 5% sale-fee assumption. Selling at that price is not guaranteed. Hover the score for its factor breakdown.</p>
            {#if oppsCursor}
              <button class="btn btn-sm mt-3" disabled={oppsLoading} onclick={() => void loadOpportunities(false)}>Load more</button>
            {/if}
          {/if}
        </Panel>
      {:else if dealSegment === "analysis"}
        <Panel title="Item analysis" caption="Deep dive from observed daily prices — gates, confidence and liquidity stay separate from the score">
          <ItemPicker value={analysisPick} onchange={(v) => { analysisPick = v; analysis = null; if (v) void loadAnalysis(v.itemId); }} />
          {#if !analysisPick}
            <div class="mt-4"><StateMessage state="empty" compact title="Pick an item" hint="Analysis works from TornScope's own daily observations of Torn's reported market price." /></div>
          {:else if analysisLoading && !analysis}
            <div class="mt-4"><StateMessage state="loading" compact title="Loading analysis" /></div>
          {:else if analysis}
            {@const a = analysis}
            <div class="mt-4 space-y-4">
              <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                <div><dt class="text-fg-faint">Current ~</dt><dd class="tnum font-medium">{a.currentPrice != null ? `~${formatMoneyFull(a.currentPrice)}` : "unpriced"}</dd><dd class="text-xs text-fg-faint">{a.lastObservedAt ? `observed ${formatRelative(a.lastObservedAt)}` : "never observed"}</dd></div>
                <div><dt class="text-fg-faint">Median 30d</dt><dd class="tnum font-medium">{a.median30d != null ? formatMoneyFull(a.median30d) : "—"}</dd></div>
                <div><dt class="text-fg-faint">Average 30d</dt><dd class="tnum font-medium">{a.average30d != null ? formatMoneyFull(a.average30d) : "—"}</dd></div>
                <div><dt class="text-fg-faint">Min – Max 30d</dt><dd class="tnum font-medium">{a.min30d != null && a.max30d != null ? `${formatMoneyFull(a.min30d)} – ${formatMoneyFull(a.max30d)}` : "—"}</dd></div>
                <div><dt class="text-fg-faint">Deviation vs median</dt><dd class="tnum font-medium">{formatChangePct(a.deviationPct)}</dd></div>
                <div><dt class="text-fg-faint">Volatility (CV)</dt><dd class="tnum font-medium">{a.volatilityCv30d != null ? `${Math.round(a.volatilityCv30d * 100)}%` : "—"}</dd><dd class="text-xs text-fg-faint">{a.points30d} obs. in 30d</dd></div>
              </dl>

              {#if a.gatesPassed}
                <Notice tone="success">All data gates passed — this item can appear as an opportunity.</Notice>
              {:else}
                <Notice tone="warning">
                  Not an opportunity yet: {a.gateReasons.map(dealGateReasonLabel).join("; ")}. The item stays visible here with its evidence, but no score is manufactured from thin data.
                </Notice>
              {/if}

              <div class="grid gap-4 lg:grid-cols-2">
                <div>
                  <SectionHeader title="Opportunity score" />
                  {#if a.opportunityScore != null}
                    <p class="text-sm"><span class="tnum text-xl font-semibold">{a.opportunityScore}</span> / 100 — ranking only, not a profit probability.</p>
                    <ul class="mt-2 divide-y divide-border text-sm">
                      {#each a.scoreFactors as f (f.key)}
                        <li class="flex items-center justify-between py-1.5">
                          <span>{f.label}</span>
                          <span class="tnum text-fg-muted">{f.points}/{f.max}</span>
                        </li>
                      {/each}
                    </ul>
                  {:else}
                    <p class="text-sm text-fg-muted">No score while gates fail. Component evidence: {a.scoreFactors.map((f) => `${f.label} ${f.points}/${f.max}`).join(" · ")}</p>
                  {/if}
                  <dl class="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <div><dt class="text-fg-faint">Data confidence</dt><dd class="font-medium">{dealConfidenceLabel(a.dataConfidence)}</dd></div>
                    <div><dt class="text-fg-faint">Liquidity confidence</dt><dd class="font-medium">{liquidityTierLabel(a.liquidityTier)}</dd><dd class="text-xs text-fg-faint">From observation density/freshness — not proven sales volume</dd></div>
                  </dl>
                </div>
                <div>
                  <SectionHeader title="Your position & targets" />
                  {#if a.position}
                    <dl class="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                      <div><dt class="text-fg-faint">Quantity held</dt><dd class="tnum font-medium">{formatNumberCompact(a.position.quantity)}</dd></div>
                      <div><dt class="text-fg-faint">Your average cost</dt><dd class="tnum font-medium">{a.position.averageCost != null ? formatMoneyFull(Math.round(a.position.averageCost)) : "unknown basis"}</dd></div>
                    </dl>
                  {:else}
                    <p class="text-sm text-fg-muted">No recorded holdings in this item.</p>
                  {/if}
                  {#if a.targets.length > 0}
                    <ul class="mt-2 divide-y divide-border text-sm">
                      {#each a.targets as t (t.id)}
                        <li class="flex items-center justify-between py-1.5">
                          <span>{t.direction === "below" ? "≤" : "≥"} <span class="tnum font-medium">{formatMoneyFull(t.thresholdPrice)}</span>{t.enabled ? "" : " · disabled"}</span>
                          <span class="text-fg-faint">{t.satisfiedNow == null ? "no current price" : t.satisfiedNow ? "met now" : "not met"}</span>
                        </li>
                      {/each}
                    </ul>
                  {:else}
                    <p class="mt-2 text-sm text-fg-muted">No price targets for this item.</p>
                  {/if}
                  <div class="mt-3 flex flex-wrap gap-2">
                    <button class="btn btn-sm" onclick={() => openItem(a.itemId)}>Open in Item Intelligence</button>
                    <button
                      class="btn btn-sm btn-accent"
                      onclick={() => {
                        calcPreset = {
                          item: { itemId: a.itemId, name: a.name ?? `Item #${a.itemId}`, type: a.type ?? "", marketPrice: a.currentPrice, priceUpdatedAt: null },
                          buy: a.currentPrice,
                          sell: a.median30d,
                        };
                        dealSegment = "calculator";
                      }}
                    >
                      Calculate with this item
                    </button>
                  </div>
                </div>
              </div>
            </div>
          {/if}
        </Panel>
      {:else if dealSegment === "calculator"}
        <Panel title="Profit calculator" caption="Theoretical outcome at your prices — identical math on screen and on the server. Fees are labelled assumptions (Torn publishes no fee schedule in its API) and can be overridden.">
          <DealCalculator presetItem={calcPreset.item} presetBuy={calcPreset.buy} presetSell={calcPreset.sell} onSave={(input) => void saveDealFromCalc(input)} />
        </Panel>
      {:else if dealSegment === "saved"}
        <Panel title="Saved deals" caption="Personal plans and notes. Saving a deal never creates a transaction, position or profit — record real trades in your journal as usual.">
          {#if savedLoading && savedDeals.length === 0}
            <StateMessage state="loading" compact title="Loading saved deals" />
          {:else if savedDeals.length === 0}
            <StateMessage state="empty" compact title="No saved deals yet" hint="Save a calculation from the Calculator to track a plan here. Purchased/Sold are labels only until you record a real journal transaction." />
          {:else}
            <SavedDealsPanel deals={savedDeals} busy={busy} onUpdate={updateSavedDeal} onDelete={deleteSavedDeal} />
            {#if savedCursor}
              <button class="btn btn-sm mt-3" disabled={savedLoading} onclick={() => void loadSavedDeals(false)}>Load more</button>
            {/if}
          {/if}
        </Panel>
      {/if}
    </div>
  {/if}
{/if}

<ConfirmDialog
  bind:open={confirmDeleteTx}
  title="Delete this transaction?"
  body={deleteTx ? `This recomputes the position for ${deleteTx.itemName ?? "this item"} from the remaining journal. This cannot be undone.` : ""}
  confirmLabel="Delete transaction"
  onconfirm={() => { const t = deleteTx; deleteTx = null; if (t) void act(async () => { await endpoints.tradingDeleteTransaction(t.id); }); }}
/>
<ConfirmDialog
  bind:open={confirmDeleteWatch}
  title="Remove from watchlist?"
  body={deleteWatch ? `${deleteWatch.name ?? "This item"} will be removed from your watchlist. Recorded positions and transactions are not affected.` : ""}
  confirmLabel="Remove item"
  onconfirm={() => { const w = deleteWatch; deleteWatch = null; if (w) void act(async () => { await endpoints.tradingDeleteWatchlist(w.id); }); }}
/>
