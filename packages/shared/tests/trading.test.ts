import { describe, expect, it } from "vitest";
import {
  TradingPriceHistoryRangeSchema,
  TradingTransactionCreateInputSchema,
  TradingWatchlistCreateInputSchema,
} from "../src/trading.js";

const parse = (v: unknown) => TradingTransactionCreateInputSchema.safeParse(v);

describe("TradingTransactionCreateInputSchema", () => {
  it("accepts a priced buy and a sell", () => {
    expect(parse({ type: "buy", itemId: 206, quantity: 10, unitPrice: 5000 }).success).toBe(true);
    expect(parse({ type: "sell", itemId: 206, quantity: 3, unitPrice: 6000, fee: 12 }).success).toBe(true);
  });

  it("accepts a buy with unknown price (basis unknown, never guessed)", () => {
    expect(parse({ type: "buy", itemId: 206, quantity: 10 }).success).toBe(true);
  });

  it("rejects buy/sell without itemId or with non-positive quantity", () => {
    expect(parse({ type: "buy", quantity: 1 }).success).toBe(false);
    expect(parse({ type: "sell", itemId: 1, quantity: 0 }).success).toBe(false);
    expect(parse({ type: "buy", itemId: 1, quantity: -2 }).success).toBe(false);
  });

  it("adjustment requires signed non-zero quantity", () => {
    expect(parse({ type: "adjustment", itemId: 1, quantity: -3 }).success).toBe(true);
    expect(parse({ type: "adjustment", itemId: 1, quantity: 0 }).success).toBe(false);
  });

  it("cash deposit/withdrawal require amount and forbid item fields", () => {
    expect(parse({ type: "deposit", amount: 1000 }).success).toBe(true);
    expect(parse({ type: "withdrawal", amount: 500 }).success).toBe(true);
    expect(parse({ type: "deposit" }).success).toBe(false);
    expect(parse({ type: "deposit", amount: 10, quantity: 2 }).success).toBe(false);
    expect(parse({ type: "deposit", amount: 10, unitPrice: 5 }).success).toBe(false);
  });

  it("item deposit requires quantity > 0 and no cash amount", () => {
    expect(parse({ type: "deposit", itemId: 9, quantity: 2 }).success).toBe(true);
    expect(parse({ type: "deposit", itemId: 9, quantity: 2, amount: 5 }).success).toBe(false);
  });

  it("rejects unknown fields (mass-assignment guard) and client-supplied totals", () => {
    expect(parse({ type: "buy", itemId: 1, quantity: 1, totalValue: 999 }).success).toBe(false);
    expect(parse({ type: "buy", itemId: 1, quantity: 1, userId: "victim" }).success).toBe(false);
    expect(parse({ type: "buy", itemId: 1, quantity: 1, source: "system" }).success).toBe(false);
  });

  it("rejects negative or fractional money", () => {
    expect(parse({ type: "buy", itemId: 1, quantity: 1, unitPrice: -5 }).success).toBe(false);
    expect(parse({ type: "buy", itemId: 1, quantity: 1, unitPrice: 10.5 }).success).toBe(false);
  });
});

describe("TradingWatchlistCreateInputSchema", () => {
  it("accepts planning prices and rejects unknown fields", () => {
    expect(TradingWatchlistCreateInputSchema.safeParse({ itemId: 42, desiredBuyPrice: 100 }).success).toBe(true);
    expect(TradingWatchlistCreateInputSchema.safeParse({ itemId: 42, userId: "x" }).success).toBe(false);
  });
});

describe("TradingPriceHistoryRangeSchema (2.14.1)", () => {
  it("accepts the five documented windows only", () => {
    for (const range of ["24h", "7d", "30d", "90d", "all"]) {
      expect(TradingPriceHistoryRangeSchema.safeParse(range).success).toBe(true);
    }
    for (const bad of ["1y", "week", "", "ALL", 30, null]) {
      expect(TradingPriceHistoryRangeSchema.safeParse(bad).success).toBe(false);
    }
  });
});
