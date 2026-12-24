/**
 * AI Trading Analyst — pure grounded synthesis and numeric validation (2.18.4).
 *
 * No wall-clock reads, no providers, no I/O. Claims are constructed ONLY from
 * structured facts returned by read-only analytics tools. Every numeric claim
 * is checked against the exact numeric value of a cited fact; ungrounded
 * numbers are never emitted. Insufficient data is stated explicitly as
 * `missing_information`, never filled with a guess or zero.
 */
import {
  AI_ANALYST_DISCLOSURES,
  ANALYST_EVIDENCE_CLASSES,
  type AnalystAnswer,
  type AnalystCitation,
  type AnalystClaim,
  type AnalystEvidenceClass,
} from "@tornscope/shared";

export interface AnalystFact {
  /** Canonical metric identifier (also used for citation matching). */
  metric: string;
  /** Human-readable metric label for the claim text. */
  label: string;
  value: number | string | null;
  /** Numeric value used for grounding; null for text/missing facts. */
  numericValue?: number | null;
  unit?: "money" | "pct" | "days" | "count" | "text";
  window: string;
  asOf: number;
  source: string;
  tool: string;
  evidenceClass: AnalystEvidenceClass;
}

export interface AnalystToolResult {
  tool: string;
  facts: AnalystFact[];
  notes?: string[];
}

export interface GroundingCheck {
  grounded: boolean;
  violations: string[];
}

const MAX_CLAIMS = 12;
const round2 = (v: number) => Math.round(v * 100) / 100;

export function formatFactValue(fact: AnalystFact): string {
  if (fact.value == null) return "unknown (not invented)";
  if (fact.unit === "money") return `$${Number(fact.value).toLocaleString("en-US")}`;
  if (fact.unit === "pct") return `${Number(fact.value) > 0 ? "+" : ""}${round2(Number(fact.value))}%`;
  if (fact.unit === "days") return `${round2(Number(fact.value))} day(s)`;
  if (fact.unit === "count") return `${Number(fact.value)}`;
  return String(fact.value);
}

export function factToCitation(fact: AnalystFact): AnalystCitation {
  return { metric: fact.metric, window: fact.window, asOf: fact.asOf, source: fact.source, tool: fact.tool };
}

/** Build a single grounded claim from one tool fact. */
export function claimFromFact(fact: AnalystFact): AnalystClaim {
  const numeric = fact.numericValue ?? (typeof fact.value === "number" ? fact.value : null);
  return {
    text: `${fact.label}: ${formatFactValue(fact)} (${fact.source}, ${fact.window})`,
    evidenceClass: fact.evidenceClass,
    citations: [factToCitation(fact)],
    numericValue: numeric,
  };
}

/** Explicit `missing_information` claim — used whenever evidence is absent. */
export function missingInformationClaim(reason: string, asOfSec: number, tool = "no_tool"): AnalystClaim {
  return {
    text: `Missing information: ${reason}. No value is estimated or substituted.`,
    evidenceClass: "missing_information",
    citations: [{ metric: "missing_information", window: "as_of", asOf: asOfSec, source: "none", tool }],
    numericValue: null,
  };
}

const MONEY_OR_PERCENT = /(?:[$]\s?[\d,]+(?:\.\d+)?|[-+]?\d+(?:\.\d+)?\s*%)/g;

/**
 * 2.18.5: full grounding contract. Every material claim must:
 *  - cite a real tool fact with matching tool, metric, window, asOf and source;
 *  - carry the exact evidenceClass of its cited fact (no estimate promotion);
 *  - have no conflicting citations;
 *  - have a numericValue that exactly matches a cited fact; and
 *  - contain NO currency or percentage statement in its prose that does not
 *    exactly correspond to a cited fact's formatted value.
 * A valid citation can never legitimize unrelated fabricated narrative.
 */
export function validateAnalystAnswer(
  claims: readonly AnalystClaim[],
  results: readonly AnalystToolResult[]
): GroundingCheck {
  const factIndex = new Map<string, AnalystFact[]>();
  for (const r of results) {
    for (const f of r.facts) {
      const key = `${r.tool}::${f.metric}`;
      const list = factIndex.get(key) ?? [];
      list.push(f);
      factIndex.set(key, list);
    }
  }
  const violations: string[] = [];
  for (const c of claims) {
    if (c.citations.length === 0) {
      violations.push("Claim has no citations");
      continue;
    }
    const matchedFacts: AnalystFact[] = [];
    for (const cite of c.citations) {
      // An explicit gap marker is not backed by a tool fact by design.
      if (c.evidenceClass === "missing_information" && cite.metric === "missing_information" && c.numericValue == null) continue;
      const matches = (factIndex.get(`${cite.tool}::${cite.metric}`) ?? []).filter(
        (f) => f.asOf === cite.asOf && f.window === cite.window && f.source === cite.source
      );
      if (matches.length === 0) {
        violations.push(`Unresolved citation: ${cite.tool}::${cite.metric}`);
      } else {
        matchedFacts.push(...matches);
      }
    }
    if (c.numericValue != null) {
      const grounded = matchedFacts.some((f) => {
        const n = f.numericValue ?? (typeof f.value === "number" ? f.value : null);
        return n != null && Math.abs(n - c.numericValue!) <= 1e-6;
      });
      if (!grounded) violations.push(`Ungrounded numeric claim: ${c.numericValue}`);
    }
    if (c.evidenceClass === "missing_information") {
      if (c.numericValue != null) violations.push("missing_information claim carries a numeric value");
    } else if (matchedFacts.length > 0) {
      // No evidence-class promotion: a claim may never be stronger than its fact.
      if (!matchedFacts.every((f) => f.evidenceClass === c.evidenceClass)) {
        violations.push(`Evidence class mismatch: ${c.evidenceClass}`);
      }
      // Multiple citations must agree on the underlying fact.
      const values = new Set(matchedFacts.map((f) => `${f.value}|${f.evidenceClass}|${f.source}`));
      if (values.size > 1) violations.push("Conflicting citations");
      // Strip the exact formatted value of each cited fact; any remaining
      // currency or percentage statement in the prose is unsupported.
      let prose = c.text;
      for (const f of matchedFacts) prose = prose.replaceAll(formatFactValue(f), "");
      if (MONEY_OR_PERCENT.test(prose)) violations.push("Unsupported numeric statement in claim text");
      MONEY_OR_PERCENT.lastIndex = 0;
    }
  }
  return { grounded: violations.length === 0, violations };
}

export interface SynthesizeInput {
  question: string;
  results: readonly AnalystToolResult[];
  asOfSec: number;
  mode: "deterministic" | "provider";
  providerModel?: string | null;
  /** Optional externally authored claims (provider mode); always validated. */
  providerClaims?: readonly AnalystClaim[];
}

/** Deterministic grounded answer; provider claims, if given, must pass the same validator. */
export function synthesizeAnalystAnswer(input: SynthesizeInput): AnalystAnswer {
  const { question, results, asOfSec, mode, providerModel = null } = input;
  const facts = results.flatMap((r) => r.facts);
  const claims: AnalystClaim[] = [];
  const evidenceCounts = Object.fromEntries(ANALYST_EVIDENCE_CLASSES.map((c) => [c, 0])) as Record<AnalystEvidenceClass, number>;

  const push = (claim: AnalystClaim) => {
    if (claims.length >= MAX_CLAIMS) return;
    claims.push(claim);
    evidenceCounts[claim.evidenceClass] += 1;
  };

  if (input.providerClaims && input.providerClaims.length > 0) {
    for (const c of input.providerClaims) push(c);
  } else {
    // Prefer question-relevant facts, then exact/calculated over estimates.
    const tokens = question.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    const score = (f: AnalystFact): number => {
      const hay = `${f.metric} ${f.label} ${f.tool} ${f.source}`.toLowerCase();
      return tokens.filter((t) => hay.includes(t)).length;
    };
    const rank: Record<AnalystEvidenceClass, number> = {
      verified_data: 0,
      calculated_metric: 1,
      historical_observation: 2,
      estimate: 3,
      inference: 4,
      missing_information: 5,
    };
    const sorted = [...facts].sort((a, b) =>
      score(b) - score(a) || rank[a.evidenceClass] - rank[b.evidenceClass] || a.metric.localeCompare(b.metric)
    );
    for (const f of sorted) {
      if (claims.length >= MAX_CLAIMS) break;
      if (f.value == null && f.evidenceClass !== "missing_information") {
        push(missingInformationClaim(`${f.label} is unavailable`, f.asOf, f.tool));
        continue;
      }
      push(claimFromFact(f));
    }
  }

  const factsWithData = facts.filter((f) => f.value != null);
  // Partial answers with explicit gaps are grounded `ok`; `insufficient_data`
  // means the tools returned no usable facts or claims at all.
  const insufficientData = factsWithData.length === 0 || claims.length === 0;
  if (insufficientData && !claims.some((c) => c.evidenceClass === "missing_information")) {
    push(missingInformationClaim("the read-only tools returned no usable observations for this question", asOfSec));
  }
  const check = validateAnalystAnswer(claims, results);
  if (!check.grounded && mode === "provider") {
    // Never propagate ungrounded provider claims: drop those claims and state a gap.
    const clean = claims.filter((c) => validateAnalystAnswer([c], results).grounded);
    claims.length = 0;
    for (const c of clean) push(c);
    push(missingInformationClaim("some provider output failed numeric grounding and was removed", asOfSec));
  }

  return {
    question,
    mode,
    providerModel: mode === "provider" ? providerModel : null,
    claims,
    evidenceCounts,
    insufficientData,
    toolsCalled: [...new Set(results.map((r) => r.tool))].sort(),
    asOfSec,
    disclosures: [...AI_ANALYST_DISCLOSURES],
    grounded: validateAnalystAnswer(claims, results).grounded,
  };
}
