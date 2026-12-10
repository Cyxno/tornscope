/**
 * Today live-dashboard presentation derivations (feat/live-today-compact-dashboard).
 *
 * Pure view-model logic for the compact Today page. EVERY state decision
 * still comes from the canonical board (`deriveLiveBoard` in live-now.ts —
 * barFullDisplay / cooldownDisplay / deriveTravelStatus semantics are NOT
 * reimplemented here). This module only:
 *  - projects board bars into compact resource tiles,
 *  - assembles the cooldown-center ledger in a fixed logical order,
 *    synthesizing HONEST rows for states the board omits (a null cooldown,
 *    bank/education "none" or "unavailable", a failed OC fetch) so a missing
 *    timer reads as unavailable/none-active instead of silently vanishing,
 *  - formats the bank/education ledger detail lines,
 *  - computes flight progress from the raw travel timestamps.
 *
 * No new data sources: inputs are the existing TodayResponse payload and
 * the board derived from it (plus the Overview's existing OC fetch).
 */
import { formatMoneyCompact, TORN_URLS, type BankStatus, type EducationStatus, type TodayResponse } from "@tornscope/shared";
import type { LiveBoard, LiveItem } from "./live-now";

/* -------------------------------------------------------------------------- */
/* Resource tiles                                                              */
/* -------------------------------------------------------------------------- */

export interface ResourceTileView {
  key: string;
  label: string;
  /** Formatted "112 / 150" (real current incl. stacking, never clamped). */
  valueText: string;
  /** Formatted fill percentage text, e.g. "75%". */
  pctText: string;
  /** Fill 0-100 derived by the board from current/max at render time. */
  pct: number;
  /** At natural cap (current >= max) — renders "Full". */
  ready: boolean;
  /** Stacked over cap (e.g. 400/150): real numbers, no countdown exists. */
  stacked: boolean;
  /**
   * Countdown line: "37m 58s" while regenerating, "Full" at cap,
   * "Stacked · +250 over cap" when stacked, "—" when regen is unknown
   * (paused/stale boundary — never an invented timer, never "Full").
   */
  countdownText: string;
  /** Absolute full time in the display zone, when the board carries one. */
  absolute: string | null;
  tone: LiveItem["tone"];
  tornUrl: string;
  tornLabel: string;
}

function formatCount(text: string): string {
  const n = Number(text);
  return Number.isNaN(n) ? text : n.toLocaleString("en-US");
}

/** Project one canonical board bar into a compact tile view. */
export function resourceTileView(item: LiveItem): ResourceTileView {
  const parts = (item.state ?? "").split(" / ");
  const cur = parts[0] ?? item.state ?? "";
  const max = parts[1] ?? "";
  const pct = Math.min(100, Math.max(0, item.pct ?? (item.ready ? 100 : 0)));
  const stacked = !item.ready && (item.relative?.startsWith("Stacked") ?? false);
  return {
    key: item.key,
    label: item.label,
    valueText: max ? `${formatCount(cur)} / ${formatCount(max)}` : formatCount(cur),
    pctText: `${Math.round(pct)}%`,
    pct,
    ready: item.ready,
    stacked,
    countdownText: item.ready ? "Full" : (item.relative ?? "—"),
    absolute: item.absolute,
    tone: item.tone,
    tornUrl: item.tornUrl,
    tornLabel: item.tornLabel,
  };
}

/* -------------------------------------------------------------------------- */
/* Cooldown-center ledger                                                      */
/* -------------------------------------------------------------------------- */

/** Fixed logical ledger order (brief §4C): cooldowns, OC, education, bank. */
export const LEDGER_ORDER = ["cd-drug", "cd-booster", "cd-medical", "oc", "education", "bank"] as const;

/** Cooldown rows drop the wordy " cooldown" suffix — the row IS one. */
export function timerLabel(label: string): string {
  return label.replace(/ cooldown$/i, "");
}

/**
 * Ready-state chip copy per ledger key. Bank maturity is an action
 * ("Ready to collect"), a finished course reads "Complete", everything
 * else ready is plain "Ready".
 */
export function readyText(item: Pick<LiveItem, "key">): string {
  if (item.key === "bank") return "Ready to collect";
  if (item.key === "education") return "Complete";
  return "Ready";
}

/** TornScope detail-page link when the board item carries none. */
export function scopeLinkFor(item: LiveItem): { href: string; label: string } | null {
  if (item.scopeHref) return { href: item.scopeHref, label: item.scopeLabel ?? "Details" };
  if (item.key === "education") return { href: "/education", label: "Education" };
  return null;
}

function synthItem(v: {
  key: string; label: string; state?: string | null; tone: LiveItem["tone"]; ready: boolean;
  tornUrl: string; tornLabel: string; scopeHref?: string | null; scopeLabel?: string | null;
}): LiveItem {
  return {
    state: null, relative: null, absolute: null, scopeHref: null, scopeLabel: null,
    priority: false, urgencyTier: 4, remainingSeconds: null, ...v,
  };
}

const COOLDOWN_SYNTH = [
  { key: "cd-drug", field: "drug", label: "Drug cooldown", tornLabel: "Open items for the drug cooldown" },
  { key: "cd-booster", field: "booster", label: "Booster cooldown", tornLabel: "Open items for the booster cooldown" },
  { key: "cd-medical", field: "medical", label: "Medical cooldown", tornLabel: "Open items for the medical cooldown" },
] as const;

/**
 * Assemble the cooldown-center ledger from the canonical board + payload.
 *
 * Board rows (active/ready cooldowns, participating OC, active education,
 * active/mature bank) pass through untouched. States the board omits get
 * one honest synthesized row each:
 *  - null cooldown            → right side reads "Unavailable"
 *  - bank none / unavailable  → "None active" / "Unavailable" (+access note in state)
 *  - education none/complete/unavailable → "None active" / Ready-chip "Complete" / "Unavailable"
 *  - OC fetch failed          → "Organized crime" row reading "Unavailable"
 *    (loaded-and-not-participating stays absent: not applicable, not unknown)
 * Hospital/jail/travel rows are NOT ledger material (they render as the
 * priority notices / travel panel, exactly as before).
 */
export function ledgerTimersFor(
  today: TodayResponse,
  board: LiveBoard,
  ocsState: "pending" | "loaded" | "failed"
): LiveItem[] {
  const byKey = new Map(board.timers.map((t) => [t.key, t]));
  const out: LiveItem[] = [];

  for (const def of COOLDOWN_SYNTH) {
    const existing = byKey.get(def.key);
    if (existing) {
      out.push(existing);
    } else if (today.cooldowns[def.field] === null) {
      out.push(synthItem({
        key: def.key, label: def.label, tone: "neutral", ready: false,
        tornUrl: TORN_URLS.items, tornLabel: def.tornLabel,
      }));
    }
  }

  const oc = byKey.get("oc");
  if (oc) {
    out.push(oc);
  } else if (ocsState === "failed") {
    out.push(synthItem({
      key: "oc", label: "Organized crime", tone: "neutral", ready: false,
      tornUrl: TORN_URLS.organizedCrime, tornLabel: "Open organized crime",
      scopeHref: "/faction", scopeLabel: "Faction",
    }));
  }

  const edu = byKey.get("education");
  if (edu) {
    out.push(edu);
  } else if (today.education.state === "complete") {
    out.push(synthItem({
      key: "education", label: "Education", state: "Complete", tone: "positive", ready: true,
      tornUrl: TORN_URLS.education, tornLabel: "Open education",
      scopeHref: "/education", scopeLabel: "Education",
    }));
  } else if (today.education.state === "none") {
    out.push(synthItem({
      key: "education", label: "Education", state: "None active", tone: "neutral", ready: false,
      tornUrl: TORN_URLS.education, tornLabel: "Open education",
      scopeHref: "/education", scopeLabel: "Education",
    }));
  } else if (today.education.state === "unavailable") {
    out.push(synthItem({
      key: "education", label: "Education",
      state: today.education.requiredAccess ? `Requires ${today.education.requiredAccess}` : null,
      tone: "neutral", ready: false,
      tornUrl: TORN_URLS.education, tornLabel: "Open education",
      scopeHref: "/education", scopeLabel: "Education",
    }));
  }

  const bank = byKey.get("bank");
  if (bank) {
    out.push(bank);
  } else if (today.bank.state === "none") {
    out.push(synthItem({
      key: "bank", label: "Bank", state: "None active", tone: "neutral", ready: false,
      tornUrl: TORN_URLS.bank, tornLabel: "Open bank", scopeHref: "/money", scopeLabel: "Money",
    }));
  } else if (today.bank.state === "unavailable") {
    out.push(synthItem({
      key: "bank", label: "Bank",
      state: today.bank.requiredAccess ? `Requires ${today.bank.requiredAccess}` : null,
      tone: "neutral", ready: false,
      tornUrl: TORN_URLS.bank, tornLabel: "Open bank", scopeHref: "/money", scopeLabel: "Money",
    }));
  }

  const order = new Map<string, number>(LEDGER_ORDER.map((k, i) => [k, i]));
  return out.sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99));
}

/* -------------------------------------------------------------------------- */
/* Ledger detail lines (bank / education / OC secondary context)               */
/* -------------------------------------------------------------------------- */

/**
 * Compact secondary line for a ledger row. Bank keeps its actionable
 * economics (expected payout + projected profit) in one truncated line;
 * the full breakdown stays on the Money page via the row's scope link.
 * Returns null when there is nothing honest to add.
 */
export function ledgerDetail(item: LiveItem, bank: BankStatus, education: EducationStatus): string | null {
  if (item.key === "bank") {
    if (bank.state !== "active" && bank.state !== "mature") return null;
    const parts: string[] = [];
    if (bank.amount !== null) parts.push(`Payout ${formatMoneyCompact(bank.amount)}`);
    if (bank.profit !== null) parts.push(`+${formatMoneyCompact(bank.profit)} profit`);
    return parts.length > 0 ? parts.join(" · ") : "Investment active";
  }
  if (item.key === "education") {
    const parts: string[] = [];
    if (education.courseName) parts.push(education.courseName);
    if (education.categoryName) parts.push(education.categoryName);
    return parts.length > 0 ? parts.join(" · ") : null;
  }
  if (item.key === "oc") {
    return item.state; // "Planning" / "Recruiting" from the board
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Travel                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Flight progress 0-100 from the raw travel timestamps, or null when no
 * honest progress exists (not traveling, missing timestamps, bad span).
 * Moved verbatim from the Today page so the math stays unit-testable.
 */
export function flightProgressPct(
  travel: Pick<TodayResponse["travel"], "state" | "departedAt" | "landsAt"> | null | undefined,
  nowSec: number
): number | null {
  if (!travel || travel.state !== "traveling" || travel.departedAt === null || travel.landsAt === null) return null;
  const span = travel.landsAt - travel.departedAt;
  if (span <= 0) return null;
  return Math.min(100, Math.max(0, ((nowSec - travel.departedAt) / span) * 100));
}
