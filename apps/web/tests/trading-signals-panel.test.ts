import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 2.18.7 truncation-warning contract: the Signals panel must describe the
 * actual newest-first selection order, the row limit, and that the exact
 * number of excluded circulation rows may be unknown (never "oldest-first").
 */
const panel = readFileSync(
  join(__dirname, "../src/lib/components/trading/TradingSignalsPanel.svelte"),
  "utf8"
);

describe("trading signals panel truncation notice (2.18.7)", () => {
  it("does not mislabel the newest-first selection as oldest-first", () => {
    expect(panel).not.toContain("oldest-first");
    expect(panel).toContain("selection order: {data.truncation.circulation.order}");
  });

  it("shows the limit and discloses that the exact excluded row count may be unknown", () => {
    expect(panel).toContain("{data.truncation.circulation.limit}-row limit");
    expect(panel).toContain("exact number of excluded rows may be unknown");
    expect(panel).toContain("circulation-change signals may be incomplete");
  });

  it("also renders signal-list truncation metadata when the 100-signal cap applies", () => {
    expect(panel).toContain("data.truncation?.signals?.truncated");
    expect(panel).toContain("data.truncation.signals.produced");
    expect(panel).toContain("evidence counts describe only the returned signals");
  });
});
