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
  type AnalystProviderFallbackReason,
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

// 2.18.8: after stripping exact cited fact tokens and explicitly allowlisted
// metric identifiers, ANY remaining Unicode decimal digit, currency/percent
// marker or scale/unit word is unsupported prose. This closes digit runs
// hidden after letters/underscores (`profit99999`, `USD99999`, `_99999`),
// scientific notation (`$420e9`), and magnitude-scaled values (`$420 million`)
// regardless of token boundary or Unicode digit system.
// 2.18.10: NFKC-normalize both prose and allowed tokens before matching so
// compatibility forms (superscript/small/fullwidth signs and digits) collapse
// onto canonical characters. Residual prose is then token-boundary checked for
// ANY Unicode number, currency/percent symbol, sign/dash variant, math/modifier
// symbol or unit word.
const NUMERIC_MARKER = /[\p{N}\p{Sc}%‰‱]/u;
// After stripping cited tokens, the ONLY permitted dash-like characters are an
// ASCII hyphen strictly between two letters (`non-cash`) and the typographic em
// dash as prose punctuation. Every remaining symbol (`\p{S}` — includes ASCII
// and Unicode plus/minus, `±`, `∓`, heavy signs, `^`, `~`, `<`, `>`, `=`,
// `×`, `÷`, `√`, arrows and modifier/letterlike signs) and every remaining dash
// (`\p{Pd}` — includes en/em/typographic/fullwidth dashes and hyphens) is
// rejected. This closes attached, whitespace-separated and arbitrary Unicode
// operator variants without enumerating every code point.
const UNSUPPORTED_SYMBOL_OR_DASH = /[\p{S}\p{Pd}]/u;
const WORD_INTERNAL_HYPHEN = /(?<=\p{L})-(?=\p{L})/gu;
const PROSE_EM_DASH = /\u2014/g;
// Tokens are stripped only when bounded on both sides by characters that are
// NOT letters/numbers/combining marks/underscores/symbols/dashes. An attached
// or symbol-adjacent token therefore stays in place and is rejected by the
// numeric-marker/symbol checks instead of legitimizing the surrounding prose.
const TOKEN_BOUNDARY_BLOCK = "\\p{L}\\p{N}\\p{M}_\\p{S}\\p{Pd}";
const MAGNITUDE_OR_UNIT = /\b(?:(?:thousand|million|billion|trillion|hundred)s?|bn|mn|k|m|b|usd|eur|gbp|coins?|dollars?|percent|pct)\b/iu;

function normalizeValidationText(value: string): string {
  return value.normalize("NFKC");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strip exact allowlisted tokens only when they stand as whole tokens, after
 * NFKC normalization. A token directly adjacent to a letter/digit/combining
 * mark/underscore, OR directly adjacent to any symbol/dash character, is NOT
 * stripped: token stripping can then never legitimize a signed or attached
 * numeric expression (e.g. `-$420`, `profit-$420`, `⁺$420`, `profit^$420`).
 * The unstripped digits/currency/sign/symbol are rejected by residual checks.
 */
function stripAllowedTokens(prose: string, tokens: readonly string[]): string {
  let out = normalizeValidationText(prose);
  const unique = [
    ...new Set(
      tokens
        .map((token) => normalizeValidationText(token))
        .filter((token) => token.length > 0)
    ),
  ].sort((a, b) => b.length - a.length);
  for (const token of unique) {
    const bounded = new RegExp(
      `(?<![${TOKEN_BOUNDARY_BLOCK}])${escapeRegExp(token)}(?![${TOKEN_BOUNDARY_BLOCK}])`,
      "gu"
    );
    out = out.replace(bounded, " ");
  }
  return out;
}

function stripAllowedFactTokens(prose: string, fact: AnalystFact): string {
  return stripAllowedTokens(prose, [
    formatFactValue(fact),
    fact.label,
    fact.source,
    fact.window,
    fact.tool,
    fact.metric,
  ]);
}

function hasUnsupportedNumericStatement(prose: string): boolean {
  // 2.18.6/2.18.8/2.18.9/2.18.10: full residual-prose check after exact token
  // stripping. NFKC normalization plus a single structured scan rejects:
  // any Unicode number/currency/percent character, magnitude/unit suffix
  // words, and every symbol or dash outside a word-internal ASCII hyphen or
  // the em-dash punctuation character. This closes attached/Unicode sign and
  // operator forms (`profit-$420`, `⁺$420`, `‐$420`, `–$420`, `±$420`,
  // `profit^$420`, `profit➖$420`) without weakening valid exact cited facts,
  // percentages, decimals, gap prose or metric IDs.
  const normalized = normalizeValidationText(prose);
  if (MAGNITUDE_OR_UNIT.test(normalized)) return true;
  if (NUMERIC_MARKER.test(normalized)) return true;
  const withoutAllowedDashes = normalized.replace(WORD_INTERNAL_HYPHEN, " ").replace(PROSE_EM_DASH, " ");
  return UNSUPPORTED_SYMBOL_OR_DASH.test(withoutAllowedDashes);
}

/**
 * 2.18.6: full grounding contract. Every material claim must:
 *  - cite a real tool fact with matching tool, metric, window, asOf and source;
 *  - carry the exact evidenceClass of its cited fact (no estimate promotion);
 *  - have no conflicting citations;
 *  - have a numericValue that exactly matches a cited fact;
 *  - contain NO currency, percentage or bare numeric statement in its prose
 *    that is not part of a cited fact's own label/value/citation metadata
 *    (validated for missing_information claims too); and
 *  - use the synthetic `missing_information` citation only on a canonical
 *    missing_information gap claim with a null numeric value.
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
  // Explicit allowlist for gap prose: only exact metric identifiers returned
  // by the trusted read-only tools may contain digits (e.g.
  // `item_123_market_price`). Arbitrary digit-bearing text remains rejected.
  const knownMetricIdentifiers = [...new Set([...factIndex.values()].flat().map((f) => f.metric))];
  const violations: string[] = [];
  for (const c of claims) {
    if (c.citations.length === 0) {
      violations.push("Claim has no citations");
      continue;
    }
    const matchedFacts: AnalystFact[] = [];
    let syntheticGapCitation = false;
    for (const cite of c.citations) {
      // An explicit gap marker is not backed by a tool fact by design, but it
      // is only valid on a canonical missing_information claim with null
      // numericValue. It can never self-cite a numeric or non-gap claim.
      if (cite.metric === "missing_information") {
        if (
          c.evidenceClass !== "missing_information" ||
          c.numericValue != null ||
          cite.window !== "as_of" ||
          cite.source !== "none" ||
          cite.tool.length === 0
        ) {
          violations.push(`Invalid missing_information citation: ${cite.tool}::${cite.metric}`);
        } else {
          syntheticGapCitation = true;
        }
        continue;
      }
      const matches = (factIndex.get(`${cite.tool}::${cite.metric}`) ?? []).filter(
        (f) => f.asOf === cite.asOf && f.window === cite.window && f.source === cite.source
      );
      if (matches.length === 0) {
        violations.push(`Unresolved citation: ${cite.tool}::${cite.metric}`);
      } else {
        matchedFacts.push(...matches);
      }
    }
    if (syntheticGapCitation && (c.citations.length > 1 || matchedFacts.length > 0)) {
      violations.push("Invalid missing_information citation: must not be combined with other citations");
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
      if (matchedFacts.length > 0) {
        // A gap claim may only cite facts that themselves carry the gap class.
        if (!matchedFacts.every((f) => f.evidenceClass === "missing_information")) {
          violations.push(`Evidence class mismatch: ${c.evidenceClass}`);
        }
        const values = new Set(matchedFacts.map((f) => `${f.value}|${f.evidenceClass}|${f.source}`));
        if (values.size > 1) violations.push("Conflicting citations");
      }
      // Prose is validated for missing_information claims too (both cited
      // missing facts and the synthetic gap marker).
      let prose = c.text;
      if (matchedFacts.length > 0) {
        for (const f of matchedFacts) prose = stripAllowedFactTokens(prose, f);
      } else if (syntheticGapCitation) {
        const prefix = "Missing information: ";
        const suffix = ". No value is estimated or substituted.";
        if (!prose.startsWith(prefix) || !prose.endsWith(suffix) || prose.length <= prefix.length + suffix.length) {
          violations.push("Malformed missing_information claim text");
        } else {
          prose = prose.slice(prefix.length, prose.length - suffix.length);
        }
      }
      if (matchedFacts.length === 0 && syntheticGapCitation) {
        prose = stripAllowedTokens(prose, knownMetricIdentifiers);
      }
      if (hasUnsupportedNumericStatement(prose)) violations.push("Unsupported numeric statement in claim text");
    } else if (matchedFacts.length > 0) {
      // No evidence-class promotion: a claim may never be stronger than its fact.
      if (!matchedFacts.every((f) => f.evidenceClass === c.evidenceClass)) {
        violations.push(`Evidence class mismatch: ${c.evidenceClass}`);
      }
      // Multiple citations must agree on the underlying fact.
      const values = new Set(matchedFacts.map((f) => `${f.value}|${f.evidenceClass}|${f.source}`));
      if (values.size > 1) violations.push("Conflicting citations");
      // Strip each cited fact's own label/value/citation metadata; any
      // remaining currency, percentage or bare numeric statement is unsupported.
      let prose = c.text;
      for (const f of matchedFacts) prose = stripAllowedFactTokens(prose, f);
      if (hasUnsupportedNumericStatement(prose)) violations.push("Unsupported numeric statement in claim text");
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
  /**
   * 2.18.7: explicit fallback reason when the caller already fell back from a
   * provider failure/empty/rejected response to deterministic synthesis.
   */
  providerFallbackReason?: AnalystProviderFallbackReason | null;
}

const FALLBACK_DISCLOSURES: Record<AnalystProviderFallbackReason, string> = {
  provider_error: "Provider unavailable or returned invalid output — deterministic grounded answer returned instead (providerFallback=true).",
  empty_claims: "Provider returned no claims — deterministic grounded answer returned instead (providerFallback=true).",
  rejected_claims: "Provider claims were all rejected by grounding validation — deterministic grounded answer returned instead (providerFallback=true).",
};

/** Deterministic grounded answer; provider claims, if given, must pass the same validator. */
export function synthesizeAnalystAnswer(input: SynthesizeInput): AnalystAnswer {
  const { question, results, asOfSec } = input;
  const facts = results.flatMap((r) => r.facts);
  const claims: AnalystClaim[] = [];

  const push = (claim: AnalystClaim) => {
    if (claims.length >= MAX_CLAIMS) return;
    claims.push(claim);
  };

  const pushDeterministicClaims = () => {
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
        push(missingInformationClaim(`${f.metric} is unavailable`, f.asOf, f.tool));
        continue;
      }
      push(claimFromFact(f));
    }
  };

  let providerClaimsRetained = false;
  let providerFallback = false;
  let providerFallbackReason: AnalystProviderFallbackReason | null = input.providerFallbackReason ?? null;
  if (input.mode === "provider") {
    const attempted = input.providerClaims ?? [];
    const valid = attempted.filter((c) => validateAnalystAnswer([c], results).grounded);
    if (valid.length > 0) {
      providerClaimsRetained = true;
      for (const c of valid) push(c);
      if (valid.length < attempted.length) {
        push(missingInformationClaim("some provider output failed numeric grounding and was removed", asOfSec));
      }
    } else {
      // 2.18.7: empty or fully rejected provider claims are a deterministic
      // fallback, never mode "provider".
      providerFallback = true;
      providerFallbackReason = attempted.length > 0 ? "rejected_claims" : (providerFallbackReason ?? "empty_claims");
      pushDeterministicClaims();
      if (attempted.length > 0) {
        push(missingInformationClaim("some provider output failed numeric grounding and was removed", asOfSec));
      }
    }
  } else {
    providerFallback = input.providerFallbackReason != null;
    pushDeterministicClaims();
  }

  const factsWithData = facts.filter((f) => f.value != null);
  // Partial answers with explicit gaps are grounded `ok`; `insufficient_data`
  // means the tools returned no usable facts or claims at all.
  const insufficientData = factsWithData.length === 0 || claims.length === 0;
  if (insufficientData && !claims.some((c) => c.evidenceClass === "missing_information")) {
    push(missingInformationClaim("the read-only tools returned no usable observations for this question", asOfSec));
  }

  // 2.18.6: counts always describe the FINAL retained claims after cleanup.
  const evidenceCounts = Object.fromEntries(
    ANALYST_EVIDENCE_CLASSES.map((c) => [c, claims.filter((claim) => claim.evidenceClass === c).length])
  ) as Record<AnalystEvidenceClass, number>;

  const effectiveMode: "deterministic" | "provider" = providerClaimsRetained ? "provider" : "deterministic";
  return {
    question,
    mode: effectiveMode,
    providerModel: effectiveMode === "provider" ? (input.providerModel ?? null) : null,
    claims,
    evidenceCounts,
    insufficientData,
    toolsCalled: [...new Set(results.map((r) => r.tool))].sort(),
    asOfSec,
    providerFallback,
    providerFallbackReason: providerFallback ? providerFallbackReason : null,
    disclosures: [
      ...AI_ANALYST_DISCLOSURES,
      ...(providerFallback && providerFallbackReason ? [FALLBACK_DISCLOSURES[providerFallbackReason]] : []),
    ],
    grounded: validateAnalystAnswer(claims, results).grounded,
  };
}
