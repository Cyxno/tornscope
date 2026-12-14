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

  it("AUD-02: mover caption states the full server gate (priced + fresh + exact window)", () => {
    expect(panel).toContain("Priced");
    expect(panel).toContain("≤48h");
    expect(panel).toContain("≥7 distinct days in 30d");
    expect(panel).toContain("≥2 observations in 7d");
  });

  it("AUD-17: truncation flag + limit are labelled from the DTO", () => {
    expect(panel).toContain("data.moversTruncated");
    expect(panel).toContain("data.moverCandidateLimit");
    expect(panel).toContain("truncated");
  });

  it("AUD-46: capped scores show their coverage cap in the signals table", () => {
    expect(panel).toContain("s.scoreCap");
    expect(panel).toContain("capped at");
  });
});
