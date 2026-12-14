import { describe, expect, it } from "vitest";
import {
  PRICE_HISTORY_RANGE_OPTIONS,
  dealConfidenceLabel,
  dealGateReasonLabel,
  dealSignalLabel,
  formatChangePct,
  liquidityTierLabel,
  localInputToUnix,
  moneyInputValue,
  parseItemId,
  parseTradingTab,
  sortPortfolio,
  targetState,
  tradingHref,
  txDraftError,
  txDraftPayload,
  unixToLocalInput,
  type TxDraft,
} from "../src/lib/trading-view";
import type { TradingPositionView } from "@tornscope/shared";

const draft = (p: Partial<TxDraft> = {}): TxDraft => ({
  type: "buy",
  itemId: 206,
  quantity: "10",
  unitPrice: "5000",
  fee: "",
  amount: "",
  note: "",
  ...p,
});

describe("trading-view url state", () => {
  it("parses tabs with overview fallback and item ids", () => {
    expect(parseTradingTab("?tab=watchlist")).toBe("watchlist");
    expect(parseTradingTab("?tab=nonsense")).toBe("overview");
    expect(parseTradingTab("")).toBe("overview");
    expect(parseItemId("?tab=item&itemId=206")).toBe(206);
    expect(parseItemId("?itemId=-3")).toBeNull();
    expect(parseItemId("?itemId=abc")).toBeNull();
    expect(tradingHref("item", 206)).toBe("/trading?tab=item&itemId=206");
    expect(tradingHref("portfolio")).toBe("/trading?tab=portfolio");
  });
});

describe("money inputs", () => {
  it("empty is absent, junk is NaN, $ and commas are tolerated", () => {
    expect(moneyInputValue("")).toBeNull();
    expect(moneyInputValue(" $12,500 ")).toBe(12_500);
    expect(Number.isNaN(moneyInputValue("abc"))).toBe(true);
    expect(Number.isNaN(moneyInputValue("10.5"))).toBe(true);
    expect(Number.isNaN(moneyInputValue("-5"))).toBe(true);
  });
});

describe("txDraftError mirrors server rules", () => {
  it("buy/sell need item and positive quantity; unknown price is allowed", () => {
    expect(txDraftError(draft(), { editing: false })).toBeNull();
    expect(txDraftError(draft({ unitPrice: "" }), { editing: false })).toBeNull();
    expect(txDraftError(draft({ itemId: null }), { editing: false })).toMatch(/item/i);
    expect(txDraftError(draft({ quantity: "0" }), { editing: false })).toMatch(/above zero/);
  });

  it("adjustment needs non-zero signed quantity", () => {
    expect(txDraftError(draft({ type: "adjustment", quantity: "-3" }), { editing: false })).toBeNull();
    expect(txDraftError(draft({ type: "adjustment", quantity: "0" }), { editing: false })).toMatch(/non-zero/);
  });

  it("cash movements need amount and no quantity; item movements need quantity", () => {
    expect(txDraftError(draft({ type: "deposit", itemId: null, quantity: "", amount: "1000" }), { editing: false })).toBeNull();
    expect(txDraftError(draft({ type: "deposit", itemId: null, quantity: "", amount: "" }), { editing: false })).toMatch(/amount/i);
    expect(txDraftError(draft({ type: "deposit", itemId: 5, quantity: "2", amount: "" }), { editing: false })).toBeNull();
    expect(txDraftError(draft({ type: "deposit", itemId: 5, quantity: "", amount: "" }), { editing: false })).toMatch(/quantity/i);
  });

  /* AUD-14 (C-02) web mirror: a future occurredAt is refused in the form. */
  it("AUD-14 rejects a future occurredAt beyond tolerance, accepts within", () => {
    const nowSec = 1_800_000_000;
    expect(txDraftError(draft(), { editing: false, occurredAtSec: nowSec + 3600, nowSec })).toMatch(/future/i);
    expect(txDraftError(draft(), { editing: false, occurredAtSec: nowSec + 120, nowSec })).toBeNull();
    expect(txDraftError(draft(), { editing: false, occurredAtSec: nowSec - 86_400, nowSec })).toBeNull();
    expect(txDraftError(draft(), { editing: false, occurredAtSec: null, nowSec })).toBeNull();
  });

  /* AUD-44 (C-05) web mirror: ignored fee/price are errors in the draft
   * and are never sent in the payload. */
  it("AUD-44 flags fee on adjustment/deposit/withdrawal drafts", () => {
    expect(txDraftError(draft({ type: "adjustment", quantity: "-2", fee: "50" }), { editing: false })).toMatch(/fee/i);
    expect(txDraftError(draft({ type: "deposit", quantity: "2", fee: "50" }), { editing: false })).toMatch(/fee/i);
    expect(txDraftError(draft({ type: "withdrawal", quantity: "2", fee: "50" }), { editing: false })).toMatch(/fee/i);
    expect(txDraftError(draft({ type: "withdrawal", quantity: "2", unitPrice: "100" }), { editing: false })).toMatch(/price/i);
    expect(txDraftError(draft({ type: "sell", quantity: "5", unitPrice: "100", fee: "600" }), { editing: false })).toMatch(/fee/i);
    expect(txDraftError(draft({ type: "deposit", itemId: null, quantity: "", amount: "500", fee: "600" }), { editing: false })).toMatch(/fee/i);
  });

  it("AUD-44 payload never sends ignored fee/price fields", () => {
    const adj = txDraftPayload(draft({ type: "adjustment", quantity: "-2", unitPrice: "300", fee: "50" }), null);
    expect(adj).toEqual({ type: "adjustment", itemId: 206, quantity: -2, unitPrice: 300 });
    const wd = txDraftPayload(draft({ type: "withdrawal", quantity: "2", unitPrice: "300", fee: "50" }), null);
    expect(wd).toEqual({ type: "withdrawal", itemId: 206, quantity: 2 });
    const dep = txDraftPayload(draft({ type: "deposit", quantity: "2", unitPrice: "300", fee: "50" }), null);
    expect(dep).toEqual({ type: "deposit", itemId: 206, quantity: 2, unitPrice: 300 });
  });

  it("payload omits absent money fields instead of sending guessed zeros", () => {
    const p = txDraftPayload(draft({ unitPrice: "", fee: "25" }), 1_700_000_000);
    expect(p).toEqual({ type: "buy", itemId: 206, quantity: 10, fee: 25, occurredAt: 1_700_000_000 });
    const cash = txDraftPayload(draft({ type: "withdrawal", itemId: null, quantity: "", amount: "500" }), null);
    expect(cash).toEqual({ type: "withdrawal", amount: 500 });
  });
});

describe("datetime-local round trip", () => {
  it("unix → local input → unix is stable at minute precision", () => {
    const sec = Math.floor(1_700_000_000 / 60) * 60;
    expect(localInputToUnix(unixToLocalInput(sec))).toBe(sec);
    expect(localInputToUnix("")).toBeNull();
  });
});

describe("sortPortfolio keeps unknowns last", () => {
  const pos = (p: Partial<TradingPositionView>): TradingPositionView =>
    ({
      itemId: 1,
      name: "X",
      type: null,
      quantity: 1,
      averageCost: null,
      totalCostBasis: null,
      costBasisKnown: false,
      marketPrice: null,
      priceUpdatedAt: null,
      marketValue: null,
      unrealizedPnl: null,
      unrealizedPct: null,
      realizedPnl: 0,
      realizedPnlComplete: true,
      quantitySource: "manual",
      provenance: "estimated",
      note: null,
      updatedAt: 0,
      ...p,
    }) as TradingPositionView;

  it("descending by value puts nulls last; closed (0-qty) rows sort by value too", () => {
    const rows = [
      pos({ itemId: 1, marketValue: 100 }),
      pos({ itemId: 2, marketValue: null }),
      pos({ itemId: 3, marketValue: 300 }),
    ];
    expect(sortPortfolio(rows, "value", -1).map((r) => r.itemId)).toEqual([3, 1, 2]);
    expect(sortPortfolio(rows, "value", 1).map((r) => r.itemId)).toEqual([1, 3, 2]);
  });
});

describe("targetState labels", () => {
  it("distinguishes satisfied, not-satisfied and unpriced", () => {
    expect(targetState({ direction: "below", satisfiedNow: true, currentPrice: 90 })).toMatch(/below target now/);
    expect(targetState({ direction: "above", satisfiedNow: false, currentPrice: 90 })).toMatch(/below target/);
    expect(targetState({ direction: "below", satisfiedNow: null, currentPrice: null })).toMatch(/no current price/);
  });
});

describe("deal finder display helpers (2.14.2)", () => {
  it("deals is a first-class trading tab", () => {
    expect(parseTradingTab("?tab=deals")).toBe("deals");
    expect(tradingHref("deals")).toBe("/trading?tab=deals");
  });

  it("liquidity tiers are evidence wording, never volume claims", () => {
    expect(liquidityTierLabel("strong")).toBe("Strong evidence");
    expect(liquidityTierLabel("moderate")).toBe("Moderate evidence");
    expect(liquidityTierLabel("limited")).toBe("Limited evidence");
    expect(liquidityTierLabel("unknown")).toBe("Unknown");
  });

  it("confidence and gate labels are plain language", () => {
    expect(dealConfidenceLabel("complete")).toBe("Complete");
    expect(dealConfidenceLabel("partial")).toBe("Partial");
    expect(dealConfidenceLabel("unavailable")).toBe("Unavailable");
    expect(dealGateReasonLabel("insufficient_observations")).toContain("7 daily observations");
    expect(dealGateReasonLabel("stale_observation")).toContain("48 hours");
    expect(dealGateReasonLabel("no_current_price")).toContain("unpriced");
    expect(dealSignalLabel("sharp_7d_drop")).toBe("Sharp 7d drop");
    expect(dealSignalLabel("something_new")).toBe("something_new");
  });
});

describe("market intelligence display helpers (2.14.1)", () => {
  it("offers the five documented periods in order", () => {
    expect(PRICE_HISTORY_RANGE_OPTIONS.map((o) => o.value)).toEqual(["24h", "7d", "30d", "90d", "all"]);
  });

  it("formatChangePct formats already-percent values and null as a dash", () => {
    expect(formatChangePct(12.5)).toBe("+12.5%");
    expect(formatChangePct(-8.33)).toBe("-8.33%");
    expect(formatChangePct(0)).toBe("0%");
    expect(formatChangePct(null)).toBe("—");
    expect(formatChangePct(Number.NaN)).toBe("—");
  });
});
