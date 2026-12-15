import { getPrismaClient } from "@tornscope/database";
import {
  classifyAttentionEvent,
  composeDrugCooldown,
  composeNotification,
  composeTravelWarning,
  DEFAULT_TYPE_TOGGLES,
  diffTimerTransitions,
  normalizeTornTimestamp,
  normalizeTypeConfig,
  normalizeTypeToggles,
  notificationType,
  reconcileTravelDeadlines,
  trackTimerOccurrences,
  alertCanonicalCounterpart,
  travelLandingPreAlert,
  travelLandedEventKey,
  boundedNextWake,
  parseTravelSchedule,
  TRAVEL_SCHEDULE_KEY,
  TRAVEL_THRESHOLDS,
  type LiveTimerState,
  type TravelThreshold,
} from "@tornscope/shared";
import { TornApiClient, type RateLimiter } from "@tornscope/torn-api";
import { getWorkerContext } from "../context.js";
import { env, logger } from "../env.js";
import {
  evaluateSystemProducer,
  evaluateEnergyProducer,
  evaluateProgressionProducer,
  evaluateEconomyProducer,
  evaluateDailySummaryProducer,
  evaluateWeeklySummaryProducer,
} from "./producers.js";
import { evaluateGoalsProducer, evaluateInsightProducer, evaluateOcProducer } from "./goals.js";
import { ingest } from "./ingest.js";
import { decryptor, flushDeferredForUser, MAX_EVENTS_PER_TICK, pushReady, retryFailedForUser } from "./delivery.js";
import { mapWithConcurrency, resolveBoundedConcurrency } from "../concurrency.js";
import type { IngestContext } from "./delivery.js";

// AUD-37 (2.17.0) compatibility re-exports: ingest + delivery were
// mechanically extracted to ingest.ts/delivery.ts; existing importers
// (tests, alerts bridge) keep working through engine.ts unchanged.
export { ingest, SOURCE_MAX_AGE_SECONDS } from "./ingest.js";
export {
  deliverEvent,
  flushDeferredForUser,
  pushEndpointDnsVerdict,
  RETRY_BACKOFF_MINUTES,
  retryFailedForUser,
} from "./delivery.js";
export type { IngestContext, IngestOutcome, NotificationDraft, PushEndpointDnsVerdict } from "./delivery.js";

/**
 * Central notification engine (runs inside the existing worker process).
 *
 * ARCHITECTURE (docs/NOTIFICATIONS.md):
 *   producers (thin, state-transition driven)
 *     → ingest(): ONE canonical path — registry lookup, preference toggle,
 *       capability gate, freshness gate, profile-level dedupe
 *       (NotificationEvent.userId+dedupeKey unique), quiet-hours decision
 *       (deliver / DEFER with expiry / suppress with machine reason)
 *     → per-device deliveries (pending → sent | failed→bounded retry |
 *       invalid_subscription + revoke on 404/410)
 *
 * Sources, evaluated at most every MIN_EVALUATE_SECONDS:
 * 1. DEFERRED FLUSH — deferred events whose quiet hours ended; stale ones
 *    expire instead of delivering useless morning alerts.
 * 2. RETRY — bounded backoff for transient push failures.
 * 3. TIMER TRANSITIONS — one live Torn call per user ONLY when a tracked
 *    timer can have changed (nextEligibleAt), never a per-minute poll.
 *    (Energy/nerve are NOT timers — they are owned by the bars producer.)
 * 4. TIMELINE ATTENTION — only TimelineEvents inserted AFTER the last
 *    evaluated id AND after the activation boundary (enabledAt), so
 *    backfills and history imports can never flood.
 * 5. BARS / SYSTEM / PROGRESSION / ECONOMY / DAILY SUMMARY producers —
 *    each with its own first-observation suppression and age guards
 *    (see producers.ts).
 *
 * Demo profiles are never evaluated and never push.
 */

const MIN_EVALUATE_SECONDS = 120;
/** AUD-21 (2.17.0): bounded per-user concurrency (scheduler pattern:
 *  default 8, clamped 1..32; NOTIFICATIONS_USER_CONCURRENCY overrides,
 *  then SCHEDULER_USER_CONCURRENCY). */
const NOTIFICATIONS_USER_CONCURRENCY = resolveBoundedConcurrency(
  process.env.NOTIFICATIONS_USER_CONCURRENCY ?? process.env.SCHEDULER_USER_CONCURRENCY
);
const TIMER_GRACE_SECONDS = 45;
/** Bars snapshots older than this never drive energy notifications. */
export const BARS_MAX_AGE_SECONDS = 15 * 60;

let lastRunAt = 0;

export function timelineActivationBoundary(enabledAt: Date): Date {
  return new Date(enabledAt.getTime() - 60_000);
}

/** One live Torn call for all timer sources (single /user selection set).
 *  Shared with the proactive-alerts engine — the same observation feeds both
 *  notification timers and alert rules, never a second poll loop. */
export async function fetchLiveTimers(userId: string, tornBaseUrl: string, minIntervalMs: number): Promise<LiveTimerState | null> {
  const db = getPrismaClient();
  const cred = await db.apiCredential.findFirst({ where: { userId, revokedAt: null }, orderBy: { createdAt: "desc" } });
  if (!cred) return null;
  let apiKey: string;
  try {
    apiKey = decryptor().decrypt(cred);
  } catch {
    return null;
  }
  const selections = "bars,cooldowns,education,travel,money,basic";
  // AUD-41: via the torn-api client (same endpoint + raw shape), now paced
  // by the worker context's PROCESS-WIDE limiter — the same instance every
  // sync client shares — instead of a fresh per-call limiter that paced
  // nothing (one request per client). The client's own limiter remains the
  // fallback only if the context cannot be built; the decrypt above has
  // already failed closed to null in that case, so this is belt-and-braces.
  // The shared limiter's interval is env.tornMinRequestIntervalMs, the same
  // value both callers pass as minIntervalMs. The client throws on Torn
  // error envelopes/network failure; the historic contract of this boundary
  // is null = "no live state", preserved by the catch on getRaw below.
  let sharedLimiter: RateLimiter | undefined;
  try {
    sharedLimiter = getWorkerContext().rateLimiter;
  } catch {
    sharedLimiter = undefined;
  }
  const torn = new TornApiClient(apiKey, {
    baseUrl: tornBaseUrl,
    minRequestIntervalMs: minIntervalMs,
    rateLimiter: sharedLimiter,
    logger: {
      debug: (obj, msg) => logger.debug(obj, msg),
      warn: (obj, msg) => logger.warn(obj, msg),
      error: (obj, msg) => logger.error(obj, msg),
    },
  });
  const page = await torn.getRaw("/user", { selections }).catch(() => null);
  if (!page) return null;
  const body = page.data as {
    cooldowns?: { drug?: unknown; medical?: unknown; booster?: unknown } | null;
    travel?: { time_left?: unknown; traveling?: unknown; arrival_at?: unknown; destination?: unknown } | null;
    education?: { current?: { until?: unknown } | null } | null;
    money?: { city_bank?: { until?: unknown } | null } | null;
    bars?: { energy?: unknown; nerve?: unknown } | null;
    basic?: { status?: { until?: unknown; state?: unknown } | null } | null;
  } | null;
  if (!body || typeof body !== "object") return null;

  const now = Math.floor(Date.now() / 1000);
  const cd: { drug?: unknown; medical?: unknown; booster?: unknown } = body.cooldowns ?? {};
  const toTs = (sec: unknown): number | null => (typeof sec === "number" && sec > 0 ? now + sec : null);
  // F13 fix (2.10.2): distinguish "travel not observable" from "observed
  // empty / landed". A partial or permission-limited /user response can omit
  // the travel selection entirely; treating that as a landing used to cancel
  // all deadlines and emit a false `travel_landed`.
  // 2.10.2 hotfix: Torn API v2 has NO `traveling` boolean — its travel
  // selection is `{ destination, method, departed_at, arrival_at, time_left }`
  // (see UserTravelSchema). The legacy v1 check was therefore always false:
  // no flight was ever observed, no deadline was persisted, and T-10/T-5/T-2
  // warnings were never created. `time_left > 0` is the in-flight signal;
  // `arrival_at` is the stable landing instant (as in the cockpit path).
  const travel = body.travel;
  const travelObserved = travel !== undefined && travel !== null &&
    typeof travel === "object" &&
    (typeof travel.time_left === "number" || typeof travel.traveling === "boolean");
  const inFlight = travelObserved &&
    (typeof travel.time_left === "number" ? travel.time_left > 0 : travel.traveling === true);
  const travelLandsAt = inFlight
    ? (typeof travel.arrival_at === "number" && travel.arrival_at > now ? travel.arrival_at : toTs(travel.time_left))
    : null;
  // 2.13.3: capture the landing destination from the SAME travel selection
  // (target country outbound; "Torn" while returning home). It is the
  // canonical destination the Today service resolves — never a hardcoded
  // country list. Only meaningful in flight; grounded/abroad observations
  // carry null so stale destinations cannot leak into later copy.
  const travelDestination = inFlight && typeof travel.destination === "string" && travel.destination.trim() !== ""
    ? travel.destination
    : null;
  // 2.13.3 P0 fix — v2 field shapes (UserEducationSchema/UserBarSchema in
  // @tornscope/torn-api; the Today service reads the same fields):
  //  * education: `{ complete, current: { id, until } | null }` — there is
  //    NO `timeleft` field, so educationEndsAt was permanently null and the
  //    education_complete / education_done timers could never fire.
  //  * bars: `full_time` (NOT `fulltime`) — seconds remaining, or an
  //    absolute unix time on older vintages (buildLiveBar's rule in
  //    shared today.ts). nerve_full / bar_capped were likewise dead.
  const barFullAt = (bar: unknown): number | null => {
    const fullTime = (bar as { full_time?: unknown } | null)?.full_time;
    if (typeof fullTime !== "number" || fullTime <= 0) return null;
    const fullAt = fullTime >= 1e9 ? fullTime : now + fullTime;
    // Already-full reads as null (the transition detector's "finished"
    // signal), exactly like Torn's full_time = 0.
    return fullAt > now ? fullAt : null;
  };
  // Education/bank: normalize (absolute, ms, or seconds-remaining shapes),
  // then map an already-past end to null — Torn clears these at completion,
  // and null is what lets the transition detector fire exactly once.
  const activeUntil = (value: unknown): number | null => {
    if (typeof value !== "number" || value <= 0) return null;
    const end = normalizeTornTimestamp(value, now);
    return end > now ? end : null;
  };
  const educationUntil = body.education?.current?.until;
  const cityBankUntil = body.money?.city_bank?.until;
  const observed = (selection: unknown): boolean => selection !== undefined && selection !== null && typeof selection === "object";
  return {
    cooldownDrugEndsAt: toTs(cd.drug),
    cooldownMedicalEndsAt: toTs(cd.medical),
    cooldownBoosterEndsAt: toTs(cd.booster),
    travelObserved,
    travelLandsAt,
    travelDestination,
    // 2.13.3: per-selection presence. A partial response reports the
    // selection unobserved instead of letting null timers read as
    // "finished" (see LiveTimerState observed flags).
    cooldownsObserved: observed(body.cooldowns),
    educationObserved: observed(body.education),
    bankObserved: observed(body.money),
    barsObserved: observed(body.bars),
    basicObserved: observed(body.basic),
    hospitalizedUntil: typeof body.basic?.status?.until === "number" && body.basic?.status?.state === "Hospital" ? body.basic.status.until : null,
    jailedUntil: typeof body.basic?.status?.until === "number" && body.basic?.status?.state === "Jail" ? body.basic.status.until : null,
    educationEndsAt: activeUntil(educationUntil),
    bankMaturesAt: activeUntil(cityBankUntil),
    energyFullAt: barFullAt(body.bars?.energy),
    nerveFullAt: barFullAt(body.bars?.nerve),
  };
}

/** Machine-readable lifecycle counters persisted in systemState (2.10.2). */
export const NOTIFICATION_DIAGNOSTICS_KEY = "notificationDiagnostics";
export interface NotificationDiagnostics {
  detected: number;
  scheduled: number;
  dispatched: number;
  accepted: number;
  failed: number;
  expired: number;
  deferred: number;
  suppressed: number;
  cancelled: number;
  lastFailureCategory: string | null;
  lastSuccessAtSec: number | null;
  lastFailureAtSec: number | null;
  schedulingDelayTotalSec: number;
  schedulingDelayCount: number;
}

export function emptyDiagnostics(): NotificationDiagnostics {
  return {
    detected: 0, scheduled: 0, dispatched: 0, accepted: 0, failed: 0, expired: 0,
    deferred: 0, suppressed: 0, cancelled: 0, lastFailureCategory: null,
    lastSuccessAtSec: null, lastFailureAtSec: null, schedulingDelayTotalSec: 0, schedulingDelayCount: 0,
  };
}

/** Merge a set of counter deltas into the persisted diagnostics slice. */
async function bumpDiagnostics(userId: string, delta: Partial<Record<keyof NotificationDiagnostics, number | string | null>>): Promise<void> {
  const db = getPrismaClient();
  const raw = (await db.notificationState.findUnique({ where: { userId }, select: { systemState: true } }))?.systemState ?? {};
  const slice = (raw as Record<string, unknown>);
  const prev = (slice[NOTIFICATION_DIAGNOSTICS_KEY] ?? {}) as Partial<NotificationDiagnostics>;
  const merged: NotificationDiagnostics = { ...emptyDiagnostics(), ...prev };
  for (const [k, v] of Object.entries(delta)) {
    if (typeof v === "number" && Number.isFinite(v)) {
      (merged as unknown as Record<string, number>)[k] = ((merged as unknown as Record<string, number>)[k] ?? 0) + v;
    } else if (v === null || typeof v === "string") {
      (merged as unknown as Record<string, unknown>)[k] = v;
    }
  }
  await db.notificationState.upsert({
    where: { userId },
    create: { userId, lastTimelineSeq: 0n, systemState: { ...slice, [NOTIFICATION_DIAGNOSTICS_KEY]: merged } as never },
    update: { systemState: { ...slice, [NOTIFICATION_DIAGNOSTICS_KEY]: merged } as never },
  }).catch(() => undefined);
}

/** Test seam: injectable clock + live fetcher, no real Torn API in tests. */
export interface TimerEvalDeps {
  nowSec?: number;
  fetcher?: (userId: string, baseUrl: string, minIntervalMs: number) => Promise<LiveTimerState | null>;
}

/**
 * Deadline-aware timer evaluation (2.10.2).
 *
 * ROOT CAUSES FIXED HERE
 *  - `diffTimerTransitions().events` were computed and DISCARDED (the 2.0.5
 *    regression): all cooldown / release / education / bank / landing /
 *    nerve notifications are now ingested.
 *  - A T-2 warning could be skipped by the 120s global throttle: deadlines
 *    are now PERSISTED and reconciled against a fresh observation, with a
 *    bounded wake that is never gated by MIN_EVALUATE_SECONDS.
 *  - A failed /user fetch used to black out all deadline awareness for 600s:
 *    the schedule is now kept untouched until a fresh observation arrives.
 *  - Reconstructed timer ends drifted, minting duplicate episodes: stable
 *    per-kind occurrence ids are persisted in systemState.
 */
export async function evaluateTimerAndDeadlines(
  userId: string,
  ctx: IngestContext,
  state: { previousState: unknown; nextEligibleAt: Date | null; systemState: unknown } | null,
  deps: TimerEvalDeps = {}
): Promise<void> {
  const db = getPrismaClient();
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000);
  const systemState = (state?.systemState ?? {}) as Record<string, unknown>;
  const schedule = parseTravelSchedule(systemState[TRAVEL_SCHEDULE_KEY]);
  const occurrences = (systemState.timerOccurrences ?? null) as Record<string, number> | null;

  // Is a persisted deadline DUE? If so we MUST run even when the generic
  // polling gate says "not eligible" — this is what makes T-2 reliable.
  // F12: `armedDue` holds a deadline that became due on a tick with no future
  // pending deadline; it must also force processing on a restart/delay.
  const isDue = (d: { desiredDeliveryAt: number; expiresAt: number; sourceAt: number }): boolean =>
    nowSec >= d.desiredDeliveryAt && nowSec <= d.expiresAt && nowSec < d.sourceAt;
  const dueDeadline = schedule.pending.some(isDue) || schedule.armedDue.some(isDue);
  const eligible = state?.nextEligibleAt === null || state?.nextEligibleAt === undefined || state.nextEligibleAt.getTime() <= nowSec * 1000;
  if (!pushReady() || (!eligible && !dueDeadline)) return;

  let current: LiveTimerState | null = null;
  try {
    current = deps.fetcher
      ? await deps.fetcher(userId, env.tornBaseUrl, env.tornMinRequestIntervalMs)
      : await fetchLiveTimers(userId, env.tornBaseUrl, env.tornMinRequestIntervalMs);
  } catch (err) {
    logger.warn({ userId, err: (err as Error).message }, "notification timer fetch failed");
  }

  const enabledThresholds: TravelThreshold[] = TRAVEL_THRESHOLDS.filter((m) => {
    const id = `travel_landing_${m}m`;
    return ctx.toggles[id] === true;
  });
  const landingEnabled = ctx.toggles.travel_landed === true;

  // ---- 1. Persisted travel deadline schedule -----------------------------
  // An API failure (current === null) passes observation=null so the schedule
  // is preserved. A PARTIAL response without the travel selection (F13) is
  // also not a fresh travel observation: re-assert the last KNOWN flight id
  // (or "no flight" when none was tracked) instead of letting a missing field
  // masquerade as a landing. Due deadlines from the persisted schedule still
  // fire; nothing is cancelled and no false `travel_landed` is emitted.
  const travelUsable = current !== null && current.travelObserved !== false;
  const reconciled = reconcileTravelDeadlines({
    observation: current === null
      ? null
      : travelUsable
        ? { travelLandsAt: current.travelLandsAt ?? null, travelDestination: current.travelDestination ?? null }
        : { travelLandsAt: schedule.flightId, travelDestination: current.travelDestination ?? null },
    nowSec,
    previous: schedule,
    enabledThresholds,
    landingEnabled,
  });

  await bumpDiagnostics(userId, {
    scheduled: reconciled.stats.scheduled > 0 ? 1 : 0,
    cancelled: reconciled.stats.cancelled,
    expired: reconciled.stats.expired,
  });

  for (const d of reconciled.due) {
    // 2.13.3: name the landing destination — persisted on the deadline,
    // falling back to the current observation for pre-2.13.3 schedules.
    const copy = composeTravelWarning(d.thresholdMinutes as TravelThreshold, d.destination ?? current?.travelDestination);
    const outcome = await ingest(userId, {
      type: d.type,
      dedupeKey: d.eventKey,
      // The FACT is the warning deadline, not the still-future landing.
      // Using the landing instant here would make the ledger claim the event
      // happened in the future and would skew quiet-hours deferral expiry.
      occurredAt: d.desiredDeliveryAt,
      title: copy.title,
      body: copy.body,
      clickPath: "/today",
      detectedAtSec: nowSec,
      scheduledAtSec: d.desiredDeliveryAt,
      // Honest usefulness deadline from the persisted schedule: NEVER past
      // the actual landing. Quiet-hours deferral and bounded retries both
      // consult this value, so a missed T-N can never become a late heads-up.
      expiresAtSec: d.expiresAt,
      eventSource: "torn-live/travel-deadline",
    }, ctx);
    if (outcome === "created") {
      await bumpDiagnostics(userId, { detected: 1, schedulingDelayTotalSec: Math.max(0, nowSec - d.desiredDeliveryAt), schedulingDelayCount: 1 });
    }
  }

  // ---- 2. Timer transitions (the loop that 2.0.5 deleted) ----------------
  if (current !== null) {
    const previous = (state?.previousState ?? null) as LiveTimerState | null;
    // F13 fix (travel), generalized in the 2.13.3 final audit: when a
    // selection was NOT observable in this response, its null ends mean
    // "unknown", not "finished". Carry the last known values forward for
    // EVERY unobserved selection — diffing against nulls would fabricate
    // transitions today, and persisting nulls as the baseline would lose
    // a genuine transition that completes during the unobserved window.
    // The diff's own observed-guards suppress anything this tick; the
    // carried baseline lets the real transition fire on the next
    // observed tick.
    const diffCurrent: LiveTimerState = { ...current };
    if (previous !== null) {
      if (current.travelObserved === false) {
        diffCurrent.travelLandsAt = previous.travelLandsAt ?? null;
        diffCurrent.travelDestination = previous.travelDestination ?? null;
      }
      if (current.cooldownsObserved === false) {
        diffCurrent.cooldownDrugEndsAt = previous.cooldownDrugEndsAt ?? null;
        diffCurrent.cooldownMedicalEndsAt = previous.cooldownMedicalEndsAt ?? null;
        diffCurrent.cooldownBoosterEndsAt = previous.cooldownBoosterEndsAt ?? null;
      }
      if (current.educationObserved === false) diffCurrent.educationEndsAt = previous.educationEndsAt ?? null;
      if (current.bankObserved === false) diffCurrent.bankMaturesAt = previous.bankMaturesAt ?? null;
      if (current.barsObserved === false) {
        diffCurrent.nerveFullAt = previous.nerveFullAt ?? null;
        diffCurrent.energyFullAt = previous.energyFullAt ?? null;
      }
      if (current.basicObserved === false) {
        diffCurrent.hospitalizedUntil = previous.hospitalizedUntil ?? null;
        diffCurrent.jailedUntil = previous.jailedUntil ?? null;
      }
    }
    const { events: rawEvents, nextEligibleAt } = diffTimerTransitions(previous, diffCurrent, nowSec, TIMER_GRACE_SECONDS, occurrences);
    // F13: drop a fabricated landing when travel was not observable.
    const events = travelUsable ? rawEvents : rawEvents.filter((e) => e.type !== "travel_landed");
    const nextOccurrences = trackTimerOccurrences(occurrences, diffCurrent, nowSec);
    for (const event of events) {
      // Central composition: identical wording everywhere. The copy comes
      // from diffTimerTransitions (which composes centrally, including the
      // destination-aware landing copy) — re-composing here by type alone
      // would lose the destination. The actual landing is a distinct event
      // from any pre-landing warning.
      const drug = event.type === "drug_cooldown" ? composeDrugCooldown() : null;
      const title = drug ? drug.title : event.title;
      const body = drug ? drug.body : event.body;
      const outcome = await ingest(userId, {
        type: event.type,
        // Actual landing uses its own stable identity, never a warning key.
        // F17: ONE canonical format shared with the cockpit cue and docs.
        dedupeKey: event.type === "travel_landed"
          ? travelLandedEventKey(previous?.travelLandsAt ?? current.travelLandsAt ?? nowSec)
          : event.eventKey,
        // 2.13.3: the FACT time is when the timer elapsed, not when the
        // worker got around to evaluating it — ingest's staleness gate
        // then expires long-finished timers after downtime instead of
        // delivering them as fresh.
        occurredAt: event.endedAt ?? nowSec,
        title,
        body,
        clickPath: event.clickPath,
        detectedAtSec: nowSec,
        eventSource: "torn-live/timer-transition",
      }, ctx);
      if (outcome === "created") await bumpDiagnostics(userId, { detected: 1 });
    }

    // Bounded, deadline-aware wake. Never blacked out by a failed fetch;
    // never tighter than MIN_POLL_SECONDS (Torn API rate limit).
    const wakeAt = boundedNextWake(nowSec, [
      nextEligibleAt,
      reconciled.nextWakeAtSec,
    ].filter((v): v is number => v !== null).reduce<number | null>((a, v) => (a === null || v < a ? v : a), null));
    // F3 fix: `bumpDiagnostics()` (and other producers) write to systemState
    // DURING this evaluation. `systemState` above is a snapshot taken before
    // those writes, so spreading it here used to silently wipe the counters.
    // Re-read the freshest slice and merge over it.
    const freshSystemState = (await db.notificationState.findUnique({
      where: { userId },
      select: { systemState: true },
    }))?.systemState ?? {};
    await db.notificationState.update({
      where: { userId },
      data: {
        // F13 (generalized 2.13.3): never persist an UNOBSERVED selection's
        // nulls as the baseline — carry last known ends forward (see
        // diffCurrent construction), so a transition completing during a
        // partial-response window still fires on the next observed tick.
        previousState: diffCurrent as never,
        nextEligibleAt: new Date(wakeAt * 1000),
        systemState: {
          ...(freshSystemState as Record<string, unknown>),
          [TRAVEL_SCHEDULE_KEY]: reconciled.next,
          timerOccurrences: nextOccurrences,
        } as never,
      },
    });
  } else {
    // API failure: keep previousState, keep the schedule, wake soon but not
    // excessively. NO 600s deadline-blind blackout (the old bug).
    const wakeAt = boundedNextWake(nowSec, reconciled.nextWakeAtSec);
    await db.notificationState.update({
      where: { userId },
      data: { nextEligibleAt: new Date(wakeAt * 1000) },
    }).catch(() => undefined);
  }
}

/** @deprecated legacy single-threshold heads-up retained for compatibility. */
export function legacyTravelPreAlert(nowSec: number, current: LiveTimerState, preMinutes: number): ReturnType<typeof travelLandingPreAlert> {
  return travelLandingPreAlert(current, nowSec, preMinutes);
}

/**
 * Per-user evaluation. Exported as a test seam (same precedent as
 * `evaluateTimerAndDeadlines`): DB-backed tests call it directly to bypass
 * the 120s `evaluateNotifications` tick throttle, whose module-level
 * `lastRunAt` would otherwise make order-dependent tests flaky.
 */
export async function evaluateUser(userId: string, timezone: string): Promise<void> {  const db = getPrismaClient();
  const prefs = await db.notificationPreference.findUnique({ where: { userId } });
  if (!prefs) return;
  const [credential] = await Promise.all([
    db.apiCredential.findFirst({ where: { userId, revokedAt: null }, select: { capabilities: true, accessLevel: true } }),
  ]);
  const { hasCompleteCapabilityShape, normalizeCapabilitiesWithFallback } = await import("@tornscope/shared");
  const capabilities = credential && hasCompleteCapabilityShape(credential.capabilities)
    ? (normalizeCapabilitiesWithFallback(credential.capabilities, credential.accessLevel) as Record<string, boolean> | null)
    : null;

  const ctx: IngestContext = {
    userId,
    timezone,
    toggles: normalizeTypeToggles({ ...DEFAULT_TYPE_TOGGLES, ...(prefs.categories as Record<string, boolean> | null) }),
    sensitiveDetails: prefs.sensitiveDetails,
    quiet: { startMin: prefs.quietStartMin, endMin: prefs.quietEndMin, bypassCritical: prefs.bypassCritical },
    enabledAtSec: Math.floor(prefs.enabledAt.getTime() / 1000),
    capabilities,
    config: normalizeTypeConfig(prefs.typeConfig),
  };

  await flushDeferredForUser(userId, ctx);
  await retryFailedForUser(userId);

  // ---- Timeline attention: only rows beyond the cursor AND after activation
  let state = await db.notificationState.findUnique({ where: { userId } });
  let lastSeq = state?.lastTimelineSeq ?? 0n;
  const newest = await db.timelineEvent.findFirst({ where: { userId }, orderBy: { seq: "desc" }, select: { seq: true } });
  const maxSeq: bigint = newest?.seq ?? 0n;
  if (state === null) {
    // FIRST OBSERVATION (2.10.2 regression fix, B2/F1): establish a baseline
    // at the current high-water mark and DO NOT interpret any historical
    // timeline row as a new event. We deliberately do NOT `return` here —
    // the deadline scheduler and stored-data producers must still run on
    // this first tick — but `lastSeq` MUST be advanced to `maxSeq` first,
    // otherwise the `maxSeq > lastSeq` branch below would replay up to 20
    // recent timeline events as pushes. Restoring the 2.10.1 early return is
    // equally correct for replay, but would delay the new deadline scheduler
    // by one 120s quantum; advancing the cursor keeps both properties.
    await db.notificationState.create({ data: { userId, lastTimelineSeq: maxSeq } });
    lastSeq = maxSeq;
    // Re-read so downstream producers see the freshly created row (with its
    // empty systemState) instead of a stale `null` snapshot.
    state = await db.notificationState.findUnique({ where: { userId } });
  }
  if (maxSeq > lastSeq) {
    const rows = await db.timelineEvent.findMany({
      where: { userId, seq: { gt: lastSeq }, occurredAt: { gte: timelineActivationBoundary(prefs.enabledAt) } },
      orderBy: { id: "asc" },
      take: MAX_EVENTS_PER_TICK,
      select: { id: true, title: true, seq: true, occurredAt: true },
    });
    for (const row of rows) {
      const cls = classifyAttentionEvent(row.title);
      if (cls === null) continue;
      await ingest(userId, {
        type: cls.type,
        // 2.13.3 P0 fix: the classifier's eventKey is built from templated
        // timeline TITLES ("Money receive", "You got a mail from X"), which
        // repeat verbatim for genuinely new facts. Keying the profile-level
        // dedupe on the title alone suppressed every repeat FOREVER (the
        // unique (userId, dedupeKey) row already existed). The timeline
        // row's stable id makes each real event distinct while replays of
        // the same row stay idempotent.
        dedupeKey: `${cls.eventKey}:${row.id}`,
        occurredAt: Math.floor(row.occurredAt.getTime() / 1000),
        title: cls.title,
        body: cls.body,
        sensitiveBody: cls.sensitiveBody,
        clickPath: cls.clickPath,
      }, ctx);
    }
    if (rows.length === MAX_EVENTS_PER_TICK) {
      // More rows pending: advance to the last processed row only.
      const lastProcessed = rows[rows.length - 1]!.seq;
      await db.notificationState.update({ where: { userId }, data: { lastTimelineSeq: lastProcessed } });
      return;
    }
    await db.notificationState.update({ where: { userId }, data: { lastTimelineSeq: maxSeq } });
  }

  // ---- Deadline-aware timers (2.10.2) -------------------------------------
  // A single live observation feeds BOTH the persisted travel deadline
  // schedule AND the timer-transition detector. Nothing is discarded.
  await evaluateTimerAndDeadlines(userId, ctx, state);

  // ---- Stored-data producers (bars energy, system, progression, economy) --
  // Each owns its NotificationState.systemState slice and persists it via
  // updateSystemState; first observation initializes state without notifying.
  const updateSystemState = async (patch: Record<string, unknown>): Promise<void> => {
    const current = (await db.notificationState.findUnique({ where: { userId }, select: { systemState: true } }))?.systemState ?? {};
    await db.notificationState.update({
      where: { userId },
      data: { systemState: { ...(current as Record<string, unknown>), ...patch } as never },
    }).catch(() => undefined);
  };
  await evaluateEnergyProducer(ctx, (state?.systemState ?? null) as Record<string, unknown> | null, updateSystemState, BARS_MAX_AGE_SECONDS);
  await evaluateSystemProducer(ctx, (state?.systemState ?? null) as Record<string, unknown> | null, updateSystemState);
  await evaluateProgressionProducer(ctx, (state?.systemState ?? null) as Record<string, unknown> | null, updateSystemState);
  await evaluateEconomyProducer(ctx, (state?.systemState ?? null) as Record<string, unknown> | null, updateSystemState);
  await evaluateDailySummaryProducer(ctx, updateSystemState);
  await evaluateWeeklySummaryProducer(ctx, updateSystemState);
  await evaluateGoalsProducer(ctx, (state?.systemState ?? null) as Record<string, unknown> | null, updateSystemState);
  await evaluateOcProducer(ctx, (state?.systemState ?? null) as Record<string, unknown> | null, updateSystemState);
  await evaluateInsightProducer(ctx, updateSystemState);

  // ---- Proactive alerts (2.10.0): committed alert deliveries → Web Push ---
  await evaluateAlertDeliveriesForPush(userId, ctx);
}

/**
 * Proactive alerts → Web Push (2.10.1 cursor fix).
 *
 * ROOT CAUSE THIS FIXES: the 2.10.0 implementation re-read EVERY
 * AlertDelivery since `enabledAt` on every tick, ordered oldest-first with
 * `take: 20`. Once a profile had >20 committed alerts, those 20 oldest rows
 * (all absorbed as `duplicate` by ingest) permanently occupied the whole
 * batch — a NEW cooldown alert never reached push again.
 *
 * CURSOR: stored in the EXISTING `NotificationState.systemState` Json slice
 * (the same slice every other producer uses) as `alertPushCursorAtSec`.
 * No Prisma migration, no new column, no new table. We cursor on `createdAt`
 * (commit order), NOT `occurredAt` (fact time): a late commit can legitimately
 * carry an old `occurredAt`, and a fact-time cursor would skip it forever.
 *
 * UPGRADE BEHAVIOR (backward compatibility is sacred): when the cursor key is
 * absent — every existing install on the first 2.10.1 tick — we initialize it
 * to `now()` and RETURN WITHOUT offering any historical row. No deploy-time
 * spam, no inbox-history rewrite, no duplicate push. Only alerts committed
 * AFTER the upgrade are eligible. The cursor then advances to the last
 * processed row's `createdAt` (not `now()`), so a backlog larger than one
 * batch drains across ticks instead of being skipped; ingest's unique
 * (userId, dedupeKey) constraint makes any overlap idempotent.
 *
 * `enabledAt` remains a defensive lower bound (ingest enforces it anyway),
 * and retired trigger types are still ignored.
 */
const ALERT_PUSH_CURSOR_KEY = "alertPushCursorAtSec";

export async function evaluateAlertDeliveriesForPush(userId: string, ctx: IngestContext): Promise<void> {
  const db = getPrismaClient();
  const state = await db.notificationState.findUnique({
    where: { userId },
    select: { systemState: true },
  });
  const systemState = (state?.systemState ?? null) as Record<string, unknown> | null;
  const storedCursor = systemState?.[ALERT_PUSH_CURSOR_KEY];
  const nowSec = Math.floor(Date.now() / 1000);

  // First run after upgrade: seed at "now" and deliberately process NOTHING.
  // Without this guard, seeding at 0 would replay the entire alert history.
  if (typeof storedCursor !== "number" || !Number.isFinite(storedCursor)) {
    await db.notificationState.upsert({
      where: { userId },
      create: { userId, lastTimelineSeq: 0n, systemState: { [ALERT_PUSH_CURSOR_KEY]: nowSec } as never },
      update: { systemState: { ...(systemState ?? {}), [ALERT_PUSH_CURSOR_KEY]: nowSec } as never },
    }).catch(() => undefined);
    return;
  }

  const cursorAt = new Date(storedCursor * 1000);
  const enabledSince = new Date((ctx.enabledAtSec - 60) * 1000);
  const rows = await db.alertDelivery.findMany({
    where: {
      userId,
      createdAt: { gt: cursorAt },
      occurredAt: { gte: enabledSince },
    },
    orderBy: { createdAt: "asc" },
    take: MAX_EVENTS_PER_TICK,
    select: {
      triggerType: true, dedupeKey: true, occurredAt: true,
      createdAt: true, title: true, message: true, payload: true,
      status: true, deferredUntil: true,
    },
  });
  if (rows.length === 0) return;

  // 2.13.3: respect the alert RULE's quiet hours. A row committed as
  // `deferred` (quiet window) must not push early — before this fix the
  // bridge selected by cursor alone, so push fired inside quiet hours
  // while the Discord dispatch correctly waited. Stop the batch at the
  // first not-yet-due deferred row and advance the cursor only past the
  // rows actually processed; the deferred row is re-selected next tick
  // (its createdAt stays > cursor) and pushes once its window ends.
  let processedThroughSec: number | null = null;
  for (const row of rows) {
    if (row.status === "deferred" && row.deferredUntil !== null && row.deferredUntil.getTime() > nowSec * 1000) {
      break;
    }
    // 2.10.2: preserve the cooldown KIND through push ingestion. A
    // `cooldown_ready` alert carries `payload.cooldownKind`; map it to the
    // per-kind push type so title, body, toggle and dedupe stay distinct.
    const payload = row.payload as { cooldownKind?: unknown } | null;
    const kind = typeof payload?.cooldownKind === "string" ? payload.cooldownKind : null;
    const perKind = kind === "drug" || kind === "medical" || kind === "booster"
      ? `alert_cooldown_ready_${kind}`
      : null;
    const type = row.triggerType === "cooldown_ready" && perKind !== null
      ? perKind
      : `alert_${row.triggerType}`;
    if (!notificationType(type)) {
      // Retired trigger: never pushable — advance past it so it cannot
      // wedge the cursor behind a deferred row forever.
      processedThroughSec = Math.floor(row.createdAt.getTime() / 1000);
      continue;
    }
    // 2.13.3 final audit — shared cross-engine dedupe: if the canonical
    // engine already delivered (or quiet-deferred) this same fact, skip
    // the second push. A canonical ledger row only exists when the user
    // had that toggle ON (toggle-off creates no row), so independent
    // preferences are preserved exactly: canonical-off ⇒ alert pushes;
    // canonical-on ⇒ one push total. The alert's inbox row and channel
    // deliveries already happened in the alerts engine and are untouched.
    const counterpart = alertCanonicalCounterpart(row.triggerType, row.payload);
    if (counterpart !== null) {
      const factSec = Math.floor(row.occurredAt.getTime() / 1000);
      const canonicalHit = counterpart.dedupeKey
        ? await db.notificationEvent.findFirst({
            where: { userId, type: counterpart.type, dedupeKey: counterpart.dedupeKey, status: { in: ["delivered", "pending", "deferred"] } },
            select: { id: true },
          })
        : await db.notificationEvent.findFirst({
            where: {
              userId, type: counterpart.type, status: { in: ["delivered", "pending", "deferred"] },
              occurredAt: { gte: new Date((factSec - counterpart.windowSeconds) * 1000), lte: new Date((factSec + counterpart.windowSeconds) * 1000) },
            },
            select: { id: true },
          });
      if (canonicalHit !== null) {
        await bumpDiagnostics(userId, { suppressed: 1 });
        processedThroughSec = Math.floor(row.createdAt.getTime() / 1000);
        continue;
      }
    }
    const composed = perKind !== null ? composeNotification(type.replace("alert_cooldown_ready_", "") + "_cooldown") : null;
    await ingest(userId, {
      type,
      dedupeKey: `alert:${row.dedupeKey}`,
      occurredAt: Math.floor(row.occurredAt.getTime() / 1000),
      // Prefer the persisted (already per-kind) copy; fall back to central
      // composition for any row whose stored copy is still generic.
      title: composed?.title ?? row.title,
      body: composed?.body ?? row.message,
      clickPath: "/alerts",
      // F11 fix: only cooldown-sourced alerts are labelled as such; every
      // other alert→push bridge row keeps the generic alert-rule provenance.
      eventSource: perKind !== null ? "alert-rule/cooldown" : "alert-rule",
    }, ctx);
    processedThroughSec = Math.floor(row.createdAt.getTime() / 1000);
  }

  // Advance only past rows actually processed (never past a not-yet-due
  // deferred row), so a >20-row backlog drains on the next ticks. Merge
  // over the current slice to preserve other producers' keys (a concurrent
  // producer write must not be clobbered by this cursor update).
  if (processedThroughSec === null) return;
  const fresh = (await db.notificationState.findUnique({ where: { userId }, select: { systemState: true } }))?.systemState ?? {};
  const lastCreatedAtSec = processedThroughSec;
  await db.notificationState.update({
    where: { userId },
    data: {
      systemState: {
        ...(fresh as Record<string, unknown>),
        [ALERT_PUSH_CURSOR_KEY]: Math.max(storedCursor, lastCreatedAtSec),
      } as never,
    },
  }).catch(() => undefined);
}

/**
 * Evaluate notification events for every profile with an active device.
 * Called from the worker's 60s scheduler tick; self-throttled to at most
 * one run per MIN_EVALUATE_SECONDS. Demo profiles are never evaluated.
 */
/** True when ANY profile has a persisted travel deadline that is now due.
 *  A cheap, DB-only check: this is what lets a T-2 warning bypass the generic
 *  120s evaluation throttle without adding a second Torn poll loop. */
export async function hasDueTravelDeadline(nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const db = getPrismaClient();
  // F5 fix (2.10.2): the old `findMany({ take: 500 })` had NO where, NO
  // orderBy — it returned an arbitrary first 500 rows, so a due deadline
  // belonging to any later profile could never bypass the throttle. Filter to
  // profiles that can actually receive a push (non-demo, active device),
  // order deterministically, and page through the whole set with a cursor.
  // Prisma Json columns cannot be filtered server-side, so each slice is
  // still parsed in JS — but now EVERY relevant row is visited.
  const PAGE = 500;
  let cursor: string | undefined;
  for (;;) {
    const rows: Array<{ userId: string; systemState: unknown }> = await db.notificationState.findMany({
      where: {
        user: { isDemo: false, pushSubscriptions: { some: { revokedAt: null } } },
      },
      select: { userId: true, systemState: true },
      orderBy: { userId: "asc" },
      take: PAGE,
      ...(cursor ? { cursor: { userId: cursor }, skip: 1 } : {}),
    });
    for (const row of rows) {
      if (!row.systemState || typeof row.systemState !== "object") continue;
      const s = parseTravelSchedule((row.systemState as Record<string, unknown>)[TRAVEL_SCHEDULE_KEY]);
      const due = (d: { desiredDeliveryAt: number; expiresAt: number; sourceAt: number }): boolean =>
        nowSec >= d.desiredDeliveryAt && nowSec <= d.expiresAt && nowSec < d.sourceAt;
      // F12: include the one-tick `armedDue` markers in the bypass scan.
      if (s.pending.some(due) || s.armedDue.some(due)) return true;
    }
    if (rows.length < PAGE) return false;
    cursor = rows[rows.length - 1]!.userId;
  }
}

export async function evaluateNotifications(): Promise<void> {
  if (!pushReady()) return;
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  // 2.10.2: generic polling is throttled, DEADLINES ARE NOT. A due T-2/T-5/
  // T-10 warning forces a tick even inside the 120s window. This check reads
  // only persisted state (no Torn call), so it cannot violate API rate limits.
  const urgent = await hasDueTravelDeadline(nowSec).catch(() => false);
  if (!urgent && now - lastRunAt < MIN_EVALUATE_SECONDS * 1000) return;
  lastRunAt = now;
  const counters = { users: 0, failed: 0, urgent };
  try {
    const db = getPrismaClient();
    const users = await db.pushSubscription.findMany({
      where: { revokedAt: null },
      select: { userId: true },
      distinct: ["userId"],
    });
    // AUD-21 (2.17.0): ONE bulk user fetch (was a sequential per-user
    // findUnique) + bounded-concurrency per-user processing. Missing
    // users and demo profiles are skipped exactly as before; the
    // per-user catch (failed counter + warn) is unchanged.
    const userIds = users.map((u) => u.userId);
    const userRows =
      userIds.length === 0
        ? []
        : await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, isDemo: true, timezone: true } });
    const userById = new Map(userRows.map((u) => [u.id, u]));
    const eligible = users.flatMap(({ userId }) => {
      const user = userById.get(userId);
      return user && !user.isDemo ? [{ userId, timezone: user.timezone }] : [];
    });
    counters.users = eligible.length;
    await mapWithConcurrency(eligible, NOTIFICATIONS_USER_CONCURRENCY, async ({ userId, timezone }) => {
      await evaluateUser(userId, timezone).catch((err: Error) => {
        counters.failed += 1;
        logger.warn({ userId, err: err.message }, "notification evaluation failed");
      });
    });
    logger.info({ users: counters.users, failed: counters.failed, urgent: counters.urgent }, "notification tick complete");
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "notification evaluation tick failed");
  }
}
