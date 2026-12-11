/**
 * Central typed notification composition (2.10.2).
 *
 * The canonical notification engine's timer / cooldown / travel events —
 * in-app record, Web Push payload and delivery history — take their title
 * and body from here. The Proactive Alerts engine also uses it for cooldown
 * and actual-landing copy. Before 2.10.2 copy was scattered across
 * TIMER_RULES, the proactive-alerts evaluators, the attention classifier and
 * the heads-up pre-alert, which is how three different cooldowns ended up
 * with one generic "Cooldown ready" title and how the same event could read
 * differently in the inbox vs push.
 *
 * SCOPE (honest): this is NOT the copy source for EVERY notification.
 * Timeline-attention classifications and the economy / system / insight
 * producers own their own fact-specific wording, and `composeNotification()`
 * deliberately returns `null` for them. Do not read this header as a claim
 * that all producers route through the module.
 *
 * RULES
 * -----
 * - No generic message when the underlying event type is known.
 * - No fabricated detail. A travel warning states its threshold, nothing more.
 * - DRUG COOLDOWN NEVER NAMES A DRUG. Torn's drug cooldown is a general
 *   cooldown: it does not identify which item will be used next. The Torn
 *   /user cooldowns selection exposes only a remaining-seconds value. Even
 *   where stored item history contains a last-used drug item id, that is a
 *   historical fact, NOT an authoritative prediction of the next use, so the
 *   safe fallback is ALWAYS generic wording. Item-specific wording is only
 *   permitted when a caller passes an explicitly authoritative, catalogued
 *   item identity (see `composeDrugCooldown`), and no caller in 2.10.2 does.
 * - Every composer is a pure function returning a stable, typed value; tests
 *   exercise the exact strings that reach users.
 */

import type { TravelThreshold } from "./deadline-scheduler.js";

export interface ComposedCopy {
  title: string;
  body: string;
}

/* -------------------------------------------------------------------------- */
/* Cooldowns                                                                  */
/* -------------------------------------------------------------------------- */

export type CooldownKind = "drug" | "medical" | "booster";

export const COOLDOWN_COPY: Record<CooldownKind, ComposedCopy> = {
  drug: {
    title: "Drug cooldown ready",
    body: "Your drug cooldown has finished. You can use drugs again.",
  },
  medical: {
    title: "Medical cooldown ready",
    body: "Your medical cooldown has finished. You can use medical items again.",
  },
  booster: {
    title: "Booster cooldown ready",
    body: "Your booster cooldown has finished. You can use boosters again.",
  },
};

/**
 * Drug cooldown composition with an OPTIONAL authoritative item identity.
 *
 * `item` must be a positively identified Torn item from a trustworthy,
 * catalogued source. An unknown, missing, conflicting, inferred or estimated
 * identity ALWAYS falls back to the generic copy — it is never presented as
 * fact. No hardcoded drug-name mapping exists here: `item.name` is the
 * authoritative catalog name supplied by the caller, and callers that cannot
 * supply it simply omit the argument.
 */
export interface AuthoritativeDrugItem {
  /** Torn item id from the maintained item catalogue. */
  itemId: number;
  /** Official catalog name for that item id. */
  name: string;
  /** Must be explicitly true — anything else is not authoritative. */
  authoritative: true;
}

export function composeDrugCooldown(item?: AuthoritativeDrugItem | null): ComposedCopy {
  if (!item || item.authoritative !== true || !Number.isInteger(item.itemId) || item.itemId <= 0) {
    return COOLDOWN_COPY.drug;
  }
  // Defensive: callers may pass a partially-shaped object from untrusted JSON.
  // ANY missing / non-string / empty / overlong name falls back to generic —
  // never throw and never present an uncertain identity as fact.
  if (typeof item.name !== "string") return COOLDOWN_COPY.drug;
  const name = item.name.trim();
  if (name.length === 0 || name.length > 60) return COOLDOWN_COPY.drug;
  return {
    title: "Drug cooldown ready",
    body: `Your drug cooldown has finished. ${name} is available to use again.`,
  };
}

/** Map the alert engine's timer kind to a cooldown kind. */
export function cooldownKindFromTimerKind(kind: string): CooldownKind | null {
  switch (kind) {
    case "cooldown_drug":
    case "drug":
      return "drug";
    case "cooldown_medical":
    case "medical":
      return "medical";
    case "cooldown_booster":
    case "booster":
      return "booster";
    default:
      return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Travel                                                                     */
/* -------------------------------------------------------------------------- */

export const TRAVEL_WARNING_TITLES: Record<TravelThreshold, string> = {
  10: "Landing in 10 minutes",
  5: "Landing in 5 minutes",
  2: "Landing in 2 minutes",
};

/**
 * 2.13.3: resolve the flight's landing destination for notification copy.
 *
 * The destination ALWAYS comes from the canonical travel state (the Torn
 * `/user` travel selection's `destination` field, threaded through
 * fetchLiveTimers → LiveTimerState → the persisted deadline schedule) —
 * never from a hardcoded country list. Outbound flights report the target
 * country ("UAE", "Canada", …); flights returning home report "Torn".
 *
 * Defensive by contract: unknown, missing, non-string, overlong or
 * implausible values return null and every composer falls back to the
 * honest generic wording. Notification copy never throws and never prints
 * a fabricated destination.
 */
export function normalizeTravelDestination(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length === 0 || name.length > 40) return null;
  // Letters, spaces and the punctuation real place names carry — anything
  // else (control chars, markup, digits) means the payload is not a
  // trustworthy destination label.
  if (!/^[\p{L}][\p{L} .'-]*$/u.test(name)) return null;
  return name;
}

export function composeTravelWarning(minutes: TravelThreshold, destination?: unknown): ComposedCopy {
  const dest = normalizeTravelDestination(destination);
  if (dest === null) {
    return {
      title: TRAVEL_WARNING_TITLES[minutes],
      // TravelThreshold is 10 | 5 | 2 — always plural in the current product.
      body: `Your flight lands in about ${minutes} minutes.`,
    };
  }
  return {
    title: `Landing in ${dest} in ${minutes} minutes`,
    body: `Your flight lands in ${dest} in about ${minutes} minutes.`,
  };
}

export function composeTravelLanded(destination?: unknown): ComposedCopy {
  const dest = normalizeTravelDestination(destination);
  if (dest === null) {
    return { title: "You have landed", body: "Your flight has landed. You can act again." };
  }
  return {
    title: `Landed in ${dest}`,
    body: `You have landed in ${dest}. You can act again.`,
  };
}

/** Legacy single-threshold heads-up (kept for existing typeConfig users). */
export function composeLegacyTravelSoon(minutes: number, destination?: unknown): ComposedCopy {
  const dest = normalizeTravelDestination(destination);
  const where = dest === null ? "" : ` in ${dest}`;
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return { title: "Landing soon", body: `Your flight is about to land${where}.` };
  }
  return {
    title: "Landing soon",
    body: `Your flight lands${where} in about ${minutes} minute${minutes === 1 ? "" : "s"}.`,
  };
}

/* -------------------------------------------------------------------------- */
/* Other timer / progression events                                           */
/* -------------------------------------------------------------------------- */

export const TIMER_COMPOSITION: Record<string, ComposedCopy> = {
  drug_cooldown: COOLDOWN_COPY.drug,
  medical_cooldown: COOLDOWN_COPY.medical,
  booster_cooldown: COOLDOWN_COPY.booster,
  travel_arrival: composeTravelLanded(),
  travel_landed: composeTravelLanded(),
  hospital_release: { title: "Hospital release", body: "You have been released from hospital." },
  jail_release: { title: "Jail release", body: "You have been released from jail." },
  education_complete: { title: "Education completed", body: "Your education course has completed." },
  education_done: { title: "Education completed", body: "Your education course has completed." },
  bank_matured: { title: "Bank investment matured", body: "Your bank investment has matured — collect your funds." },
  nerve_full: { title: "Nerve full", body: "Your nerve is full." },
  energy_full: { title: "Energy full", body: "Your energy is full." },
  energy_near_full: { title: "Energy near full", body: "Your energy reached your chosen threshold." },
};

/**
 * Compose by canonical type id. Returns null for types that own their own
 * copy (timeline attention, economy, system, insights), so callers can keep
 * their richer, fact-specific wording instead of flattening it.
 */
export function composeNotification(typeId: string): ComposedCopy | null {
  return TIMER_COMPOSITION[typeId] ?? null;
}

/** Titles/bodies for the per-kind cooldown notification type ids. */
export const COOLDOWN_TYPE_COMPOSITION: Record<string, ComposedCopy> = {
  drug_cooldown: COOLDOWN_COPY.drug,
  medical_cooldown: COOLDOWN_COPY.medical,
  booster_cooldown: COOLDOWN_COPY.booster,
  alert_cooldown_ready_drug: COOLDOWN_COPY.drug,
  alert_cooldown_ready_medical: COOLDOWN_COPY.medical,
  alert_cooldown_ready_booster: COOLDOWN_COPY.booster,
};
