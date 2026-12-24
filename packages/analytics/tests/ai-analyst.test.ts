import { describe, expect, it } from "vitest";
import {
  claimFromFact,
  formatFactValue,
  missingInformationClaim,
  synthesizeAnalystAnswer,
  validateAnalystAnswer,
  type AnalystFact,
  type AnalystToolResult,
} from "../src/ai-analyst.js";

const AS_OF = 1_782_000_000;
const fact = (overrides: Partial<AnalystFact> = {}): AnalystFact => ({
  metric: "realized_pnl",
  label: "Realized P&L",
  value: 420,
  unit: "money",
  window: "90d",
  asOf: AS_OF,
  source: "authoritative_journal",
  tool: "get_portfolio_intelligence",
  evidenceClass: "calculated_metric",
  ...overrides,
});

describe("grounded analyst synthesis (2.18.4)", () => {
  it("produces deterministic claims with citations and evidence classes", () => {
    const input = {
      question: "How has my portfolio performed and what is my realized P&L?",
      results: [{ tool: "get_portfolio_intelligence", facts: [fact(), fact({ metric: "cash_balance", label: "Journal cash", value: 1000, evidenceClass: "verified_data", unit: "money" })] }],
      asOfSec: AS_OF,
      mode: "deterministic" as const,
    };
    const a = synthesizeAnalystAnswer(input);
    expect(a).toEqual(synthesizeAnalystAnswer(input));
    expect(a.grounded).toBe(true);
    expect(a.insufficientData).toBe(false);
    expect(a.claims.some((c) => c.evidenceClass === "calculated_metric" && c.numericValue === 420)).toBe(true);
    expect(a.claims.every((c) => c.citations.length === 1 && c.citations[0]!.tool === "get_portfolio_intelligence")).toBe(true);
    expect(a.claims[0]!.text).toContain("$420");
    expect(formatFactValue(fact({ value: null }))).toBe("unknown (not invented)");
  });

  it("rejects ungrounded numeric claims and unresolved citations", () => {
    const results: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact()] }];
    const bogus = claimFromFact(fact({ value: 9999 }));
    const check = validateAnalystAnswer([bogus], results);
    expect(check.grounded).toBe(false);
    expect(check.violations.join(" ")).toContain("Ungrounded numeric claim");

    const unresolved = { ...claimFromFact(fact()), citations: [{ metric: "unknown_metric", window: "90d", asOf: AS_OF, source: "x", tool: "get_portfolio_intelligence" }] };
    expect(validateAnalystAnswer([unresolved], results).grounded).toBe(false);
  });

  it("drops ungrounded provider claims and discloses the removal", () => {
    const results: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact()] }];
    const badClaim = {
      text: "You made $99999",
      evidenceClass: "calculated_metric" as const,
      citations: [{ metric: "realized_pnl", window: "90d", asOf: AS_OF, source: "authoritative_journal", tool: "get_portfolio_intelligence" }],
      numericValue: 99999,
    };
    const res = synthesizeAnalystAnswer({
      question: "What is my realized P&L?",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "test-model",
      providerClaims: [badClaim],
    });
    expect(res.grounded).toBe(true);
    expect(res.claims.some((c) => c.evidenceClass === "missing_information")).toBe(true);
    expect(res.claims.every((c) => c.numericValue == null || c.numericValue === 420)).toBe(true);
  });

  it("states missing_information explicitly when no tools return data", () => {
    const res = synthesizeAnalystAnswer({ question: "What is my P&L?", results: [], asOfSec: AS_OF, mode: "deterministic" });
    expect(res.insufficientData).toBe(true);
    expect(res.evidenceCounts.missing_information).toBeGreaterThan(0);
    expect(res.grounded).toBe(true);
    const claim = missingInformationClaim("no observations", AS_OF);
    expect(claim.numericValue).toBeNull();
    expect(validateAnalystAnswer([{ ...claim, numericValue: 0 }], []).grounded).toBe(false);
  });

  it("never emits a numeric value from a null fact", () => {
    const results: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact({ value: null, numericValue: null })] }];
    const res = synthesizeAnalystAnswer({ question: "What is my realized P&L?", results, asOfSec: AS_OF, mode: "deterministic" });
    expect(res.claims.every((c) => c.numericValue == null)).toBe(true);
    expect(res.evidenceCounts.missing_information).toBeGreaterThan(0);
    expect(res.grounded).toBe(true);
  });
});
