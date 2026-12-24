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
