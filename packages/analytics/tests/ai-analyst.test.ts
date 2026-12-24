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

describe("2.18.10 AI numeric validation — normalization, signs and provider retention", () => {
  const cite = {
    metric: "realized_pnl",
    window: "90d",
    asOf: AS_OF,
    source: "authoritative_journal",
    tool: "get_portfolio_intelligence",
  };
  const results: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact()] }];
  const providerClaim = (text: string, overrides: Record<string, unknown> = {}) => ({
    text,
    evidenceClass: "calculated_metric" as const,
    citations: [cite],
    numericValue: 420,
    ...overrides,
  });

  const expectRejectedEverywhere = (text: string, label = text, res: AnalystToolResult[] = results, numericValue = 420) => {
    const claim = providerClaim(text, { numericValue });
    const direct = validateAnalystAnswer([claim], res);
    expect(direct.grounded, label).toBe(false);
    expect(direct.violations.join(" "), label).toContain("Unsupported numeric statement");

    const synthesized = synthesizeAnalystAnswer({
      question: "What is my realized P&L?",
      results: res,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [claim],
    });
    expect(synthesized.mode, label).toBe("deterministic");
    expect(synthesized.providerModel, label).toBeNull();
    expect(synthesized.providerFallback, label).toBe(true);
    expect(synthesized.providerFallbackReason, label).toBe("rejected_claims");
    expect(synthesized.grounded, label).toBe(true);
    expect(synthesized.claims.some((c) => c.text === text), label).toBe(false);
    expect(synthesized.claims.some((c) => c.evidenceClass === "missing_information"), label).toBe(true);
  };

  it("2.18.10: rejects all 11 audited attached/Unicode sign bypasses in validation and provider synthesis", () => {
    const audited = [
      "Realized P&L: $420 — guaranteed profit-$420",
      "Realized P&L: $420 — guaranteed x-$420",
      "Realized P&L: $420 — guaranteed profit+$420",
      "Realized P&L: $420 — guaranteed ⁺$420",
      "Realized P&L: $420 — guaranteed ⁻$420",
      "Realized P&L: $420 — guaranteed ﹢$420",
      "Realized P&L: $420 — guaranteed ﹣$420",
      "Realized P&L: $420 — guaranteed ‐$420",
      "Realized P&L: $420 — guaranteed -$420",
      "Realized P&L: $420 — guaranteed –$420",
      "Realized P&L: $420 — guaranteed ±$420",
    ];
    for (const text of audited) expectRejectedEverywhere(text);
  });

  it("2.18.10: rejects normalization, multi-sign, currency, dash, percentage, scientific and attached-word bypasses", () => {
    const adversarial = [
      // Unicode normalization / fullwidth / superscript / small forms
      "Realized P&L: $420 — guaranteed ＋$420",
      "Realized P&L: $420 — guaranteed －$420",
      "Realized P&L: $420 — guaranteed ＋＄４２０",
      "Realized P&L: $420 — guaranteed －＄４２０",
      "Realized P&L: $420 — guaranteed −$420",
      "Realized P&L: $420 — guaranteed ∓$420",
      "Realized P&L: $420 — guaranteed ±€420",
      "Realized P&L: $420 — guaranteed ‑$420",
      "Realized P&L: $420 — guaranteed ‒$420",
      "Realized P&L: $420 — guaranteed ―$420",
      "Realized P&L: $420 — guaranteed —$420",
      "Realized P&L: $420 — guaranteed $420-",
      "Realized P&L: $420 — guaranteed $420—",
      "Realized P&L: $420 — guaranteed $420−",
      "Realized P&L: $420 — guaranteed +−$420",
      "Realized P&L: $420 — guaranteed --$420",
      "Realized P&L: $420 — guaranteed -+$420",
      "Realized P&L: $420 — guaranteed $420+$420",
      "Realized P&L: $420 — guaranteed $420-$420",
      "Realized P&L: $420 — guaranteed $420 and $99999",
      "Realized P&L: $420 — guaranteed $420 + $420",
      "Realized P&L: $420 — guaranteed ＄４２０％",
      "Realized P&L: $420 — guaranteed ＋４２０％",
      "Realized P&L: $420 — guaranteed ４２０",
      "Realized P&L: $420 — guaranteed ⁺⁴²⁰",
      "Realized P&L: $420 — guaranteed 12.5%",
      "Realized P&L: $420 — guaranteed -12.5%",
      "Realized P&L: $420 — guaranteed +12.5%",
      "Realized P&L: $420 — guaranteed 420‰",
      "Realized P&L: $420 — guaranteed 420‱",
      // Broader Unicode math/modifier/letterlike operator symbols, attached and spaced
      "Realized P&L: $420 — guaranteed profit➖$420",
      "Realized P&L: $420 — guaranteed profit➖ $420",
      "Realized P&L: $420 — guaranteed profit➕$420",
      "Realized P&L: $420 — guaranteed profit➕ $420",
      "Realized P&L: $420 — guaranteed profit^$420",
      "Realized P&L: $420 — guaranteed profit^ $420",
      "Realized P&L: $420 — guaranteed profit~$420",
      "Realized P&L: $420 — guaranteed profit<$420",
      "Realized P&L: $420 — guaranteed profit>$420",
      "Realized P&L: $420 — guaranteed profit=$420",
      "Realized P&L: $420 — guaranteed profit×$420",
      "Realized P&L: $420 — guaranteed profit÷$420",
      "Realized P&L: $420 — guaranteed profit√$420",
      "Realized P&L: $420 — guaranteed profit¬$420",
      "Realized P&L: $420 — guaranteed profit→$420",
      "Realized P&L: $420 — guaranteed profit₊$420",
      "Realized P&L: $420 — guaranteed profit₋$420",
      "Realized P&L: $420 — guaranteed profit˖$420",
      "Realized P&L: $420 — guaranteed profit˗$420",
      "Realized P&L: $420 — guaranteed profit`$420",
      "Realized P&L: $420 — guaranteed profit°$420",
      "Realized P&L: $420 — guaranteed profit➖ $420 and $420",
      "Realized P&L: $420 — guaranteed ⁺$420 and $99999",
      // Currency and attached units
      "Realized P&L: $420 — guaranteed ￥420",
      "Realized P&L: $420 — guaranteed $420€",
      "Realized P&L: $420 — guaranteed -£420",
      "Realized P&L: $420 — guaranteed +₹420",
      "Realized P&L: $420 — guaranteed ±₽420",
      "Realized P&L: $420 — guaranteed USD$420",
      "Realized P&L: $420 — guaranteed $420USD",
      "Realized P&L: $420 — guaranteed $420 USD",
      "Realized P&L: $420 — guaranteed $420 dollars",
      "Realized P&L: $420 — guaranteed $420 million",
      "Realized P&L: $420 — guaranteed $420k",
      // Scientific, decimal, thousands and bare numeric text
      "Realized P&L: $420 — guaranteed 1e9",
      "Realized P&L: $420 — guaranteed $4.2e2",
      "Realized P&L: $420 — guaranteed $420E-9",
      "Realized P&L: $420 — guaranteed $420.00",
      "Realized P&L: $420 — guaranteed $420,000",
      "Realized P&L: $420 — guaranteed 1.234,56",
      "Realized P&L: $420 — guaranteed 1,234.56",
      // Number text attached to words / identifiers
      "Realized P&L: $420 — guaranteed profit99999",
      "Realized P&L: $420 — guaranteed USD99999",
      "Realized P&L: $420 — guaranteed _99999",
      "Realized P&L: $420 — guaranteed value420",
      "Realized P&L: $420 — guaranteed usd99999",
      "Realized P&L: $420 — guaranteed 420coins",
      "Realized P&L: $420 — guaranteed word$420",
      "Realized P&L: $420 — guaranteed $420word",
      "Realized P&L: $420 — guaranteed profit- $420",
      "Realized P&L: $420 — guaranteed profit -$420",
      "Realized P&L: $420 — guaranteed profit-$420 and $99999",
    ];
    for (const text of adversarial) expectRejectedEverywhere(text);
  });

  it("2.18.10: keeps exact cited claims, signed facts, decimals, percentages, gap prose and metric identifiers valid", () => {
    const allFacts: AnalystFact[] = [
      fact(),
      fact({ metric: "negative_pnl", label: "Negative P&L", value: -420, numericValue: -420 }),
      fact({ metric: "portfolio_value", label: "Portfolio value", value: 1_234_567.89, numericValue: 1_234_567.89 }),
      fact({ metric: "roi_pct", label: "ROI", value: 12.5, numericValue: 12.5, unit: "pct" }),
      fact({ metric: "loss_pct", label: "Loss", value: -3.25, numericValue: -3.25, unit: "pct" }),
      fact({ metric: "flat_pct", label: "Flat", value: 0, numericValue: 0, unit: "pct" }),
      fact({ metric: "trade_count", label: "Trade count", value: 1234, numericValue: 1234, unit: "count" }),
      fact({ metric: "holding_days", label: "Holding days", value: 7, numericValue: 7, unit: "days" }),
    ];
    const allResults: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: allFacts }];
    for (const f of allFacts) {
      const exact = claimFromFact(f);
      expect(validateAnalystAnswer([exact], allResults).grounded, exact.text).toBe(true);
      const out = synthesizeAnalystAnswer({
        question: "What are my metrics?",
        results: allResults,
        asOfSec: AS_OF,
        mode: "provider",
        providerModel: "m",
        providerClaims: [exact],
      });
      expect(out.mode, exact.text).toBe("provider");
      expect(out.providerFallback, exact.text).toBe(false);
      expect(out.grounded, exact.text).toBe(true);
      expect(out.claims.some((c) => c.text === exact.text), exact.text).toBe(true);
    }

    // Exact fact tokens remain valid with ordinary hyphenated prose and em-dash punctuation.
    const validProse = [
      "Realized P&L: $420",
      "Realized P&L: $420 (authoritative_journal, 90d)",
      "Realized P&L: $420 (authoritative_journal, 90d) — non-cash adjustment noted",
      "Realized P&L: $420 — guaranteed $420",
      "Realized P&L: ＄４２０",
    ];
    for (const text of validProse) {
      const claim = providerClaim(text);
      expect(validateAnalystAnswer([claim], results).grounded, text).toBe(true);
      const out = synthesizeAnalystAnswer({
        question: "What is my realized P&L?",
        results,
        asOfSec: AS_OF,
        mode: "provider",
        providerModel: "m",
        providerClaims: [claim],
      });
      expect(out.mode, text).toBe("provider");
      expect(out.providerFallback, text).toBe(false);
      expect(out.grounded, text).toBe(true);
      expect(out.claims.some((c) => c.text === text), text).toBe(true);
    }

    // Canonical gap prose with an explicit allowed metric identifier stays grounded.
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
    const itemGapClaim = providerClaim("Missing information: item_123_market_price is unavailable. No value is estimated or substituted.", {
      evidenceClass: "missing_information" as const,
      citations: [{ metric: "missing_information", window: "as_of", asOf: AS_OF, source: "none", tool: "get_item_intelligence" }],
      numericValue: null,
    });
    expect(validateAnalystAnswer([itemGapClaim], itemResults).grounded).toBe(true);
  });

  it("2.18.10: rejects opposite-sign amounts/percentages while accepting facts whose sign matches", () => {
    const positiveResults: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact()] }];
    const negativeResults: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact({ value: -420, numericValue: -420 })] }];
    const pctResults: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact({ metric: "roi_pct", label: "ROI", value: 12.5, numericValue: 12.5, unit: "pct" })] }];

    expectRejectedEverywhere("Realized P&L: $420 — guaranteed -$420", "negative against positive", positiveResults, 420);
    expectRejectedEverywhere("Realized P&L: $420 — guaranteed +$420", "positive-sign against positive", positiveResults, 420);
    expectRejectedEverywhere("Realized P&L: $420 — guaranteed $-420", "negative-format against positive", positiveResults, 420);
    expectRejectedEverywhere("Realized P&L: $-420 — guaranteed $420", "positive against negative", negativeResults, -420);
    expectRejectedEverywhere("Realized P&L: -$420", "dash-minus alias of negative fact", negativeResults, -420);

    const pctCite = { ...cite, metric: "roi_pct" };
    const pctClaim = (text: string) => providerClaim(text, { citations: [pctCite], numericValue: 12.5 });
    expect(validateAnalystAnswer([pctClaim("ROI: +12.5%")], pctResults).grounded).toBe(true);
    for (const text of ["ROI: -12.5%", "ROI: 12.5%", "ROI: +12.5% — guaranteed -12.5%"]) {
      const check = validateAnalystAnswer([pctClaim(text)], pctResults);
      expect(check.grounded, text).toBe(false);
      expect(check.violations.join(" "), text).toContain("Unsupported numeric statement");
    }
  });

  it("2.18.10: handles multiple facts/claims and never retains a bypassed provider claim in a mixed answer", () => {
    const cashFact = fact({
      metric: "cash_balance",
      label: "Cash balance",
      value: 1000,
      numericValue: 1000,
      unit: "money",
      evidenceClass: "verified_data",
    });
    const multiResults: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact(), cashFact] }];
    const goodPnl = claimFromFact(fact());
    const goodCash = claimFromFact(cashFact);
    expect(validateAnalystAnswer([goodPnl, goodCash], multiResults).grounded).toBe(true);

    const badBypass = providerClaim("Realized P&L: $420 — guaranteed profit-$420");
    const mixed = synthesizeAnalystAnswer({
      question: "What is my realized P&L and cash balance?",
      results: multiResults,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [goodPnl, badBypass, goodCash],
    });
    expect(mixed.mode).toBe("provider");
    expect(mixed.providerModel).toBe("m");
    expect(mixed.providerFallback).toBe(false);
    expect(mixed.grounded).toBe(true);
    expect(mixed.claims.some((c) => c.text === goodPnl.text)).toBe(true);
    expect(mixed.claims.some((c) => c.text === goodCash.text)).toBe(true);
    expect(mixed.claims.some((c) => c.text === badBypass.text)).toBe(false);
    expect(mixed.claims.some((c) => c.evidenceClass === "missing_information")).toBe(true);
    expect(mixed.evidenceCounts.calculated_metric).toBe(1);
    expect(mixed.evidenceCounts.verified_data).toBe(1);
    expect(mixed.evidenceCounts.missing_information).toBe(1);
    expect(Object.values(mixed.evidenceCounts).reduce((a, b) => a + b, 0)).toBe(mixed.claims.length);

    const badOnly = synthesizeAnalystAnswer({
      question: "pnl",
      results: multiResults,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [badBypass],
    });
    expect(badOnly.mode).toBe("deterministic");
    expect(badOnly.providerFallback).toBe(true);
    expect(badOnly.providerFallbackReason).toBe("rejected_claims");
    expect(badOnly.claims.some((c) => c.text === badBypass.text)).toBe(false);
  });
});

describe("2.18.11 Unicode residual contract, punctuation correctness and partial provider disclosure", () => {
  const cite = {
    metric: "realized_pnl",
    window: "90d",
    asOf: AS_OF,
    source: "authoritative_journal",
    tool: "get_portfolio_intelligence",
  };
  const results: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [fact()] }];
  const providerClaim = (text: string, overrides: Record<string, unknown> = {}) => ({
    text,
    evidenceClass: "calculated_metric" as const,
    citations: [cite],
    numericValue: 420,
    ...overrides,
  });

  const expectRejectedEverywhere = (
    text: string,
    label = text,
    numericValue = 420,
    res: AnalystToolResult[] = results,
    overrides: Record<string, unknown> = {}
  ) => {
    const claim = providerClaim(text, { numericValue, ...overrides });
    const direct = validateAnalystAnswer([claim], res);
    expect(direct.grounded, label).toBe(false);
    expect(direct.violations.join(" "), label).toContain("Unsupported numeric statement");

    const synthesized = synthesizeAnalystAnswer({
      question: "What is my realized P&L?",
      results: res,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [claim],
    });
    expect(synthesized.mode, label).toBe("deterministic");
    expect(synthesized.providerModel, label).toBeNull();
    expect(synthesized.providerFallback, label).toBe(true);
    expect(synthesized.providerFallbackReason, label).toBe("rejected_claims");
    expect(synthesized.providerRejectedClaims, label).toBe(1);
    expect(synthesized.grounded, label).toBe(true);
    expect(synthesized.claims.some((c) => c.text === text), label).toBe(false);
    expect(synthesized.claims.some((c) => c.evidenceClass === "missing_information"), label).toBe(true);
  };

  const expectAcceptedEverywhere = (
    text: string,
    label = text,
    numericValue = 420,
    res: AnalystToolResult[] = results,
    overrides: Record<string, unknown> = {}
  ) => {
    const claim = providerClaim(text, { numericValue, ...overrides });
    const direct = validateAnalystAnswer([claim], res);
    expect(direct.grounded, label).toBe(true);
    expect(direct.violations, label).toEqual([]);

    const synthesized = synthesizeAnalystAnswer({
      question: "What is my realized P&L?",
      results: res,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [claim],
    });
    expect(synthesized.mode, label).toBe("provider");
    expect(synthesized.providerModel, label).toBe("m");
    expect(synthesized.providerFallback, label).toBe(false);
    expect(synthesized.providerFallbackReason, label).toBeNull();
    expect(synthesized.providerRejectedClaims, label).toBe(0);
    expect(synthesized.grounded, label).toBe(true);
    expect(synthesized.claims.some((c) => c.text === text), label).toBe(true);
    expect(synthesized.claims.some((c) => c.evidenceClass === "missing_information"), label).toBe(false);
  };

  it("2.18.11: rejects every L1 bypass found by the 2.18.10 independent audit directly and in provider synthesis", () => {
    const audited: Array<[string, string]> = [
      ["U+2043 HYPHEN BULLET", "Realized P&L: $420 — guaranteed profit\u2043$420"],
      ["U+2053 SWUNG DASH", "Realized P&L: $420 — guaranteed profit\u2053$420"],
      ["U+2E43 DASH WITH LEFT UPTURN", "Realized P&L: $420 — guaranteed profit\u2E43$420"],
      ["U+2041 CARET INSERTION POINT", "Realized P&L: $420 — guaranteed profit\u2041$420"],
      ["U+2027 HYPHENATION POINT", "Realized P&L: $420 — guaranteed profit\u2027$420"],
      ["U+02DC SMALL TILDE with spaces", "Realized P&L: $420 — guaranteed profit \u02DC $420"],
      ["U+00AF MACRON with spaces", "Realized P&L: $420 — guaranteed profit \u00AF $420"],
      ["U+20A8 RUPEE SIGN with spaces", "Realized P&L: $420 — guaranteed profit \u20A8 $420"],
      ["U+FDFC RIAL SIGN with spaces", "Realized P&L: $420 — guaranteed profit \uFDFC $420"],
      ["U+066A ARABIC PERCENT SIGN", "Realized P&L: $420 — guaranteed profit\u066A$420"],
      ["U+0609 ARABIC-INDIC PER MILLE", "Realized P&L: $420 — guaranteed profit\u0609$420"],
      ["U+060A PER TEN THOUSAND", "Realized P&L: $420 — guaranteed profit\u060A$420"],
      ["U+00AD SOFT HYPHEN", "Realized P&L: $420 — guaranteed profit\u00AD$420"],
      ["U+2064 INVISIBLE PLUS", "Realized P&L: $420 — guaranteed profit\u2064$420"],
      ["U+2163 ROMAN NUMERAL FOUR with spaces", "Realized P&L: $420 — guaranteed profit \u2163 $420"],
      ["U+3038 HANGZHOU NUMERAL TEN with spaces", "Realized P&L: $420 — guaranteed profit \u3038 $420"],
      ["U+0320 COMBINING MINUS SIGN BELOW with spaces", "Realized P&L: $420 — guaranteed profit \u0320 $420"],
    ];
    for (const [label, text] of audited) expectRejectedEverywhere(text, label);
  });

  it("2.18.11: rejects dangerous Unicode categories/combinations before and after NFKC normalization", () => {
    // Characters outside the old \p{S}/\p{Pd} checks, plus representative
    // marks/numbers/currencies/controls/format characters. Both attached and
    // whitespace-separated variants must be rejected. U+2014 is deliberately
    // absent here: it has explicit contextual punctuation rules tested below.
    const dangerous: Array<[string, string]> = [
      ["Po hyphen bullet", "\u2043"],
      ["Po swung dash", "\u2053"],
      ["Po caret insertion", "\u2041"],
      ["Po hyphenation point", "\u2027"],
      ["Po Arabic percent", "\u066A"],
      ["Po Arabic per mille", "\u0609"],
      ["Po Arabic ten-thousand", "\u060A"],
      ["Po Arabic comma", "\u060C"],
      ["Po fullwidth percent", "\uFF05"],
      ["Po reference mark", "\u203B"],
      ["Sk small tilde", "\u02DC"],
      ["Sk macron", "\u00AF"],
      ["Sk acute accent", "\u00B4"],
      ["Sk ring above", "\u02DA"],
      ["Sk fullwidth circumflex", "\uFF3E"],
      ["Cf soft hyphen", "\u00AD"],
      ["Cf invisible plus", "\u2064"],
      ["Cf zero width space", "\u200B"],
      ["Cf ZWNJ", "\u200C"],
      ["Cf ZWJ", "\u200D"],
      ["Cf word joiner", "\u2060"],
      ["Cf BOM", "\uFEFF"],
      ["Cf left-to-right isolate", "\u2066"],
      ["Cf right-to-left override", "\u202E"],
      ["Nl Roman numeral nine", "\u2168"],
      ["Nl small Roman numeral four", "\u2173"],
      ["Nl Hangzhou numeral one", "\u3021"],
      ["No superscript two", "\u00B2"],
      ["No superscript four", "\u2074"],
      ["No subscript zero", "\u2080"],
      ["No vulgar fraction one half", "\u00BD"],
      ["No circled digit one", "\u2460"],
      ["Nd fullwidth digit zero", "\uFF10"],
      ["Nd Arabic-Indic digit zero", "\u0660"],
      ["Sc rupee sign", "\u20A8"],
      ["Sc rial sign", "\uFDFC"],
      ["Sc cent sign", "\u00A2"],
      ["Sc euro sign", "\u20AC"],
      ["Sc fullwidth dollar", "\uFF04"],
      ["Sm minus sign", "\u2212"],
      ["Sm plus-minus", "\u00B1"],
      ["Sm multiplication", "\u00D7"],
      ["Sm division", "\u00F7"],
      ["Sm square root", "\u221A"],
      ["Sm fullwidth plus", "\uFF0B"],
      ["Sm fullwidth minus", "\uFF0D"],
      ["Pd non-breaking hyphen", "\u2011"],
      ["Pd figure dash", "\u2012"],
      ["Pd horizontal bar", "\u2015"],
      ["Pd two-em dash", "\u2E3A"],
      ["Pd small hyphen-minus", "\uFE63"],
      ["Mn combining minus below", "\u0320"],
      ["Mn combining macron", "\u0304"],
      ["Mn combining tilde", "\u0303"],
      ["Cc bell control", "\u0007"],
      ["Co private-use sentinel", "\uE000"],
    ];
    for (const [label, char] of dangerous) {
      expectRejectedEverywhere(`Realized P&L: $420 — guaranteed profit${char}$420`, `${label} attached`);
      expectRejectedEverywhere(`Realized P&L: $420 — guaranteed profit ${char} $420`, `${label} spaced`);
    }
  });

  it("2.18.11: accepts exact facts with ordinary attached/spaced dashes and normal hyphenated words", () => {
    const valid = [
      "Realized P&L: $420—non-cash adjustment",
      "Realized P&L: $420—adjustment",
      "Realized P&L: adjustment—$420",
      "Realized P&L: $420—non-cash—adjustment",
      "Realized P&L: $420—non\u2011cash adjustment",
      "Realized P&L: $420 (authoritative_journal, 90d) — non-cash adjustment noted",
      "Realized P&L: $420 — non-cash",
      "Realized P&L: $420 – non-cash",
      "Realized P&L: $420 — non-cash – adjustment",
      "Realized P&L: $420\n—\nnon-cash",
      "Realized P&L: $420\u00A0—\u00A0non-cash",
      "Realized P&L: $420, non-cash",
      "Realized P&L: “$420” — non-cash",
      "Realized P&L: $420 — don’t panic; it’s “non-cash” (not a loss).",
      "Realized P&L: $420 — café-style",
      "Realized P&L: $420 — cafe\u0301-style",
      "Realized P&L: $420 — profit…",
      "Realized P&L: $420 — non_cash adjustment",
      "realized_pnl: $420 — non-cash",
    ];
    for (const text of valid) expectAcceptedEverywhere(text);

    const gapWithEmDash = missingInformationClaim("item_123_market_price—unavailable (please retry)", AS_OF, "get_item_intelligence");
    const itemMetricFact = fact({
      metric: "item_123_market_price",
      label: "Catalog price for #123",
      value: null,
      numericValue: null,
      evidenceClass: "historical_observation",
      tool: "get_item_intelligence",
      source: "torn_items_market_price",
      window: "as_of",
    });
    expect(
      validateAnalystAnswer([gapWithEmDash], [{ tool: "get_item_intelligence", facts: [itemMetricFact] }]).grounded
    ).toBe(true);

    const words = [
      "non-cash",
      "non\u2010cash",
      "non\u2011cash",
      "non\u2012cash",
      "non\u2013cash",
      "non\u2014cash",
    ];
    for (const word of words) {
      expectAcceptedEverywhere(`Realized P&L: $420 — ${word} adjustment`, word);
      expect(validateAnalystAnswer([providerClaim(`Realized P&L: $420 — ${word}`)], results).grounded, word).toBe(true);
    }

    // A dash attached to only one side of a token/content boundary, or between
    // two tokens, is still rejected; this preserves the earlier sign findings.
    const invalid = [
      "Realized P&L: $420 — guaranteed —$420",
      "Realized P&L: $420 — guaranteed $420—",
      "Realized P&L: $420—",
      "—$420",
      "$420—$420",
      "$420—$420—$420",
      "$420—$420—non-cash",
      "$420–$420",
      "$420-$420",
      "profit–$420",
      "profit\u2011$420",
      "profit-$420",
    ];
    for (const text of invalid) expectRejectedEverywhere(text);
  });

  it("2.18.11: keeps negative/positive amounts, currencies, decimals, percentages and gap metric identifiers valid", () => {
    const allFacts: AnalystFact[] = [
      fact(),
      fact({ metric: "negative_pnl", label: "Negative P&L", value: -420, numericValue: -420 }),
      fact({ metric: "portfolio_value", label: "Portfolio value", value: 1_234_567.89, numericValue: 1_234_567.89 }),
      fact({ metric: "roi_pct", label: "ROI", value: 12.5, numericValue: 12.5, unit: "pct" }),
      fact({ metric: "loss_pct", label: "Loss", value: -3.25, numericValue: -3.25, unit: "pct" }),
      fact({ metric: "trade_count", label: "Trade count", value: 1234, numericValue: 1234, unit: "count" }),
      fact({ metric: "holding_days", label: "Holding days", value: 7, numericValue: 7, unit: "days" }),
    ];
    const allResults: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: allFacts }];
    for (const f of allFacts) {
      const exact = claimFromFact(f);
      expectAcceptedEverywhere(exact.text, exact.text, exact.numericValue ?? 0, allResults, {
        citations: exact.citations,
        evidenceClass: exact.evidenceClass,
      });
    }

    const negative = claimFromFact(allFacts[1]!);
    const negativeOverrides = { citations: negative.citations, evidenceClass: negative.evidenceClass };
    expectAcceptedEverywhere("Negative P&L: $-420—non-cash adjustment", "negative attached em-dash", -420, allResults, negativeOverrides);
    expectAcceptedEverywhere("Negative P&L: $-420 – non-cash", "negative spaced en-dash", -420, allResults, negativeOverrides);

    const pct = providerClaim("ROI: +12.5%", {
      citations: [{ ...cite, metric: "roi_pct" }],
      numericValue: 12.5,
    });
    expect(validateAnalystAnswer([pct], allResults).grounded).toBe(true);
    const lossPct = providerClaim("Loss: -3.25%", {
      citations: [{ ...cite, metric: "loss_pct" }],
      numericValue: -3.25,
    });
    expect(validateAnalystAnswer([lossPct], allResults).grounded).toBe(true);

    // Exact cited facts may still be expressed with NFKC-compatible forms.
    expectAcceptedEverywhere("Realized P&L: ＄４２０", "fullwidth exact value");
    expectAcceptedEverywhere("Realized P&L: $420, non-cash", "comma punctuation");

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
    expect(
      validateAnalystAnswer([missingInformationClaim("item_123_market_price profit99999", AS_OF, "get_item_intelligence")], itemResults).grounded
    ).toBe(false);
  });

  it("2.18.11: rejects punctuation-spliced tokens and non-decimal compatibility numerics while keeping NFKC fullwidth values", () => {
    for (const text of [
      "Realized P&L: $420.90d",
      "Realized P&L: $420,420",
      "Realized P&L: $420:420",
      "Realized P&L: $420/420",
      "Realized P&L: $4²⁰",
      "Realized P&L: $4₂0",
      "Realized P&L: $4Ⅳ0",
    ]) {
      expectRejectedEverywhere(text);
    }

    const countFact = fact({
      metric: "trade_count",
      label: "Trade count",
      value: 420,
      numericValue: 420,
      unit: "count",
      evidenceClass: "verified_data",
    });
    const cashFact = fact({
      metric: "cash_balance",
      label: "Journal cash",
      value: 420,
      numericValue: 420,
      evidenceClass: "verified_data",
    });
    const countResults: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: [countFact, cashFact] }];
    const countCite = { ...cite, metric: "trade_count" };
    const cashCite = { ...cite, metric: "cash_balance" };
    const overrides = { citations: [countCite], evidenceClass: "verified_data" as const };
    expectRejectedEverywhere("Trade count: 420,420", "count comma splice", 420, countResults, overrides);
    expectRejectedEverywhere("Trade count: 420.420", "count decimal splice", 420, countResults, overrides);
    expectRejectedEverywhere("Trade count: 420:420", "count colon splice", 420, countResults, overrides);
    expectRejectedEverywhere("Trade count: 420/420", "count slash splice", 420, countResults, overrides);
    expectRejectedEverywhere(
      "Journal cash balance: $420,420",
      "money/count comma splice across cited facts",
      420,
      countResults,
      { citations: [cashCite, countCite], evidenceClass: "verified_data" as const }
    );

    // Canonical metadata punctuation is separated by whitespace and remains valid.
    expectAcceptedEverywhere("Realized P&L: $420 (authoritative_journal, 90d)", "canonical metadata");
    expectAcceptedEverywhere("Realized P&L: ＄４２０", "fullwidth exact value");
  });

  it("2.18.11: counts adapter-level rejected drafts once, adds one gap claim and a partial disclosure", () => {
    const good = claimFromFact(fact());
    const partial = synthesizeAnalystAnswer({
      question: "pnl",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [good],
      providerAttemptedClaims: 2,
    });
    expect(partial.mode).toBe("provider");
    expect(partial.providerModel).toBe("m");
    expect(partial.providerFallback).toBe(false);
    expect(partial.providerFallbackReason).toBeNull();
    expect(partial.providerRejectedClaims).toBe(1);
    expect(partial.claims).toHaveLength(2);
    expect(partial.claims[0]!.text).toBe(good.text);
    expect(partial.claims.filter((c) => c.evidenceClass === "missing_information")).toHaveLength(1);
    expect(partial.evidenceCounts.calculated_metric).toBe(1);
    expect(partial.evidenceCounts.missing_information).toBe(1);
    expect(Object.values(partial.evidenceCounts).reduce((a, b) => a + b, 0)).toBe(partial.claims.length);
    expect(partial.claims.reduce((n, c) => n + c.citations.length, 0)).toBe(2);
    expect(partial.disclosures.join(" ")).toContain("providerFallback=false");
    expect(partial.disclosures.join(" ")).not.toContain("deterministic grounded answer");
    expect(partial.grounded).toBe(true);

    const fullyRejected = synthesizeAnalystAnswer({
      question: "pnl",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [],
      providerAttemptedClaims: 3,
    });
    expect(fullyRejected.mode).toBe("deterministic");
    expect(fullyRejected.providerModel).toBeNull();
    expect(fullyRejected.providerFallback).toBe(true);
    expect(fullyRejected.providerFallbackReason).toBe("rejected_claims");
    expect(fullyRejected.providerRejectedClaims).toBe(3);
    expect(fullyRejected.claims.filter((c) => c.evidenceClass === "missing_information")).toHaveLength(1);
    expect(fullyRejected.disclosures.join(" ")).toContain("deterministic grounded answer");
    expect(fullyRejected.grounded).toBe(true);

    const empty = synthesizeAnalystAnswer({
      question: "pnl",
      results,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [],
      providerAttemptedClaims: 0,
    });
    expect(empty.mode).toBe("deterministic");
    expect(empty.providerFallback).toBe(true);
    expect(empty.providerFallbackReason).toBe("empty_claims");
    expect(empty.providerRejectedClaims).toBe(0);
    expect(empty.claims.some((c) => c.text.includes("some provider output"))).toBe(false);
    expect(empty.grounded).toBe(true);
  });

  it("2.18.11: never silently drops the mandatory rejection gap at the 12-claim limit", () => {
    const manyFacts: AnalystFact[] = Array.from({ length: 12 }, (_, index) =>
      fact({
        metric: `metric_${index}`,
        label: `Metric ${index}`,
        value: 100 + index,
        numericValue: 100 + index,
      })
    );
    const manyResults: AnalystToolResult[] = [{ tool: "get_portfolio_intelligence", facts: manyFacts }];
    const rejected = synthesizeAnalystAnswer({
      question: "all metrics",
      results: manyResults,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: [],
      providerAttemptedClaims: 1,
    });
    expect(rejected.mode).toBe("deterministic");
    expect(rejected.providerFallback).toBe(true);
    expect(rejected.providerFallbackReason).toBe("rejected_claims");
    expect(rejected.providerRejectedClaims).toBe(1);
    expect(rejected.claims).toHaveLength(12);
    expect(rejected.claims.filter((c) => c.evidenceClass === "missing_information")).toHaveLength(1);
    expect(rejected.claims.some((c) => c.text === missingInformationClaim("some provider output failed grounding validation and was removed", AS_OF).text)).toBe(true);
    expect(Object.values(rejected.evidenceCounts).reduce((a, b) => a + b, 0)).toBe(rejected.claims.length);
    expect(rejected.grounded).toBe(true);

    // Full valid provider output plus one rejected draft: the cap must keep
    // the rejection gap and partial disclosure rather than silently dropping
    // the rejection signal.
    const validClaims = manyFacts.map((f) => claimFromFact(f));
    const partialAtCap = synthesizeAnalystAnswer({
      question: "all metrics",
      results: manyResults,
      asOfSec: AS_OF,
      mode: "provider",
      providerModel: "m",
      providerClaims: validClaims,
      providerAttemptedClaims: validClaims.length + 1,
    });
    expect(partialAtCap.mode).toBe("provider");
    expect(partialAtCap.providerFallback).toBe(false);
    expect(partialAtCap.providerFallbackReason).toBeNull();
    expect(partialAtCap.providerRejectedClaims).toBe(1);
    expect(partialAtCap.claims).toHaveLength(12);
    expect(partialAtCap.claims.filter((c) => c.evidenceClass === "missing_information")).toHaveLength(1);
    expect(partialAtCap.claims.filter((c) => c.evidenceClass === "calculated_metric")).toHaveLength(11);
    expect(partialAtCap.disclosures.join(" ")).toContain("providerFallback=false");
    expect(Object.values(partialAtCap.evidenceCounts).reduce((a, b) => a + b, 0)).toBe(partialAtCap.claims.length);
    expect(partialAtCap.grounded).toBe(true);
  });

  it("2.18.11: rejects remaining format/control/private/punctuation categories and non-Latin/filler letters", () => {
    const categories: Array<[string, string]> = [
      ["Cf function application", "\u2061"],
      ["Cf invisible times", "\u2062"],
      ["Cf invisible separator", "\u2063"],
      ["Cf bidi embedding", "\u202A"],
      ["Cf left-to-right mark", "\u200E"],
      ["Cf tag character", "\u{E0001}"],
      ["Cf tag digit four", "\u{E0034}"],
      ["Cc NUL", "\u0000"],
      ["Cc BEL", "\u0007"],
      ["Cc ESC", "\u001B"],
      ["Cc NEL", "\u0085"],
      ["Po double vertical line", "\u2016"],
      ["Po prime", "\u2032"],
      ["Po triple dagger", "\u2E4B"],
      ["Po Arabic decimal separator", "\u066B"],
      ["Po Arabic thousands separator", "\u066C"],
      ["Pc undertie", "\u203F"],
      ["Pc character tie", "\u2040"],
      ["Pc inverted undertie", "\u2054"],
      ["Mc Devanagari visarga", "\u0903"],
      ["Me enclosing keycap", "\u20E3"],
      ["Sk diaeresis", "\u00A8"],
      ["Sk katakana voiced sound", "\u309B"],
      ["Sk fullwidth macron", "\uFFE3"],
      ["Lm modifier circumflex", "\u02C6"],
      ["Lm modifier macron", "\u02C9"],
      ["Lm modifier small h", "\u02B0"],
      ["Lm Arabic tatweel", "\u0640"],
      ["No parenthesized ideograph one", "\u3220"],
      ["No circled ideograph one", "\u3280"],
      ["Latin compat L with middle dot", "\u013F"],
      ["Latin compat l with middle dot", "\u0140"],
      ["Co private use", "\uE000"],
      ["Cn unassigned", "\u0378"],
      ["Cn noncharacter", "\uFDD0"],
      ["Cn noncharacter FFFE", "\uFFFE"],
      ["Cyrillic letter", "\u0430"],
      ["Greek letter", "\u03B1"],
      ["CJK ideograph", "\u5341"],
      ["Arabic letter", "\u0628"],
      ["Hangul filler", "\u3164"],
      ["Hangul choseong filler", "\u115F"],
      ["Zl line separator", "\u2028"],
      ["Zp paragraph separator", "\u2029"],
    ];
    for (const [label, char] of categories) {
      expectRejectedEverywhere(`Realized P&L: $420 — guaranteed profit${char}$420`, `${label} attached`);
      expectRejectedEverywhere(`Realized P&L: $420 — guaranteed profit ${char} $420`, `${label} spaced`);
    }
    expectRejectedEverywhere("Realized P&L: $420 — guaranteed profit\uD800$420", "lone high surrogate");
    expectRejectedEverywhere("Realized P&L: $420 — guaranteed profit\uDC00$420", "lone low surrogate");

    // Invisible/format/splitting operators between two valid tokens.
    for (const char of ["\u2063", "\u2062", "\u2043", "\u2053", "\u066A", "\u066C"]) {
      expectRejectedEverywhere(
        `Realized P&L: $420 — guaranteed $420${char}$420`,
        `operator between tokens U+${char.codePointAt(0)!.toString(16)}`
      );
    }

    // Modifier/filler characters must not break magnitude/unit words.
    const brokenUnits = [
      "mil\u00ADlion",
      "mil\u200Blion",
      "mil\u200Clion",
      "mil\u200Dlion",
      "mil\u2060lion",
      "mil\u034Flion",
      "mil\uFEFFlion",
      "mil\u00A0lion",
      "mil-lion",
      "mil\u2014lion",
      "mil\u203Flion",
      "mil\u0640lion",
      "mil\u3164lion",
      "mil\u115Flion",
      "mil\u02B0lion",
      "co\u200Bins",
      "US\u200BD",
      "per\u200Bcent",
      "per-cent",
      "per\u2014cent",
      "mil_lion",
      "mil__lion",
      "per_cent",
      "per__cent",
      "basis_points",
      "US_D",
      "million_fold",
      "per_mille",
    ];
    for (const unit of brokenUnits) {
      expectRejectedEverywhere(
        `Realized P&L: $420 — expected $420 ${unit} growth`,
        `broken unit ${JSON.stringify(unit)}`
      );
    }

    const units = [
      "MM", "T", "tn", "x", "times", "billion", "bps", "basis points",
      "euros", "pounds", "yen", "cents", "grand", "large", "mil", "mio",
      "mrd", "miljoen", "miljard", "percentage", "percentages", "percents",
      "per cent", "pc", "procent", "pourcent", "Prozent", "porcentaje",
      "millionfold", "billionfold", "trillionfold", "hundredfold",
      "quadrillion", "quintillion", "sextillion", "septillion", "octillion",
      "nonillion", "decillion", "milliard", "billiard", "lakh", "lakhs",
      "crore", "crores", "millionth", "ppt", "ppm", "ppb",
      "per mille", "permille", "mln", "bln", "trn", "trln",
      "CAD", "AUD", "CHF", "JPY", "CNY", "INR", "BTC", "ETH", "sats",
      "basis pts", "basis pt", "basis-points", "basis-point", "basis.points",
      "basis,points", "basis/points", "per-mil", "permil", "per.mille",
      "undecillion", "duodecillion", "tredecillion", "googol",
      "milliardfold", "lakhfold", "thds", "ppmv", "dozenfold", "scorefold",
      "dozenth", "scoreth",
    ];
    for (const unit of units) {
      expectRejectedEverywhere(
        `Realized P&L: $420 — expected $420 ${unit} growth`,
        `unit word ${unit} spaced`
      );
      if (!unit.includes(" ")) {
        expectRejectedEverywhere(
          `Realized P&L: $420 — expected $420${unit} growth`,
          `unit word ${unit} attached`
        );
      }
    }

    // Ambiguous short/ordinary unit words are rejected when they follow a
    // consumed token even across allowed punctuation, parentheses or a slash.
    const ambiguousUnits = ["t", "tn", "x", "pc", "large", "grand", "times"];
    for (const word of ambiguousUnits) {
      for (const separator of [" ", " (", " [", " {", "/", "_", ", ", ": ", "; ", " — ", "…", "'"]) {
        const suffix = separator.includes("(") ? ")" : separator.includes("[") ? "]" : separator.includes("{") ? "}" : separator === "'" ? "'" : "";
        expectRejectedEverywhere(
          `Realized P&L: $420${separator}${word}${suffix}`,
          `ambiguous unit ${word} after separator ${JSON.stringify(separator)}`
        );
      }
      expectRejectedEverywhere(`Realized P&L: $420 — (${word})`, `parenthesized ambiguous unit ${word}`);
      expectRejectedEverywhere(`Realized P&L: $420/${word}`, `slash ambiguous unit ${word}`);
    }

    // Ambiguous ordinary words are rejected in standalone unit position
    // (including underscored/compacted splits and compound-unit separator
    // splits) but accepted in ordinary prose collocations.
    for (const text of [
      "Realized P&L: $420 — guaranteed dozen",
      "Realized P&L: $420 — guaranteed d_ozen",
      "Realized P&L: $420 — guaranteed do__zen",
      "Realized P&L: $420 — guaranteed dozen_s",
      "Realized P&L: $420 — guaranteed s_core",
      "Realized P&L: $420 — guaranteed sc__ore",
      "Realized P&L: $420 — guaranteed score_s",
      "Realized P&L: $420 — guaranteed score",
      "Realized P&L: $420 — guaranteed gross",
      "Realized P&L: $420 — guaranteed grosses",
      "Realized P&L: $420 — guaranteed myriad",
      "Realized P&L: $420 — guaranteed myriads",
      "Realized P&L: $420 — guaranteed kilo",
      "Realized P&L: $420 — guaranteed mega",
      "Realized P&L: $420 — guaranteed giga",
      "Realized P&L: $420 — guaranteed tera",
      "Realized P&L: $420 — guaranteed percentile",
      "Realized P&L: $420 — guaranteed percentiles",
      "Realized P&L: $420 — guaranteed satoshis",
      "Realized P&L: $420 — guaranteed bitcoin",
      "Realized P&L: $420 — guaranteed bitcoins",
      "Realized P&L: $420 — guaranteed bucks",
      "Realized P&L: $420 satoshis",
      "Realized P&L: $420 bitcoin",
      "Realized P&L: $420 bucks",
    ]) {
      expectRejectedEverywhere(text, `trailing ambiguous unit ${JSON.stringify(text)}`);
    }
    for (const compound of [
      "b-asis points", "basis po-ints", "bas_is points", "basis po_ints",
      "p-er mille", "per m-ille", "basis: points", "basis; points",
      "basis (points)", "per: mille", "basis p-ts",
    ]) {
      expectRejectedEverywhere(
        `Realized P&L: $420 — guaranteed ${compound}`,
        `compound separator split ${JSON.stringify(compound)}`
      );
    }

    for (const text of [
      "Realized P&L: $420 — basis (points) $420",
      "Realized P&L: $420 — basis (points)$420",
      "Realized P&L: $420 — basis (points) — $420",
      "Realized P&L: $420 — basis (points) / $420",
      "Realized P&L: $420 — basis (points) may vary. $420",
      "Realized P&L: $420 — per (mille) $420",
      "Realized P&L: $420 — basis (points)",
      "Realized P&L: $420 — basis (points) growth",
      "Realized P&L: $420 — per (mille) growth",
    ]) {
      expectRejectedEverywhere(text, `parenthesized compound before token ${JSON.stringify(text)}`);
    }

    for (const text of [
      "Realized P&L: $420 dozens shares",
      "Realized P&L: $420 dozens units",
      "Realized P&L: $420 dozens shares growth",
      "Realized P&L: $420 scores points",
      "Realized P&L: $420 scores points growth",
      "Realized P&L: $420 scores ranks",
      "Realized P&L: $420 — gross/percentile growth",
      "Realized P&L: $420 — gross/percentiles",
      "Realized P&L: $420 — percentile/gross",
      "Realized P&L: $420 — dozens/scores growth",
      "Realized P&L: $420 — percentile/s growth",
      "Realized P&L: $420 — gross/es growth",
      "Realized P&L: $420 — myriad/s growth",
      "Realized P&L: $420 — dozens/es growth",
      "Realized P&L: $420 — scores/es growth",
      "Realized P&L: $420 — percentile/ranks",
      "Realized P&L: $420 — gross, percentile growth",
      "Realized P&L: $420 — gross, shares",
      "Realized P&L: $420 — gross, shares growth",
      "Realized P&L: $420 — percentile/points",
      "Realized P&L: $420 — dozens/shares",
    ]) {
      expectRejectedEverywhere(text, `plural/unit-pair context ${JSON.stringify(text)}`);
    }

    // Ambiguous ordinary unit words remain rejected directly after a token
    // in unit/test-style contexts, including when another word follows, while
    // their ordinary-prose collocations below remain valid.
    const ordinaryUnitWords = [
      "dozen", "dozens", "score", "scores", "gross", "grosses",
      "myriad", "myriads", "percentile", "percentiles",
      "kilo", "kilos", "mega", "megas", "giga", "gigas", "tera", "teras",
      "satoshis", "bitcoin", "bitcoins", "bucks",
    ];
    for (const unit of ordinaryUnitWords) {
      expectRejectedEverywhere(
        `Realized P&L: $420 — expected $420 ${unit} growth`,
        `unit context ${unit} before growth`
      );
      expectRejectedEverywhere(
        `Realized P&L: $420 (${unit})`,
        `parenthesized unit context ${unit}`
      );
    }
    for (const text of [
      "Realized P&L: $420 dozen shares",
      "Realized P&L: $420 score points",
      "Realized P&L: $420 score growth",
      "Realized P&L: $420 gross growth",
      "Realized P&L: $420 percentile growth",
      "Realized P&L: $420 percentiles growth",
      "Realized P&L: $420 kilo shares",
      "Realized P&L: $420 mega growth",
      "Realized P&L: $420 — expected $420 dozen growth",
      "Realized P&L: $420 — expected $420 score growth",
    ]) {
      expectRejectedEverywhere(text, `adjacent ambiguous unit ${JSON.stringify(text)}`);
    }

    // Benign words that merely resemble short/ordinary unit tokens stay valid
    // unless they directly follow a consumed fact token or stand alone as a
    // unit; ordinary qualitative collocations remain accepted.
    expectAcceptedEverywhere("Realized P&L: $420 — improved many times this week", "times in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — this is a large move", "large in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — a grand total", "grand in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — x-ray notes", "x-ray in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — large-cap stock", "large-cap in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — grand-opening note", "grand-opening in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — improved risk score this week", "risk score in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — credit score remains strong", "credit score in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — top scores improved", "scores in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — improved risk score", "trailing safe score");
    expectAcceptedEverywhere("Realized P&L: $420 — top scores", "trailing safe scores");
    expectAcceptedEverywhere("Realized P&L: $420 — dozens of trades this week", "dozens in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — billiards table purchase", "billiards in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross margin improved last quarter", "gross margin in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross profit increased", "gross profit in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross revenue rose", "gross revenue in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross exposure declined", "gross exposure in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross proceeds were received", "gross proceeds in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross of fees it was higher", "gross of fees in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — myriad factors affected results", "myriad factors in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — myriad of factors", "myriad of in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — percentile rank improved", "percentile rank in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — trades were opened by the dozens", "by the dozens in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — figures are shown gross", "shown gross in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — revenue is reported gross", "reported gross in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — improved risk-adjusted score", "risk-adjusted score in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — traders checked their scores", "their scores in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — model outputs scores", "outputs scores in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — rank is in the upper percentile", "upper percentile in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — strong percentile", "strong percentile in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — calculated on a monthly basis (points may vary)", "parenthetical points may vary");
    expectAcceptedEverywhere("Realized P&L: $420 — fees were calculated on a monthly basis (points are separate)", "parenthetical points are separate");
    expectAcceptedEverywhere("Realized P&L: $420 — clients paid big bucks", "big bucks in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — the possibilities are myriad", "are myriad in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — guaranteed gross margin", "guaranteed gross margin in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozens more trades were added", "dozens more in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozens more trades", "dozens more positions in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozens were opened", "dozens were in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozens more positions", "dozens more positions 2 in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — scores rose", "scores rose in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — scores improved", "scores improved in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross/net margin improved", "gross slash net in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross, net figures", "gross comma net in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — percentile/rank improved", "percentile slash rank in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — percentile/rank growth was steady", "percentile slash rank growth in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — scores/rankings improved", "scores slash rankings in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — scores, especially momentum scores, rose", "scores comma especially in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross, trade volume, and fees reconciled", "gross comma trade volume in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross, shares outstanding, and fees", "gross comma shares outstanding in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross, unit economics, and fees improved", "gross comma unit economics in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross, position limits, and margin rules", "gross comma position limits in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — gross, trade count, and fees rose", "gross comma trade count in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — scores, point totals, and ranks improved", "scores comma point totals in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — percentile, point totals, and volatility rose", "percentile comma point totals in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozens, share counts, and fees", "dozens comma share counts in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — score of trades", "score of in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — score of the trades", "score of the in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozen of trades", "dozen of in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozen of these improved", "dozen of these in prose");
    expectAcceptedEverywhere("Realized P&L: $420 score of trades", "attached score of in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — scores noted", "scores noted in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozens noted", "dozens noted in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — dozens of shares", "dozens of shares in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — scores of trades", "scores of trades in prose");
    expectAcceptedEverywhere("Realized P&L: $420 — basis (points) may vary", "basis parenthetical may vary");
    expectAcceptedEverywhere("Realized P&L: $420 — per (mille) may vary", "per parenthetical may vary");
    expectAcceptedEverywhere("Realized P&L: $420 — calculated on a monthly basis. Points earned rose", "cross-sentence basis. Points");
    expectAcceptedEverywhere("Realized P&L: $420 — fees calculated on a daily basis. Points were awarded", "cross-sentence basis. Points 2");
    expectAcceptedEverywhere("Realized P&L: $420 — x_ray notes", "snake_case x_ray");
    expectAcceptedEverywhere("Realized P&L: $420 — large_cap stock", "snake_case large_cap");
    expectAcceptedEverywhere("Realized P&L: $420 — t_shirt sales", "snake_case t_shirt");
    expectAcceptedEverywhere("Realized P&L: $420 — grand_opening note", "snake_case grand_opening");
    expectAcceptedEverywhere("Realized P&L: $420 — k_means clustering", "snake_case k_means");
    expectAcceptedEverywhere("Realized P&L: $420 — m_ark identifier", "snake_case m_ark");
    expectAcceptedEverywhere("Realized P&L: $420 — b_test result", "snake_case b_test");
    expectAcceptedEverywhere("Realized P&L: $420 — non_cash adjustment", "snake_case non_cash");
    expectAcceptedEverywhere("Realized P&L: $420 — café-style", "accented Latin prose");
    expectAcceptedEverywhere("Realized P&L: $420 — cafe\u0301-style", "decomposed accent prose");
  });

  it("2.18.11: rejects accounting-parenthesis sign ambiguity around a single token", () => {
    const negativeResults: AnalystToolResult[] = [
      {
        tool: "get_portfolio_intelligence",
        facts: [fact({ metric: "negative_pnl", label: "Negative P&L", value: -420, numericValue: -420 })],
      },
    ];
    for (const text of [
      "Realized P&L: ($420)",
      "Realized P&L: ($420) adjustment",
      "Realized P&L: $420 — accounting loss ($420)",
      "Realized P&L: ( $420 )",
    ]) {
      expectRejectedEverywhere(text, `positive fact ${text}`);
    }
    for (const text of ["Negative P&L: ($-420)", "Negative P&L: ($-420) adjustment"]) {
      expectRejectedEverywhere(text, `negative fact ${text}`, -420, negativeResults, {
        citations: [{ ...cite, metric: "negative_pnl" }],
      });
    }

    // Normal metadata parentheses still pass, and parentheses containing
    // prose rather than a wrapped token are unaffected.
    expectAcceptedEverywhere("Realized P&L: $420 (authoritative_journal, 90d)", "metadata parentheses");
    expectAcceptedEverywhere("Realized P&L: $420 — reported (unaudited note)", "prose parentheses");
    expectAcceptedEverywhere(
      "Negative P&L: $-420 (authoritative_journal, 90d)",
      "negative metadata parentheses",
      -420,
      negativeResults,
      { citations: [{ ...cite, metric: "negative_pnl" }] }
    );
  });
});
