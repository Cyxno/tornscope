import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Trading page source contracts (2.14.0): the honesty rules that must never
 * regress — no price-history theatre, unknowns never rendered as money,
 * and no client-side P&L math (figures are server-computed DTO fields).
 */
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const page = read("../src/routes/trading/+page.svelte");
const form = read("../src/lib/components/trading/TransactionForm.svelte");
const calculator = read("../src/lib/components/trading/DealCalculator.svelte");
const savedPanel = read("../src/lib/components/trading/SavedDealsPanel.svelte");

describe("trading page honesty contracts", () => {
  it("market intelligence: history is observed data — never reconstructed, never zero-filled (2.14.1)", () => {
    expect(page).toContain("never reconstructed from today's price");
    expect(page).toContain("not your trades and not current listings");
    expect(page).toContain("never drawn as $0");
    expect(page).toContain("tradingItemPriceHistory");
    expect(page).toContain("PriceHistoryChart");
    expect(page).toContain("needs at least two");
  });

  it("renders unknown values as dashes, not zeroes", () => {
    expect(page).toContain('return "—"');
    expect(page).toContain("unknown basis");
    expect(page).toContain("unpriced");
  });

  it("distinguishes realized earnings from unrealized valuation", () => {
    expect(page).toContain("Realized P&L");
    expect(page).toContain("Unrealized P&L");
    expect(page).toContain("partial — unknown-basis sales excluded");
  });

  it("does no client-side P&L math (no multiplication of price × quantity)", () => {
    expect(page).not.toMatch(/quantity\s*\*\s*(unitPrice|price)/);
    expect(form).not.toMatch(/quantity\s*\*\s*(unitPrice|price)/);
  });

  it("labels market-derived figures as estimates", () => {
    expect(page).toContain('provenance={overview.portfolioValue.value != null ? "estimated" : undefined}');
    expect(page).toContain("~");
  });

  it("keeps all five sections present as tabs", () => {
    for (const label of ["Overview", "Watchlist", "Portfolio", "Transactions", "Item intelligence"]) {
      expect(page).toContain(`label: "${label}"`);
    }
  });

  it("deal finder: opportunities are gated, theoretical and never a probability (2.14.2)", () => {
    expect(page).toContain('label: "Deal Finder"');
    expect(page).toContain("tradingOpportunities");
    expect(page).toContain("not a profit probability");
    expect(page).toContain("No opportunities right now");
    expect(page).toContain("scoreFactors");
    expect(page).toContain("liquidityTierLabel");
    expect(page).toContain("dealGateReasonLabel");
  });

  it("deal calculator: shared math, labelled fee assumptions, overridable fees", () => {
    expect(calculator).toContain("calculateDeal");
    expect(calculator).toContain("preset.assumptionNote");
    expect(calculator).toContain("Theoretical calculation at your prices");
    expect(calculator).toContain("not market forecasts");
  });

  it("saved deals: plans are labels only, never journal entries", () => {
    expect(savedPanel).toContain("Purchased (label only)");
    expect(savedPanel).toContain("never creates journal");
    expect(page).toContain("SavedDealsPanel");
    expect(page).toContain("never creates a transaction, position or profit");
  });
});
