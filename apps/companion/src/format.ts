/**
 * Display formatting ONLY. The Companion performs no financial
 * computation: every money figure arrives precomputed from TornScope's
 * shared calculator. This module turns numbers into labels — null is
 * rendered as an explicit "unavailable"/"unknown", never as $0.
 */

import { roundDecimalHalfUp } from "@tornscope/shared";

export function fmtMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "unavailable";
  return "$" + Math.round(value).toLocaleString("en-US");
}

export function fmtSignedMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "unavailable";
  const rounded = Math.round(value);
  return (rounded < 0 ? "-$" : "$") + Math.abs(rounded).toLocaleString("en-US");
}

export function fmtPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "unavailable";
  // AUD-49: decimal half-up via the shared helper (1.005 → "1.01%"),
  // not binary toFixed (1.005 → "1.00%"). Width stays 2dp.
  return `${roundDecimalHalfUp(value, 2).toFixed(2)}%`;
}

export function fmtInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("en-US");
}

/** Human gate-reason labels (mirrors shared DealGateReason values). */
export function fmtGateReason(reason: string): string {
  switch (reason) {
    case "insufficient_observations":
      return "not enough observed days yet (needs ≥7 in 30d)";
    case "stale_observation":
      return "last observation too old (needs ≤48h)";
    case "no_current_price":
      return "no current Torn market price";
    case "no_reference_price":
      return "no historical reference price yet";
    case "thin_coverage":
      return "thin coverage (<15 distinct days in 30d)";
    default:
      return reason;
  }
}

export function fmtAge(lastObservedAt: number | null, nowSec: number): string {
  if (lastObservedAt === null) return "never observed";
  const ageSec = Math.max(0, nowSec - lastObservedAt);
  if (ageSec < 3600) return "observed <1h ago";
  if (ageSec < 86_400) return `observed ${Math.floor(ageSec / 3600)}h ago`;
  return `observed ${Math.floor(ageSec / 86_400)}d ago`;
}
