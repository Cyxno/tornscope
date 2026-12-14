import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 2.15.2 P1-1 remediation contract: the Market Overview coverage labels must
 * describe the same trailing-30d window the API buckets now compute
 * (distinct UTC days within 30d — see getMarketOverview in
 * apps/api/src/services/dealFinder.ts). All-time figures (snapshot-history
 * card) must not carry a "(30d)" claim.
 */
const panel = readFileSync(
  join(__dirname, "../src/lib/components/trading/MarketOverviewPanel.svelte"),
  "utf8"
);

describe("market overview panel period labels (P1-1)", () => {
  it("labels both coverage buckets as distinct snapshot days (30d)", () => {
    expect(panel).toContain('value={`${data.coverage.itemsWith7DistinctDays}`} sub="distinct snapshot days (30d)"');
    expect(panel).toContain('value={`${data.coverage.itemsWith14DistinctDays}`} sub="distinct snapshot days (30d)"');
  });

  it("does not label the all-time snapshot-history card as (30d)", () => {
    const historyCard = panel.slice(panel.indexOf('label="Snapshot history"'), panel.indexOf('label="Snapshot history"') + 400);
    expect(historyCard).toContain("distinctSnapshotDays");
    expect(historyCard).not.toContain("(30d)");
  });

  it("building-history notice keys off the 30d >=7 bucket", () => {
    expect(panel).toContain("data.coverage.itemsWith7DistinctDays === 0");
    expect(panel).toContain("Price history is still building");
  });
});
