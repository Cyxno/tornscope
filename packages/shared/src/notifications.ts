/**
 * Notification domain — canonical type registry, urgency model, quiet-hours
 * policy, and the pure classifiers that turn observed state into structured,
 * privacy-first notification drafts.
 *
 * EVERY push type TornScope can emit is declared exactly once in
 * NOTIFICATION_TYPES. Producers, preferences, the quiet-hours engine, the
 * Settings UI and the delivery ledger all read their semantics from this
 * registry — there is no second place where notification behavior is
 * configured.
 *
 * The pure functions here (classifyAttentionEvent, diffTimerTransitions,
 * decideQuietHours) are shared: the worker uses them for delivery and tests
 * exercise the exact same code paths, so a push and its recorded reason can
 * never disagree.
 */
import { z } from "zod";
import { ALERT_TRIGGERS } from "./alerts.js";
import { composeNotification, composeTravelLanded, normalizeTravelDestination } from "./notification-compose.js";

/* -------------------------------------------------------------------------- */
/* Urgency model (explicit — business-as-usual is never "critical")            */
/* -------------------------------------------------------------------------- */

export const NOTIFICATION_URGENCIES = ["critical", "time_sensitive", "normal", "low"] as const;
export type NotificationUrgency = (typeof NOTIFICATION_URGENCIES)[number];

/**
 * Urgency drives quiet-hours handling and default delivery treatment:
 *  - critical:      service-level (e.g. all syncing stopped). May bypass
 *                   quiet hours when the user allows it. Never used for
 *                   ordinary game events.
 *  - time_sensitive: useful soon; deferred during quiet hours and dropped
 *                   when stale past its maxDeferralAge.
 *  - normal:        can wait until quiet hours end; queued meanwhile.
 *  - low:           informational; push OFF by default.
 */
export type QuietHoursBehavior = "defer" | "suppress";

export const NOTIFICATION_GROUPS = [
  { id: "torn", label: "Torn activity", description: "Events Torn records in your timeline — mail, trades, items, faction." },
  { id: "timers", label: "Travel & timers", description: "Readiness transitions: travel landings, releases, cooldowns, education." },
  { id: "energy", label: "Energy & nerve", description: "Bar thresholds from fresh five-minute snapshots." },
  { id: "account", label: "Account & progression", description: "Daily summary, milestones and level changes." },
  { id: "economy", label: "Economy", description: "Large wallet movements and net-worth changes at your chosen thresholds." },
  { id: "system", label: "System", description: "TornScope's own health: sync problems and credential access." },
  { id: "alerts", label: "Proactive alerts", description: "Web Push for alerts fired by your alert rules (Intelligence → Alerts). Thresholds live in each rule — editable inline below." },
] as const;
export type NotificationGroupId = (typeof NOTIFICATION_GROUPS)[number]["id"];

/* -------------------------------------------------------------------------- */
/* Canonical type registry                                                     */
/* -------------------------------------------------------------------------- */

export interface NotificationTypeMeta {
  /** Stable id — also the key stored in the user's preference toggles. */
  id: string;
  label: string;
  /** One-line explanation shown in Settings (why you'd want it). */
  description: string;
  group: NotificationGroupId;
  defaultEnabled: boolean;
  urgency: NotificationUrgency;
  /** What quiet hours do with it when enabled. */
  quietHours: QuietHoursBehavior;
  /** Deferred events older than this are expired, never delivered stale. */
  maxDeferralAgeSeconds: number;
  /** Capability key (KeyCapabilities) that must not be false; null = always. */
  requires: string | null;
  /** Where a notification click lands. */
  clickPath: string;
  /** How the underlying fact is known — shown in delivery history. */
  provenance: "exact" | "derived" | "estimated" | "inferred";
  /** Inline configuration fields this type supports (see TypeConfig). */
  config: Array<"nearFullThreshold" | "cashThreshold" | "networthThreshold" | "summaryTimeMin" | "ocSoonMinutes" | "travelPreMin">;
  /** 2.10.2: retired type kept only so existing stored preferences still
   *  resolve. Deprecated types are hidden from Settings and never emitted. */
  deprecated?: boolean;
}

/**
 * The canonical (non-alert) registry. Urgency choices are documented per
 * type — nothing here is invented urgency: only TornScope's own delivery
 * health is critical.
 */
const CANONICAL_NOTIFICATION_TYPES: NotificationTypeMeta[] = [
  /* ---- Torn activity (timeline classifications — exact recorded events) --- */
  {
    id: "mail", label: "New mail", group: "torn", defaultEnabled: true,
    description: "Someone sent you Torn mail.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: "canReadUserEvents", clickPath: "/timeline", provenance: "exact", config: [],
  },
  {
    id: "items", label: "Item received", group: "torn", defaultEnabled: false,
    description: "Another player sent you an item.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: "canReadUserLogs", clickPath: "/timeline", provenance: "exact", config: [],
  },
  {
    id: "money", label: "Money received", group: "torn", defaultEnabled: false,
    description: "Every incoming payment — noisy; the economy threshold below is usually better.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 12 * 3600,
    requires: "canReadUserLogs", clickPath: "/money", provenance: "exact", config: [],
  },
  {
    id: "trades", label: "Trades & offers", group: "torn", defaultEnabled: true,
    description: "A trade you are part of was accepted or completed and needs your confirmation.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 12 * 3600,
    requires: "canReadUserLogs", clickPath: "/timeline", provenance: "exact", config: [],
  },
  {
    id: "rentals", label: "Rental offers", group: "torn", defaultEnabled: true,
    description: "Rental offers and endings on your properties.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 12 * 3600,
    requires: "canReadUserLogs", clickPath: "/timeline", provenance: "exact", config: [],
  },
  {
    id: "faction_oc", label: "Faction / OC", group: "torn", defaultEnabled: true,
    description: "OC starts and faction payouts.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 12 * 3600,
    requires: "canReadFactionBasic", clickPath: "/faction", provenance: "exact", config: [],
  },
  {
    id: "oc_ready_soon", label: "OC almost ready", group: "timers", defaultEnabled: true,
    description: "One of your organized crimes becomes ready within your chosen window.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: "canReadFactionBasic", clickPath: "/faction", provenance: "derived", config: ["ocSoonMinutes"],
  },
  /* ---- Travel & timers (live-state transitions — exact) ------------------- */
  {
    id: "travel_landed", label: "Actual landing", group: "timers", defaultEnabled: true,
    description: "Your flight has landed. Fires once per flight, separately from the pre-landing warnings.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 6 * 3600,
    requires: "canReadUserTravel", clickPath: "/travel", provenance: "exact", config: [],
  },
  {
    id: "travel_landing_10m", label: "Landing in 10 minutes", group: "timers", defaultEnabled: false,
    description: "A heads-up 10 minutes before your flight lands. Scheduled against the observed landing time.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 1 * 3600,
    requires: "canReadUserTravel", clickPath: "/today", provenance: "exact", config: [],
  },
  {
    id: "travel_landing_5m", label: "Landing in 5 minutes", group: "timers", defaultEnabled: false,
    description: "A heads-up 5 minutes before your flight lands. Scheduled against the observed landing time.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 1 * 3600,
    requires: "canReadUserTravel", clickPath: "/today", provenance: "exact", config: [],
  },
  {
    id: "travel_landing_2m", label: "Landing in 2 minutes", group: "timers", defaultEnabled: true,
    description: "A heads-up 2 minutes before your flight lands. Scheduled against the observed landing time, never blocked by a general polling throttle.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 1 * 3600,
    requires: "canReadUserTravel", clickPath: "/today", provenance: "exact", config: [],
  },
  /* `travel_arrival` is retained as a legacy id: existing preferences and
     historical NotificationEvent rows use it. The canonical engine now emits
     `travel_landed`; both resolve to the same composition. */
  {
    id: "travel_arrival", label: "Travel landed", group: "timers", defaultEnabled: false, deprecated: true,
    description: "Legacy landing type — superseded by Actual landing.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 6 * 3600,
    requires: "canReadUserTravel", clickPath: "/travel", provenance: "exact", config: [],
  },
  {
    id: "travel_landing_soon", label: "Travel landing soon", group: "timers", defaultEnabled: false, deprecated: true,
    description: "Legacy single-threshold heads-up — superseded by the independent 10/5/2-minute warnings.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 1 * 3600,
    requires: "canReadUserTravel", clickPath: "/today", provenance: "exact", config: ["travelPreMin"],
  },
  {
    id: "hospital_release", label: "Hospital release", group: "timers", defaultEnabled: true,
    description: "You were released from hospital.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 2 * 3600,
    requires: "canReadUserBasic", clickPath: "/today", provenance: "exact", config: [],
  },
  {
    id: "jail_release", label: "Jail release", group: "timers", defaultEnabled: true,
    description: "You were released from jail.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 2 * 3600,
    requires: "canReadUserBasic", clickPath: "/today", provenance: "exact", config: [],
  },
  {
    id: "drug_cooldown", label: "Drug cooldown ready", group: "timers", defaultEnabled: true,
    description: "Your drug cooldown finished. Fires on the transition, not repeatedly.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 6 * 3600,
    requires: "canReadUserCooldowns", clickPath: "/today", provenance: "exact", config: [],
  },
  {
    id: "medical_cooldown", label: "Medical cooldown ready", group: "timers", defaultEnabled: true,
    description: "Your medical cooldown finished.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 6 * 3600,
    requires: "canReadUserCooldowns", clickPath: "/today", provenance: "exact", config: [],
  },
  {
    id: "booster_cooldown", label: "Booster cooldown ready", group: "timers", defaultEnabled: true,
    description: "Your booster cooldown finished.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 6 * 3600,
    requires: "canReadUserCooldowns", clickPath: "/today", provenance: "exact", config: [],
  },
  {
    id: "education_complete", label: "Education completed", group: "timers", defaultEnabled: true,
    description: "Your education course finished.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: "canReadUserEducation", clickPath: "/today", provenance: "exact", config: [],
  },
  /* ---- Energy & nerve ----------------------------------------------------- */
  {
    id: "energy_full", label: "Energy full", group: "energy", defaultEnabled: false,
    description: "Your energy bar reached full. Re-arms after you spend below it.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 1 * 3600,
    requires: "canReadUserBars", clickPath: "/today", provenance: "exact", config: [],
  },
  {
    id: "energy_near_full", label: "Energy near full", group: "energy", defaultEnabled: false,
    description: "Your energy crossed your chosen threshold.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 1 * 3600,
    requires: "canReadUserBars", clickPath: "/today", provenance: "exact", config: ["nearFullThreshold"],
  },
  {
    id: "nerve_full", label: "Nerve full", group: "energy", defaultEnabled: false,
    description: "Your nerve bar reached full.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 1 * 3600,
    requires: "canReadUserBars", clickPath: "/today", provenance: "exact", config: [],
  },
  /* ---- Account & progression ---------------------------------------------- */
  {
    id: "daily_summary_ready", label: "Daily summary ready", group: "account", defaultEnabled: true,
    description: "A nudge that today's TornScope summary is ready — once per day, on your profile timezone.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 4 * 3600,
    requires: null, clickPath: "/today", provenance: "derived", config: ["summaryTimeMin"],
  },
  {
    id: "weekly_summary_ready", label: "Weekly summary ready", group: "account", defaultEnabled: true,
    description: "A nudge that your TornScope weekly summary is ready — once per week on Mondays (profile timezone). The summarized week runs Monday–Sunday in Torn time (UTC); delivery follows your daily-summary time.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 4 * 3600,
    requires: null, clickPath: "/today", provenance: "derived", config: [],
  },
  {
    id: "progression_milestone", label: "Progression milestones", group: "account", defaultEnabled: true,
    description: "A battlestat crossed one of your milestone thresholds. Once per milestone, ever.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: "canReadUserPersonalStats", clickPath: "/progression", provenance: "derived", config: [],
  },
  {
    id: "level_up", label: "Level ups", group: "account", defaultEnabled: true,
    description: "Your Torn level increased.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: "canReadUserBasic", clickPath: "/progression", provenance: "exact", config: [],
  },
  {
    id: "goal_achieved", label: "Goals achieved", group: "account", defaultEnabled: true,
    description: "One of your TornScope goals reached its target. Once per goal, ever.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: null, clickPath: "/goals", provenance: "derived", config: [],
  },
  {
    id: "goal_milestone", label: "Goal milestones", group: "account", defaultEnabled: true,
    description: "A goal crossed 50% / 75% / 90% of its target. Once per milestone, ever.",
    urgency: "low", quietHours: "defer", maxDeferralAgeSeconds: 48 * 3600,
    requires: null, clickPath: "/goals", provenance: "derived", config: [],
  },
  {
    id: "bank_matured", label: "Bank maturity", group: "account", defaultEnabled: true,
    description: "A city-bank investment reached its maturity date.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: "canReadUserMoney", clickPath: "/money", provenance: "exact", config: [],
  },
  /* ---- Economy ------------------------------------------------------------- */
  {
    id: "major_cash_movement", label: "Major cash movement", group: "economy", defaultEnabled: false,
    description: "A single wallet transaction above your threshold. Item sales are worded as asset sales, never profit.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 12 * 3600,
    requires: "canReadUserLogs", clickPath: "/money", provenance: "exact", config: ["cashThreshold"],
  },
  {
    id: "networth_movement", label: "Large net-worth change", group: "economy", defaultEnabled: false,
    description: "An official net-worth snapshot differed from the previous one by more than your threshold. Not a profit figure.",
    urgency: "normal", quietHours: "defer", maxDeferralAgeSeconds: 12 * 3600,
    requires: "canReadUserNetworth", clickPath: "/money", provenance: "derived", config: ["networthThreshold"],
  },
  {
    id: "significant_insight", label: "Notable insights", group: "economy", defaultEnabled: false,
    description: "One high-confidence insight per day at most — only findings that clear TornScope's significance gates.",
    urgency: "low", quietHours: "defer", maxDeferralAgeSeconds: 48 * 3600,
    requires: null, clickPath: "/insights", provenance: "derived", config: [],
  },
  /* ---- System --------------------------------------------------------------- */
  {
    id: "sync_degraded", label: "Sync problems", group: "system", defaultEnabled: true,
    description: "One or more data sources stopped updating. Grouped into a single alert per incident.",
    urgency: "time_sensitive", quietHours: "defer", maxDeferralAgeSeconds: 12 * 3600,
    requires: null, clickPath: "/sync", provenance: "exact", config: [],
  },
  {
    id: "sync_recovered", label: "Sync recovered", group: "system", defaultEnabled: false,
    description: "A previously failing source is healthy again.",
    urgency: "low", quietHours: "defer", maxDeferralAgeSeconds: 24 * 3600,
    requires: null, clickPath: "/sync", provenance: "exact", config: [],
  },
  {
    id: "capability_lost", label: "Access lost", group: "system", defaultEnabled: true,
    description: "Torn revoked or paused a key permission — history is retained, new data is no longer syncing.",
    urgency: "critical", quietHours: "defer", maxDeferralAgeSeconds: 12 * 3600,
    requires: null, clickPath: "/settings", provenance: "exact", config: [],
  },
];

/** 2.10.0: one Web Push type per proactive-alert trigger, generated from the
 *  alert registry (single source of truth — labels, severities and defaults
 *  can never drift from the rule catalog). Alert severities map to push
 *  urgency info → normal, warning/critical → time_sensitive: game events are
 *  never service-level "critical", so quiet hours always DEFER these pushes
 *  (never bypass, never silently drop). Thresholds are NOT typeConfig — they
 *  live in each alert rule's config and are edited via the Alerts page. */
const ALERT_NOTIFICATION_TYPES: NotificationTypeMeta[] = ALERT_TRIGGERS.map((t) => ({
  id: `alert_${t.id}`,
  label: t.label,
  description: t.description,
  group: "alerts",
  defaultEnabled: t.defaultEnabled,
  urgency: t.severity === "info" ? "normal" : "time_sensitive",
  quietHours: "defer",
  maxDeferralAgeSeconds: 24 * 3600,
  requires: null,
  clickPath: "/alerts",
  provenance: t.confidenceLabel,
  config: [],
}));

/**
 * 2.10.2: per-kind cooldown push types generated from the single
 * `cooldown_ready` alert trigger. The alert evaluator preserves the kind in
 * `AlertDelivery.payload.cooldownKind`; the push bridge maps it here so the
 * title, body, preference toggle and dedupe remain distinct end-to-end.
 * The generic `alert_cooldown_ready` type remains for legacy rows whose
 * payload predates 2.10.2.
 */
const COOLDOWN_ALERT_PUSH_TYPES: NotificationTypeMeta[] = (["drug", "medical", "booster"] as const).map((kind) => ({
  id: `alert_cooldown_ready_${kind}`,
  label: `${kind === "drug" ? "Drug" : kind === "medical" ? "Medical" : "Booster"} cooldown ready (alert)`,
  description: `A Proactive Alert fired because your ${kind} cooldown finished.`,
  group: "alerts",
  defaultEnabled: true,
  urgency: "time_sensitive",
  quietHours: "defer",
  maxDeferralAgeSeconds: 24 * 3600,
  requires: null,
  clickPath: "/alerts",
  provenance: "exact",
  config: [],
}));

export const NOTIFICATION_TYPES: NotificationTypeMeta[] = [...CANONICAL_NOTIFICATION_TYPES, ...ALERT_NOTIFICATION_TYPES, ...COOLDOWN_ALERT_PUSH_TYPES];
export const NOTIFICATION_TYPE_IDS = NOTIFICATION_TYPES.map((t) => t.id) as [string, ...string[]];

export function notificationType(id: string): NotificationTypeMeta | undefined {
  return NOTIFICATION_TYPES.find((t) => t.id === id);
}

/* -------------------------------------------------------------------------- */
/* Wire-level push delivery policy (2.10.1)                                    */
/* -------------------------------------------------------------------------- */

/**
 * Wire-level Web Push options, passed as the THIRD argument to
 * web-push's `sendNotification()`. This is deliberately a SEPARATE vocabulary
 * from `NotificationTypeMeta.urgency`: the registry urgency is TornScope's
 * internal quiet-hours/severity classification, while this is the RFC 8030
 * `Urgency` header the push service (FCM/APNs/Mozilla autopush) actually sees.
 *
 * WHY A SINGLE TABLE: before 2.10.1 no options were passed at all, so every
 * trigger inherited web-push's default (TTL = 4 weeks, urgency = normal).
 * That is exactly the "a stale cooldown arrives hours later" symptom: a push
 * service may retain a low-urgency message for days and deliver it whenever
 * the device reconnects. Actionable, time-bound triggers must expire with the
 * usefulness of their fact, not with the provider default.
 *
 * `topic` follows the Web Push topic contract (max 32 URL/filename-safe
 * Base64 chars). It is scoped PER TYPE, never per episode: the push service
 * may coalesce a burst of the same kind, but two distinct cooldown
 * occurrences must never collapse into one notification.
 */
export type PushUrgency = "very-low" | "low" | "normal" | "high";

export interface PushDeliveryOptions {
  /** Seconds the push service may retain the message (RFC 8030 `TTL`). */
  ttlSeconds: number;
  /** RFC 8030 `Urgency` header. */
  urgency: PushUrgency;
  /** Coalescing key (<= 32 URL-safe chars). */
  topic: string;
}

/**
 * Actionable triggers: the fact is only useful for a short window after it
 * happens. 1h TTL is long enough to survive a typical quiet-hours deferral
 * or a transient provider outage, short enough that an overnight push is
 * never delivered as if fresh. `high` urgency asks the push service to deliver
 * immediately instead of batching for device power savings.
 *
 * NOTE: `maxDeferralAgeSeconds` (registry) governs OUR deferral queue;
 * `ttlSeconds` here governs THE PROVIDER's retention. Both must be short for
 * actionable events or the "mosterd na de maaltijd" path reopens at the
 * provider. The two are intentionally kept in sync below.
 */
export const ACTIONABLE_PUSH_TYPES = [
  "cooldown_ready",
  "alert_cooldown_ready_drug",
  "alert_cooldown_ready_medical",
  "alert_cooldown_ready_booster",
  "oc_ready",
  "travel_landed",
  "bank_matured",
  "drug_cooldown",
  "medical_cooldown",
  "booster_cooldown",
  "travel_arrival",
  "travel_landing_10m",
  "travel_landing_5m",
  "travel_landing_2m",
  "hospital_release",
  "jail_release",
  "oc_ready_soon",
  "travel_landing_soon",
  "energy_full",
  "energy_near_full",
  "nerve_full",
  "sync_degraded",
  "capability_lost",
] as const;

const ACTIONABLE_SET = new Set<string>(ACTIONABLE_PUSH_TYPES);

/** Short, honest retention for time-bound facts. */
export const ACTIONABLE_PUSH_TTL_SECONDS = 3600;
/** Longer retention for informational/digest facts (still bounded, never 4w). */
export const DEFAULT_PUSH_TTL_SECONDS = 12 * 3600;

function pushTopic(typeId: string): string {
  // Deterministic, URL-safe, <= 32 chars. `alert_` prefixes are stripped so
  // generated alert types share a readable topic with their canonical peers.
  const base = typeId.replace(/^alert_/, "").replace(/[^A-Za-z0-9_-]/g, "-");
  return `ts-${base}`.slice(0, 32);
}

/**
 * THE single source of truth for wire-level push options. Generated from
 * NOTIFICATION_TYPES so a newly added trigger automatically gets a sane
 * default instead of silently falling back to the provider's 4-week TTL.
 */
export const PUSH_DELIVERY_POLICY: Record<string, PushDeliveryOptions> = Object.fromEntries(
  NOTIFICATION_TYPES.map((t) => {
    const actionable = ACTIONABLE_SET.has(t.id.replace(/^alert_/, "")) || ACTIONABLE_SET.has(t.id);
    return [
      t.id,
      {
        ttlSeconds: actionable ? ACTIONABLE_PUSH_TTL_SECONDS : DEFAULT_PUSH_TTL_SECONDS,
        urgency: actionable ? ("high" as PushUrgency) : ("normal" as PushUrgency),
        topic: pushTopic(t.id),
      },
    ];
  })
);

/**
 * Resolve the wire-level options for a notification type. Unknown/retired
 * types get a conservative bounded default — NEVER the provider's 4-week
 * default, and never `undefined` (which would reintroduce the bug silently).
 *
 * The explicit `test` type (API test-push) is not part of NOTIFICATION_TYPES
 * but still needs a policy: the user is actively waiting for it, so it gets
 * high urgency and a very short TTL.
 */
export const TEST_PUSH_OPTIONS: PushDeliveryOptions = {
  ttlSeconds: 300,
  urgency: "high",
  topic: "ts-test",
};

/**
 * 2.13.3: wire options BOUNDED by a fact's hard usefulness deadline.
 *
 * The registry TTL (3600s for actionable types) is the provider-retention
 * ceiling, but a T-2 travel warning delivered through it can legitimately
 * arrive at a reconnecting device long after the flight landed. When the
 * producer supplies `expiresAtSec` (the honest usefulness instant), the
 * provider TTL is clamped to the remaining window — an expired fact gets
 * TTL 0 and is never retained for later delivery. Without a deadline the
 * registry policy applies unchanged.
 */
/* -------------------------------------------------------------------------- */
/* Cross-engine duplicate suppression (2.13.3 final audit)                     */
/* -------------------------------------------------------------------------- */

/**
 * Several facts have BOTH a canonical notification type and a Proactive
 * Alert trigger (cooldowns, landing, bank, education, goal milestones,
 * sync incidents). Both engines default-on meant the same fact could push
 * twice — once per engine — with identical copy. The alert→push bridge
 * now suppresses its push when the canonical engine already delivered
 * (or deferred) the same fact, while preserving independent preferences:
 * suppression only triggers when a canonical ledger row EXISTS, which
 * requires the canonical toggle to have been ON at fact time (toggle-off
 * ingests create no row, so the alert push proceeds untouched; likewise
 * canonical capability/stale drops create no delivered row, leaving the
 * alert as the user's remaining path). The alert's own in-app inbox row
 * and channel deliveries are unaffected — this only prevents the second
 * *push* for one fact.
 *
 * Timer-family counterparts match on fact time within this window: both
 * engines reconstruct the same timer end from independent live fetches,
 * so their fact timestamps can drift by fetch latency (seconds), never by
 * minutes; 15 min is generous headroom that still cannot swallow a
 * genuinely distinct next episode (cooldowns/bank/education/flights all
 * run far longer). Goal milestones match on their exact canonical dedupe
 * identity instead (goal id + percentage from the alert payload).
 * Families whose alert and canonical triggers measure *different*
 * moments (OC almost-ready vs ready, bank-maturity-soon vs matured,
 * bar-capped duration vs bar-full crossing) deliberately do NOT map:
 * their thresholds are independently configured facts, not duplicates.
 */
export const ALERT_CANONICAL_WINDOW_SECONDS = 900;

export interface AlertCanonicalCounterpart {
  /** Canonical NotificationEvent type for the same fact. */
  type: string;
  /** Fact-time tolerance window (epoch sec) for timer/sync families. */
  windowSeconds: number;
  /** Exact canonical dedupeKey when identity is precise (goal milestones). */
  dedupeKey?: string;
}

export function alertCanonicalCounterpart(triggerType: string, payload: unknown): AlertCanonicalCounterpart | null {
  const p = (payload ?? {}) as { cooldownKind?: unknown; goalId?: unknown; fraction?: unknown };
  switch (triggerType) {
    case "cooldown_ready": {
      const kind = p.cooldownKind;
      if (kind !== "drug" && kind !== "medical" && kind !== "booster") return null; // legacy rows: kind unknown, never guess
      return { type: `${kind}_cooldown`, windowSeconds: ALERT_CANONICAL_WINDOW_SECONDS };
    }
    case "travel_landed":
      return { type: "travel_landed", windowSeconds: ALERT_CANONICAL_WINDOW_SECONDS };
    case "bank_matured":
      return { type: "bank_matured", windowSeconds: ALERT_CANONICAL_WINDOW_SECONDS };
    case "education_done":
      return { type: "education_complete", windowSeconds: ALERT_CANONICAL_WINDOW_SECONDS };
    case "sync_failure":
      return { type: "sync_degraded", windowSeconds: ALERT_CANONICAL_WINDOW_SECONDS };
    case "sync_recovery":
      return { type: "sync_recovered", windowSeconds: ALERT_CANONICAL_WINDOW_SECONDS };
    case "goal_milestone": {
      if (typeof p.goalId !== "string" || p.goalId === "" || typeof p.fraction !== "number" || !Number.isFinite(p.fraction)) return null;
      const pct = Math.round(p.fraction * 100);
      return { type: "goal_milestone", windowSeconds: 0, dedupeKey: `goal:milestone:${p.goalId}:${pct}` };
    }
    default:
      return null;
  }
}

export function pushOptionsForExpiry(typeId: string, expiresAtSec: number | null | undefined, nowSec: number): PushDeliveryOptions {
  const base = pushDeliveryOptions(typeId);
  if (expiresAtSec === null || expiresAtSec === undefined || !Number.isFinite(expiresAtSec)) return base;
  const remaining = Math.floor(expiresAtSec - nowSec);
  return { ...base, ttlSeconds: Math.max(0, Math.min(base.ttlSeconds, remaining)) };
}

export function pushDeliveryOptions(typeId: string): PushDeliveryOptions {
  if (typeId === "test") return TEST_PUSH_OPTIONS;
  // Canonical id wins. A bare trigger id (e.g. "cooldown_ready", used by
  // callers that hold an AlertTriggerId rather than a notification type) must
  // resolve to the SAME policy as its generated `alert_<trigger>` type —
  // otherwise the bridge and the registry could disagree about urgency/TTL.
  const direct = PUSH_DELIVERY_POLICY[typeId];
  if (direct) return direct;
  const generated = PUSH_DELIVERY_POLICY[`alert_${typeId}`];
  if (generated) return generated;
  return {
    ttlSeconds: DEFAULT_PUSH_TTL_SECONDS,
    urgency: "normal",
    topic: pushTopic(typeId),
  };
}

/** Defaults for every type toggle, keyed by type id. */
export const DEFAULT_TYPE_TOGGLES: Record<string, boolean> = Object.fromEntries(
  NOTIFICATION_TYPES.map((t) => [t.id, t.defaultEnabled])
);

/**
 * Legacy preference maps used pre-registry category ids. Each legacy key
 * fans out to the types it used to cover; existing user choices survive.
 * `attention` was a dead toggle (no producer ever emitted it) and drops.
 */
const LEGACY_TOGGLE_MAP: Record<string, string[]> = {
  // F6 fix (2.10.2): the legacy `travel` key meant "ALL travel pushes". It
  // must also fan out to the three new pre-landing warning ids, otherwise a
  // user who stored `{ travel: false }` in 2.10.1 silently inherits the
  // default-ON T-2 warning they explicitly opted out of.
  travel: ["travel_arrival", "travel_landed", "travel_landing_10m", "travel_landing_5m", "travel_landing_2m"],
  hospital_jail: ["hospital_release", "jail_release"],
  cooldowns: ["drug_cooldown", "medical_cooldown", "booster_cooldown"],
  education: ["education_complete"],
  bank: ["bank_matured"],
  energy_nerve: ["energy_full", "nerve_full"],
  mail: ["mail"],
  items: ["items"],
  money: ["money"],
  trades: ["trades"],
  rentals: ["rentals"],
  faction_oc: ["faction_oc"],
};

/**
 * Normalize a stored toggle map to canonical type ids. Legacy keys are
 * applied only where the new key has no explicit stored value yet; unknown
 * keys (e.g. the dead `attention`) are ignored.
 */
export function normalizeTypeToggles(stored: Record<string, boolean> | null | undefined): Record<string, boolean> {
  const merged: Record<string, boolean> = { ...DEFAULT_TYPE_TOGGLES };
  if (!stored) return merged;
  for (const [key, value] of Object.entries(stored)) {
    const targets = LEGACY_TOGGLE_MAP[key];
    if (targets) {
      for (const target of targets) {
        if (merged[target] === DEFAULT_TYPE_TOGGLES[target]) merged[target] = value;
      }
    } else if (notificationType(key)) {
      merged[key] = value;
    }
  }
  return merged;
}

/* -------------------------------------------------------------------------- */
/* Per-type configuration                                                      */
/* -------------------------------------------------------------------------- */

export const TYPE_CONFIG_DEFAULTS = {
  /** energy_near_full threshold (absolute energy). */
  nearFullThreshold: 135,
  /** major_cash_movement threshold (absolute $ per transaction). */
  cashThreshold: 50_000_000,
  /** networth_movement threshold (absolute $ change between snapshots). */
  networthThreshold: 100_000_000,
  /** daily_summary_ready local delivery time (minutes since midnight). */
  summaryTimeMin: 8 * 60,
  /** oc_ready_soon window (minutes before an OC becomes ready). */
  ocSoonMinutes: 12 * 60,
  /** Heads-up pre-alert thresholds — conservative defaults (2.0.5). */
  travelPreMin: 2,
  drugPreMin: 2,
  boosterPreMin: 0,
  medicalPreMin: 0,
  ocPreMin: 5,
  bankPreMin: 10,
} as const;

/** Allowed heads-up pre-alert thresholds (minutes before the event) — a
 *  typed set, never free-text seconds. 0 = pre-alert off (at-event only). */
export const HEADSUP_PRE_OPTIONS = {
  travel: [0, 1, 2, 5],
  drug: [0, 1, 2, 5],
  booster: [0, 1, 2, 5],
  medical: [0, 1, 2, 5],
  oc: [0, 2, 5, 10],
  bank: [0, 5, 10, 30],
} as const;

function preMinSchema(options: readonly number[]) {
  return z.union(options.map((v) => z.literal(v)) as [z.ZodLiteral<number>, z.ZodLiteral<number>, ...z.ZodLiteral<number>[]]).optional();
}

export const TypeConfigSchema = z.object({
  nearFullThreshold: z.number().int().min(1).max(1000).optional(),
  cashThreshold: z.number().min(0).max(10_000_000_000).optional(),
  networthThreshold: z.number().min(0).max(1_000_000_000_000).optional(),
  summaryTimeMin: z.number().int().min(0).max(1439).optional(),
  ocSoonMinutes: z.number().int().min(15).max(7 * 24 * 60).optional(),
  /** Heads-up pre-alert thresholds (minutes before the event). */
  travelPreMin: preMinSchema(HEADSUP_PRE_OPTIONS.travel),
  drugPreMin: preMinSchema(HEADSUP_PRE_OPTIONS.drug),
  boosterPreMin: preMinSchema(HEADSUP_PRE_OPTIONS.booster),
  medicalPreMin: preMinSchema(HEADSUP_PRE_OPTIONS.medical),
  ocPreMin: preMinSchema(HEADSUP_PRE_OPTIONS.oc),
  bankPreMin: preMinSchema(HEADSUP_PRE_OPTIONS.bank),
});
export type TypeConfig = z.infer<typeof TypeConfigSchema>;
/** All fields present — what producers receive (defaults filled in). */
export type ResolvedTypeConfig = Required<TypeConfig>;

export function normalizeTypeConfig(stored: unknown): ResolvedTypeConfig {
  const parsed = TypeConfigSchema.safeParse(stored ?? {});
  return { ...TYPE_CONFIG_DEFAULTS, ...(parsed.success ? parsed.data : {}) };
}

/* -------------------------------------------------------------------------- */
/* Quiet-hours policy                                                          */
/* -------------------------------------------------------------------------- */

export interface QuietHoursSettings {
  startMin: number | null;
  endMin: number | null;
  /** Critical alerts may bypass quiet hours (user choice; default true). */
  bypassCritical: boolean;
}

export type QuietHoursDecision =
  | { action: "deliver" }
  | { action: "defer"; /** Earliest delivery: the quiet-hours end, epoch seconds. */ deliverAtSec: number }
  | { action: "suppress"; reason: "quiet_hours" };

/** True when `nowLocalMin` falls inside the (possibly overnight) window. */
export function isWithinQuietHours(startMin: number, endMin: number, nowLocalMin: number): boolean {
  return startMin < endMin ? nowLocalMin >= startMin && nowLocalMin < endMin : nowLocalMin >= startMin || nowLocalMin < endMin;
}

/**
 * Central quiet-hours policy. Explicit user action (the test push) is never
 * deferred: nothing about it can be stale. CRITICAL types bypass when the
 * preference allows; everything else defers per its registry behavior —
 * quiet hours never silently destroy an event anymore, the deferral queue
 * carries it (and expires it) instead.
 */
export function decideQuietHours(
  type: NotificationTypeMeta,
  quiet: QuietHoursSettings,
  nowLocalMin: number,
  opts: { quietEndSec: number | null; explicit?: boolean }
): QuietHoursDecision {
  if (quiet.startMin === null || quiet.endMin === null) return { action: "deliver" };
  if (!isWithinQuietHours(quiet.startMin, quiet.endMin, nowLocalMin)) return { action: "deliver" };
  if (opts.explicit) return { action: "deliver" };
  if (type.urgency === "critical") {
    return quiet.bypassCritical ? { action: "deliver" } : { action: "suppress", reason: "quiet_hours" };
  }
  if (type.quietHours === "defer") {
    if (opts.quietEndSec === null) return { action: "suppress", reason: "quiet_hours" };
    return { action: "defer", deliverAtSec: opts.quietEndSec };
  }
  return { action: "suppress", reason: "quiet_hours" };
}

/* -------------------------------------------------------------------------- */
/* Delivery reasons (machine → human readable in one place)                    */
/* -------------------------------------------------------------------------- */

export const DELIVERY_REASONS = [
  "quiet_hours",
  "disabled_by_user",
  "missing_capability",
  "insufficient_confidence",
  "duplicate",
  "rate_limited",
  "expired",
  "demo_suppressed",
  "invalid_subscription",
  "device_disabled",
  "stale_event",
  "unsupported_browser",
  "provider_rejected",
] as const;
export type DeliveryReason = (typeof DELIVERY_REASONS)[number];

export const DELIVERY_REASON_LABELS: Record<DeliveryReason, string> = {
  quiet_hours: "Quiet hours",
  disabled_by_user: "Disabled by you",
  missing_capability: "API key lacks the required permission",
  insufficient_confidence: "Source data was not reliable enough",
  duplicate: "Already notified",
  rate_limited: "Rate limited",
  expired: "No longer useful by delivery time",
  demo_suppressed: "Demo profile — no real alerts",
  invalid_subscription: "Device subscription expired",
  device_disabled: "Device was disabled",
  stale_event: "Event was too old to notify",
  unsupported_browser: "Browser does not support push",
  provider_rejected: "Push service rejected the delivery",
};

/* -------------------------------------------------------------------------- */
/* Provider send outcomes (shared by the API test path and the worker)         */
/* -------------------------------------------------------------------------- */

/**
 * What the Web Push provider said about one send attempt:
 * - "sent"          — provider accepted (2xx). Proves acceptance, not display.
 * - "gone"          — 404/410: the subscription no longer exists. Revoke it.
 * - "rate-limited"  — 429: retry later with backoff; never revoke.
 * - "rejected"      — 401/403/4xx-auth: provider refused (bad VAPID subject,
 *                     bad keys, forbidden). Never revoke — the subscription
 *                     itself may be fine (1.0.3: Apple 403 BadJwtToken was a
 *                     server-config issue, and the subscription was valid).
 * - "network-error" — no HTTP status: DNS/TLS/timeout. Retry, never revoke.
 */
export type PushSendOutcome = "sent" | "gone" | "rate-limited" | "rejected" | "network-error";

/** Classify a web-push error by its provider status code. */
export function classifyPushSendOutcome(statusCode: number | undefined): PushSendOutcome {
  switch (statusCode) {
    case 404:
    case 410:
      return "gone";
    case 429:
      return "rate-limited";
    case 401:
    case 403:
      return "rejected";
    default:
      return "network-error";
  }
}

/** Safe provider-reason extraction: parses the provider body for a
 *  `"reason"` field (Apple/autopush convention) without ever logging the
 *  body itself, which can echo endpoint tokens. */
export function providerRejectionReason(body: unknown): string | null {
  if (typeof body !== "string" || body.length === 0 || body.length > 200) return null;
  try {
    const parsed = JSON.parse(body) as { reason?: unknown };
    return typeof parsed.reason === "string" ? parsed.reason.slice(0, 60) : null;
  } catch {
    return null;
  }
}

/** Delivery lifecycle statuses. Web Push proves ACCEPTANCE, never display. */
export const DELIVERY_STATUSES = [
  "pending",
  "deferred",
  "sent",
  "failed",
  "invalid_subscription",
  "suppressed",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/**
 * Event-level lifecycle (one logical event per profile, not per device).
 * These are the states actually PERSISTED in `NotificationEvent.status`.
 * Provider acceptance is recorded in `providerAcceptedAt`, NOT as a status —
 * a push service accepting a message never proves device presentation.
 */
export const NOTIFICATION_EVENT_STATUSES = ["pending", "deferred", "delivered", "failed", "suppressed", "expired"] as const;
export type NotificationEventStatus = (typeof NOTIFICATION_EVENT_STATUSES)[number];

/**
 * 2.10.2 conceptual lifecycle vocabulary, used in diagnostics and docs.
 * `Detected → Scheduled → Due → Dispatched → Accepted / Failed / Expired`,
 * with `Deferred`, `Suppressed`, `Cancelled`, `Duplicate` and
 * `Invalid subscription` as explicit outcomes. Not every conceptual state is
 * a separate DB row: detection/scheduling/dispatch are recorded as nullable
 * timestamps on the event, deadline cancellation as a machine outcome in the
 * persisted schedule, and a duplicate as `ingest()`'s `"duplicate"` result
 * (no second row, by the unique `(userId, dedupeKey)` constraint).
 */
export const NOTIFICATION_LIFECYCLE_STATES = [
  "detected", "scheduled", "due", "deferred", "dispatched", "accepted",
  "delivered", "failed", "expired", "suppressed", "cancelled", "duplicate",
  "invalid_subscription",
] as const;
export type NotificationLifecycleState = (typeof NOTIFICATION_LIFECYCLE_STATES)[number];

/* -------------------------------------------------------------------------- */
/* Attention classifier (timeline titles → drafts)                             */
/* -------------------------------------------------------------------------- */

export interface AttentionClassification {
  /** Canonical notification type this event belongs to. */
  type: string;
  urgency: NotificationUrgency;
  /** Notification title (always safe — no sensitive detail). */
  title: string;
  /** Default body — privacy-first: no amounts, senders or item names. */
  body: string;
  /** Richer body used only when sensitiveDetails is enabled. */
  sensitiveBody: string | null;
  /** Stable dedupe key component: type + parsed identity (idempotent). */
  eventKey: string;
  /** In-app destination for notification click. */
  clickPath: string;
}

/**
 * Classify a normalized Timeline title into a notification draft, or null
 * when the event is not notification-worthy. Patterns are grounded in real
 * stored Torn titles (verified against production data).
 */
export function classifyAttentionEvent(title: string): AttentionClassification | null {
  const t = title.trim();

  // ---- Rental offers / extensions (attention-worthy, high value) ----------
  const rentalExt = /^(.+?) has offered you a (\d+) day extension on the rental of their (.+?) for \$([\d,]+)(?:\.\d+)?/i.exec(t);
  if (rentalExt) {
    const [, player, days, property, amount] = rentalExt as unknown as [string, string, string, string, string, string];
    const pretty = Number(amount.replace(/,/g, "")).toLocaleString("en-US");
    return {
      type: "rentals",
      urgency: "time_sensitive",
      title: "Rental offer",
      body: `${player} offered a ${days}-day ${property} rental extension.`,
      sensitiveBody: `${player} offered a ${days}-day ${property} rental extension for $${pretty}.`,
      eventKey: `rental:${player}:${days}:${property}:${amount}`,
      clickPath: "/timeline",
    };
  }
  if (/^Property rental market (extension )?rent(er)?/i.test(t) && /extension/i.test(t)) {
    return {
      type: "rentals",
      urgency: "time_sensitive",
      title: "Rental offer",
      body: "A property rental extension offer was made.",
      sensitiveBody: null,
      eventKey: `rental-market:${t}`,
      clickPath: "/timeline",
    };
  }
  const rentalEnd = /^Your rental agreement with (.+?) for the lease of their (.+?) is coming to an end/i.exec(t);
  if (rentalEnd) {
    const [, player, property] = rentalEnd;
    return {
      type: "rentals",
      urgency: "time_sensitive",
      title: "Rental ending soon",
      body: `Your rental agreement with ${player} (${property}) is coming to an end.`,
      sensitiveBody: null,
      eventKey: `rental-end:${player}:${property}`,
      clickPath: "/timeline",
    };
  }

  // ---- Trades -------------------------------------------------------------
  const tradeAccepted = /^(.+?) has accepted the trade titled ["“](.+)["”]/i.exec(t);
  if (tradeAccepted) {
    const [, player, tradeTitle] = tradeAccepted;
    return {
      type: "trades",
      urgency: "time_sensitive",
      title: "Trade updated",
      body: `${player} accepted a trade — your confirmation is required.`,
      sensitiveBody: `${player} accepted the trade titled "${tradeTitle}" — your confirmation is required.`,
      eventKey: `trade-accept:${player}:${tradeTitle}`,
      clickPath: "/timeline",
    };
  }
  if (/^Trade (accepted|completed)$/i.test(t)) {
    return {
      type: "trades",
      urgency: "time_sensitive",
      title: "Trade updated",
      body: `A trade was ${t.split(" ")[1]!.toLowerCase()}.`,
      sensitiveBody: null,
      eventKey: `trade-state:${t}`,
      clickPath: "/timeline",
    };
  }

  // ---- Mail ---------------------------------------------------------------
  if (/\bmail\b/i.test(t) && /(got|received|new|sent)/i.test(t)) {
    return {
      type: "mail",
      urgency: "normal",
      title: "New Torn mail",
      body: "You received a new message.",
      sensitiveBody: null,
      eventKey: `mail:${t}`,
      clickPath: "/timeline",
    };
  }

  // ---- Item received ------------------------------------------------------
  if (/sent you an item/i.test(t) || (/gave you \d+ ?x? ?/i.test(t) && /item/i.test(t))) {
    return {
      type: "items",
      urgency: "normal",
      title: "Item received",
      body: "Someone sent you an item.",
      sensitiveBody: t,
      eventKey: `item:${t}`,
      clickPath: "/timeline",
    };
  }

  // ---- Money received (activity; OFF by default) --------------------------
  if (/^Money receive$/i.test(t)) {
    return {
      type: "money",
      urgency: "normal",
      title: "Money received",
      body: "New incoming money detected.",
      sensitiveBody: null,
      eventKey: `money:${t}`,
      clickPath: "/money",
    };
  }

  // ---- Faction payouts ----------------------------------------------------
  if (/^Faction payout money (balance )?receive$/i.test(t) || /^Faction give money receive$/i.test(t)) {
    const oc = /balance/i.test(t);
    return {
      type: "faction_oc",
      urgency: "normal",
      title: oc ? "OC payout received" : "Faction payout received",
      body: oc ? "An OC payout was credited to your faction balance." : "A faction payout was credited to you.",
      sensitiveBody: null,
      eventKey: `faction-payout:${t}`,
      clickPath: "/faction",
    };
  }

  // ---- OC initiated (you participated) ------------------------------------
  const ocInit = /^The (.+?) scenario you participated in has been initiated/i.exec(t);
  if (ocInit) {
    return {
      type: "faction_oc",
      urgency: "time_sensitive",
      title: "OC started",
      body: `The ${ocInit[1]} scenario you joined has been initiated.`,
      sensitiveBody: null,
      eventKey: `oc-init:${ocInit[1]}`,
      clickPath: "/faction",
    };
  }

  // ---- Education / bank completion (2.13.3: NOT classified here) ----------
  // These facts have exactly ONE notification producer: the live-timer
  // transition detector (TIMER_RULES). Before 2.13.3 the timeline classifier
  // ALSO emitted them under title-only dedupe keys, so (a) only the first
  // such event per title could EVER notify, and (b) once that key differed,
  // the same maturity/completion could push twice with different wording.
  // The timeline rows themselves are unaffected — they still appear in the
  // Timeline pages/logs; they simply no longer draft notifications.

  return null;
}

/** Parse helper exposed for tests: extract the money amount from a rental title. */
export function parseRentalAmount(title: string): number | null {
  const m = /\$([\d,]+)(?:\.\d+)?/.exec(title);
  return m ? Number(m[1]!.replace(/,/g, "")) : null;
}

/* -------------------------------------------------------------------------- */
/* Timer transitions (live-state diffing — single source of truth)             */
/* -------------------------------------------------------------------------- */

export interface LiveTimerState {
  cooldownDrugEndsAt?: number | null;
  cooldownMedicalEndsAt?: number | null;
  cooldownBoosterEndsAt?: number | null;
  travelLandsAt?: number | null;
  /**
   * 2.10.2 (F13 fix): whether the travel selection was actually present in
   * the Torn response. A partial / permission-limited response has NO travel
   * data; `travelLandsAt: null` from such a response means "NOT OBSERVED",
   * not "the flight landed". Consumers must not emit `travel_landed` or cancel
   * deadlines when this is false. Undefined is treated as observed for
   * backwards compatibility with hand-built fixtures.
   */
  travelObserved?: boolean;
  /**
   * 2.13.3: the flight's landing destination from the same Torn travel
   * selection ("UAE" outbound, "Torn" while returning home). Metadata like
   * `travelObserved`, never a timer rule: it travels with `travelLandsAt`
   * in the persisted previous state so the actual-landing transition can
   * name where the flight landed. Null/undefined = unknown → generic copy.
   */
  travelDestination?: string | null;
  /**
   * 2.13.3: per-selection presence flags, same honesty contract as
   * `travelObserved`. A partial / permission-limited /user response that
   * omits a selection must never read as "every timer in it finished":
   * transitions for rules in an unobserved selection are suppressed.
   * Undefined = observed (backwards compatibility with stored fixtures).
   */
  cooldownsObserved?: boolean;
  educationObserved?: boolean;
  bankObserved?: boolean;
  barsObserved?: boolean;
  basicObserved?: boolean;
  hospitalizedUntil?: number | null;
  jailedUntil?: number | null;
  educationEndsAt?: number | null;
  bankMaturesAt?: number | null;
  energyFullAt?: number | null;
  nerveFullAt?: number | null;
}

/** Numeric timer keys only — observed flags and travelDestination are metadata, never rules. */
type TimerKey = Exclude<
  keyof LiveTimerState,
  "travelObserved" | "travelDestination" | "cooldownsObserved" | "educationObserved" | "bankObserved" | "barsObserved" | "basicObserved"
>;

interface TimerRule {
  key: TimerKey;
  type: string;
  label: string;
  readyLabel: string;
  /** Overrides the registry click path for more specific destinations. */
  clickPath?: string;
  /** 2.13.3: selection-presence flag that must not be false for this rule to fire. */
  observedKey?: "travelObserved" | "cooldownsObserved" | "educationObserved" | "bankObserved" | "barsObserved" | "basicObserved";
}

/** The tracked live timers. Keys are stable: rule + end timestamp.
 *  Energy is deliberately NOT here — its full/near-full state is owned by the
 *  bars-snapshot producer (fresh 5-minute snapshots + explicit re-arm
 *  hysteresis). Nerve stays on this live-timer path: one notification path
 *  per bar, never both. */
/**
 * 2.10.2: copy comes from the central composition module so the exact same
 * title/body reaches push, the delivery ledger and the diagnostics view.
 * `travel_arrival` is a legacy id: the engine now emits `travel_landed`.
 */
export const TIMER_RULES: TimerRule[] = [
  { key: "travelLandsAt", type: "travel_landed", label: "You have landed", readyLabel: "Your flight has landed. You can act again.", observedKey: "travelObserved" },
  { key: "hospitalizedUntil", type: "hospital_release", label: "Hospital release", readyLabel: "You have been released from hospital.", observedKey: "basicObserved" },
  { key: "jailedUntil", type: "jail_release", label: "Jail release", readyLabel: "You have been released from jail.", observedKey: "basicObserved" },
  { key: "cooldownDrugEndsAt", type: "drug_cooldown", label: "Drug cooldown ready", readyLabel: "Your drug cooldown has finished. You can use drugs again.", observedKey: "cooldownsObserved" },
  { key: "cooldownMedicalEndsAt", type: "medical_cooldown", label: "Medical cooldown ready", readyLabel: "Your medical cooldown has finished. You can use medical items again.", observedKey: "cooldownsObserved" },
  { key: "cooldownBoosterEndsAt", type: "booster_cooldown", label: "Booster cooldown ready", readyLabel: "Your booster cooldown has finished. You can use boosters again.", observedKey: "cooldownsObserved" },
  { key: "educationEndsAt", type: "education_complete", label: "Education completed", readyLabel: "Your education course has completed.", observedKey: "educationObserved" },
  { key: "bankMaturesAt", type: "bank_matured", label: "Bank investment matured", readyLabel: "Your bank investment has matured.", clickPath: "/money", observedKey: "bankObserved" },
  { key: "nerveFullAt", type: "nerve_full", label: "Nerve full", readyLabel: "Your nerve is full.", observedKey: "barsObserved" },
];

export interface TimerTransitionEvent {
  type: string;
  urgency: NotificationUrgency;
  title: string;
  body: string;
  eventKey: string;
  clickPath: string;
  /**
   * 2.13.3: the observed end that just elapsed (epoch sec). Callers use it
   * as the event's `occurredAt` so ingest's staleness gate judges the FACT
   * time — after worker downtime a long-finished cooldown expires as stale
   * instead of being delivered fresh as if it just happened.
   */
  endedAt: number;
  /** 2.13.3: landing destination for travel_landed copy, when known. */
  destination?: string | null;
}

/**
 * Diff the previous and current live-state snapshots: a timer that was
 * active (end in the future) and has now crossed its end emits exactly one
 * transition event with a STABLE key (rule + end timestamp), so the delivery
 * ledger can dedupe restarts and re-evaluations. Also returns the soonest
 * active end (+grace) so callers sleep until something can change.
 */
/**
 * 2.10.2: `occurrences` is an OPTIONAL persisted map (rule.key → stable
 * episode id). `fetchLiveTimers` reconstructs each end as `now + remaining`,
 * so the raw end drifts by fetch latency. When the caller supplies the map,
 * the STABLE id (recorded while the timer was active) is used for the dedupe
 * key instead of the drifting reconstruction. The map is updated by
 * `trackTimerOccurrences()` below and persisted by the engine.
 *
 * Without the map (legacy callers / pure tests) behavior is unchanged: the
 * key falls back to `prevEnd`, which the NotificationEvent unique constraint
 * still dedupes for a single observation.
 */
export function diffTimerTransitions(
  previous: LiveTimerState | null,
  current: LiveTimerState,
  nowSec: number,
  graceSeconds = 45,
  occurrences?: Record<string, number> | null
): { events: TimerTransitionEvent[]; nextEligibleAt: number | null } {
  const events: TimerTransitionEvent[] = [];
  let nextEligibleAt: number | null = null;
  for (const rule of TIMER_RULES) {
    const prevEnd = previous?.[rule.key] ?? null;
    const curEnd = current[rule.key] ?? null;
    // 2.13.3 honesty guard: an unobserved selection is not evidence that
    // its timers finished. Suppress the transition (the engine also keeps
    // the last known value forward, so the genuine transition still fires
    // once the selection is observable again).
    const unobserved = rule.observedKey !== undefined && current[rule.observedKey] === false;
    if (!unobserved && prevEnd !== null && curEnd === null && prevEnd <= nowSec + graceSeconds) {
      const meta = notificationType(rule.type);
      const stable = occurrences?.[rule.key];
      const identity = typeof stable === "number" && Number.isFinite(stable) ? stable : prevEnd;
      // Central composition (notification-compose.ts): identical copy on
      // every delivery path. The actual landing names its destination
      // when the previous observation recorded one.
      const destination = rule.type === "travel_landed"
        ? normalizeTravelDestination(previous?.travelDestination ?? current.travelDestination)
        : null;
      const copy = rule.type === "travel_landed"
        ? composeTravelLanded(destination)
        : (composeNotification(rule.type) ?? { title: rule.label, body: rule.readyLabel });
      events.push({
        type: rule.type,
        urgency: meta?.urgency ?? "time_sensitive",
        title: copy.title,
        body: copy.body,
        eventKey: `${rule.key}:ended:${identity}`,
        clickPath: rule.clickPath ?? meta?.clickPath ?? "/today",
        endedAt: prevEnd,
        destination,
      });
    }
    if (curEnd !== null && curEnd > nowSec) {
      const eligible = curEnd + graceSeconds;
      if (nextEligibleAt === null || eligible < nextEligibleAt) nextEligibleAt = eligible;
    }
  }
  return { events, nextEligibleAt };
}

/**
 * Maintain stable per-timer episode ids from a fresh observation.
 *
 * An id is OPENED the first time a timer is observed active and KEPT while it
 * stays active (so a reconstructed end drifting by a few seconds cannot mint a
 * second episode). It is CLOSED when the timer is no longer active, so the
 * next cooldown of the same kind opens a genuinely new episode. Seeding from
 * an existing active timer keeps in-flight episodes stable across upgrades
 * and worker restarts.
 */
export function trackTimerOccurrences(
  previous: Record<string, number> | null | undefined,
  current: LiveTimerState,
  nowSec: number
): Record<string, number> {
  const next: Record<string, number> = { ...(previous ?? {}) };
  for (const rule of TIMER_RULES) {
    // 2.13.3 final audit: an unobserved selection carries no evidence the
    // episode closed — keep its stable occurrence id instead of deleting
    // it (deleting would mint a fresh identity when the selection returns,
    // risking a second transition identity for one episode).
    if (rule.observedKey !== undefined && current[rule.observedKey] === false) continue;
    const end = current[rule.key] ?? null;
    const active = typeof end === "number" && end > nowSec;
    if (active) {
      if (next[rule.key] === undefined) next[rule.key] = end!;
    } else {
      delete next[rule.key];
    }
  }
  return next;
}

/* -------------------------------------------------------------------------- */
/* Travel landing pre-alert (2.0.5 heads-up)                                   */
/* -------------------------------------------------------------------------- */

/**
 * One-shot pre-alert for an in-progress flight: fires once `now` has crossed
 * `landsAt - preMinutes` (and the flight has not already landed). The
 * deterministic event key (`travelLandsAt:pre:<landsAt>:<preMinutes>`) makes
 * the push idempotent across worker restarts and re-evaluations — the
 * existing NotificationEvent unique constraint dedupes it. `preMinutes = 0`
 * disables the pre-alert (the existing at-landing transition still fires).
 */
export function travelLandingPreAlert(
  current: LiveTimerState,
  nowSec: number,
  preMinutes: number
): TimerTransitionEvent | null {
  const landsAt = current.travelLandsAt ?? null;
  if (preMinutes <= 0 || landsAt === null || landsAt <= nowSec) return null;
  const fireAt = landsAt - preMinutes * 60;
  if (nowSec < fireAt) return null;
  const meta = notificationType("travel_landing_soon");
  const dest = normalizeTravelDestination(current.travelDestination);
  const where = dest === null ? "" : ` in ${dest}`;
  return {
    type: "travel_landing_soon",
    urgency: meta?.urgency ?? "time_sensitive",
    title: "Landing soon",
    body:
      preMinutes >= 1
        ? `Your flight lands${where} in about ${preMinutes} minute${preMinutes === 1 ? "" : "s"}.`
        : `Your flight is about to land${where}.`,
    eventKey: `travelLandsAt:pre:${landsAt}:${preMinutes}`,
    clickPath: meta?.clickPath ?? "/today",
    endedAt: landsAt,
    destination: dest,
  };
}

/* -------------------------------------------------------------------------- */
/* Sync-system coalescing                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Word a grouped sync-problem notification from machine state. Deliberately
 * free of internal jargon ("money_logs worker stale_running" never ships) —
 * resource labels are humanized and the click target explains the details.
 */
export function syncProblemCopy(failing: string[], humanLabels: Record<string, string>): { title: string; body: string } {
  const n = failing.length;
  if (n === 1) {
    const label = humanLabels[failing[0]!] ?? "Some data";
    return { title: "Data source needs attention", body: `${label} is no longer updating.` };
  }
  return { title: "Data sources need attention", body: `${n} data sources are no longer updating — check Sync Status.` };
}

export function capabilityLostCopy(resources: string[], humanLabels: Record<string, string>): { title: string; body: string } {
  const n = resources.length;
  const what = n === 1 ? (humanLabels[resources[0]!] ?? "A data source") : `${n} data sources`;
  return {
    title: "Torn access was removed",
    body: `${what} stopped syncing. Your existing history is retained; new data is no longer collected.`,
  };
}
