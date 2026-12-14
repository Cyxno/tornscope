/**
 * Trading Companion domain (2.14.3) — pairing-token + context contracts.
 *
 * The Companion is a thin, read-mostly userscript interface over the SAME
 * TornScope backend: every figure it displays is computed server-side by
 * the existing Deal Finder summarizer (`summarizeDealObservations`) and the
 * shared `calculateDeal` money math. The userscript contains NO financial
 * calculation beyond display formatting — no second trading engine, no
 * duplicated fee logic, no invented market data.
 *
 * Pairing model: a Companion token is a scoped, revocable bearer credential
 * issued per user (plaintext shown once, SHA-256 hash stored). It is NOT
 * the Torn API key (which never leaves the server), NOT a browser session,
 * and it authenticates ONLY `/api/companion/*` context/watchlist endpoints.
 *
 * Honesty contract (house rule): unknown money is null, never 0; unknown
 * cost basis stays unknown (a current market price is never substituted);
 * theoretical figures are labelled assumptions, never sale promises.
 */
import { z } from "zod";
import type { DealEvaluationView } from "./deal.js";
import {
  CooldownStateSchema,
  LiveBarSchema,
  PlayerStatusSchema,
  TravelStatusSchema,
  UpcomingEventSchema,
} from "./today.js";

/* -------------------------------------------------------------------------- */
/* Scopes                                                                      */
/* -------------------------------------------------------------------------- */

export const COMPANION_SCOPES = ["context:read", "watchlist:write", "player:read"] as const;
export type CompanionScope = (typeof COMPANION_SCOPES)[number];

/**
 * Scopes a token receives when the caller omits `scopes` (legacy
 * default, unchanged since 2.14.3). Deliberately NOT a spread of
 * COMPANION_SCOPES: new scopes (e.g. player:read, 2.15.1) must never
 * be granted implicitly to tokens created without an explicit choice.
 */
export const COMPANION_DEFAULT_SCOPES: CompanionScope[] = ["context:read", "watchlist:write"];

/* -------------------------------------------------------------------------- */
/* Token management inputs/views                                               */
/* -------------------------------------------------------------------------- */

/**
 * Default Companion-token lifetime in days when `expiresInDays` is omitted
 * (AUD-11 / F-1): a leaked userscript token must not be a permanent
 * credential. 90 days balances pairing convenience against leak exposure —
 * re-pairing is cheap (one settings visit), a leaked token is not.
 */
export const COMPANION_TOKEN_DEFAULT_EXPIRES_IN_DAYS = 90;

export const CompanionTokenCreateInputSchema = z
  .object({
    /** Display label only (e.g. "Desktop Chrome"); never secret material. */
    label: z.string().trim().min(1).max(60).optional(),
    /**
     * Lifetime in days (1–365). Omitted = {@link COMPANION_TOKEN_DEFAULT_EXPIRES_IN_DAYS}
     * (90). Explicit `null` is the ONLY opt-out: never expires (revoke to end
     * it). Existing tokens are never retroactively expired by this default.
     */
    expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
    /**
     * Granted scopes (2.15.0): a non-empty subset of COMPANION_SCOPES,
     * e.g. ["context:read"] for a read-only token. Omitted = the legacy
     * default (all scopes), so pre-2.15.0 clients keep working and
     * existing tokens retain their current rights unchanged. Future
     * scopes are added to COMPANION_SCOPES only when their feature ships.
     */
    scopes: z.array(z.enum(COMPANION_SCOPES)).min(1).max(COMPANION_SCOPES.length).optional(),
  })
  .strict();
export type CompanionTokenCreateInput = z.infer<typeof CompanionTokenCreateInputSchema>;

export interface CompanionTokenView {
  id: string;
  label: string | null;
  scopes: CompanionScope[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  /** Non-null once revoked; revoked tokens never authenticate again. */
  revokedAt: number | null;
}

/** Creation response: the plaintext token appears ONLY here, exactly once. */
export interface CompanionTokenCreatedView extends CompanionTokenView {
  token: string;
}

/* -------------------------------------------------------------------------- */
/* Item context (Item Market overlay + shared by trade/bazaar line items)      */
/* -------------------------------------------------------------------------- */

const itemIdInput = z.number().int().positive().max(2_147_483_647);

export const CompanionItemContextRequestSchema = z
  .object({
    itemIds: z.array(itemIdInput).min(1).max(100),
  })
  .strict();
export type CompanionItemContextRequest = z.infer<typeof CompanionItemContextRequestSchema>;

export interface CompanionPriceTargetView {
  direction: "below" | "above";
  thresholdPrice: number;
  /** Evaluated against the CURRENT catalog price; null when unpriced. */
  satisfiedNow: boolean | null;
}

/**
 * One item's Companion context: the full Deal Finder evaluation (reference
 * median, theoretical net, gates, score-or-null, both confidences) plus the
 * caller's enabled price targets. `onWatchlist` drives the overlay's
 * add-to-watchlist affordance; a null score with non-empty gateReasons is
 * the honest "unavailable/thin data" state — never a fabricated score.
 */
export interface CompanionItemContextView extends DealEvaluationView {
  priceTargets: CompanionPriceTargetView[];
}

export interface CompanionItemContextResponse {
  items: CompanionItemContextView[];
  generatedAt: number;
}

/* -------------------------------------------------------------------------- */
/* Trade context (trade receipt valuation)                                     */
/* -------------------------------------------------------------------------- */

const quantityInput = z.number().int().positive().max(2_147_483_647);

export const CompanionTradeLineInputSchema = z
  .object({
    itemId: itemIdInput,
    quantity: quantityInput,
  })
  .strict();
export type CompanionTradeLineInput = z.infer<typeof CompanionTradeLineInputSchema>;

/**
 * Lines are grouped by the side offering them. The client sends exactly
 * the groups it could identify from the page; a side it could not identify
 * is omitted entirely rather than guessed. Money amounts offered alongside
 * items are NOT modelled in v1 (Torn trade money fields are form inputs,
 * not per-item values); the receipt therefore values items only and says so.
 */
export const CompanionTradeContextRequestSchema = z
  .object({
    own: z.array(CompanionTradeLineInputSchema).max(100).optional(),
    counterparty: z.array(CompanionTradeLineInputSchema).max(100).optional(),
    /**
     * Items whose side the page structure did not expose reliably. Valued
     * like any other line but NEVER labelled as either side — the client
     * must not guess Torn trade ownership from ambiguous markup.
     */
    unlabeled: z.array(CompanionTradeLineInputSchema).max(100).optional(),
  })
  .strict()
  .refine((v) => (v.own?.length ?? 0) + (v.counterparty?.length ?? 0) + (v.unlabeled?.length ?? 0) > 0, {
    message: "at least one trade line is required",
  });
export type CompanionTradeContextRequest = z.infer<typeof CompanionTradeContextRequestSchema>;

export interface CompanionValuedLine {
  itemId: number;
  name: string | null;
  quantity: number;
  /** Catalog current price × qty; null when Torn reports no price. */
  marketValue: number | null;
  /** Known average cost basis × qty; null when cost basis is unknown. */
  purchaseValue: number | null;
  /**
   * Estimated proceeds if sold at the 30d reference median via the Item
   * Market channel (preset fee), net of that fee; null without a reference
   * price. Theoretical — labelled as such in every UI surface.
   */
  estimatedNetProceeds: number | null;
  context: CompanionItemContextView;
}

export interface CompanionTradeSideView {
  lines: CompanionValuedLine[];
  /** Sum of non-null marketValues; null when NO line has a market value. */
  marketValueTotal: number | null;
  /** True when every line contributed a market value. */
  marketValueComplete: boolean;
  /** Sum of non-null purchaseValues; null when NO line's cost is known. */
  purchaseValueTotal: number | null;
  purchaseValueComplete: boolean;
  /** Sum of non-null estimatedNetProceeds; null when none computable. */
  estimatedNetTotal: number | null;
  estimatedNetComplete: boolean;
}

export interface CompanionTradeContextResponse {
  own: CompanionTradeSideView | null;
  counterparty: CompanionTradeSideView | null;
  /** Present only when the client could not identify sides on the page. */
  unlabeled: CompanionTradeSideView | null;
  /** Item-Market fee assumption behind estimatedNetProceeds (bps). */
  feeBps: number;
  generatedAt: number;
}

/* -------------------------------------------------------------------------- */
/* Bazaar context (own-bazaar stock valuation)                                 */
/* -------------------------------------------------------------------------- */

export const CompanionBazaarContextRequestSchema = z
  .object({
    stock: z.array(CompanionTradeLineInputSchema).min(1).max(100),
  })
  .strict();
export type CompanionBazaarContextRequest = z.infer<typeof CompanionBazaarContextRequestSchema>;

export interface CompanionBazaarLine extends CompanionValuedLine {
  /** Known historical cost basis total for stock qty; null = unknown cost. */
  knownCostBasis: number | null;
}

export interface CompanionBazaarContextResponse {
  lines: CompanionBazaarLine[];
  /** Σ catalog price × stock qty over priced lines; null when none priced. */
  stockMarketValueTotal: number | null;
  stockMarketValueComplete: boolean;
  /** Σ known cost basis over lines whose basis is known; null when none. */
  knownCostBasisTotal: number | null;
  knownCostBasisComplete: boolean;
  /** Σ estimated proceeds (reference median, bazaar channel fee); null when none. */
  estimatedNetTotal: number | null;
  estimatedNetComplete: boolean;
  /** Bazaar-channel fee assumption behind estimates (bps; preset 0). */
  feeBps: number;
  generatedAt: number;
}

/* -------------------------------------------------------------------------- */
/* Watchlist add                                                               */
/* -------------------------------------------------------------------------- */

export const CompanionWatchlistAddRequestSchema = z
  .object({
    itemId: itemIdInput,
  })
  .strict();
export type CompanionWatchlistAddRequest = z.infer<typeof CompanionWatchlistAddRequestSchema>;

/* -------------------------------------------------------------------------- */
/* Player state (2.15.1 HUD) — per-section degradation contract                */
/* -------------------------------------------------------------------------- */

export const CompanionPlayerStateRequestSchema = z.object({}).strict();
export type CompanionPlayerStateRequest = z.infer<typeof CompanionPlayerStateRequestSchema>;

const playerSectionLive = <T extends z.ZodTypeAny>(data: T) =>
  z.object({ state: z.literal("live"), data, fetchedAt: z.number() });
const playerSectionStale = <T extends z.ZodTypeAny>(data: T) =>
  z.object({ state: z.literal("stale"), data, fetchedAt: z.number() });
const playerSectionUnavailable = z.object({
  state: z.literal("unavailable"),
  data: z.null(),
  reason: z.string(),
  requiredAccess: z.string().nullable().optional(),
});

function playerSection<T extends z.ZodTypeAny>(data: T) {
  return z.union([playerSectionLive(data), playerSectionStale(data), playerSectionUnavailable]);
}

const barsDataSchema = z.object({
  energy: LiveBarSchema.nullable(),
  nerve: LiveBarSchema.nullable(),
  happy: LiveBarSchema.nullable(),
  life: LiveBarSchema.nullable(),
});

const cooldownsDataSchema = z.object({
  drug: CooldownStateSchema.nullable(),
  booster: CooldownStateSchema.nullable(),
  medical: CooldownStateSchema.nullable(),
});

const playerDataSchema = z.object({
  name: z.string().nullable(),
  level: z.number().nullable(),
  status: PlayerStatusSchema.nullable(),
});

/**
 * HUD payload: every section degrades independently (live / stale /
 * unavailable with reason). Section fields are the existing Today
 * contracts verbatim — never fabricated zeros; unavailable ⇒ null data.
 */
export const CompanionPlayerStateResponseSchema = z.object({
  generatedAt: z.number(),
  serverTime: z.number(),
  bars: playerSection(barsDataSchema),
  cooldowns: playerSection(cooldownsDataSchema),
  travel: playerSection(TravelStatusSchema),
  player: playerSection(playerDataSchema),
  upcoming: z.array(UpcomingEventSchema),
});
export type CompanionPlayerStateResponse = z.infer<typeof CompanionPlayerStateResponseSchema>;
export type CompanionPlayerSection<T> =
  | { state: "live"; data: T; fetchedAt: number }
  | { state: "stale"; data: T; fetchedAt: number }
  | { state: "unavailable"; data: null; reason: string; requiredAccess?: string | null };
