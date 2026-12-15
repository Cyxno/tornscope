/**
 * Trading Companion service (2.14.3) — pairing tokens + context data for
 * the userscript overlay on Torn.com.
 *
 * Security posture (see docs/TRADING-COMPANION.md):
 * - Tokens are random bearer secrets; only their SHA-256 hash is stored
 *   (same `hashToken` as browser sessions). Plaintext is returned once.
 * - A Companion token authenticates ONLY the `/api/companion/*` context +
 *   watchlist-add endpoints, only with the required scope. It never works
 *   as a session cookie substitute, never reaches token management, and
 *   can never be used to call Torn (the Torn API key never leaves the
 *   server — the userscript holds no Torn credential at all).
 * - Context computation reuses the Deal Finder summarizer + shared
 *   `calculateDeal` verbatim. Unknown money stays null; unknown cost
 *   basis is never replaced by a current market price.
 */
import { randomBytes } from "node:crypto";
import { evaluatePriceTarget, summarizeDealObservations } from "@tornscope/analytics";
import { getPrismaClient } from "@tornscope/database";
import {
  COMPANION_DEFAULT_SCOPES,
  COMPANION_SCOPES,
  COMPANION_TOKEN_DEFAULT_EXPIRES_IN_DAYS,
  calculateDeal,
  dealFeePreset,
  type CompanionBazaarContextResponse,
  type CompanionItemContextView,
  type CompanionPriceTargetView,
  type CompanionScope,
  type CompanionTokenCreatedView,
  type CompanionTokenView,
  normalizeCapabilitiesWithFallback,
  TORN_ACCESS_LEVELS,
  type CompanionPlayerSection,
  type CompanionPlayerStateResponse,
  type CompanionTradeContextRequest,
  type CompanionTradeContextResponse,
  type CompanionTradeSideView,
  type CompanionValuedLine,
  type DealChannel,
  type KeyCapabilities,
} from "@tornscope/shared";
import { hashToken, type SessionUser } from "../auth.js";
import { getApiContext } from "../context.js";
import { errors } from "../errors.js";
import { createWatchlistItem, listWatchlist, updateWatchlistItem } from "./trading.js";
import {
  assembleBars,
  assembleCooldowns,
  assembleTravel,
  getToday,
  toPlayerStatus,
  type SectionFailure,
} from "./today.js";

type Db = ReturnType<typeof getPrismaClient>;

const MAX_ACTIVE_TOKENS_PER_USER = 10;
const TOKEN_PREFIX = "tsc_";
const lastUsedTouchAt = new Map<string, number>();

const sec = (d: Date | null | undefined): number | null => (d ? Math.floor(d.getTime() / 1000) : null);

function sanitizeScopes(raw: unknown): CompanionScope[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set<string>(COMPANION_SCOPES);
  return raw.filter((s): s is CompanionScope => typeof s === "string" && allowed.has(s));
}

function toTokenView(row: {
  id: string;
  label: string | null;
  scopes: unknown;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}): CompanionTokenView {
  return {
    id: row.id,
    label: row.label,
    scopes: sanitizeScopes(row.scopes),
    createdAt: Math.floor(row.createdAt.getTime() / 1000),
    lastUsedAt: sec(row.lastUsedAt),
    expiresAt: sec(row.expiresAt),
    revokedAt: sec(row.revokedAt),
  };
}

/* -------------------------------------------------------------------------- */
/* Pairing-token lifecycle (session-authenticated management surface)          */
/* -------------------------------------------------------------------------- */

export async function createCompanionToken(
  userId: string,
  input: { label?: string; expiresInDays?: number | null; scopes?: CompanionScope[] }
): Promise<CompanionTokenCreatedView> {
  // Scope choice (2.15.0): omitted = legacy default (all scopes, so
  // existing clients/tokens are unaffected). Provided = sanitized
  // non-empty subset; the JSON column needs no migration for new scopes.
  let grantedScopes: CompanionScope[];
  if (input.scopes === undefined) {
    grantedScopes = [...COMPANION_DEFAULT_SCOPES];
  } else {
    grantedScopes = [...new Set(sanitizeScopes(input.scopes))];
    if (grantedScopes.length === 0) {
      throw errors.validation("At least one valid Companion scope is required.");
    }
  }
  const db = getPrismaClient();
  // Defense in depth (the session route already blocks demo mutations):
  // the synthetic demo identity never holds Companion tokens.
  const owner = await db.user.findUnique({ where: { id: userId }, select: { isDemo: true } });
  if (!owner) throw errors.notFound("User");
  if (owner.isDemo) throw errors.accessDenied("Companion tokens cannot be created for the demo profile.");
  const now = new Date();
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  // AUD-11 (F-1): omitted lifetime defaults to 90 days; only an explicit
  // `null` opts out into never-expires. Tokens created before this default
  // keep their stored expiresAt untouched (no retroactive expiry).
  const lifetimeDays = input.expiresInDays === undefined ? COMPANION_TOKEN_DEFAULT_EXPIRES_IN_DAYS : input.expiresInDays;
  const label = input.label?.trim() ? input.label.trim() : null;
  const expiresAt = lifetimeDays ? new Date(now.getTime() + lifetimeDays * 86_400_000) : null;
  // AUD-53 (D-4): cap check + insert run in ONE Serializable transaction so
  // two concurrent creates for the same profile cannot both pass the count
  // and overshoot MAX_ACTIVE_TOKENS_PER_USER. A serialization failure
  // (P2034) just retries the whole attempt once — the cap answer or the
  // insert is then recomputed against fresh state.
  const attemptCreate = () =>
    db.$transaction(
      async (tx) => {
        const active = await tx.companionToken.count({
          where: { userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        });
        if (active >= MAX_ACTIVE_TOKENS_PER_USER) {
          throw errors.conflict(
            `You already have ${MAX_ACTIVE_TOKENS_PER_USER} active Companion tokens. Revoke one before creating another.`
          );
        }
        return tx.companionToken.create({
          data: { userId, label, tokenHash: hashToken(token), scopes: grantedScopes, expiresAt },
        });
      },
      { isolationLevel: "Serializable" }
    );
  let row: Awaited<ReturnType<typeof attemptCreate>>;
  try {
    row = await attemptCreate();
  } catch (err) {
    if ((err as { code?: unknown })?.code !== "P2034") throw err;
    row = await attemptCreate();
  }
  return { ...toTokenView(row), token };
}

export async function listCompanionTokens(userId: string): Promise<CompanionTokenView[]> {
  const db = getPrismaClient();
  const rows = await db.companionToken.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { id: true, label: true, scopes: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true },
  });
  return rows.map(toTokenView);
}

/** Revoke is idempotent for the owner; foreign ids answer 404 (no oracle). */
export async function revokeCompanionToken(userId: string, tokenId: string): Promise<{ revoked: true }> {
  const db = getPrismaClient();
  const row = await db.companionToken.findFirst({ where: { id: tokenId, userId }, select: { id: true, revokedAt: true } });
  if (!row) throw errors.notFound("Companion token");
  if (!row.revokedAt) {
    await db.companionToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
  }
  return { revoked: true };
}

/* -------------------------------------------------------------------------- */
/* Token authentication (context surface only)                                 */
/* -------------------------------------------------------------------------- */

export interface ResolvedCompanionToken {
  tokenId: string;
  userId: string;
  scopes: CompanionScope[];
}

/** Resolve a plaintext bearer token to its owner + scopes, or null. */
export async function resolveCompanionToken(raw: string | undefined): Promise<ResolvedCompanionToken | null> {
  if (!raw || raw.length < TOKEN_PREFIX.length + 20) return null;
  const db = getPrismaClient();
  const row = await db.companionToken.findUnique({
    where: { tokenHash: hashToken(raw) },
    select: { id: true, userId: true, scopes: true, revokedAt: true, expiresAt: true, lastUsedAt: true },
  });
  if (!row || row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  // Throttled last-used touch: at most ~1 write/minute/token in-process;
  // a failed touch never fails the request (auth already succeeded).
  if (lastUsedTouchAt.size > 10_000) lastUsedTouchAt.clear();
  const lastTouch = lastUsedTouchAt.get(row.id) ?? 0;
  if (Date.now() - lastTouch > 60_000) {
    lastUsedTouchAt.set(row.id, Date.now());
    void db.companionToken
      .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
  }
  return { tokenId: row.id, userId: row.userId, scopes: sanitizeScopes(row.scopes) };
}

export function assertCompanionScope(token: ResolvedCompanionToken, scope: CompanionScope): void {
  if (!token.scopes.includes(scope)) {
    throw errors.accessDenied(`This Companion token does not grant the '${scope}' scope.`);
  }
}

/** SessionUser for a token owner (routes reuse `currentUser(req)`). */
export async function companionSessionUser(userId: string): Promise<SessionUser | null> {
  const db = getPrismaClient();
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, displayName: true, role: true, isDemo: true, timezone: true },
  });
  return user
    ? { id: user.id, displayName: user.displayName, role: user.role, isDemo: user.isDemo, timezone: user.timezone }
    : null;
}

/* -------------------------------------------------------------------------- */
/* Batched context loader (mirrors the Deal Finder scanner's data access;     */
/* all figures come from the shared summarizer/calculator)                     */
/* -------------------------------------------------------------------------- */

interface PositionFacts {
  quantity: number;
  totalCostBasis: bigint;
  costBasisKnown: boolean;
}

interface LoadedContexts {
  contexts: Map<number, CompanionItemContextView>;
  positions: Map<number, PositionFacts>;
}

async function loadItemContexts(db: Db, userId: string, itemIds: readonly number[]): Promise<LoadedContexts> {
  const nowSec = Math.floor(Date.now() / 1000);
  const ids = [...new Set(itemIds)];
  const [catalogRows, watchRows, targetRows, positionRows] = await Promise.all([
    db.tornItemCatalog.findMany({
      where: { itemId: { in: ids } },
      select: { itemId: true, name: true, type: true, marketPrice: true },
    }),
    db.tradingWatchlistItem.findMany({ where: { userId, itemId: { in: ids } }, select: { itemId: true, active: true } }),
    db.tradingPriceTarget.findMany({
      where: { userId, itemId: { in: ids }, enabled: true },
      orderBy: [{ createdAt: "asc" }],
      select: { itemId: true, direction: true, thresholdPrice: true },
    }),
    db.tradingPosition.findMany({
      where: { userId, itemId: { in: ids } },
      select: { itemId: true, quantity: true, totalCostBasis: true, costBasisKnown: true },
    }),
  ]);
  const catalog = new Map(catalogRows.map((r) => [r.itemId, r]));
  const watchActive = new Map(watchRows.map((r) => [r.itemId, r.active]));
  const positions = new Map<number, PositionFacts>(
    positionRows.map((r) => [r.itemId, { quantity: r.quantity, totalCostBasis: r.totalCostBasis, costBasisKnown: r.costBasisKnown }])
  );
  const since30 = new Date((nowSec - 30 * 86_400) * 1000);
  const [snapRows, lastGroups] = await Promise.all([
    db.tornItemPriceSnapshot.findMany({
      where: { itemId: { in: ids }, observedAt: { gte: since30 } },
      orderBy: [{ itemId: "asc" }, { observedAt: "asc" }],
      select: { itemId: true, price: true, observedAt: true },
    }),
    db.tornItemPriceSnapshot.groupBy({
      by: ["itemId"],
      where: { itemId: { in: ids } },
      _max: { observedAt: true },
    }),
  ]);
  const lastByItem = new Map(lastGroups.map((g) => [g.itemId, g._max.observedAt]));
  const pointsByItem = new Map<number, Array<{ t: number; price: number }>>();
  for (const row of snapRows) {
    const list = pointsByItem.get(row.itemId) ?? [];
    list.push({ t: Math.floor(row.observedAt.getTime() / 1000), price: Number(row.price) });
    pointsByItem.set(row.itemId, list);
  }

  // AUD-16 (2.17.0): catalog-based caller — target satisfaction now uses
  // the explicit last-observation freshness (null = zero snapshots ⇒
  // not fresh ⇒ satisfiedNow null), never the legacy ungated path.
  const targetsByItem = new Map<number, CompanionPriceTargetView[]>();
  for (const t of targetRows) {
    const current = catalog.get(t.itemId)?.marketPrice;
    const view: CompanionPriceTargetView = {
      direction: t.direction === "above" ? "above" : "below",
      thresholdPrice: Number(t.thresholdPrice),
      satisfiedNow:
        current == null || current <= 0n
          ? null
          : evaluatePriceTarget(t.direction as "below" | "above", Number(t.thresholdPrice), Number(current), {
              nowSec,
              priceObservedAtSec: sec(lastByItem.get(t.itemId) ?? null),
            }),
    };
    const list = targetsByItem.get(t.itemId) ?? [];
    list.push(view);
    targetsByItem.set(t.itemId, list);
  }

  const contexts = new Map<number, CompanionItemContextView>();
  for (const itemId of ids) {
    const cat = catalog.get(itemId);
    const currentPrice = cat?.marketPrice != null && cat.marketPrice > 0n ? Number(cat.marketPrice) : null;
    const summary = summarizeDealObservations({
      points: pointsByItem.get(itemId) ?? [],
      currentPrice,
      nowSec,
      lastObservedAt: sec(lastByItem.get(itemId) ?? null),
    });
    const priceTargets = targetsByItem.get(itemId) ?? [];
    contexts.set(itemId, {
      itemId,
      name: cat?.name ?? null,
      type: cat?.type ?? null,
      currentPrice: summary.currentPrice,
      referencePrice: summary.referencePrice,
      deviationPct: summary.deviationPct,
      theoreticalNetPerUnit: summary.theoreticalNetPerUnit,
      theoreticalNetPct: summary.theoreticalNetPct,
      capitalRequiredPerUnit: summary.capitalRequiredPerUnit,
      gatesPassed: summary.gatesPassed,
      gateReasons: summary.gateReasons,
      opportunityScore: summary.opportunityScore,
      scoreFactors: summary.scoreFactors,
      dataConfidence: summary.dataConfidence,
      confidenceReasons: summary.confidenceReasons,
      liquidityTier: summary.liquidityTier,
      signals: summary.signals,
      points30d: summary.points30d,
      lastObservedAt: summary.lastObservedAt,
      median30d: summary.median30d,
      average30d: summary.average30d,
      min30d: summary.min30d,
      max30d: summary.max30d,
      volatilityCv30d: summary.volatilityCv30d,
      onWatchlist: watchActive.get(itemId) === true,
      inPortfolio: (positions.get(itemId)?.quantity ?? 0) !== 0,
      targetMatches: priceTargets.some((t) => t.satisfiedNow === true),
      priceTargets,
    });
  }
  return { contexts, positions };
}

/* -------------------------------------------------------------------------- */
/* Valuation helpers (shared calculator only; unknown stays null)              */
/* -------------------------------------------------------------------------- */

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

function mulToSafeNumber(unitPrice: number, quantity: number): number | null {
  const v = BigInt(unitPrice) * BigInt(quantity);
  return v >= 0n && v <= MAX_SAFE_BIG ? Number(v) : null;
}

/**
 * Known cost basis for `quantity` units; null unless basis is known.
 * Capped at the journal-recorded position quantity: units beyond what
 * the ledger recorded have no known basis (review M3 — extrapolated
 * cost must never wear the "known" label), so an over-quantity line is
 * unknown, and totals over such lines are partial.
 */
function knownCostFor(pos: PositionFacts | undefined, quantity: number): number | null {
  if (!pos || !pos.costBasisKnown || pos.quantity <= 0) return null;
  if (quantity > pos.quantity) return null;
  const v = (pos.totalCostBasis * BigInt(quantity)) / BigInt(pos.quantity);
  return v >= 0n && v <= MAX_SAFE_BIG ? Number(v) : null;
}

/** Estimated net proceeds selling at the reference median, channel fee. */
function estimatedNetFor(referencePrice: number | null, quantity: number, channel: DealChannel): number | null {
  if (referencePrice == null) return null;
  try {
    return calculateDeal({
      buyPrice: 0,
      sellPrice: referencePrice,
      quantity,
      feeBps: dealFeePreset(channel).defaultFeeBps,
    }).net;
  } catch (err) {
    if (err instanceof RangeError) return null;
    throw err;
  }
}

function buildLine(
  context: CompanionItemContextView,
  pos: PositionFacts | undefined,
  quantity: number,
  channel: DealChannel
): CompanionValuedLine {
  const purchaseValue = knownCostFor(pos, quantity);
  return {
    itemId: context.itemId,
    name: context.name,
    quantity,
    marketValue: context.currentPrice != null ? mulToSafeNumber(context.currentPrice, quantity) : null,
    purchaseValue,
    estimatedNetProceeds: estimatedNetFor(context.referencePrice, quantity, channel),
    context,
  };
}

function sumNullable(values: Array<number | null>): { total: number | null; complete: boolean } {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0 || values.length === 0) return { total: null, complete: false };
  let sum = 0n;
  for (const v of present) sum += BigInt(v);
  const total = sum <= MAX_SAFE_BIG ? Number(sum) : null;
  // Overflow makes the total unusable → not "complete" either (review minor).
  return { total, complete: total !== null && present.length === values.length };
}

function toSideView(lines: CompanionValuedLine[]): CompanionTradeSideView {
  const market = sumNullable(lines.map((l) => l.marketValue));
  const purchase = sumNullable(lines.map((l) => l.purchaseValue));
  const estimated = sumNullable(lines.map((l) => l.estimatedNetProceeds));
  return {
    lines,
    marketValueTotal: market.total,
    marketValueComplete: market.complete,
    purchaseValueTotal: purchase.total,
    purchaseValueComplete: purchase.complete,
    estimatedNetTotal: estimated.total,
    estimatedNetComplete: estimated.complete,
  };
}

/* -------------------------------------------------------------------------- */
/* Public context endpoints                                                    */
/* -------------------------------------------------------------------------- */

export async function getCompanionItemContexts(
  userId: string,
  itemIds: readonly number[]
): Promise<{ items: CompanionItemContextView[]; generatedAt: number }> {
  const db = getPrismaClient();
  const { contexts } = await loadItemContexts(db, userId, itemIds);
  return {
    items: [...new Set(itemIds)].map((id) => contexts.get(id)!),
    generatedAt: Math.floor(Date.now() / 1000),
  };
}

export async function getCompanionTradeContext(
  userId: string,
  input: CompanionTradeContextRequest
): Promise<CompanionTradeContextResponse> {
  const db = getPrismaClient();
  const allIds = [...(input.own ?? []), ...(input.counterparty ?? []), ...(input.unlabeled ?? [])].map((l) => l.itemId);
  const { contexts, positions } = await loadItemContexts(db, userId, allIds);
  const build = (lines: CompanionTradeContextRequest["own"]) =>
    (lines ?? []).map((l) => buildLine(contexts.get(l.itemId)!, positions.get(l.itemId), l.quantity, "item_market"));
  return buildTradeResponse(
    input.own ? toSideView(build(input.own)) : null,
    input.counterparty ? toSideView(build(input.counterparty)) : null,
    input.unlabeled ? toSideView(build(input.unlabeled)) : null
  );
}

function buildTradeResponse(
  own: CompanionTradeSideView | null,
  counterparty: CompanionTradeSideView | null,
  unlabeled: CompanionTradeSideView | null
): CompanionTradeContextResponse {
  return {
    own,
    counterparty,
    unlabeled,
    feeBps: dealFeePreset("item_market").defaultFeeBps,
    generatedAt: Math.floor(Date.now() / 1000),
  };
}

export async function getCompanionBazaarContext(
  userId: string,
  stock: Array<{ itemId: number; quantity: number }>
): Promise<CompanionBazaarContextResponse> {
  const db = getPrismaClient();
  const { contexts, positions } = await loadItemContexts(
    db,
    userId,
    stock.map((l) => l.itemId)
  );
  const lines = stock.map((l) => {
    const line = buildLine(contexts.get(l.itemId)!, positions.get(l.itemId), l.quantity, "bazaar");
    return { ...line, knownCostBasis: line.purchaseValue };
  });
  const market = sumNullable(lines.map((l) => l.marketValue));
  const cost = sumNullable(lines.map((l) => l.knownCostBasis));
  const estimated = sumNullable(lines.map((l) => l.estimatedNetProceeds));
  return {
    lines,
    stockMarketValueTotal: market.total,
    stockMarketValueComplete: market.complete,
    knownCostBasisTotal: cost.total,
    knownCostBasisComplete: cost.complete,
    estimatedNetTotal: estimated.total,
    estimatedNetComplete: estimated.complete,
    feeBps: dealFeePreset("bazaar").defaultFeeBps,
    generatedAt: Math.floor(Date.now() / 1000),
  };
}

export interface CompanionWatchlistAddResult {
  itemId: number;
  onWatchlist: boolean;
  /** True when an inactive row was reactivated instead of duplicated. */
  reactivated: boolean;
}

/**
 * Add to the caller's watchlist via the existing trading service. An
 * inactive existing row is reactivated (same service update path) instead
 * of surfacing a spurious conflict; an active row conflicts honestly.
 */
export async function addCompanionWatchlistItem(userId: string, itemId: number): Promise<CompanionWatchlistAddResult> {
  try {
    await createWatchlistItem(userId, { itemId });
    return { itemId, onWatchlist: true, reactivated: false };
  } catch (err) {
    if ((err as { code?: string })?.code !== "conflict") throw err;
  }
  const rows = await listWatchlist(userId);
  const existing = rows.find((r) => r.itemId === itemId);
  if (!existing) throw errors.conflict("This item is already on your watchlist.");
  if (existing.active) throw errors.conflict("This item is already on your watchlist.");
  await updateWatchlistItem(userId, existing.id, { active: true });
  return { itemId, onWatchlist: true, reactivated: true };
}

/* -------------------------------------------------------------------------- */
/* Player state (2.15.1 HUD) — per-section degradation over Today's payload.   */
/* Primary path reuses getToday() (cache/single-flight/last-known intact,      */
/* zero extra Torn calls). Global Today failures degrade per section instead   */
/* of failing the whole payload: no key → all unavailable; profile failure →   */
/* direct bars/cooldowns sections still resolve independently.                 */
/* -------------------------------------------------------------------------- */

function unavailableSection<T>(reason: string, requiredAccess?: string | null): CompanionPlayerSection<T> {
  return requiredAccess === undefined
    ? { state: "unavailable", data: null, reason }
    : { state: "unavailable", data: null, reason, requiredAccess };
}

function allSectionsUnavailable(
  nowSec: number,
  reason: string,
  requiredAccess?: string | null
): CompanionPlayerStateResponse {
  return {
    generatedAt: nowSec,
    serverTime: nowSec,
    bars: unavailableSection(reason, requiredAccess),
    cooldowns: unavailableSection(reason, requiredAccess),
    travel: unavailableSection(reason, requiredAccess),
    player: unavailableSection(reason, requiredAccess),
    upcoming: [],
  };
}

export async function getCompanionPlayerState(userId: string): Promise<CompanionPlayerStateResponse> {
  const nowSec = Math.floor(Date.now() / 1000);
  const owner = await companionSessionUser(userId);
  if (!owner) throw errors.notFound("User");
  if (owner.isDemo) {
    // Demo identities cannot hold Companion tokens (issuance-blocked);
    // defensive only — never surface simulated live data to a token.
    return allSectionsUnavailable(nowSec, "demo_profile", null);
  }
  try {
    const today = await getToday(owner);
    const fetchedAt = today.fetchedAt;
    const liveOrStale = <T>(data: T): CompanionPlayerSection<T> =>
      today.stale ? { state: "stale", data, fetchedAt } : { state: "live", data, fetchedAt };
    const anyBar = Object.values(today.bars).some((b) => b !== null);
    const anyCooldown = Object.values(today.cooldowns).some((c) => c !== null);
    return {
      generatedAt: nowSec,
      serverTime: today.serverTime,
      bars: anyBar
        ? liveOrStale(today.bars)
        : unavailableSection(today.access.note ?? "bars_unavailable", today.access.note ? "User Bars" : null),
      cooldowns: anyCooldown
        ? liveOrStale(today.cooldowns)
        : unavailableSection(today.access.note ?? "cooldowns_unavailable", today.access.note ? "User Cooldowns" : null),
      travel:
        today.travel.state === "unavailable"
          ? unavailableSection(today.travel.unavailableReason ?? "travel_unavailable", today.travel.requiredAccess)
          : liveOrStale(today.travel),
      player:
        today.player.name !== null || today.player.level !== null
          ? liveOrStale({ name: today.player.name, level: today.player.level, status: today.player.status })
          : unavailableSection("profile_unavailable", null),
      upcoming: today.upcoming,
    };
  } catch (err) {
    if ((err as { code?: string })?.code === "no_api_key") {
      return allSectionsUnavailable(nowSec, "no_api_key", "Connect a Torn API key in TornScope Settings first.");
    }
    return directPlayerSections(userId, nowSec);
  }
}

/** Fallback when Today fails globally for a non-key reason (e.g. profile):
 *  bars/cooldowns resolve independently; travel needs the profile. */
async function directPlayerSections(userId: string, nowSec: number): Promise<CompanionPlayerStateResponse> {
  const ctx = getApiContext();
  const db = ctx.db;
  const credential = await db.apiCredential.findUnique({ where: { userId } });
  if (!credential || credential.revokedAt) {
    return allSectionsUnavailable(nowSec, "no_api_key", "Connect a Torn API key in TornScope Settings first.");
  }
  const caps = normalizeCapabilitiesWithFallback(credential.capabilities, credential.accessLevel);
  const capAllowed = (capability: keyof KeyCapabilities | null, fallbackLevel: number): boolean => {
    if (caps) return capability === null ? true : caps[capability];
    return credential.accessLevel === null || credential.accessLevel >= fallbackLevel;
  };
  const torn = ctx.torn(ctx.decryptCredential(credential));
  const fetchedAt = Date.now();
  const live = <T>(data: T): CompanionPlayerSection<T> => ({ state: "live", data, fetchedAt });
  const transient = (err: unknown): SectionFailure => ({
    kind: "transient",
    message: (err as Error)?.message ?? "Torn API error",
    requiredAccess: null,
  });

  const barsPromise: Promise<CompanionPlayerSection<Record<string, unknown>>> = capAllowed(
    "canReadUserBars",
    TORN_ACCESS_LEVELS.minimal
  )
    ? torn
        .userBars()
        .then((b) => live(assembleBars(nowSec, b)) as CompanionPlayerSection<Record<string, unknown>>)
        .catch((err) => unavailableSection<Record<string, unknown>>(transient(err).message ?? "bars_unavailable", null))
    : Promise.resolve(unavailableSection<Record<string, unknown>>("User Bars permission required", "User Bars"));

  const cooldownsPromise: Promise<CompanionPlayerSection<Record<string, unknown>>> = capAllowed(
    "canReadUserCooldowns",
    TORN_ACCESS_LEVELS.minimal
  )
    ? torn
        .userCooldowns()
        .then((c) => live(assembleCooldowns(nowSec, c)) as CompanionPlayerSection<Record<string, unknown>>)
        .catch((err) => unavailableSection<Record<string, unknown>>(transient(err).message ?? "cooldowns_unavailable", null))
    : Promise.resolve(unavailableSection<Record<string, unknown>>("User Cooldowns permission required", "User Cooldowns"));

  const profilePromise = torn.userProfile().then(
    (profile) => ({ ok: true as const, profile }),
    (err: unknown) => ({ ok: false as const, err })
  );

  const [bars, cooldowns, profileRes] = await Promise.all([barsPromise, cooldownsPromise, profilePromise]);

  type PlayerData = Extract<CompanionPlayerStateResponse["player"], { state: "live" }>["data"];
  type TravelData = Extract<CompanionPlayerStateResponse["travel"], { state: "live" }>["data"];
  let player: CompanionPlayerSection<PlayerData> = unavailableSection<PlayerData>("profile_unavailable", null);
  let travel: CompanionPlayerSection<TravelData> = unavailableSection<TravelData>("profile_unavailable", null);
  if (profileRes.ok) {
    const profile = profileRes.profile;
    player = live({
      name: profile.profile.name ?? null,
      level: profile.profile.level ?? null,
      status: toPlayerStatus(profile),
    });
    if (!capAllowed("canReadUserTravel", TORN_ACCESS_LEVELS.minimal)) {
      travel = unavailableSection("User Travel permission required", "User Travel");
    } else {
      try {
        const [travelRes, openTripRow] = await Promise.all([
          torn.userTravel().then(
            (v) => ({ value: v, failure: null as SectionFailure | null }),
            (err: unknown) => ({ value: null, failure: transient(err) })
          ),
          db.travelEvent.findFirst({ where: { userId, returnedAt: null }, orderBy: { departedAt: "desc" } }),
        ]);
        const assembled = assembleTravel(
          nowSec,
          profile,
          travelRes.value,
          travelRes.failure,
          openTripRow ? { destination: openTripRow.destination, departedAt: openTripRow.departedAt } : null
        );
        travel =
          assembled.state === "unavailable"
            ? unavailableSection(assembled.unavailableReason ?? "travel_unavailable", assembled.requiredAccess)
            : live(assembled);
      } catch (err) {
        travel = unavailableSection(transient(err).message ?? "travel_unavailable", null);
      }
    }
  }

  return {
    generatedAt: nowSec,
    serverTime: nowSec,
    bars: bars as CompanionPlayerStateResponse["bars"],
    cooldowns: cooldowns as CompanionPlayerStateResponse["cooldowns"],
    travel,
    player,
    upcoming: [],
  };
}
