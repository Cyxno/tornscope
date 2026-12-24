/**
 * Trading page view logic (2.14.0) — pure display helpers.
 *
 * No financial calculations live here: positions, P&L and totals are
 * computed server-side (analytics replay). This module only parses tabs,
 * validates form drafts for UX (the server re-validates authoritatively),
 * sorts already-computed rows for display, and maps codes to labels —
 * the same split the goals/money pages use.
 */
import { TRADING_OCCURRED_AT_FUTURE_TOLERANCE_SEC } from "@tornscope/shared";
import type {
  DealDataConfidence,
  DealGateReason,
  DealLiquidityTier,
  TradingFigure,
  TradingPositionView,
  TradingPriceHistoryRange,
  TradingPriceTargetView,
  TradingTransactionType,
} from "@tornscope/shared";

export const TRADING_TABS = ["overview", "intelligence", "market", "signals", "backtests", "analyst", "watchlist", "portfolio", "transactions", "item", "deals"] as const;
export type TradingTab = (typeof TRADING_TABS)[number];

export function parseTradingTab(search: string): TradingTab {
  const tab = new URLSearchParams(search).get("tab");
  return (TRADING_TABS as readonly string[]).includes(tab ?? "") ? (tab as TradingTab) : "overview";
}

export function parseItemId(search: string): number | null {
  const raw = new URLSearchParams(search).get("itemId");
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function tradingHref(tab: TradingTab, itemId?: number | null): string {
  const params = new URLSearchParams({ tab });
  if (tab === "item" && itemId != null) params.set("itemId", String(itemId));
  return `/trading?${params.toString()}`;
}

export const TX_TYPE_LABELS: Record<TradingTransactionType, string> = {
  buy: "Buy",
  sell: "Sell",
  adjustment: "Adjustment",
  deposit: "Deposit",
  withdrawal: "Withdrawal",
};

/** Empty string = absent (null). Non-numeric or negative = NaN (invalid). */
export function moneyInputValue(s: string): number | null {
  const t = s.trim().replace(/[$,\s]/g, "");
  if (t === "") return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return Number.NaN;
  return n;
}

export function intInputValue(s: string): number | null {
  const t = s.trim();
  if (t === "") return null;
  const n = Number(t);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return Number.NaN;
  return n;
}

export interface TxDraft {
  type: TradingTransactionType;
  itemId: number | null;
  quantity: string;
  unitPrice: string;
  fee: string;
  amount: string;
  note: string;
}

/** UX-side mirror of the shared server rules. Returns the first problem.
 *  `occurredAtSec`/`nowSec` (AUD-14): the resolved entry date is refused
 *  when it is in the future beyond the shared clock-skew tolerance. */
export function txDraftError(
  d: TxDraft,
  opts: { editing: boolean; occurredAtSec?: number | null; nowSec?: number }
): string | null {
  const isCashOnly = d.type === "deposit" || d.type === "withdrawal";
  const itemBased = d.type !== "deposit" && d.type !== "withdrawal" ? true : d.itemId != null;
  if (itemBased && d.itemId == null) return "Pick an item from the catalog.";
  const qty = intInputValue(d.quantity);
  const price = moneyInputValue(d.unitPrice);
  const fee = moneyInputValue(d.fee);
  const amount = moneyInputValue(d.amount);
  if (qty != null && Number.isNaN(qty)) return "Quantity must be a whole number.";
  if (price != null && Number.isNaN(price)) return "Unit price must be a whole-dollar amount (or blank if unknown).";
  if (fee != null && Number.isNaN(fee)) return "Fee must be a whole-dollar amount.";
  if (amount != null && Number.isNaN(amount)) return "Amount must be a whole-dollar amount.";
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (opts.occurredAtSec != null && opts.occurredAtSec > nowSec + TRADING_OCCURRED_AT_FUTURE_TOLERANCE_SEC) {
    return "Date & time is in the future — a journal entry cannot be dated ahead of now.";
  }
  // AUD-44: ignored fields are explicit errors, never silently dropped.
  if (fee != null && fee !== 0 && d.itemId != null && (d.type === "adjustment" || d.type === "deposit" || d.type === "withdrawal")) {
    return `Fee is not used for ${d.type} entries — leave Fee blank (fees apply to buy/sell).`;
  }
  if (d.type === "withdrawal" && d.itemId != null && price != null) {
    return "Price each is not used for item withdrawals — cost basis is reduced proportionally. Leave it blank.";
  }
  if (d.type === "sell" && qty != null && qty > 0 && price != null && fee != null) {
    if (BigInt(fee) > BigInt(qty) * BigInt(price)) return "Fee must not exceed the gross sale proceeds (quantity × price).";
  }
  if ((d.type === "deposit" || d.type === "withdrawal") && d.itemId == null && fee != null && amount != null && fee > amount) {
    return "Fee must not exceed the cash amount.";
  }
  switch (d.type) {
    case "buy":
    case "sell":
      if (qty == null || qty <= 0) return `${d.type === "buy" ? "Buy" : "Sell"} quantity must be above zero.`;
      break;
    case "adjustment":
      if (qty == null || qty === 0) return "Adjustment quantity must be non-zero (use a negative value to remove stock).";
      break;
    case "deposit":
    case "withdrawal":
      if (d.itemId != null) {
        if (qty == null || qty <= 0) return "Item deposit/withdrawal quantity must be above zero.";
      } else {
        if (amount == null || amount <= 0) return "Cash amount must be above zero.";
        if (qty != null && qty !== 0) return "Cash movements carry no item quantity — clear the quantity or pick an item.";
      }
      break;
  }
  void opts;
  void isCashOnly;
  return null;
}

/** Build the API payload from a validated draft (server re-validates). */
export function txDraftPayload(d: TxDraft, occurredAt: number | null): Record<string, unknown> {
  const payload: Record<string, unknown> = { type: d.type };
  if (d.itemId != null) payload.itemId = d.itemId;
  const qty = intInputValue(d.quantity);
  if (qty != null) payload.quantity = qty;
  // Cash movements carry no unit price (server rejects it there); item
  // withdrawals reduce basis proportionally and never carry a price (AUD-44).
  if (d.itemId != null && d.type !== "withdrawal") {
    const price = moneyInputValue(d.unitPrice);
    if (price != null) payload.unitPrice = price;
  }
  // Fees apply only to buy/sell (and cash movements); adjustment/deposit/
  // withdrawal fees would be silently ignored (AUD-44) — never send them.
  const feeApplies = d.type === "buy" || d.type === "sell" || d.itemId == null;
  if (feeApplies) {
    const fee = moneyInputValue(d.fee);
    if (fee != null) payload.fee = fee;
  }
  if (d.itemId == null) {
    const amount = moneyInputValue(d.amount);
    if (amount != null) payload.amount = amount;
  }
  if (occurredAt != null) payload.occurredAt = occurredAt;
  const note = d.note.trim();
  if (note) payload.note = note;
  return payload;
}

/** unix seconds → value for <input type="datetime-local"> (local time). */
export function unixToLocalInput(sec: number): string {
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function localInputToUnix(s: string): number | null {
  if (!s.trim()) return null;
  const ms = new Date(s).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export type PortfolioSortKey = "value" | "unrealized" | "quantity" | "realized" | "name";

export function sortPortfolio(positions: readonly TradingPositionView[], key: PortfolioSortKey, dir: 1 | -1): TradingPositionView[] {
  const val = (p: TradingPositionView): number | string | null => {
    switch (key) {
      case "value": return p.marketValue;
      case "unrealized": return p.unrealizedPnl;
      case "quantity": return p.quantity;
      case "realized": return p.realizedPnl;
      case "name": return p.name ?? "";
    }
  };
  return [...positions].sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; // unknowns always last, either direction
    if (vb == null) return -1;
    const cmp = typeof va === "string" ? va.localeCompare(String(vb)) : (va as number) - (vb as number);
    return cmp * dir;
  });
}

export function availabilityLabel(f: TradingFigure): string {
  switch (f.availability) {
    case "ok": return "complete";
    case "incomplete": return "partial — some holdings unpriced or basis unknown";
    case "unavailable": return "unavailable";
  }
}

/** Human state for a price target: satisfied now / not satisfied / unpriced. */
export function targetState(t: Pick<TradingPriceTargetView, "direction" | "satisfiedNow" | "currentPrice">): string {
  if (t.satisfiedNow == null) return "no current price";
  if (t.satisfiedNow) return t.direction === "below" ? "at or below target now" : "at or above target now";
  return t.direction === "below" ? "above target" : "below target";
}

export function targetTone(t: Pick<TradingPriceTargetView, "satisfiedNow">): "positive" | "neutral" | "warning" {
  if (t.satisfiedNow == null) return "warning";
  return t.satisfiedNow ? "positive" : "neutral";
}

/* -------------------------------------------------------------------------- */
/* Market Intelligence (2.14.1) display helpers                               */
/* -------------------------------------------------------------------------- */

/** Period choices for the price-history chart, in display order. */
export const PRICE_HISTORY_RANGE_OPTIONS: { value: TradingPriceHistoryRange; label: string }[] = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "90d", label: "90d" },
  { value: "all", label: "All" },
];

/**
 * Format an ALREADY-in-percent change (e.g. 12.5 → "+12.5%"). Distinct
 * from the page's pctLabel, which takes a fraction for unrealized P&L.
 * Null (too few observations) renders "—", never a fabricated 0%.
 */
export function formatChangePct(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return "—";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct}%`;
}

/* -------------------------------------------------------------------------- */
/* Deal Finder (2.14.2) display helpers                                         */
/* -------------------------------------------------------------------------- */

export const DEAL_SEGMENTS = ["opportunities", "analysis", "calculator", "saved"] as const;
export type DealSegment = (typeof DEAL_SEGMENTS)[number];

export const DEAL_SORT_OPTIONS: { value: string; label: string }[] = [
  { value: "score", label: "Score" },
  { value: "margin", label: "Margin %" },
  { value: "deviation", label: "Biggest dip" },
  { value: "freshness", label: "Freshest" },
  { value: "roi", label: "Potential ROI" },
  { value: "netProfit", label: "Potential net profit" },
];

/** Human label for a liquidity-evidence tier. Always evidence wording —
 *  these tiers describe observation density, never proven sales volume. */
export function liquidityTierLabel(tier: DealLiquidityTier): string {
  switch (tier) {
    case "strong":
      return "Strong evidence";
    case "moderate":
      return "Moderate evidence";
    case "limited":
      return "Limited evidence";
    case "unknown":
      return "Unknown";
  }
}

/** Human label for the Data Confidence axis (separate from score/liquidity). */
export function dealConfidenceLabel(c: DealDataConfidence): string {
  switch (c) {
    case "complete":
      return "Complete";
    case "partial":
      return "Partial";
    case "unavailable":
      return "Unavailable";
  }
}

/** Why an item is NOT an opportunity (hard gates), in plain language. */
export function dealGateReasonLabel(reason: DealGateReason): string {
  switch (reason) {
    case "insufficient_observations":
      return "Fewer than 7 daily observations in 30 days";
    case "stale_observation":
      return "Last observation over 48 hours old";
    case "no_current_price":
      return "No current catalog price (unpriced)";
    case "no_reference_price":
      return "No 30-day reference price yet";
  }
}

export const DEAL_SIGNAL_LABELS: Record<string, string> = {
  sharp_7d_drop: "Sharp 7d drop",
  sharp_7d_rise: "Sharp 7d rise",
  below_30d_range: "Below 30d range",
  above_30d_range: "Above 30d range",
};

export function dealSignalLabel(signal: string): string {
  return DEAL_SIGNAL_LABELS[signal] ?? signal;
}
