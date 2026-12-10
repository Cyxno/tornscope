/**
 * Pure view-model for period-over-period delta chips (B-03).
 *
 * Contract mirrors the backend NumericComparison: a missing comparison
 * object means compare mode is off (render nothing); a comparison with a
 * null delta means the baseline could not be proven — render a muted "—",
 * never a zero. Percentage appears only when the backend emitted one
 * (baseline non-zero + proven coverage).
 */
import {
  formatSignedMoneyCompact,
  formatSignedNumberCompact,
  type NumericComparisonDto,
} from "@tornscope/shared";

export interface DeltaChipView {
  text: string;
  tone: "positive" | "negative" | "neutral";
  title: string;
}

type ComparisonLike = Pick<NumericComparisonDto, "delta" | "deltaPct" | "coverage" | "baseline">;

export function deltaChipView(
  comparison: ComparisonLike | null | undefined,
  format: "money" | "number",
  baselineLabel?: string,
): DeltaChipView | null {
  if (comparison === undefined) return null; // compare mode off
  const fmt = format === "money" ? formatSignedMoneyCompact : formatSignedNumberCompact;
  const vs = baselineLabel ? ` vs ${baselineLabel}` : " vs previous period";
  if (comparison === null || comparison.delta === null || comparison.coverage === "unavailable" || comparison.coverage === "none") {
    return {
      text: "—",
      tone: "neutral",
      title: baselineLabel
        ? `Comparison unavailable${vs} — not enough proven history in both periods.`
        : "Comparison unavailable — no previous window exists for this selection.",
    };
  }
  const delta = comparison.delta;
  const arrow = delta > 0 ? "▲" : delta < 0 ? "▼" : "±";
  const pct =
    comparison.deltaPct === null || Number.isNaN(comparison.deltaPct)
      ? null
      : `${comparison.deltaPct > 0 ? "+" : ""}${Math.round(comparison.deltaPct)}%`;
  const text = `${arrow} ${fmt(delta)}${pct ? ` (${pct})` : ""}`;
  const tone = delta > 0 ? "positive" : delta < 0 ? "negative" : "neutral";
  const coverageNote = comparison.coverage === "partial" ? " Partial coverage in at least one period." : "";
  const baselineNote =
    comparison.baseline !== null ? ` Previous period: ${fmt(comparison.baseline)}.` : "";
  return { text, tone, title: `Change${vs}.${baselineNote}${coverageNote}` };
}
