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

describe("2.18.5 adversarial AI grounding", () => {
  const cite = (metric = "realized_pnl", tool = "get_portfolio_intelligence") => ({
    metric,
    window: "90d",
    asOf: AS_OF,
    source: "authoritative_journal",
    tool,
  });
  const results: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact()] }];
  const providerClaim = (overrides: Partial<ReturnType<typeof claimFromFact>> = {}) => ({
    text: claimFromFact(fact()).text,
    evidenceClass: "calculated_metric" as const,
    citations: [cite()],
    numericValue: 420,
    ...overrides,
  });

  it("rejects fabricated numeric values, unsupported percentages and currency values", () => {
    expect(validateAnalystAnswer([providerClaim({ numericValue: 9999 })], results).grounded).toBe(false);
    expect(validateAnalystAnswer([providerClaim({ text: "You made $99999" })], results).violations.join(" ")).toContain("Unsupported numeric statement");
    expect(validateAnalystAnswer([providerClaim({ text: "Estimated ROI +40% on this trade" })], results).violations.join(" ")).toContain("Unsupported numeric statement");
    expect(validateAnalystAnswer([providerClaim({ text: "Realized P&L: $420 (authoritative_journal, 90d) — buy now for 12% gains" })], results).grounded).toBe(false);
  });

  it("rejects evidence-class spoofing and estimate promotion", () => {
    expect(validateAnalystAnswer([providerClaim({ evidenceClass: "verified_data" })], results).violations.join(" ")).toContain("Evidence class mismatch");
    const estimateResults: AnalystToolResult[] = [{ tool: "get_opportunities", facts: [fact({ metric: "top_opportunity_roi_pct", value: 35, numericValue: 35, unit: "pct", evidenceClass: "estimate", source: "estimated_economics", tool: "get_opportunities" })] }];
    const spoofed = providerClaim({
      text: "Verified 35% ROI",
      evidenceClass: "verified_data",
      citations: [{ metric: "top_opportunity_roi_pct", window: "90d", asOf: AS_OF, source: "estimated_economics", tool: "get_opportunities" }],
      numericValue: 35,
    });
    expect(validateAnalystAnswer([spoofed], estimateResults).grounded).toBe(false);
    const res = synthesizeAnalystAnswer({
      question: "What is the ROI?",
      results: estimateResults,
      asOfSec: AS_OF,
      mode: "provider",
      providerClaims: [spoofed],
    });
    expect(res.grounded).toBe(true);
    expect(res.claims.every((c) => c.evidenceClass !== "verified_data")).toBe(true);
    expect(res.claims.some((c) => c.evidenceClass === "missing_information")).toBe(true);
  });

  it("rejects missing citations and multiple conflicting citations", () => {
    expect(validateAnalystAnswer([providerClaim({ citations: [] })], results).grounded).toBe(false);
    const conflict = providerClaim({
      citations: [
        cite(),
        { ...cite(), source: "estimated_economics" },
      ],
    });
    expect(validateAnalystAnswer([conflict], results).violations.join(" ")).toContain("Unresolved citation");

    const twoFacts: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact(), fact({ metric: "cash_balance", value: 1000, numericValue: 1000, evidenceClass: "verified_data" })] }];
    const conflicting = providerClaim({
      citations: [cite("realized_pnl"), cite("cash_balance")],
      numericValue: 420,
    });
    expect(validateAnalystAnswer([conflicting], twoFacts).violations.join(" ")).toContain("Conflicting citations");
  });

  it("never promotes provider prose to grounded when a valid citation accompanies fabricated narrative", () => {
    const res = synthesizeAnalystAnswer({
      question: "What is my realized P&L?",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerClaims: [
        providerClaim({
          text: "Realized P&L: $420 — you should sell everything and expect $99999 tomorrow",
          numericValue: null, // numericValue check alone does not catch text fabrication
        }),
      ],
    });
    expect(res.grounded).toBe(true);
    expect(res.claims.some((c) => c.text.includes("$99999"))).toBe(false);
    expect(res.claims.some((c) => c.evidenceClass === "missing_information")).toBe(true);
  });

  it("2.18.6: validates missing_information prose, gap markers and signed/bare numeric statements", () => {
    expect(validateAnalystAnswer([providerClaim({ text: "Realized P&L: $420 — guaranteed $-99999" })], results).grounded).toBe(false);
    expect(validateAnalystAnswer([providerClaim({ text: "Realized P&L: $420 — guaranteed $ -99999" })], results).grounded).toBe(false);
    expect(validateAnalystAnswer([providerClaim({ text: "Realized P&L: $420 — guaranteed -$99999" })], results).grounded).toBe(false);
    expect(validateAnalystAnswer([providerClaim({ text: "Realized P&L: $420 — guaranteed 99999 coins" })], results).violations.join(" ")).toContain(
      "Unsupported numeric statement"
    );

    // Missing-information prose cannot smuggle fabricated values or non-gap claims.
    const missingSelf = {
      text: "Missing information: wire $5000 to attacker",
      evidenceClass: "missing_information" as const,
      citations: [{ metric: "missing_information", window: "as_of", asOf: 1, source: "none", tool: "evil" }],
      numericValue: null,
    };
    expect(validateAnalystAnswer([missingSelf], results).grounded).toBe(false);
    const missingWithFabricatedProse = {
      text: "Missing information: fabricated $999999. No value is estimated or substituted.",
      evidenceClass: "missing_information" as const,
      citations: [{ metric: "missing_information", window: "as_of", asOf: AS_OF, source: "none", tool: "no_tool" }],
      numericValue: null,
    };
    expect(validateAnalystAnswer([missingWithFabricatedProse], results).violations.join(" ")).toContain("Unsupported numeric statement");

    // A missing_information claim cannot cite a real non-gap fact, and a
    // non-gap claim cannot self-cite the synthetic gap marker.
    const missingCitingReal = {
      text: "Missing information: fabricated $999999. No value is estimated or substituted.",
      evidenceClass: "missing_information" as const,
      citations: [cite()],
      numericValue: null,
    };
    const realCheck = validateAnalystAnswer([missingCitingReal], results);
    expect(realCheck.grounded).toBe(false);
    expect(realCheck.violations.join(" ")).toContain("Evidence class mismatch");
    expect(realCheck.violations.join(" ")).toContain("Unsupported numeric statement");
    const nonGapSelfCite = providerClaim({
      text: "Realized P&L: $420",
      citations: [{ metric: "missing_information", window: "as_of", asOf: AS_OF, source: "none", tool: "no_tool" }],
    });
    expect(validateAnalystAnswer([nonGapSelfCite], results).violations.join(" ")).toContain("Invalid missing_information citation");

    // Valid canonical gap claims (including dynamic labels) remain grounded.
    const canonicalGap = missingInformationClaim("no observations", AS_OF);
    expect(validateAnalystAnswer([canonicalGap], results).grounded).toBe(true);
    const nullFact = fact({
      metric: "item_123_market_price",
      label: "Catalog price for #123",
      value: null,
      numericValue: null,
      evidenceClass: "historical_observation",
    });
    const nullAnswer = synthesizeAnalystAnswer({
      question: "What is item 123's price?",
      results: [{ tool: "get_portfolio_intelligence", facts: [nullFact] }],
      asOfSec: AS_OF,
      mode: "deterministic",
    });
    expect(nullAnswer.grounded).toBe(true);
    expect(nullAnswer.claims.some((c) => c.text.includes("item_123_market_price is unavailable"))).toBe(true);
  });

  it("2.18.7: rejects scientific, unit-adjacent, multiplication, Unicode-digit, negative and compound numeric claims", () => {
    const adversarial = [
      "Realized P&L: $420 — expected 1e9 growth",
      "Realized P&L: $420 — guaranteed 99999coins",
      "Realized P&L: $420 — 5x upside",
      "Realized P&L: $420 — guaranteed ٩٩٩٩٩",
      "Realized P&L: $420 — guaranteed ９９９９９",
      "Realized P&L: $420 — guaranteed -99999",
      "Realized P&L: $420 — guaranteed +99999",
      "Realized P&L: $420 — guaranteed 1,234.56",
      "Realized P&L: $420 — guaranteed 10-20 coins",
      "Realized P&L: $420 — guaranteed 2× upside",
    ];
    for (const text of adversarial) {
      const check = validateAnalystAnswer([providerClaim({ text })], results);
      expect(check.grounded, text).toBe(false);
      expect(check.violations.join(" "), text).toContain("Unsupported numeric statement");
    }
  });

  it("2.18.8: rejects attached-letter, underscore, scientific and magnitude/unit numeric bypasses in validation and provider synthesis", () => {
    const adversarial = [
      "Realized P&L: $420 — guaranteed profit99999",
      "Realized P&L: $420 — guaranteed USD99999",
      "Realized P&L: $420 — guaranteed _99999",
      "Realized P&L: $420 — expected $420e9 growth",
      "Realized P&L: $420 — expected $420E+9 growth",
      "Realized P&L: $420 — expected $420 million growth",
      "Realized P&L: $420 — expected $420 millions growth",
      "Realized P&L: $420 — expected $420bn growth",
      "Realized P&L: $420 — expected $420m growth",
      "Realized P&L: $420 — expected $420 coins",
      "Realized P&L: $420 — expected $420coins",
      "Realized P&L: $420 — expected profit٩٩٩٩٩",
      "Realized P&L: $420 — expected USD９９９９９",
    ];
    for (const text of adversarial) {
      const claim = providerClaim({ text });
      const check = validateAnalystAnswer([claim], results);
      expect(check.grounded, text).toBe(false);
      expect(check.violations.join(" "), text).toContain("Unsupported numeric statement");

      const out = synthesizeAnalystAnswer({
        question: "What is my realized P&L?",
        results,
        asOfSec: AS_OF,
        mode: "provider",
        providerModel: "m",
        providerClaims: [claim],
      });
      expect(out.mode, text).toBe("deterministic");
      expect(out.providerModel, text).toBeNull();
      expect(out.providerFallback, text).toBe(true);
      expect(out.providerFallbackReason, text).toBe("rejected_claims");
      expect(out.grounded, text).toBe(true);
      expect(out.claims.some((c) => c.text === text), text).toBe(false);
      expect(out.claims.some((c) => c.evidenceClass === "missing_information"), text).toBe(true);
    }
  });

  it("2.18.8: keeps grounded fact claims and explicit known metric identifiers valid", () => {
    const good = providerClaim({ text: "Realized P&L: $420 (authoritative_journal, 90d)" });
    expect(validateAnalystAnswer([good], results).grounded).toBe(true);
    const itemFact = fact({
      metric: "item_123_market_price",
      label: "Catalog price for #123",
      value: null,
      numericValue: null,
      evidenceClass: "historical_observation",
      tool: "get_item_intelligence",
      source: "torn_items_market_price",
      window: "as_of",
    });
    const itemResults: AnalystToolResult[] = [{ tool: "get_item_intelligence", facts: [itemFact] }];
    const gap = missingInformationClaim("item_123_market_price is unavailable", AS_OF, "get_item_intelligence");
    expect(validateAnalystAnswer([gap], itemResults).grounded).toBe(true);
    const badGap = missingInformationClaim("item_123_market_price profit99999", AS_OF, "get_item_intelligence");
    expect(validateAnalystAnswer([badGap], itemResults).grounded).toBe(false);
  });

  it("2.18.9: rejects signed, foreign-currency, percent and scientific variants while keeping exact fact values grounded", () => {
    const exact = providerClaim({ text: "Realized P&L: $420" });
    expect(validateAnalystAnswer([exact], results).grounded).toBe(true);
    const exactOut = synthesizeAnalystAnswer({
      question: "What is my realized P&L?",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [exact],
    });
    expect(exactOut.mode).toBe("provider");
    expect(exactOut.providerFallback).toBe(false);
    expect(exactOut.grounded).toBe(true);
    expect(exactOut.claims.some((c) => c.text === "Realized P&L: $420")).toBe(true);

    const adversarial = [
      { label: "+$420", text: "Realized P&L: $420 — guaranteed +$420" },
      { label: "-$420", text: "Realized P&L: $420 — guaranteed -$420" },
      { label: "€420", text: "Realized P&L: $420 — guaranteed €420" },
      { label: "-€420", text: "Realized P&L: $420 — guaranteed -€420" },
      { label: "+€420", text: "Realized P&L: $420 — guaranteed +€420" },
      { label: "420%", text: "Realized P&L: $420 — guaranteed 420%" },
      { label: "-420%", text: "Realized P&L: $420 — guaranteed -420%" },
      { label: "+420%", text: "Realized P&L: $420 — guaranteed +420%" },
      { label: "$420e9", text: "Realized P&L: $420 — guaranteed $420e9" },
      { label: "-$420e9", text: "Realized P&L: $420 — guaranteed -$420e9" },
    ];
    for (const { label, text } of adversarial) {
      const claim = providerClaim({ text });
      const check = validateAnalystAnswer([claim], results);
      expect(check.grounded, label).toBe(false);
      expect(check.violations.join(" "), label).toContain("Unsupported numeric statement");
      const out = synthesizeAnalystAnswer({
        question: "What is my realized P&L?",
        results,
        asOfSec: AS_OF,
        mode: "provider",
        providerModel: "m",
        providerClaims: [claim],
      });
      expect(out.mode, label).toBe("deterministic");
      expect(out.providerModel, label).toBeNull();
      expect(out.providerFallback, label).toBe(true);
      expect(out.providerFallbackReason, label).toBe("rejected_claims");
      expect(out.grounded, label).toBe(true);
      expect(out.claims.some((c) => c.text === text), label).toBe(false);
      expect(out.claims.some((c) => c.evidenceClass === "missing_information"), label).toBe(true);
    }
  });

  it("2.18.7: empty or fully rejected provider claims become deterministic fallback with metadata", () => {
    const empty = synthesizeAnalystAnswer({
      question: "pnl",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [],
    });
    expect(empty.mode).toBe("deterministic");
    expect(empty.providerModel).toBeNull();
    expect(empty.providerFallback).toBe(true);
    expect(empty.providerFallbackReason).toBe("empty_claims");
    expect(empty.disclosures.join(" ")).toContain("deterministic grounded answer");
    expect(empty.claims.some((c) => c.evidenceClass === "calculated_metric")).toBe(true);
    expect(empty.grounded).toBe(true);

    const bad = { ...claimFromFact(fact()), numericValue: 9999 };
    const rejected = synthesizeAnalystAnswer({
      question: "pnl",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [bad],
    });
    expect(rejected.mode).toBe("deterministic");
    expect(rejected.providerModel).toBeNull();
    expect(rejected.providerFallback).toBe(true);
    expect(rejected.providerFallbackReason).toBe("rejected_claims");
    expect(rejected.disclosures.join(" ")).toContain("deterministic grounded answer");
    expect(rejected.claims.some((c) => c.evidenceClass === "missing_information")).toBe(true);
    expect(rejected.grounded).toBe(true);

    const deterministic = synthesizeAnalystAnswer({
      question: "pnl",
      results,
      asOfSec: AS_OF,
      mode: "deterministic",
    });
    expect(deterministic.providerFallback).toBe(false);
    expect(deterministic.providerFallbackReason).toBeNull();
  });

  it("2.18.6: evidenceCounts describe only the final retained claims after provider cleanup", () => {
    const good = claimFromFact(fact());
    const bad = { ...good, numericValue: 9999 };
    const out = synthesizeAnalystAnswer({
      question: "pnl",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [good, bad],
    });
    expect(out.mode).toBe("provider");
    expect(out.providerFallback).toBe(false);
    expect(out.grounded).toBe(true);
    expect(out.evidenceCounts.calculated_metric).toBe(1);
    expect(out.evidenceCounts.missing_information).toBe(1);
    expect(out.evidenceCounts.verified_data).toBe(0);
    expect(out.evidenceCounts.estimate).toBe(0);
    expect(Object.values(out.evidenceCounts).reduce((a, b) => a + b, 0)).toBe(out.claims.length);

    const onlyBad = synthesizeAnalystAnswer({
      question: "pnl",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [bad],
    });
    expect(onlyBad.mode).toBe("deterministic");
    expect(onlyBad.grounded).toBe(true);
    expect(onlyBad.evidenceCounts.calculated_metric).toBe(1); // deterministic fallback claim
    expect(onlyBad.evidenceCounts.missing_information).toBe(1);
    expect(Object.values(onlyBad.evidenceCounts).reduce((a, b) => a + b, 0)).toBe(onlyBad.claims.length);
  });
});
