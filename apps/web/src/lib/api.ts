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

async function requestOnce<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      headers: { accept: "application/json" },
      ...init,
    });
  } catch {
    throw new ApiClientError("network_error", "Could not reach the TornScope API. Is the backend running?", 0);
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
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
      return await requestOnce<T>(path, init);
    } catch (err) {
      const retryable = err instanceof ApiClientError && err.code === "bootstrap_pending" && attempt < backoffMs.length;
      if (!retryable) throw err;
      await sleep(backoffMs[attempt]!);
    }
  }
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  /**
   * JSON POST. When `body` is omitted nothing is sent at all — no body and
   * no content-type — so payload-free endpoints stay valid HTTP instead of
   * tripping the backend's "Body cannot be empty when content-type is set"
   * JSON parser error. Pass `{}` explicitly when the endpoint contract
   * expects a (possibly empty) JSON object.
   */
  post: <T>(path: string, body?: unknown) =>
    request<T>(
      path,
      body === undefined
        ? { method: "POST" }
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    ),
  /** DELETE never carries a body or content-type. */
  del: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  /** JSON PATCH (goal edits). */
  patch: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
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
  today: () => api.get<TodayResponse>("/today"),
  dailySummary: (date?: string) => api.get<DailySummaryResponse>(`/daily-summary${date ? `?date=${encodeURIComponent(date)}` : ""}`),
  weeklySummary: (week?: string) => api.get<PeriodSummaryResponse>(`/weekly-summary${week ? `?week=${encodeURIComponent(week)}` : ""}`),
  dashboard: (range: QueryRange) => api.get<DashboardResponse>(`/dashboard?${rangeQuery(range)}`),
  networth: (range: QueryRange) => api.get<NetworthResponse>(`/networth?${rangeQuery(range)}`),
  economy: (range: QueryRange) => api.get<EconomySummaryResponse>(`/economy?${rangeQuery(range)}`),
  progression: (range: QueryRange) => api.get<ProgressionResponse>(`/progression?${rangeQuery(range)}`),
  moneySummary: (range: QueryRange) => api.get<MoneySummaryResponse>(`/money/summary?${rangeQuery(range)}`),
  moneyEvents: (range: QueryRange, opts: { limit?: number; cursor?: string; category?: string; direction?: string; search?: string }): Promise<Paginated<MoneyEventDto>> => {
    const params = new URLSearchParams({ preset: range.preset, limit: String(opts.limit ?? 50) });
    if (range.from) params.set("from", String(range.from));
    if (range.to) params.set("to", String(range.to));
    if (opts.cursor) params.set("cursor", opts.cursor);
    if (opts.category) params.set("category", opts.category);
    if (opts.direction) params.set("direction", opts.direction);
    if (opts.search) params.set("search", opts.search);
    return api.get(`/money/events?${params.toString()}`);
  },
  drugsSummary: (range: QueryRange, drugs: string[] | null): Promise<DrugsSummaryResponse> =>
    api.get(`/drugs/summary?${rangeQuery(range, drugs && drugs.length > 0 ? { drugs: drugs.join(",") } : {})}`),
  travelSummary: (range: QueryRange) => api.get<TravelSummaryResponse>(`/travel/summary?${rangeQuery(range)}`),
  factionOverview: (range: QueryRange) => api.get<FactionOverviewResponse>(`/faction/overview?${rangeQuery(range)}`),
  factionRankedWars: (range: QueryRange) => api.get<FactionRankedWarsResponse>(`/faction/ranked-wars?${rangeQuery(range)}`),
  factionMembers: (range: QueryRange) => api.get<FactionMembersResponse>(`/faction/members?${rangeQuery(range)}`),
  factionChains: (range: QueryRange) => api.get<FactionChainsResponse>(`/faction/chains?${rangeQuery(range)}`),
  factionOcs: (range: QueryRange) => api.get<FactionOcsResponse>(`/faction/organized-crimes?${rangeQuery(range)}`),
  factionLedger: (range: QueryRange) => api.get<FactionLedgerResponse>(`/faction/ledger?${rangeQuery(range)}`),
  crimesSummary: (range: QueryRange) => api.get<CrimesSummaryResponse>(`/crimes/summary?${rangeQuery(range)}`),
  crimesTimeline: (range: QueryRange, limit = 50, cursor?: string): Promise<CrimesTimelineResponse> => {
    const params = new URLSearchParams({ preset: range.preset, limit: String(limit) });
    if (range.from) params.set("from", String(range.from));
    if (range.to) params.set("to", String(range.to));
    if (cursor) params.set("cursor", cursor);
    return api.get(`/crimes/timeline?${params.toString()}`);
  },
  combatSummary: (range: QueryRange) => api.get<CombatSummaryResponse>(`/combat/summary?${rangeQuery(range)}`),
  combatTimeline: (range: QueryRange, limit = 50, cursor?: string): Promise<CombatTimelineResponse> => {
    const params = new URLSearchParams({ preset: range.preset, limit: String(limit) });
    if (range.from) params.set("from", String(range.from));
    if (range.to) params.set("to", String(range.to));
    if (cursor) params.set("cursor", cursor);
    return api.get(`/combat/timeline?${params.toString()}`);
  },
  travelHistory: (range: QueryRange, limit = 50): Promise<Paginated<TravelTripDto>> => api.get(`/travel/history?${rangeQuery(range)}&limit=${limit}`),
  timeline: (range: QueryRange, opts: { limit?: number; cursor?: string; type?: string } = {}): Promise<Paginated<TimelineEventDto>> => {
    const params = new URLSearchParams({ preset: range.preset, limit: String(opts.limit ?? 50) });
    if (range.from) params.set("from", String(range.from));
    if (range.to) params.set("to", String(range.to));
    if (opts.cursor) params.set("cursor", opts.cursor);
    if (opts.type) params.set("type", opts.type);
    return api.get(`/timeline?${params.toString()}`);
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
  createCompanionToken: (label?: string, expiresInDays?: number, scopes?: CompanionTokenView["scopes"]) =>
    api.post<CompanionTokenCreatedView>("/companion/tokens", {
      ...(label ? { label } : {}),
      ...(expiresInDays ? { expiresInDays } : {}),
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
  commandCenter: () => api.get<CommandCenterResponse>("/command-center"),
  goals: (lookbackDays?: 7 | 30 | 90) => api.get<GoalsResponse>(`/goals${lookbackDays ? `?lookbackDays=${lookbackDays}` : ""}`),
  createGoal: (input: { metric: string; target: number; note?: string | null; targetDate?: number | null }) => api.post<{ goal: Goal }>("/goals", input),
  updateGoal: (id: string, patch: { target?: number; note?: string | null; targetDate?: number | null; status?: "active" | "archived" }) => api.patch<{ goal: Goal }>(`/goals/${id}`, patch),
  deleteGoal: (id: string) => api.del<{ deleted: boolean }>(`/goals/${id}`),

  // ---- 2.14.0 trading foundation ----
  // Response DTOs come from @tornscope/shared; all money math is server-side.
  tradingOverview: () => api.get<TradingOverview>("/trading/overview"),
  tradingMarketOverview: () => api.get<MarketOverviewResponse>("/trading/market/overview"),
  tradingCatalog: (q: string, limit = 20) =>
    api.get<TradingCatalogItem[]>(`/trading/catalog?q=${encodeURIComponent(q)}&limit=${limit}`),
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
  // ---- 2.14.2 Deal Finder ----
  tradingOpportunities: (opts: {
    q?: string;
    minMarginPct?: number;
    minScore?: number;
    maxBuyPrice?: number;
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
  insights: () => api.get<InsightsResponse>("/insights"),
  records: (range: QueryRange) => api.get<PersonalRecordsResponse>(`/records?${rangeQuery(range)}`),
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
  energySummary: (range: QueryRange) => api.get<EnergySummaryResponse>(`/energy/summary?${rangeQuery(range)}`),
  logs: (range: QueryRange, opts: LogsQuery, limit = 50, cursor?: string): Promise<LogsResponse> =>
    api.get(`/logs?${logsQueryParams(range, opts, { limit: String(limit), ...(cursor ? { cursor } : {}) })}`),
  logsMeta: (range: QueryRange) => api.get<LogsMetaResponse>(`/logs/meta?${rangeQuery(range)}`),
  /** Direct download through the same-origin /api proxy (session cookie auth). */
  logsExportUrl: (range: QueryRange, opts: LogsQuery, format: "csv" | "json"): string =>
    `/api/logs/export?${logsQueryParams(range, opts, { format })}`,
};


/* ---- 2.3.0 decision intelligence ---- */

export const decisions = {
  signals: () => api.get<DecisionSignalsResponse>("/decisions"),
  prefs: () => api.get<DecisionSignalsResponse["prefs"]>("/decisions/preferences"),
  updatePrefs: (patch: DecisionPrefsUpdate) => api.post<DecisionSignalsResponse["prefs"]>("/decisions/preferences", patch),
};


/* ---- 2.4.0 activity & rewards ---- */

export const activities = {
  casino: (range: QueryRange) => api.get<CasinoSummaryResponse>(`/casino?${rangeQuery(range)}`),
  rewards: (range: QueryRange) => api.get<RewardsSummaryResponse>(`/rewards?${rangeQuery(range)}`),
  hunting: (range: QueryRange) => api.get<HuntingSummaryResponse>(`/hunting?${rangeQuery(range)}`),
  activity: (range: QueryRange) => api.get<ActivitySummaryResponse>(`/activity?${rangeQuery(range)}`),
};
