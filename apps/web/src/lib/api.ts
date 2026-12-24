import type {
  ApiKeyStatusResponse,
  DailySummaryResponse,
  ApiKeyValidationResponse,
  DashboardResponse,
  DrugsSummaryResponse,
  CombatSummaryResponse,
  FactionOverviewResponse,
  FactionRankedWarsResponse,
  FactionMembersResponse,
  FactionChainsResponse,
  FactionOcsResponse,
  FactionLedgerResponse,
  CombatTimelineResponse,
  CrimesSummaryResponse,
  CrimesTimelineResponse,
  EconomySummaryResponse,
  ProgressionResponse,
  MeResponse,
  MeritsResponse,
  StocksResponse,
  MoneyEventDto,
  MoneySummaryResponse,
  NetworthResponse,
  Paginated,
  ProfileLinkResult,
  SyncHealthResponse,
  TimelineEventDto,
  TodayResponse,
  TravelSummaryResponse,
  TravelTripDto,
  NotificationsStatusResponse,
  NotificationHistoryResponse,
  CommandCenterResponse,
  GoalsResponse,
  Goal,
  InsightsResponse,
  PersonalRecordsResponse,
  PeriodSummaryResponse,
  SystemHealthResponse,
  EnergySummaryResponse,
  LogsResponse,
  LogsMetaResponse,
  DecisionSignalsResponse,
  DecisionPrefsUpdate,
  CasinoSummaryResponse,
  RewardsSummaryResponse,
  HuntingSummaryResponse,
  ActivitySummaryResponse,
  AlertRulesResponse,
  AlertRuleDto,
  AlertChannelDto,
  AlertChannelTestResult,
  AlertDeliveriesResponse,
  AlertUnreadCountResponse,
  TradingOverview,
  TradingCatalogItem,
  TradingWatchlistItemView,
  TradingPriceTargetView,
  TradingPortfolioResponse,
  TradingPositionView,
  TradingTransactionView,
  TradingItemIntelligence,
  TradingItemPriceHistory,
  TradingPriceHistoryRange,
  TradingOpportunitiesResponse,
  IntelligenceDashboard,
  MarketWindow,
  MarketHeatmapResponse,
  MarketTrendsResponse,
  MarketLiquidityResponse,
  MarketAnomaliesResponse,
  CollectSaleHistoryResponse,
  PortfolioIntelligenceResponse,
  PortfolioIntelligenceWindow,
  TradingSignalsResponse,
  BacktestCreatePayload,
  BacktestRunView,
  BacktestStrategy,
  BacktestWindow,
  AiAnalystStatusResponse,
  AnalystAnswer,
  MarketOverviewResponse,
  DealItemAnalysis,
  SavedDealView,
  SavedDealCreateInput,
  SavedDealUpdateInput,
  DealStatus,
  CompanionTokenView,
  CompanionTokenCreatedView,
} from "@tornscope/shared";

/**
 * Typed browser API client. All calls go through the relative /api proxy.
 * Errors surface as ApiClientError with the backend's stable error code.
 */

export class ApiClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details: unknown = null
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * AUD-31 (G-1): every request is time-boxed. A hanging request previously
 * left the page skeleton standing forever (retry only appears after a
 * failure). The timeout aborts via AbortController and surfaces as a
 * friendly `timeout` ApiClientError instead of an endless wait.
 * `timeoutMs: 0` (or a non-finite value) disables the deadline — only for
 * callers that already own their cancellation via `signal`.
 */
export const API_TIMEOUT_MS = 30_000;

export interface ApiRequestOptions {
  /** Caller-owned cancellation (e.g. loadGuard.signal(seq) on range switch). */
  signal?: AbortSignal;
  /** Per-request deadline override; defaults to API_TIMEOUT_MS. 0 = none. */
  timeoutMs?: number;
}

function abortedError(): ApiClientError {
  return new ApiClientError("aborted", "Request cancelled.", 0);
}

async function requestOnce<T>(path: string, init?: RequestInit, timeoutMs: number = API_TIMEOUT_MS): Promise<T> {
  const external = init?.signal ?? undefined;
  if (external?.aborted) throw abortedError();

  const controller = new AbortController();
  let timedOut = false;
  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;
  const onExternalAbort = () => controller.abort(external?.reason);
  external?.addEventListener("abort", onExternalAbort, { once: true });

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      headers: { accept: "application/json" },
      ...init,
      signal: controller.signal,
    });
  } catch {
    if (timedOut) {
      const seconds = Math.round(timeoutMs / 1000);
      throw new ApiClientError(
        "timeout",
        `The request timed out after ${seconds}s. Check your connection and try again.`,
        0
      );
    }
    if (external?.aborted) throw abortedError();
    throw new ApiClientError("network_error", "Could not reach the TornScope API. Is the backend running?", 0);
  } finally {
    if (timer !== null) clearTimeout(timer);
    external?.removeEventListener("abort", onExternalAbort);
  }

  const body = (await response.json().catch(() => null)) as unknown;

  if (!response.ok) {
    const payload = body as { error?: { code?: string; message?: string; details?: unknown } } | null;
    const err = payload?.error;
    throw new ApiClientError(
      err?.code ?? "unknown_error",
      err?.message ?? `Request failed (${response.status})`,
      response.status,
      err?.details ?? null
    );
  }

  return body as T;
}

async function request<T>(path: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
  // Cold-start bootstrap coalescing: the server answers parallel cookie-less
  // requests with a retryable 425 ("bootstrap_pending") while the ONE real
  // profile+session creation is in flight (plus a short grace window after
  // it). Retries carry the session cookie the winning response set, so all
  // requests resolve to the same profile. A 425 never reached route logic,
  // so retrying is safe for mutations too. The final retries deliberately
  // outlive the server's grace window: a DIFFERENT browser behind the same
  // address (no shared cookie) must be able to create its own profile there.
  const backoffMs = [250, 600, 1200, 2000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOnce<T>(path, init, timeoutMs);
    } catch (err) {
      const retryable = err instanceof ApiClientError && err.code === "bootstrap_pending" && attempt < backoffMs.length;
      if (!retryable) throw err;
      await sleep(backoffMs[attempt]!);
      // Cancelled while backing off (range switch / unmount): stop here
      // instead of firing the next attempt into a discarded view.
      if (init?.signal?.aborted) throw abortedError();
    }
  }
}

export const api = {
  get: <T>(path: string, opts?: ApiRequestOptions) =>
    request<T>(path, opts?.signal ? { signal: opts.signal } : undefined, opts?.timeoutMs),
  /**
   * JSON POST. When `body` is omitted nothing is sent at all — no body and
   * no content-type — so payload-free endpoints stay valid HTTP instead of
   * tripping the backend's "Body cannot be empty when content-type is set"
   * JSON parser error. Pass `{}` explicitly when the endpoint contract
   * expects a (possibly empty) JSON object.
   */
  post: <T>(path: string, body?: unknown, opts?: ApiRequestOptions) =>
    request<T>(
      path,
      body === undefined
        ? { method: "POST", ...(opts?.signal ? { signal: opts.signal } : {}) }
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            ...(opts?.signal ? { signal: opts.signal } : {}),
          },
      opts?.timeoutMs,
    ),
  /** DELETE never carries a body or content-type. */
  del: <T>(path: string, opts?: ApiRequestOptions) =>
    request<T>(path, { method: "DELETE", ...(opts?.signal ? { signal: opts.signal } : {}) }, opts?.timeoutMs),
  /** JSON PATCH (goal edits). */
  patch: <T>(path: string, body: unknown, opts?: ApiRequestOptions) =>
    request<T>(
      path,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(opts?.signal ? { signal: opts.signal } : {}),
      },
      opts?.timeoutMs,
    ),
};

/* Typed helpers matching the shared contracts. */

export interface QueryRange {
  preset: string;
  from?: number;
  to?: number;
  /** B-03: "prev" asks the compare-capable endpoints for the
   *  period-over-period block; absent = legacy payloads (byte-identical). */
  compare?: "prev";
}

export function rangeQuery(range: QueryRange, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({ preset: range.preset });
  if (range.from) params.set("from", String(range.from));
  if (range.to) params.set("to", String(range.to));
  if (range.compare) params.set("compare", range.compare);
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  return params.toString();
}

export const endpoints = {
  me: () => api.get<MeResponse>("/me"),
  merits: () => api.get<MeritsResponse>("/merits"),
  stocks: () => api.get<StocksResponse>("/stocks"),
  today: (opts?: ApiRequestOptions) => api.get<TodayResponse>("/today", opts),
  dailySummary: (date?: string, opts?: ApiRequestOptions) => api.get<DailySummaryResponse>(`/daily-summary${date ? `?date=${encodeURIComponent(date)}` : ""}`, opts),
  weeklySummary: (week?: string) => api.get<PeriodSummaryResponse>(`/weekly-summary${week ? `?week=${encodeURIComponent(week)}` : ""}`),
  dashboard: (range: QueryRange, opts?: ApiRequestOptions) => api.get<DashboardResponse>(`/dashboard?${rangeQuery(range)}`, opts),
  networth: (range: QueryRange) => api.get<NetworthResponse>(`/networth?${rangeQuery(range)}`),
  economy: (range: QueryRange, opts?: ApiRequestOptions) => api.get<EconomySummaryResponse>(`/economy?${rangeQuery(range)}`, opts),
  progression: (range: QueryRange, opts?: ApiRequestOptions) => api.get<ProgressionResponse>(`/progression?${rangeQuery(range)}`, opts),
  moneySummary: (range: QueryRange) => api.get<MoneySummaryResponse>(`/money/summary?${rangeQuery(range)}`),
  moneyEvents: (range: QueryRange, opts: { limit?: number; cursor?: string; category?: string; direction?: string; search?: string }, reqOpts?: ApiRequestOptions): Promise<Paginated<MoneyEventDto>> => {
    const params = new URLSearchParams({ preset: range.preset, limit: String(opts.limit ?? 50) });
    if (range.from) params.set("from", String(range.from));
    if (range.to) params.set("to", String(range.to));
    if (opts.cursor) params.set("cursor", opts.cursor);
    if (opts.category) params.set("category", opts.category);
    if (opts.direction) params.set("direction", opts.direction);
    if (opts.search) params.set("search", opts.search);
    return api.get(`/money/events?${params.toString()}`, reqOpts);
  },
  drugsSummary: (range: QueryRange, drugs: string[] | null, opts?: ApiRequestOptions): Promise<DrugsSummaryResponse> =>
    api.get(`/drugs/summary?${rangeQuery(range, drugs && drugs.length > 0 ? { drugs: drugs.join(",") } : {})}`, opts),
  travelSummary: (range: QueryRange, opts?: ApiRequestOptions) => api.get<TravelSummaryResponse>(`/travel/summary?${rangeQuery(range)}`, opts),
  factionOverview: (range: QueryRange, opts?: ApiRequestOptions) => api.get<FactionOverviewResponse>(`/faction/overview?${rangeQuery(range)}`, opts),
  factionRankedWars: (range: QueryRange, opts?: ApiRequestOptions) => api.get<FactionRankedWarsResponse>(`/faction/ranked-wars?${rangeQuery(range)}`, opts),
  factionMembers: (range: QueryRange, opts?: ApiRequestOptions) => api.get<FactionMembersResponse>(`/faction/members?${rangeQuery(range)}`, opts),
  factionChains: (range: QueryRange, opts?: ApiRequestOptions) => api.get<FactionChainsResponse>(`/faction/chains?${rangeQuery(range)}`, opts),
  factionOcs: (range: QueryRange, opts?: ApiRequestOptions) => api.get<FactionOcsResponse>(`/faction/organized-crimes?${rangeQuery(range)}`, opts),
  factionLedger: (range: QueryRange, opts?: ApiRequestOptions) => api.get<FactionLedgerResponse>(`/faction/ledger?${rangeQuery(range)}`, opts),
  crimesSummary: (range: QueryRange, opts?: ApiRequestOptions) => api.get<CrimesSummaryResponse>(`/crimes/summary?${rangeQuery(range)}`, opts),
  crimesTimeline: (range: QueryRange, limit = 50, cursor?: string, opts?: ApiRequestOptions): Promise<CrimesTimelineResponse> => {
    const params = new URLSearchParams({ preset: range.preset, limit: String(limit) });
    if (range.from) params.set("from", String(range.from));
    if (range.to) params.set("to", String(range.to));
    if (cursor) params.set("cursor", cursor);
    return api.get(`/crimes/timeline?${params.toString()}`, opts);
  },
  combatSummary: (range: QueryRange, opts?: ApiRequestOptions) => api.get<CombatSummaryResponse>(`/combat/summary?${rangeQuery(range)}`, opts),
  combatTimeline: (range: QueryRange, limit = 50, cursor?: string, opts?: ApiRequestOptions): Promise<CombatTimelineResponse> => {
    const params = new URLSearchParams({ preset: range.preset, limit: String(limit) });
    if (range.from) params.set("from", String(range.from));
    if (range.to) params.set("to", String(range.to));
    if (cursor) params.set("cursor", cursor);
    return api.get(`/combat/timeline?${params.toString()}`, opts);
  },
  travelHistory: (range: QueryRange, limit = 50, opts?: ApiRequestOptions): Promise<Paginated<TravelTripDto>> => api.get(`/travel/history?${rangeQuery(range)}&limit=${limit}`, opts),
  timeline: (range: QueryRange, opts: { limit?: number; cursor?: string; type?: string } = {}, reqOpts?: ApiRequestOptions): Promise<Paginated<TimelineEventDto>> => {
    const params = new URLSearchParams({ preset: range.preset, limit: String(opts.limit ?? 50) });
    if (range.from) params.set("from", String(range.from));
    if (range.to) params.set("to", String(range.to));
    if (opts.cursor) params.set("cursor", opts.cursor);
    if (opts.type) params.set("type", opts.type);
    return api.get(`/timeline?${params.toString()}`, reqOpts);
  },
  syncStatus: () => api.get<{ running: boolean; resources: Array<{ resource: string; status: string; lastAttemptAt: number | null; lastSuccessAt: number | null; nextRunAt: number | null; recordsCollected: number; errorMessage: string | null }> }>("/sync/status"),
  syncHealth: () => api.get<SyncHealthResponse>("/sync/health"),
  syncRun: (resource: string, force = false) => api.post<{ queued: boolean }>("/sync/run", { resource, force }),
  syncRetry: (resource: string) => api.post<{ queued: boolean; refused?: "running" | "parked" | "no_key" | "cooldown"; retryAfterSeconds?: number }>("/sync/retry", { resource }),
  syncRetryFailed: () => api.post<{ queued: string[] }>("/sync/retry-failed", {}),
  syncBackfill: () => api.post<{ queued: number }>("/sync/backfill", {}),
  setDemoView: (enabled: boolean) => api.post<MeResponse>("/demo-view", { enabled }),
  apiKeyStatus: () => api.get<ApiKeyStatusResponse>("/settings/api-key"),
  saveApiKey: (key: string, confirmNewProfile?: boolean) =>
    api.post<ApiKeyStatusResponse>("/settings/api-key", {
      key,
      ...(confirmNewProfile ? { confirmNewProfile: true } : {}),
    }),
  /** Validate a key WITHOUT storing it (replace-preview / access summary). */
  validateApiKey: (key: string) => api.post<ApiKeyValidationResponse>("/settings/api-key/validate", { key }),
  /** Link this browser to the existing profile of the key's Torn identity. */
  linkProfile: (key: string) => api.post<ProfileLinkResult>("/profile/link", { key }),
  signOutOtherSessions: () => api.post<{ revoked: number }>("/session/sign-out-others", {}),
  deleteProfile: () => api.post<{ deleted: boolean }>("/profile/delete", {}),
  deleteApiKey: () => api.del<{ deleted: boolean }>("/settings/api-key"),

  // ---- Trading Companion pairing (2.14.3) ----
  companionTokens: () => api.get<{ items: CompanionTokenView[] }>("/companion/tokens"),
  /**
   * AUD-11: `expiresInDays` is tri-state — a number sets the lifetime,
   * explicit `null` is the never-expires opt-out and MUST be sent, and
   * `undefined` (omitted) means the server-side default (90 days). The
   * old truthy check silently turned an explicit opt-out into the
   * default; test for `!== undefined` instead.
   */
  createCompanionToken: (label?: string, expiresInDays?: number | null, scopes?: CompanionTokenView["scopes"]) =>
    api.post<CompanionTokenCreatedView>("/companion/tokens", {
      ...(label ? { label } : {}),
      ...(expiresInDays !== undefined ? { expiresInDays } : {}),
      ...(scopes ? { scopes } : {}),
    }),
  revokeCompanionToken: (id: string) => api.del<{ revoked: boolean }>(`/companion/tokens/${id}`),

  // ---- Push notifications ----
  notificationsStatus: (currentEndpoint?: string) =>
    api.get<NotificationsStatusResponse>(`/notifications${currentEndpoint ? `?endpoint=${encodeURIComponent(currentEndpoint)}` : ""}`),
  notificationsSubscribe: (subscription: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    api.post<{ ok: true }>("/notifications/subscribe", subscription),
  notificationsUnsubscribe: (endpoint: string) => api.post<{ ok: true }>("/notifications/unsubscribe", { endpoint }),
  notificationsDisableDevice: (id: string) => api.post<{ ok: true }>("/notifications/disable-device", { id }),
  notificationsUpdatePreferences: (prefs: {
    categories?: Record<string, boolean>;
    sensitiveDetails?: boolean;
    quietStartMin?: number | null;
    quietEndMin?: number | null;
    bypassCritical?: boolean;
    typeConfig?: Record<string, number>;
  }) => api.post<NotificationsStatusResponse["preferences"]>("/notifications/preferences", prefs),
  notificationsHistory: () => api.get<NotificationHistoryResponse>("/notifications/history"),
  notificationsTest: (endpoint: string) =>
    api.post<{ sent: boolean; outcome: "sent" | "expired" | "provider-rejected" | "failed" }>("/notifications/test", { endpoint }),
  notificationsVapidPublicKey: () => api.get<{ publicKey: string | null }>("/notifications/vapid-public-key"),

  // ---- 2.0 intelligence ----
  commandCenter: (opts?: ApiRequestOptions) => api.get<CommandCenterResponse>("/command-center", opts),
  goals: (lookbackDays?: 7 | 30 | 90, opts?: ApiRequestOptions) => api.get<GoalsResponse>(`/goals${lookbackDays ? `?lookbackDays=${lookbackDays}` : ""}`, opts),
  createGoal: (input: { metric: string; target: number; note?: string | null; targetDate?: number | null }) => api.post<{ goal: Goal }>("/goals", input),
  updateGoal: (id: string, patch: { target?: number; note?: string | null; targetDate?: number | null; status?: "active" | "archived" }) => api.patch<{ goal: Goal }>(`/goals/${id}`, patch),
  deleteGoal: (id: string) => api.del<{ deleted: boolean }>(`/goals/${id}`),

  // ---- 2.14.0 trading foundation ----
  // Response DTOs come from @tornscope/shared; all money math is server-side.
  tradingOverview: () => api.get<TradingOverview>("/trading/overview"),
  tradingMarketOverview: () => api.get<MarketOverviewResponse>("/trading/market/overview"),
  tradingCatalog: (q: string, limit = 20, opts?: ApiRequestOptions) =>
    api.get<TradingCatalogItem[]>(`/trading/catalog?q=${encodeURIComponent(q)}&limit=${limit}`, opts),
  tradingWatchlist: () => api.get<TradingWatchlistItemView[]>("/trading/watchlist"),
  tradingCreateWatchlist: (input: { itemId: number; note?: string | null; desiredBuyPrice?: number | null; desiredSellPrice?: number | null; minPrice?: number | null; maxPrice?: number | null; active?: boolean }) =>
    api.post<TradingWatchlistItemView>("/trading/watchlist", input),
  tradingUpdateWatchlist: (id: string, patch: { note?: string | null; desiredBuyPrice?: number | null; desiredSellPrice?: number | null; minPrice?: number | null; maxPrice?: number | null; active?: boolean }) =>
    api.patch<TradingWatchlistItemView>(`/trading/watchlist/${id}`, patch),
  tradingDeleteWatchlist: (id: string) => api.del<{ deleted: boolean }>(`/trading/watchlist/${id}`),
  tradingTargets: (itemId?: number) => api.get<TradingPriceTargetView[]>(`/trading/targets${itemId ? `?itemId=${itemId}` : ""}`),
  tradingCreateTarget: (input: { itemId: number; direction: "below" | "above"; thresholdPrice: number; note?: string | null; enabled?: boolean }) =>
    api.post<TradingPriceTargetView>("/trading/targets", input),
  tradingUpdateTarget: (id: string, patch: { direction?: "below" | "above"; thresholdPrice?: number; note?: string | null; enabled?: boolean }) =>
    api.patch<TradingPriceTargetView>(`/trading/targets/${id}`, patch),
  tradingDeleteTarget: (id: string) => api.del<{ deleted: boolean }>(`/trading/targets/${id}`),
  tradingPortfolio: () => api.get<TradingPortfolioResponse>("/trading/portfolio"),
  tradingUpdatePosition: (itemId: number, patch: { note?: string | null }) => api.patch<TradingPositionView>(`/trading/portfolio/${itemId}`, patch),
  tradingTransactions: (opts: { itemId?: number; type?: string; from?: number; to?: number; limit?: number; cursor?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.itemId) params.set("itemId", String(opts.itemId));
    if (opts.type) params.set("type", opts.type);
    if (opts.from) params.set("from", String(opts.from));
    if (opts.to) params.set("to", String(opts.to));
    params.set("limit", String(opts.limit ?? 50));
    if (opts.cursor) params.set("cursor", opts.cursor);
    return api.get<{ items: TradingTransactionView[]; nextCursor: string | null }>(`/trading/transactions?${params.toString()}`);
  },
  tradingCreateTransaction: (input: Record<string, unknown>) =>
    api.post<{ transaction: TradingTransactionView; deduplicated: boolean }>("/trading/transactions", input),
  tradingUpdateTransaction: (id: string, input: Record<string, unknown>) => api.patch<TradingTransactionView>(`/trading/transactions/${id}`, input),
  tradingDeleteTransaction: (id: string) => api.del<{ deleted: boolean }>(`/trading/transactions/${id}`),
  tradingItem: (itemId: number) => api.get<TradingItemIntelligence>(`/trading/items/${itemId}`),
  tradingItemPriceHistory: (itemId: number, range: TradingPriceHistoryRange) =>
    api.get<TradingItemPriceHistory>(`/trading/items/${itemId}/price-history?range=${range}`),
  // ---- 2.18.0 Trading Intelligence ----
  // ---- 2.18.4 AI Trading Analyst (optional, disabled by default) ----
  aiAnalystStatus: () => api.get<AiAnalystStatusResponse>("/ai-analyst/status"),
  aiAnalystAsk: (question: string) => api.post<AnalystAnswer>("/ai-analyst/ask", { question }),

  // ---- 2.18.3 Trading Signals & Backtesting ----
  tradingSignals: () => api.get<TradingSignalsResponse>("/trading/signals"),
  tradingRunBacktest: (body: BacktestCreatePayload) => api.post<BacktestRunView>("/trading/backtests", body),
  tradingListBacktests: (opts: { strategy?: BacktestStrategy; window?: BacktestWindow } = {}) => {
    const params = new URLSearchParams();
    if (opts.strategy) params.set("strategy", opts.strategy);
    if (opts.window) params.set("window", opts.window);
    const qs = params.toString();
    return api.get<BacktestRunView[]>(`/trading/backtests${qs ? `?${qs}` : ""}`);
  },
  tradingCompareBacktests: (ids: string[]) =>
    api.get<{ runs: BacktestRunView[]; disclosures: string[] }>(`/trading/backtests/compare?ids=${encodeURIComponent(ids.join(","))}`),

  // ---- 2.18.2 Portfolio Intelligence ----
  tradingPortfolioIntelligence: (window: PortfolioIntelligenceWindow = "90d") =>
    api.get<PortfolioIntelligenceResponse>(`/trading/portfolio/intelligence?window=${window}`),

  // ---- 2.18.1 Market Intelligence Expansion ----
  tradingMarketHeatmap: (window: MarketWindow) => api.get<MarketHeatmapResponse>(`/trading/market/heatmap?window=${window}`),
  tradingMarketTrends: (window: MarketWindow) => api.get<MarketTrendsResponse>(`/trading/market/trends?window=${window}`),
  tradingMarketLiquidity: (window: MarketWindow, items = 50) =>
    api.get<MarketLiquidityResponse>(`/trading/market/liquidity?window=${window}&items=${items}`),
  tradingMarketAnomalies: (window: MarketWindow) => api.get<MarketAnomaliesResponse>(`/trading/market/anomalies?window=${window}`),
  tradingMarketExpansion: (window: MarketWindow, items = 50) =>
    api.get<{ heatmap: MarketHeatmapResponse; trends: MarketTrendsResponse; liquidity: MarketLiquidityResponse; anomalies: MarketAnomaliesResponse }>(
      `/trading/market/expansion?window=${window}&items=${items}`
    ),
  tradingCollectSaleHistory: (itemIds: number[]) =>
    api.post<CollectSaleHistoryResponse>("/trading/market/collect-sale-history", { itemIds }),

  tradingIntelligenceDashboard: (opts: {
    channel?: string;
    quantity?: number;
    feeBps?: number;
    sellPriceBasis?: string;
  } = {}) => {
    const params = new URLSearchParams();
    if (opts.channel) params.set("channel", opts.channel);
    if (opts.quantity != null) params.set("quantity", String(opts.quantity));
    if (opts.feeBps != null) params.set("feeBps", String(opts.feeBps));
    if (opts.sellPriceBasis) params.set("sellPriceBasis", opts.sellPriceBasis);
    const qs = params.toString();
    return api.get<IntelligenceDashboard>(`/trading/intelligence/dashboard${qs ? `?${qs}` : ""}`);
  },
  // ---- 2.14.2 Deal Finder ----
  tradingOpportunities: (opts: {
    q?: string;
    minMarginPct?: number;
    minScore?: number;
    maxBuyPrice?: number;
    minNetProfit?: number;
    minRoiPct?: number;
    channel?: string;
    quantity?: number;
    feeBps?: number;
    sellPriceBasis?: string;
    minConfidence?: string;
    watchlistOnly?: boolean;
    portfolioOnly?: boolean;
    sort?: string;
    limit?: number;
    cursor?: string;
  } = {}) => {
    const params = new URLSearchParams();
    if (opts.q) params.set("q", opts.q);
    if (opts.minMarginPct != null) params.set("minMarginPct", String(opts.minMarginPct));
    if (opts.minScore != null) params.set("minScore", String(opts.minScore));
    if (opts.maxBuyPrice != null) params.set("maxBuyPrice", String(opts.maxBuyPrice));
    if (opts.minNetProfit != null) params.set("minNetProfit", String(opts.minNetProfit));
    if (opts.minRoiPct != null) params.set("minRoiPct", String(opts.minRoiPct));
    if (opts.channel) params.set("channel", opts.channel);
    if (opts.quantity != null) params.set("quantity", String(opts.quantity));
    if (opts.feeBps != null) params.set("feeBps", String(opts.feeBps));
    if (opts.sellPriceBasis) params.set("sellPriceBasis", opts.sellPriceBasis);
    if (opts.minConfidence) params.set("minConfidence", opts.minConfidence);
    if (opts.watchlistOnly) params.set("watchlistOnly", "true");
    if (opts.portfolioOnly) params.set("portfolioOnly", "true");
    if (opts.sort) params.set("sort", opts.sort);
    params.set("limit", String(opts.limit ?? 25));
    if (opts.cursor) params.set("cursor", opts.cursor);
    return api.get<TradingOpportunitiesResponse>(`/trading/deals/opportunities?${params.toString()}`);
  },
  tradingItemAnalysis: (itemId: number) => api.get<DealItemAnalysis>(`/trading/items/${itemId}/analysis`),
  tradingDeals: (opts: { status?: DealStatus; limit?: number; cursor?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.status) params.set("status", opts.status);
    params.set("limit", String(opts.limit ?? 50));
    if (opts.cursor) params.set("cursor", opts.cursor);
    return api.get<{ items: SavedDealView[]; nextCursor: string | null }>(`/trading/deals?${params.toString()}`);
  },
  tradingCreateDeal: (input: SavedDealCreateInput) => api.post<SavedDealView>("/trading/deals", input),
  tradingUpdateDeal: (id: string, input: SavedDealUpdateInput) => api.patch<SavedDealView>(`/trading/deals/${id}`, input),
  tradingDeleteDeal: (id: string) => api.del<{ deleted: boolean }>(`/trading/deals/${id}`),
  insights: (opts?: ApiRequestOptions) => api.get<InsightsResponse>("/insights", opts),
  records: (range: QueryRange, opts?: ApiRequestOptions) =>
    api.get<PersonalRecordsResponse>(`/records?${rangeQuery(range)}`, opts),
  systemHealth: () => api.get<SystemHealthResponse>("/system/health"),

  // ---- 2.9.0 proactive alerts ----
  alertsRules: () => api.get<AlertRulesResponse>("/alerts/rules"),
  alertsCreateRule: (input: {
    triggerType: string;
    enabled?: boolean;
    config?: Record<string, unknown>;
    quietHours?: { start: string; end: string; tz: string } | null;
    cooldownMinutes?: number;
  }) => api.post<AlertRuleDto>("/alerts/rules", input),
  alertsUpdateRule: (id: string, patch: {
    enabled?: boolean;
    config?: Record<string, unknown>;
    quietHours?: { start: string; end: string; tz: string } | null;
    cooldownMinutes?: number;
  }) => api.patch<AlertRuleDto>(`/alerts/rules/${id}`, patch),
  alertsDeleteRule: (id: string) => api.del<{ deleted: boolean }>(`/alerts/rules/${id}`),
  alertsSnoozeRule: (id: string, untilSec: number | null) => api.post<AlertRuleDto>(`/alerts/rules/${id}/snooze`, { untilSec }),
  alertsChannels: () => api.get<{ channels: AlertChannelDto[] }>("/alerts/channels"),
  alertsCreateChannel: (input: { type: "discord"; url: string }) => api.post<{ channel: AlertChannelDto }>("/alerts/channels", input),
  alertsUpdateChannel: (id: string, patch: { enabled?: boolean }) => api.patch<AlertChannelDto>(`/alerts/channels/${id}`, patch),
  alertsTestChannel: (id: string) => api.post<AlertChannelTestResult>(`/alerts/channels/${id}/test`, {}),
  alertsDeleteChannel: (id: string) => api.del<{ deleted: boolean }>(`/alerts/channels/${id}`),
  alertsDeliveries: (opts: { limit?: number; cursor?: string | null; triggerType?: string | null; unread?: boolean } = {}) => {
    const params = new URLSearchParams({ limit: String(opts.limit ?? 50) });
    if (opts.cursor) params.set("cursor", opts.cursor);
    if (opts.triggerType) params.set("triggerType", opts.triggerType);
    if (opts.unread) params.set("unread", "true");
    return api.get<AlertDeliveriesResponse>(`/alerts/deliveries?${params.toString()}`);
  },
  alertsMarkRead: (id: string) => api.post<{ ok: true }>(`/alerts/deliveries/${id}/read`, {}),
  alertsMarkAllRead: () => api.post<{ updated: number }>("/alerts/deliveries/read-all", {}),
  alertsUnreadCount: () => api.get<AlertUnreadCountResponse>("/alerts/unread-count"),
};

/* ---- 2.1.0 deep analytics ---- */

export interface LogsQuery {
  category?: string;
  type?: string;
  search?: string;
  outcome?: "gain" | "loss";
  minAmount?: string;
  maxAmount?: string;
}

function logsQueryParams(range: QueryRange, opts: LogsQuery, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({ preset: range.preset });
  if (range.from) params.set("from", String(range.from));
  if (range.to) params.set("to", String(range.to));
  if (opts.category) params.set("category", opts.category);
  if (opts.type) params.set("type", opts.type);
  if (opts.search) params.set("search", opts.search);
  if (opts.outcome) params.set("outcome", opts.outcome);
  if (opts.minAmount) params.set("minAmount", opts.minAmount);
  if (opts.maxAmount) params.set("maxAmount", opts.maxAmount);
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  return params.toString();
}

export const deepAnalytics = {
  energySummary: (range: QueryRange, opts?: ApiRequestOptions) => api.get<EnergySummaryResponse>(`/energy/summary?${rangeQuery(range)}`, opts),
  logs: (range: QueryRange, opts: LogsQuery, limit = 50, cursor?: string, reqOpts?: ApiRequestOptions): Promise<LogsResponse> =>
    api.get(`/logs?${logsQueryParams(range, opts, { limit: String(limit), ...(cursor ? { cursor } : {}) })}`, reqOpts),
  logsMeta: (range: QueryRange, opts?: ApiRequestOptions) => api.get<LogsMetaResponse>(`/logs/meta?${rangeQuery(range)}`, opts),
  /** Direct download through the same-origin /api proxy (session cookie auth). */
  logsExportUrl: (range: QueryRange, opts: LogsQuery, format: "csv" | "json"): string =>
    `/api/logs/export?${logsQueryParams(range, opts, { format })}`,
};


/* ---- 2.3.0 decision intelligence ---- */

export const decisions = {
  signals: (opts?: ApiRequestOptions) => api.get<DecisionSignalsResponse>("/decisions", opts),
  prefs: () => api.get<DecisionSignalsResponse["prefs"]>("/decisions/preferences"),
  updatePrefs: (patch: DecisionPrefsUpdate) => api.post<DecisionSignalsResponse["prefs"]>("/decisions/preferences", patch),
};


/* ---- 2.4.0 activity & rewards ---- */

export const activities = {
  casino: (range: QueryRange, opts?: ApiRequestOptions) => api.get<CasinoSummaryResponse>(`/casino?${rangeQuery(range)}`, opts),
  rewards: (range: QueryRange, opts?: ApiRequestOptions) => api.get<RewardsSummaryResponse>(`/rewards?${rangeQuery(range)}`, opts),
  hunting: (range: QueryRange, opts?: ApiRequestOptions) => api.get<HuntingSummaryResponse>(`/hunting?${rangeQuery(range)}`, opts),
  activity: (range: QueryRange, opts?: ApiRequestOptions) => api.get<ActivitySummaryResponse>(`/activity?${rangeQuery(range)}`, opts),
};
