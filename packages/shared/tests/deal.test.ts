import { describe, expect, it } from "vitest";
import {
  calculateDeal,
  dealFeePreset,
  SavedDealCreateInputSchema,
  SavedDealUpdateInputSchema,
} from "../src/deal.js";

/**
 * Deal calculator (2.14.2): the money rules + fee-assumption honesty.
 * Fee rounding convention under test: floor(grossSell × bps / 10000).
 */
describe("calculateDeal", () => {
  it("standard item-market 5%: net, fee and percentages", () => {
    const r = calculateDeal({ buyPrice: 10_000, sellPrice: 15_000, quantity: 2, feeBps: 500 });
    expect(r.grossBuy).toBe(20_000);
    expect(r.grossSell).toBe(30_000);
    expect(r.feeAmount).toBe(1_500);
    expect(r.totalCosts).toBe(1_500);
    expect(r.net).toBe(8_500);
    expect(r.netPct).toBe(42.5);
  });

  it("fee uses floor rounding (documented convention)", () => {
    // 999 × 5% = 49.95 → 49
    const r = calculateDeal({ buyPrice: 100, sellPrice: 999, quantity: 1, feeBps: 500 });
    expect(r.feeAmount).toBe(49);
  });

  it("negative margin stays negative (never clamped)", () => {
    const r = calculateDeal({ buyPrice: 10_000, sellPrice: 9_000, quantity: 1, feeBps: 0 });
    expect(r.net).toBe(-1_000);
    expect(r.netPct).toBe(-10);
  });

  it("otherCosts reduce net and break-even buy price", () => {
    const r = calculateDeal({ buyPrice: 1_000, sellPrice: 2_000, quantity: 1, feeBps: 0, otherCosts: 300 });
    expect(r.net).toBe(700);
    expect(r.breakEvenBuyPrice).toBe(1_700);
    expect(r.breakEvenSellPrice).toBe(1_300);
  });

  it("break-even sell price is exact against the floor-fee rule", () => {
    const r = calculateDeal({ buyPrice: 10_000, sellPrice: 9_000, quantity: 3, feeBps: 500 });
    // net(sell) = 3s − floor(3s×0.05) − 30000 ≥ 0 → s = 10527? verify directly:
    const netAt = (s: number) => s * 3 - Math.floor((s * 3 * 500) / 10_000) - 30_000;
    expect(netAt(r.breakEvenSellPrice)).toBeGreaterThanOrEqual(0);
    expect(netAt(r.breakEvenSellPrice - 1)).toBeLessThan(0);
  });

  it("break-even buy price is exact and may go negative when costs dominate", () => {
    const r = calculateDeal({ buyPrice: 5_000, sellPrice: 1_000, quantity: 2, feeBps: 0, otherCosts: 3_000 });
    expect(r.breakEvenBuyPrice).toBe(-500); // (2000 − 3000) / 2
    expect(r.net).toBe(-11_000); // 2000 − 2×5000 − 3000
  });

  it("zero buy price: netPct is null (undefined rate), money still computes", () => {
    const r = calculateDeal({ buyPrice: 0, sellPrice: 1_000, quantity: 1, feeBps: 500 });
    expect(r.net).toBe(950);
    expect(r.netPct).toBeNull();
    expect(r.breakEvenSellPrice).toBe(0);
  });

  it("100% fee: no sell break-even loop pathology (falls back to buy price)", () => {
    const r = calculateDeal({ buyPrice: 1_000, sellPrice: 2_000, quantity: 1, feeBps: 10_000 });
    expect(r.feeAmount).toBe(2_000);
    expect(r.net).toBe(-1_000); // 2000 − 1000 − 2000
    expect(r.breakEvenSellPrice).toBe(1_000);
  });

  it("large amounts within safe integers compute exactly", () => {
    const r = calculateDeal({ buyPrice: 999_999_999_999, sellPrice: 1_200_000_000_000, quantity: 900, feeBps: 500 });
    expect(r.grossBuy).toBe(899_999_999_999_100);
    expect(r.net).toBeGreaterThan(0);
    expect(Number.isSafeInteger(r.net)).toBe(true);
  });

  it("extreme magnitudes terminate and stay exact (BigInt fee path)", () => {
    // Review repro shape: float arithmetic never terminated here (±1 steps
    // below float spacing at this magnitude with a 99.99% fee). The BigInt
    // path returns exact figures or a bounded RangeError — never hangs.
    const r = calculateDeal({ buyPrice: 1e9, sellPrice: 8e9, quantity: 100, feeBps: 9999 });
    expect(BigInt(r.feeAmount)).toBe((800_000_000_000n * 9999n) / 10_000n);
    expect(r.net).toBeLessThan(0); // 99.99% fee eats the spread
    expect(Number.isSafeInteger(r.breakEvenSellPrice)).toBe(true);
    // The original repro's break-even (1e16) exceeds the safe range → throws.
    expect(() => calculateDeal({ buyPrice: 1e12, sellPrice: 8e12, quantity: 1000, feeBps: 9999 })).toThrow(RangeError);
    // Fee exactness beyond float53 product range:
    const big = calculateDeal({ buyPrice: 1, sellPrice: 6_176_026_335_428_884, quantity: 1, feeBps: 4830 });
    expect(BigInt(big.feeAmount)).toBe((6_176_026_335_428_884n * 4830n) / 10_000n);
  });

  it("rejects invalid input", () => {
    const bad = [
      { buyPrice: -1, sellPrice: 100, quantity: 1, feeBps: 0 },
      { buyPrice: 10.5, sellPrice: 100, quantity: 1, feeBps: 0 },
      { buyPrice: 100, sellPrice: -5, quantity: 1, feeBps: 0 },
      { buyPrice: 100, sellPrice: 100, quantity: 0, feeBps: 0 },
      { buyPrice: 100, sellPrice: 100, quantity: 1.5, feeBps: 0 },
      { buyPrice: 100, sellPrice: 100, quantity: 1, feeBps: -1 },
      { buyPrice: 100, sellPrice: 100, quantity: 1, feeBps: 10_001 },
      { buyPrice: 100, sellPrice: 100, quantity: 1, feeBps: 0, otherCosts: -1 },
      { buyPrice: Number.MAX_SAFE_INTEGER, sellPrice: 100, quantity: 2, feeBps: 0 },
    ];
    for (const input of bad) expect(() => calculateDeal(input)).toThrow(RangeError);
  });
});

describe("deal fee presets (assumptions, source-dated)", () => {
  it("item-market presets carry the researched defaults + honesty notes", () => {
    expect(dealFeePreset("item_market").defaultFeeBps).toBe(500);
    expect(dealFeePreset("item_market_anonymous").defaultFeeBps).toBe(1500);
    expect(dealFeePreset("bazaar").defaultFeeBps).toBe(0);
    expect(dealFeePreset("direct_trade").defaultFeeBps).toBe(0);
    for (const channel of ["item_market", "item_market_anonymous", "bazaar", "direct_trade"] as const) {
      expect(dealFeePreset(channel).assumptionNote.length).toBeGreaterThan(20);
    }
  });
});

describe("SavedDeal input schemas", () => {
  it("create accepts a full plan and defaults channel-agnostic fields", () => {
    expect(
      SavedDealCreateInputSchema.safeParse({ itemId: 206, buyPrice: 5_000, sellPrice: 9_000, quantity: 4, channel: "bazaar", note: "watch" }).success
    ).toBe(true);
  });

  it("create rejects mass assignment and invalid money", () => {
    expect(SavedDealCreateInputSchema.safeParse({ itemId: 1, buyPrice: 1, sellPrice: 2, quantity: 1, expectedNet: 999 }).success).toBe(false);
    expect(SavedDealCreateInputSchema.safeParse({ itemId: 1, buyPrice: -1, sellPrice: 2, quantity: 1 }).success).toBe(false);
    expect(SavedDealCreateInputSchema.safeParse({ itemId: 1, buyPrice: 1, sellPrice: 2, quantity: 0 }).success).toBe(false);
    expect(SavedDealCreateInputSchema.safeParse({ itemId: 1, buyPrice: 1, sellPrice: 2, quantity: 1, feeBps: 10_001 }).success).toBe(false);
    expect(SavedDealCreateInputSchema.safeParse({ itemId: 1, buyPrice: 1, sellPrice: 2, quantity: 1, status: "rich" }).success).toBe(false);
  });

  it("update requires at least one field and stays strict", () => {
    expect(SavedDealUpdateInputSchema.safeParse({}).success).toBe(false);
    expect(SavedDealUpdateInputSchema.safeParse({ status: "purchased" }).success).toBe(true);
    expect(SavedDealUpdateInputSchema.safeParse({ userId: "victim" }).success).toBe(false);
  });
});
