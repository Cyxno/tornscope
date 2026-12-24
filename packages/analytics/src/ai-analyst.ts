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
//
// 2.18.11: Unicode categories alone (2.18.8's `\p{N}`, 2.18.10's `\p{S}` /
// `\p{Pd}`) are not a sufficient contract. NFKC can collapse a Roman/Hangzhou
// numeral (`\p{Nl}`), currency sign (`\p{Sc}`) or modifier symbol into letters
// or space+combining mark, while Po/Sk/Cf/Mn characters are outside those
// classes entirely. Validation therefore uses an explicit residual-prose
// contract on BOTH the raw and NFKC-normalized text, with token stripping
// mapped back to raw graphemes:
//  - invisible/control/format/private/unknown (`\p{C}`) characters are never
//    allowed anywhere, including inside a supposedly matching token;
//  - an exact allowlisted token may be consumed in an NFKC-compatible form
//    only when the whole normalized grapheme span equals the normalized token
//    and token boundaries are safe;
//  - every non-token code point must be a Unicode letter, explicit harmless
//    prose punctuation/whitespace, or an explicitly positioned dash;
//  - residual numbers/symbols/marks are rejected in their raw form (so a
//    compatibility character cannot normalize into innocent-looking letters),
//    and the normalized residual is checked again;
//  - dashes are allowed only word-internally (`non-cash`, `non‑cash`,
//    `non–cash`), as a spaced em/en-dash between content, or as an em-dash
//    separating a cited token from an adjacent word (`$420—non-cash`,
//    `adjustment—$420`). Trailing, leading, token-to-token and sign-like
//    dash placements remain rejected.
// Private-use sentinel kept by validation itself; raw input may never contain
// \p{C} (including private-use characters), so it cannot be smuggled in.
const TOKEN_PLACEHOLDER = "\uE000";
const NUMERIC_MARKER = /[\p{N}\p{Sc}%‰‱]/u;
// 2.18.11: residual prose is deliberately limited to ordinary Latin-script
// letter forms, not every Unicode letter. Non-Latin Lo fillers (Hangul
// fillers/CJK), Lm modifier operators (U+02C6, tatweel) and compatibility
// letters were able to break the magnitude/unit word scan or masquerade as
// operators. Exact cited tokens still accept their own NFKC-compatible forms.
const MAGNITUDE_OR_UNIT =
  /\b(?:(?:thousand|million|billion|trillion|quadrillion|quintillion|sextillion|septillion|octillion|nonillion|decillion|undecillion|duodecillion|tredecillion|hundred)(?:s|fold|folds|th|ths)?|milliard(?:s|fold|folds)?|billiard(?!s)|mln|bln|trn|trln|bn|mn|mm|mmm|k|m|b|mil|mio|mrd|miljoen|miljard|usd|eur|gbp|cad|aud|chf|jpy|cny|inr|btc|eth|sats|permil(?:le)?|euros?|pounds?|yen|cents?|coins?|dollars?|percent(?:s|age|ages)?|pct|bps?|thds?|ppm|ppmv|ppb|ppt|procent|pourcent|prozent|porcentaje|lakh(?:s|fold|folds)?|crore(?:s|fold|folds)?|dozen(?:fold|folds|th|ths)|score(?:fold|folds|th|ths)|googol(?:s)?)\b/iu;
// Multi-word scale/ratio units may be written with whitespace, underscores,
// hyphens or punctuation in between (`basis points`, `basis_points`,
// `basis-points`, `basis.pts`, `basis: points`, `basis (points)`, `per cent`,
// `per-mille`, ...). A period is only a separator when not followed by
// whitespace, so cross-sentence `basis. Points` is not treated as a unit.
// Parentheses are only accepted when they wrap the unit word itself
// (`basis (points)`), not ordinary prose such as `basis (points may vary)`;
// a parenthesized unit is rejected when clause-final/punctuated, followed by
// `growth`, or followed later by another consumed token.
const COMPOUND_MAGNITUDE_OR_UNIT = new RegExp(
  `\\b(?:basis(?:[\\s_\\p{Pd},:;/]|\\.(?!\\s))*(?:` +
    `\\(\\s*(?:points?|pts?)\\s*\\)(?=\\s*(?:$|[.,;:!?…'"“”‘’()[\\]{}${TOKEN_PLACEHOLDER}/\\p{Pd}]|growth\\b))` +
    `|(?:points?|pts?)(?![\\p{L}\\p{N}\\p{M}_\\p{Pd}]))` +
  `|per(?:[\\s_\\p{Pd},:;/]|\\.(?!\\s))*(?:` +
    `\\(\\s*(?:cent|mille?)\\s*\\)(?=\\s*(?:$|[.,;:!?…'"“”‘’()[\\]{}${TOKEN_PLACEHOLDER}/\\p{Pd}]|growth\\b))` +
    `|(?:cent|mille?)(?![\\p{L}\\p{N}\\p{M}_\\p{Pd}])))`,
  "iu"
);
const PARENTHESIZED_COMPOUND_BEFORE_TOKEN = new RegExp(
  `\\b(?:basis(?:[\\s_\\p{Pd},:;/]|\\.(?!\\s))*\\(\\s*(?:points?|pts?)\\s*\\)` +
  `|per(?:[\\s_\\p{Pd},:;/]|\\.(?!\\s))*\\(\\s*(?:cent|mille?)\\s*\\))` +
  `(?=[\\s\\S]*${TOKEN_PLACEHOLDER})`,
  "iu"
);
// Ambiguous short/ordinary words are treated as units only when they follow a
// consumed fact token with no intervening letters/digits (`$420 x`,
// `$420 (grand)`, `$420/x`, `$420 — times`), never in harmless prose such as
// "at times", "a large move", "x-ray" or "large-cap". Words whose
// underscored/compact form is an ordinary word (`x_ray`, `large_cap`,
// `t_shirt`, `grand_opening`, ...) are checked on the original and
// underscore-removed forms only, not on an underscore-to-space expansion.
// `gross`, `myriad(s)` and `percentile(s)` are adjectives/nouns in ordinary
// finance prose (`gross margin`, `myriad factors`, `percentile rank`); they
// are rejected directly after a token only when standalone/punctuated or
// followed by `growth` (`$420 gross growth`, `$420 percentile growth`).
// Multi-word unit nouns and suffixes that remain unit context after an
// ordinary ambiguous word (`dozen shares`, `gross/percentile`, `scores/es`).
const ADJACENT_UNIT_NOUNS =
  "shares?|units?|points?|ranks|contracts?|lots?|trades?|positions?|dollars?|euros?|pounds?|yen|cents?|coins?|bitcoins?|satoshis?|sats|usd|eur|gbp|percent(?:s|age|ages)?|pct|bps?";
const ADJACENT_UNIT_PAIR_WORDS =
  "s|es|growth|gross(?:es)?|myriads?|percentiles?|dozens?|scores?|kilos?|megas?|gigas?|teras?|bucks";
const ADJACENT_CLAUSE_END = `[.;:!?…'"“”‘’()[\\]{}]`;
// After a comma/slash, a listed/suffix unit word is always unit context
// (`gross/percentile`, `percentile/s growth`), while a unit noun is only unit
// context when it ends the list item (`gross, shares`, `percentile/points`);
// a multi-word finance phrase (`gross, trade volume, and fees`, `scores,
// point totals, and ranks`) remains ordinary prose.
const ADJACENT_UNIT_AFTER_SEPARATOR =
  `(?:$|${ADJACENT_CLAUSE_END}|(?:${ADJACENT_UNIT_PAIR_WORDS})\\b|(?:${ADJACENT_UNIT_NOUNS})\\b(?=\\s*(?:$|${ADJACENT_CLAUSE_END}|[,/]|growth\\b)))`;
const ADJACENT_AMBIGUOUS_UNIT = new RegExp(
  `${TOKEN_PLACEHOLDER}(?:(?!${TOKEN_PLACEHOLDER})[^\\p{L}\\p{N}])*?(?:` +
    `(?:t|tn|x|pc|large|grand|times|kilos?|megas?|gigas?|teras?|satoshis?|bitcoins?|bucks|grosses)(?![\\p{L}\\p{N}\\p{M}_\\p{Pd}])` +
    // Singular `dozen`/`score` are unit context directly after a token except
    // in the ordinary quantifier phrase `score of trades` / `dozen of ...`.
    `|(?:dozen|score)(?!\\s+of\\b)(?![\\p{L}\\p{N}\\p{M}_\\p{Pd}])` +
    // `gross`, `myriad(s)` and `percentile(s)` remain ordinary prose before
    // descriptive words (`gross margin`, `myriad factors`, `percentile rank`,
    // `gross/net margin`, `percentile/rank improved`) but are units when
    // clause-final/punctuated, before `growth`, or joined to a listed unit
    // word/suffix (`gross/percentile`, `percentile/s growth`).
    `|(?:gross|myriads?|percentiles?)(?![\\p{L}\\p{N}\\p{M}_\\p{Pd}])` +
      `(?=\\s*(?:$|${ADJACENT_CLAUSE_END}|growth\\b|[,/]\\s*${ADJACENT_UNIT_AFTER_SEPARATOR}))` +
    // Plural `dozens`/`scores` are ordinary quantifiers/plurals before verbs,
    // quantifiers or `of` (`dozens more`, `scores rose`, `scores of trades`),
    // but units when standalone, before `growth`, or before unit nouns/suffixes
    // (`dozens shares`, `scores points`, `dozens/scores growth`).
    `|(?:dozens|scores)(?![\\p{L}\\p{N}\\p{M}_\\p{Pd}])` +
      `(?=\\s*(?:$|${ADJACENT_CLAUSE_END}|growth\\b|(?:${ADJACENT_UNIT_NOUNS})\\b|[,/]\\s*${ADJACENT_UNIT_AFTER_SEPARATOR}))` +
  `)`,
  "iu"
);
// Non-adjacent ambiguous words in an explicitly hedged unit phrase
// (`... guaranteed dozen`, `... guaranteed d_ozen`, `... guaranteed gross`,
// `... guaranteed percentile (approx)`) are still unit context, while ordinary
// prose (`risk-adjusted score`, `checked their scores`, `by the dozens`,
// `figures are shown gross`, `possibilities are myriad`) remains accepted.
const GUARANTEED_AMBIGUOUS_UNIT =
  /\b(?:guaranteed|approximately|approx|roughly|nearly|almost)[^\p{L}\p{N}]+(?:dozens?|scores?|gross(?:es)?|myriads?|percentiles?|kilos?|megas?|gigas?|teras?|satoshis?|bitcoins?|bucks)(?![\p{L}\p{N}\p{M}_\p{Pd}])(?=\s*(?:$|[.,;:!?…'"“”‘’()[\]{}\uE000/]|growth\b))/iu;
const WORD_INTERNAL_DASH = /(?<=\p{L})\p{Pd}(?=\p{L})/gu;
const TOKEN_BOUNDARY_BLOCK = /[\p{L}\p{N}\p{M}_\p{S}\p{Pd}]/u;
const UNICODE_CONTROL = /\p{C}/u;
const UNICODE_LATIN_LETTER = /^(?=\p{L})(?!\p{Lm})\p{Script=Latin}$/u;
const UNICODE_MARK = /^\p{M}$/u;
const UNICODE_NON_DECIMAL_NUMBER = /[\p{Nl}\p{No}]/u;
const PUNCTUATION_GLUED_TOKENS = new RegExp(`${TOKEN_PLACEHOLDER}\\p{P}+${TOKEN_PLACEHOLDER}`, "u");
const UNICODE_SPACE_SEPARATOR = /^\p{Zs}$/u;
const UNICODE_DASH = /^\p{Pd}$/u;
const EM_DASH = "\u2014";
const EN_DASH = "\u2013";
const ALLOWED_PROSE_PUNCTUATION = new Set([
  ".", ",", ";", ":", "!", "?", "(", ")", "[", "]", "{", "}", "'", "\"", "/", "\\", "&", "@", "#", "_",
  "\u2018", "\u2019", "\u201C", "\u201D", "\u2026",
]);
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface NormalizedGrapheme {
  raw: string;
  normalized: string;
  start: number;
  end: number;
}

interface ResidualProse {
  raw: string;
  normalized: string;
}

function normalizeValidationText(value: string): string {
  return value.normalize("NFKC");
}

function isUnicodeLetter(char: string): boolean {
  return char.length > 0 && UNICODE_LATIN_LETTER.test(char);
}

function isUnicodeWhitespace(char: string): boolean {
  return char === "\t" || char === "\n" || char === "\r" || (char.length > 0 && UNICODE_SPACE_SEPARATOR.test(char));
}

function isDashCharacter(char: string): boolean {
  return char === "-" || (char.length > 0 && UNICODE_DASH.test(char));
}

function containsForbiddenControlCharacter(value: string): boolean {
  for (const char of value) {
    if (UNICODE_CONTROL.test(char) && char !== "\t" && char !== "\n" && char !== "\r") return true;
  }
  return false;
}

function codePointBefore(value: string, index: number): string {
  if (index <= 0) return "";
  let cursor = index - 1;
  const low = value.charCodeAt(cursor);
  if (low >= 0xdc00 && low <= 0xdfff && cursor > 0) {
    const high = value.charCodeAt(cursor - 1);
    if (high >= 0xd800 && high <= 0xdbff) cursor -= 1;
  }
  const codePoint = value.codePointAt(cursor);
  return codePoint == null ? "" : String.fromCodePoint(codePoint);
}

function codePointAfter(value: string, index: number): string {
  if (index >= value.length) return "";
  const codePoint = value.codePointAt(index);
  return codePoint == null ? "" : String.fromCodePoint(codePoint);
}

function isAllowedTokenBoundary(char: string): boolean {
  // An em-dash adjacent to a token is kept for contextual validation below;
  // every other letter/number/mark/underscore/symbol/dash still blocks
  // stripping so signs/operators cannot legitimize a token.
  return char === "" || char === EM_DASH || !TOKEN_BOUNDARY_BLOCK.test(char);
}

/**
 * NFKC-normalize a claim while retaining a grapheme-level mapping back to the
 * raw source. If ICU composition would combine across grapheme boundaries
 * (so provenance cannot be mapped unambiguously), the claim is rejected by
 * the caller rather than validated on an ambiguous normalized string.
 */
function normalizeWithProvenance(value: string): { normalizedText: string; graphemes: NormalizedGrapheme[] } | null {
  const normalizedText = normalizeValidationText(value);
  const graphemes: NormalizedGrapheme[] = [];
  let built = "";
  for (const { segment } of GRAPHEME_SEGMENTER.segment(value)) {
    const normalized = normalizeValidationText(segment);
    // A character that disappears under NFKC could hide inside a token or
    // boundary; never accept such a unit.
    if (normalized.length === 0) return null;
    graphemes.push({ raw: segment, normalized, start: built.length, end: built.length + normalized.length });
    built += normalized;
  }
  if (built !== normalizedText) return null;
  return { normalizedText, graphemes };
}

/**
 * Strip exact allowlisted tokens from NFKC-normalized prose, returning both
 * the raw and normalized residual streams with a single placeholder per
 * consumed token. Tokens are consumed only at grapheme and safe-token
 * boundaries; attached signs/operators/numerals/letters keep the token in
 * place so residual validation rejects them.
 */
function stripAllowedTokensWithProvenance(prose: string, tokens: readonly string[]): ResidualProse | null {
  const parsed = normalizeWithProvenance(prose);
  if (!parsed) return null;
  const { normalizedText, graphemes } = parsed;
  const endToIndex = new Map(graphemes.map((grapheme, index) => [grapheme.end, index + 1]));
  const normalizedTokens = [
    ...new Set(
      tokens
        .map((token) => normalizeValidationText(token))
        .filter((token) => token.length > 0)
    ),
  ].sort((a, b) => b.length - a.length);

  let raw = "";
  let normalized = "";
  let index = 0;
  while (index < graphemes.length) {
    const grapheme = graphemes[index];
    if (!grapheme) break;
    let consumedTo: number | null = null;
    for (const token of normalizedTokens) {
      if (!normalizedText.startsWith(token, grapheme.start)) continue;
      const end = grapheme.start + token.length;
      const candidate = endToIndex.get(end);
      if (candidate === undefined) continue;
      const before = codePointBefore(normalizedText, grapheme.start);
      const after = codePointAfter(normalizedText, end);
      if (isAllowedTokenBoundary(before) && isAllowedTokenBoundary(after)) {
        // 2.18.11: NFKC compatibility digits such as superscripts/subscripts
        // (`$4²⁰`) or compatibility numerics must not be folded into an exact
        // ASCII value token; fullwidth ASCII forms remain accepted.
        const containsNonDecimalNumber = graphemes
          .slice(index, candidate)
          .some((grapheme) => UNICODE_NON_DECIMAL_NUMBER.test(grapheme.raw));
        if (containsNonDecimalNumber) continue;
        consumedTo = candidate;
        break;
      }
    }
    if (consumedTo !== null) {
      raw += TOKEN_PLACEHOLDER;
      normalized += TOKEN_PLACEHOLDER;
      index = consumedTo;
    } else {
      raw += grapheme.raw;
      normalized += grapheme.normalized;
      index += 1;
    }
  }
  return { raw, normalized };
}

function factAllowedTokens(fact: AnalystFact): string[] {
  return [
    formatFactValue(fact),
    fact.label,
    fact.source,
    fact.window,
    fact.tool,
    fact.metric,
  ];
}

function factsAllowedTokens(facts: readonly AnalystFact[]): string[] {
  return facts.flatMap(factAllowedTokens);
}

function isAllowedResidualCharacter(char: string): boolean {
  return (
    char === TOKEN_PLACEHOLDER ||
    isUnicodeLetter(char) ||
    isUnicodeWhitespace(char) ||
    ALLOWED_PROSE_PUNCTUATION.has(char) ||
    isDashCharacter(char)
  );
}

/**
 * Strict residual-prose check. No numeric/symbol/control character is allowed
 * outside exact consumed fact tokens. Dashes are contextual: word internal, a
 * spaced em/en-dash between content, or an em-dash directly between a cited
 * token and adjacent word/token. Magnitude/unit words remain rejected so an
 * exact token cannot be rescaled or reinterpreted.
 *
 * `allowDecomposedMarks` is used only for the RAW residual: a combining mark
 * attached to a letter may be a decomposed accent (NFD `cafe\u0301`) that the
 * normalized check sees as `é`. Any mark that survives NFKC is still rejected
 * by the normalized residual scan, as are marks after whitespace/symbols.
 */
function residualProseIsSupported(stream: string, allowDecomposedMarks = false): boolean {
  // 2.18.11: two consumed fact tokens spliced by punctuation without
  // whitespace (`420,420`, `$420.90d`, `$420/$420`) form a different numeric
  // literal. Canonical metadata separates tokens with whitespace (`(src, 90d)`).
  if (PUNCTUATION_GLUED_TOKENS.test(stream)) return false;
  const chars = Array.from(stream);
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    if (char === undefined) continue;
    if (!isAllowedResidualCharacter(char)) {
      if (allowDecomposedMarks && UNICODE_MARK.test(char)) {
        const previous = chars[index - 1] ?? "";
        // A mark is only provisionally accepted as part of a letter/mark
        // cluster; the normalized scan must then show that NFKC composed it
        // into letters.
        let clusterStart = index - 1;
        while (clusterStart >= 0) {
          const candidate = chars[clusterStart];
          if (candidate !== undefined && UNICODE_MARK.test(candidate)) {
            clusterStart -= 1;
            continue;
          }
          break;
        }
        const base = chars[clusterStart] ?? "";
        if (clusterStart !== index - 1 && isUnicodeLetter(base)) continue;
        if (previous !== "" && isUnicodeLetter(previous)) continue;
      }
      return false;
    }
    // 2.18.11: a single exact token wrapped in parentheses is rejected. In
    // financial prose `($420)` / `($-420)` is accounting notation for a
    // negative amount; stripping the token would silently discard that sign.
    // Canonical metadata parentheses contain multiple tokens (`(source, window)`)
    // and remain accepted.
    if (char === "(") {
      let inner = index + 1;
      while (inner < chars.length && isUnicodeWhitespace(chars[inner] ?? "")) inner += 1;
      if (chars[inner] === TOKEN_PLACEHOLDER) {
        let close = inner + 1;
        while (close < chars.length && isUnicodeWhitespace(chars[close] ?? "")) close += 1;
        if (chars[close] === ")") return false;
      }
    }
  }
  const previousIsLetter = (index: number): boolean => {
    let cursor = index - 1;
    while (cursor >= 0) {
      const candidate = chars[cursor];
      if (candidate !== undefined && UNICODE_MARK.test(candidate)) {
        cursor -= 1;
        continue;
      }
      return candidate !== undefined && isUnicodeLetter(candidate);
    }
    return false;
  };
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    if (char === undefined || !isDashCharacter(char)) continue;
    const previous = chars[index - 1] ?? "";
    const next = chars[index + 1] ?? "";
    const previousLetter = previousIsLetter(index);
    if (previousLetter && isUnicodeLetter(next)) continue;
    if (
      char === EM_DASH &&
      ((previousLetter && (next === TOKEN_PLACEHOLDER || isUnicodeLetter(next))) ||
        (previous === TOKEN_PLACEHOLDER && isUnicodeLetter(next)))
    ) {
      continue;
    }
    if ((char === EM_DASH || char === EN_DASH) && isUnicodeWhitespace(previous) && isUnicodeWhitespace(next)) {
      const hasContentBefore = chars.slice(0, index).some((c) => isUnicodeLetter(c) || c === TOKEN_PLACEHOLDER);
      const hasContentAfter = chars.slice(index + 1).some((c) => isUnicodeLetter(c) || c === TOKEN_PLACEHOLDER);
      if (hasContentBefore && hasContentAfter) continue;
    }
    return false;
  }
  // Word-internal dashes (`mil-lion`, `per—cent`) and underscores
  // (`mil_lion`, `per_cent`, `US_D`, `basis_points`) are prose separators, but
  // they must not break recognition of a magnitude/unit word during this scan.
  // Scan the original and underscore-removed forms for single-word units and
  // all normalized forms for multi-word compound units; do not expand
  // underscores to spaces for ambiguous-unit matching (`x_ray`, `large_cap`,
  // `k_means`, ...).
  const dashCollapsed = stream.replace(WORD_INTERNAL_DASH, "");
  const compactScan = stream.replace(WORD_INTERNAL_DASH, "").replace(/_/g, "");
  if (
    MAGNITUDE_OR_UNIT.test(dashCollapsed) ||
    MAGNITUDE_OR_UNIT.test(compactScan) ||
    COMPOUND_MAGNITUDE_OR_UNIT.test(stream) ||
    COMPOUND_MAGNITUDE_OR_UNIT.test(dashCollapsed) ||
    COMPOUND_MAGNITUDE_OR_UNIT.test(compactScan) ||
    PARENTHESIZED_COMPOUND_BEFORE_TOKEN.test(stream) ||
    PARENTHESIZED_COMPOUND_BEFORE_TOKEN.test(dashCollapsed) ||
    PARENTHESIZED_COMPOUND_BEFORE_TOKEN.test(compactScan)
  ) {
    return false;
  }
  if (ADJACENT_AMBIGUOUS_UNIT.test(dashCollapsed) || ADJACENT_AMBIGUOUS_UNIT.test(compactScan)) return false;
  if (GUARANTEED_AMBIGUOUS_UNIT.test(dashCollapsed) || GUARANTEED_AMBIGUOUS_UNIT.test(compactScan)) return false;
  return !NUMERIC_MARKER.test(stream);
}

function hasUnsupportedNumericStatement(prose: string, allowedTokens: readonly string[] = []): boolean {
  if (containsForbiddenControlCharacter(prose)) return true;
  const residual = stripAllowedTokensWithProvenance(prose, allowedTokens);
  if (!residual) return true;
  // Raw residual catches characters that NFKC would turn into innocent-looking
  // letters/space/combining marks (Roman/Hangzhou numerals, currency signs,
  // modifier symbols, combining minus...). Normalized residual catches any
  // dangerous expansion/contraction after normalization and any mark that did
  // not compose into an ordinary letter.
  return (
    !residualProseIsSupported(residual.raw, true) ||
    !residualProseIsSupported(residual.normalized)
  );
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
      // missing facts and the synthetic gap marker). Strip all allowed tokens
      // in one pass so provenance is mapped once, then validate raw+normalized
      // residual prose together.
      let prose = c.text;
      let allowedTokens: string[] = [];
      if (matchedFacts.length > 0) {
        allowedTokens = factsAllowedTokens(matchedFacts);
      } else if (syntheticGapCitation) {
        const prefix = "Missing information: ";
        const suffix = ". No value is estimated or substituted.";
        if (!prose.startsWith(prefix) || !prose.endsWith(suffix) || prose.length <= prefix.length + suffix.length) {
          violations.push("Malformed missing_information claim text");
        } else {
          prose = prose.slice(prefix.length, prose.length - suffix.length);
        }
        allowedTokens = knownMetricIdentifiers;
      }
      if (hasUnsupportedNumericStatement(prose, allowedTokens)) {
        violations.push("Unsupported numeric statement in claim text");
      }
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
      if (hasUnsupportedNumericStatement(c.text, factsAllowedTokens(matchedFacts))) {
        violations.push("Unsupported numeric statement in claim text");
      }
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
   * 2.18.11: total provider claim drafts attempted by the caller. The API
   * adapter rejects ungrounded/invalid drafts while converting provider
   * output; passing the original draft count lets synthesis add the partial
   * rejection disclosure and account for rejections exactly once.
   */
  providerAttemptedClaims?: number;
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
const PARTIAL_REJECTION_DISCLOSURE =
  "Some provider output was rejected by grounding validation and removed — retained claims are grounded in read-only facts (providerFallback=false).";

/** Deterministic grounded answer; provider claims, if given, must pass the same validator. */
export function synthesizeAnalystAnswer(input: SynthesizeInput): AnalystAnswer {
  const { question, results, asOfSec } = input;
  const facts = results.flatMap((r) => r.facts);
  const claims: AnalystClaim[] = [];

  const push = (claim: AnalystClaim, limit = MAX_CLAIMS) => {
    if (claims.length >= Math.min(limit, MAX_CLAIMS)) return;
    claims.push(claim);
  };

  const pushDeterministicClaims = (limit = MAX_CLAIMS) => {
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
    const effectiveLimit = Math.min(limit, MAX_CLAIMS);
    for (const f of sorted) {
      if (claims.length >= effectiveLimit) break;
      if (f.value == null && f.evidenceClass !== "missing_information") {
        push(missingInformationClaim(`${f.metric} is unavailable`, f.asOf, f.tool), effectiveLimit);
        continue;
      }
      push(claimFromFact(f), effectiveLimit);
    }
  };

  const PROVIDER_REJECTION_GAP = "some provider output failed grounding validation and was removed";
  let providerClaimsRetained = false;
  let providerFallback = false;
  let providerFallbackReason: AnalystProviderFallbackReason | null = input.providerFallbackReason ?? null;
  let providerRejectedClaims = 0;
  if (input.mode === "provider") {
    const attempted = input.providerClaims ?? [];
    const requestedCount = input.providerAttemptedClaims ?? attempted.length;
    const attemptedCount = Math.max(
      attempted.length,
      Number.isFinite(requestedCount) ? Math.max(0, Math.trunc(requestedCount)) : 0
    );
    const valid = attempted.filter((c) => validateAnalystAnswer([c], results).grounded);
    providerRejectedClaims = attemptedCount - valid.length;
    // Reserve one final slot for the rejection disclosure whenever any
    // provider draft was rejected; otherwise a full deterministic fallback
    // (12 claims) would silently drop the mandatory missing_information gap.
    const rejectionGap =
      providerRejectedClaims > 0 ? missingInformationClaim(PROVIDER_REJECTION_GAP, asOfSec) : null;
    if (valid.length > 0) {
      providerClaimsRetained = true;
      const limit = rejectionGap ? MAX_CLAIMS - 1 : MAX_CLAIMS;
      for (const c of valid) push(c, limit);
      if (rejectionGap) push(rejectionGap);
    } else {
      // 2.18.7: empty or fully rejected provider claims are a deterministic
      // fallback, never mode "provider".
      providerFallback = true;
      providerFallbackReason = attemptedCount > 0 ? "rejected_claims" : (providerFallbackReason ?? "empty_claims");
      const limit = rejectionGap ? MAX_CLAIMS - 1 : MAX_CLAIMS;
      pushDeterministicClaims(limit);
      if (rejectionGap) push(rejectionGap);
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
    providerRejectedClaims,
    disclosures: [
      ...AI_ANALYST_DISCLOSURES,
      ...(providerClaimsRetained && providerRejectedClaims > 0 ? [PARTIAL_REJECTION_DISCLOSURE] : []),
      ...(providerFallback && providerFallbackReason ? [FALLBACK_DISCLOSURES[providerFallbackReason]] : []),
    ],
    grounded: validateAnalystAnswer(claims, results).grounded,
  };
}
