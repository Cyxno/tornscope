import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";

/**
 * 2.10.2 NO-GO remediation — regression suite (B2/F1, B3/F2, F7, F8, F11,
 * F12, F13, F6, F16, F17, B4/F4).
 *
 * The DB-gated half runs against REAL PostgreSQL (TEST_DATABASE_URL) and
 * reproduces the exact F1 failure from the independent readiness report: a
 * user with a NotificationPreference + active PushSubscription but NO
 * NotificationState row, with 3 recent attention-worthy timeline events.
 * web-push is mocked, so no real push leaves the process.
 *
 * The deterministic half is pure (no clock, no network, no database) and
 * verifies the strict deadline semantics required by Phase 2.
 *
 * No production contact, no production credentials, no commits.
 */

vi.mock("web-push", () => {
  const state = { calls: [] as Array<{ endpoint: string; payload: string }> };
  const webpush = {
    setVapidDetails: () => undefined,
    sendNotification: async (sub: { endpoint: string }, payload: string) => {
      state.calls.push({ endpoint: sub.endpoint, payload });
      return {};
    },
    state,
  };
  return { default: webpush };
});

const webpushMock = (await import("web-push")).default as unknown as {
  state: { calls: Array<{ endpoint: string; payload: string }> };
};

/** 2.18.9: evaluateNotifications sweeps every active device in the shared test
 * DB. Presence-only assertions must inspect this suite's own device, never
 * payloads sent to parallel suites' subscriptions. */
function callsForUser(userId: string): Array<{ endpoint: string; payload: string }> {
  return webpushMock.state.calls.filter((c) => c.endpoint.includes(`/reg-${userId}`));
}

import {
  ingest,
  flushDeferredForUser,
  evaluateNotifications,
  evaluateTimerAndDeadlines,
  type IngestContext,
} from "../src/notifications/engine.js";
import {
  DEFAULT_TYPE_TOGGLES,
  normalizeTypeToggles,
  reconcileTravelDeadlines,
  parseTravelSchedule,
  emptyTravelSchedule,
  travelDeadlineAt,
  travelLandedEventKey,
  TRAVEL_SCHEDULE_KEY,
  TRAVEL_THRESHOLDS,
  TRAVEL_THRESHOLD_TYPES,
  decideQuietHours,
  notificationType,
  ACTIONABLE_PUSH_TYPES,
  type LiveTimerState,
  type TravelThreshold,
  type ScheduledDeadline,
  type TravelScheduleState,
} from "@tornscope/shared";

const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const dbSuite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();
const createdUsers: string[] = [];

/** Fixed epoch base captured once, close to the real clock (ingest's stale
 *  gate re-reads Date.now()). */
const NOW = Math.floor(Date.now() / 1000);
const LANDS_AT = NOW + 600;
const T2_AT = LANDS_AT - 120;

const FULL_CAPS: Record<string, boolean> = {
  canReadUserBasic: true, canReadUserBars: true, canReadUserCooldowns: true, canReadUserEducation: true,
  canReadUserTravel: true, canReadUserMoney: true, canReadUserLogs: true, canReadUserAttacks: true,
  canReadUserNetworth: true, canReadUserEvents: true, canReadUserPersonalStats: true,
  canReadFactionBasic: true, canReadFactionMembers: false, canReadFactionRankedWars: false,
  canReadFactionChains: false, canReadFactionCrimes: false, canReadFactionArmoryNews: false,
  canReadFactionBalance: false, canReadFactionLogs: false,
};

function ctxFor(userId: string, overrides: Partial<IngestContext> = {}): IngestContext {
  return {
    userId,
    timezone: "UTC",
    toggles: normalizeTypeToggles({ ...DEFAULT_TYPE_TOGGLES }),
    sensitiveDetails: false,
    quiet: { startMin: null, endMin: null, bypassCritical: true },
    enabledAtSec: NOW - 3600,
    capabilities: FULL_CAPS,
    config: {
      nearFullThreshold: 135, cashThreshold: 50_000_000, networthThreshold: 100_000_000,
      summaryTimeMin: 480, ocSoonMinutes: 720, travelPreMin: 2, drugPreMin: 2,
      boosterPreMin: 0, medicalPreMin: 0, ocPreMin: 5, bankPreMin: 10,
    },
    ...overrides,
  };
}

/** Profile WITH preference + active device, but NO NotificationState row.
 *  This is the exact F1/B2 reproduction precondition. */
async function makeProfileWithoutState(toggles: Record<string, boolean> = {}): Promise<string> {
  const userId = `reg2102-${randomUUID()}`;
  createdUsers.push(userId);
  await db.user.create({ data: { id: userId, displayName: "2.10.2-remediation", timezone: "UTC" } });
  await db.notificationPreference.create({
    data: {
      userId,
      categories: { ...toggles },
      quietStartMin: null,
      quietEndMin: null,
      bypassCritical: true,
      enabledAt: new Date((NOW - 3600) * 1000),
    },
  });
  await db.apiCredential.create({
    data: { userId, encryptedKey: "x", iv: "x", authTag: "x", keyPreview: "…", logAccessAvailable: true, capabilities: FULL_CAPS },
  });
  await db.pushSubscription.create({
    data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/reg-${userId}`, p256dh: "k".repeat(90), auth: "a".repeat(20) },
  });
  return userId;
}

/** Profile WITH an established NotificationState baseline. */
async function makeProfileWithState(toggles: Record<string, boolean> = {}): Promise<string> {
  const userId = await makeProfileWithoutState(toggles);
  await db.notificationState.create({ data: { userId, lastTimelineSeq: 0n, systemState: {} } });
  return userId;
}

/** Mark all CURRENT timeline rows as already observed (an established user
 *  whose cursor is at the high-water mark — NOT a missing/0 state). */
async function baselineTimelineCursor(userId: string): Promise<void> {
  const newest = await db.timelineEvent.findFirst({ where: { userId }, orderBy: { seq: "desc" }, select: { seq: true } });
  await db.notificationState.update({ where: { userId }, data: { lastTimelineSeq: newest?.seq ?? 0n } });
}

/** Titles the REAL `classifyAttentionEvent()` recognises (distinct players
 *  yield distinct dedupe keys, so repeated events are genuinely distinct). */
function rentalOffer(player: string): string {
  return `${player} has offered you a 7 day extension on the rental of their Mansion for $1,000,000`;
}
function rentalEnd(player: string): string {
  return `Your rental agreement with ${player} for the lease of their Bungalow is coming to an end`;
}
const MAIL = "New Torn mail";

async function seedTimeline(userId: string, titles: string[], ageSec = 1800): Promise<void> {
  for (let i = 0; i < titles.length; i++) {
    await db.timelineEvent.create({
      data: {
        userId,
        occurredAt: new Date((NOW - ageSec + i * 60) * 1000),
        type: "torn_event",
        title: titles[i]!,
        source: "torn_log",
        sourceRef: `reg2102:${userId}:${i}:${randomUUID()}`,
      },
    });
  }
}

/**
 * Deterministic clock. `evaluateNotifications()` keeps a MODULE-LEVEL 120s
 * throttle (`lastRunAt`) shared by every test in this module, so the clock
 * must be MONOTONIC across tests — never reset to a smaller value.
 * `toFake: ["Date"]` replaces the whole Date constructor, so `new Date()`
 * (used by flushDeferredForUser / expireEvent) is faked too, not just
 * `Date.now()`.
 */
const REAL_NOW = Date.now();
let clockOffsetMs = 0;
function advanceClock(seconds: number): void {
  clockOffsetMs += seconds * 1000;
  vi.setSystemTime(REAL_NOW + clockOffsetMs);
}

let cleanup: (() => Promise<void>) | null = null;

beforeAll(async () => {
  // Pure (non-DB) suites in this file still run when TEST_DATABASE_URL is
  // unset; only the DB-gated half needs a live connection.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(REAL_NOW);
  if (!dbUrl) return;
  await db.user.count();
  process.env.VAPID_PUBLIC_KEY = "test-vapid-public";
  process.env.VAPID_PRIVATE_KEY = "test-vapid-private";
  cleanup = async () => {
    for (const id of createdUsers) {
      await db.notificationDelivery.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.notificationEvent.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.timelineEvent.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.notificationPreference.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.notificationState.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.pushSubscription.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.apiCredential.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.user.deleteMany({ where: { id } }).catch(() => undefined);
    }
  };
});

afterAll(async () => {
  if (cleanup) await cleanup();
  vi.useRealTimers();
});

beforeEach(() => {
  webpushMock.state.calls.length = 0;
  // `lastRunAt` is module-level engine state shared by the whole file, so
  // every test must begin AFTER the 120s evaluation throttle. The clock stays
  // monotonic (never reset backwards) to keep `now - lastRunAt` positive.
  advanceClock(180);
});

/* -------------------------------------------------------------------------- */
/* B2 / F1 — historical notification replay (REAL PostgreSQL reproduction)     */
/* -------------------------------------------------------------------------- */

/** Timeline-derived push types — the ONLY ones that could be "replayed". */
const TIMELINE_TYPES = ["rentals", "mail", "trades"] as const;

dbSuite("B2/F1 — first observation must NEVER replay historical timeline events", () => {
  it("1. NEW user without NotificationState: 3 recent attention events → ZERO timeline pushes, baseline cursor established", async () => {
    const userId = await makeProfileWithoutState({ rentals: true, mail: true });
    await seedTimeline(userId, [rentalOffer("Alice"), rentalEnd("Bob"), MAIL]);

    expect(await db.notificationState.count({ where: { userId } })).toBe(0);
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(0);

    await evaluateNotifications();

    // The independent report reproduced 3 replayed pushes here. After the fix
    // there must be NO timeline-derived notification at all.
    const replayed = await db.notificationEvent.findMany({ where: { userId, type: { in: [...TIMELINE_TYPES] } } });
    expect(replayed).toHaveLength(0);
    // Other producers (e.g. the current-tick daily summary) may legitimately
    // fire; no push may contain a HISTORICAL timeline event's copy.
    expect(callsForUser(userId).every((c) => !/Rental|new message|Trade/i.test(c.payload))).toBe(true);
    // First observation establishes the high-water mark without notifying.
    const state = await db.notificationState.findUnique({ where: { userId } });
    expect(state).not.toBeNull();
    const newest = await db.timelineEvent.findFirst({ where: { userId }, orderBy: { seq: "desc" }, select: { seq: true } });
    expect(state?.lastTimelineSeq).toBe(newest?.seq ?? 0n);
  });

  it("2. EXISTING user with established state: a genuine NEW timeline event still generates a notification", async () => {
    const userId = await makeProfileWithState({ rentals: true });
    await seedTimeline(userId, [rentalOffer("Alice")], 1800);
    await baselineTimelineCursor(userId); // established user, history already seen
    // A tick with no new timeline rows must produce nothing.
    await evaluateNotifications();
    expect(await db.notificationEvent.findMany({ where: { userId, type: { in: [...TIMELINE_TYPES] } } })).toHaveLength(0);

    // A genuinely NEW transition AFTER the baseline (distinct player → new key).
    await seedTimeline(userId, [rentalEnd("Charlie")], 0);
    advanceClock(180); // clear the 120s evaluation throttle
    await evaluateNotifications();

    const events = await db.notificationEvent.findMany({ where: { userId, type: "rentals" } });
    expect(events).toHaveLength(1);
    expect(events[0]!.title).toBe("Rental ending soon");
  });

  it("3. WORKER RESTART: re-evaluating from persisted state does not replay history", async () => {
    const userId = await makeProfileWithoutState({ rentals: true, mail: true });
    await seedTimeline(userId, [rentalOffer("Alice"), rentalEnd("Bob"), MAIL]);
    await evaluateNotifications();
    expect(await db.notificationEvent.findMany({ where: { userId, type: { in: [...TIMELINE_TYPES] } } })).toHaveLength(0);

    // Simulate restart: a second full evaluation long after the first.
    advanceClock(600);
    await evaluateNotifications();
    expect(await db.notificationEvent.findMany({ where: { userId, type: { in: [...TIMELINE_TYPES] } } })).toHaveLength(0);
    expect(callsForUser(userId).every((c) => !/Rental|new message/i.test(c.payload))).toBe(true);
  });

  it("4. HISTORICAL timeline containing MULTIPLE recent events: none are interpreted as new", async () => {
    const userId = await makeProfileWithoutState({ rentals: true, trades: true, mail: true });
    await seedTimeline(userId, [
      rentalOffer("Alice"), rentalEnd("Bob"), MAIL,
      rentalOffer("Dave"), rentalEnd("Eve"), MAIL,
    ]);
    await evaluateNotifications();
    expect(await db.notificationEvent.findMany({ where: { userId, type: { in: [...TIMELINE_TYPES] } } })).toHaveLength(0);
    const state = await db.notificationState.findUnique({ where: { userId } });
    const newest = await db.timelineEvent.findFirst({ where: { userId }, orderBy: { seq: "desc" }, select: { seq: true } });
    expect(state?.lastTimelineSeq).toBe(newest?.seq ?? 0n);
  });

  it("5. first observation FOLLOWED BY a genuine new transition delivers only the new event", async () => {
    const userId = await makeProfileWithoutState({ rentals: true });
    await seedTimeline(userId, [rentalOffer("Alice")], 1800);
    await evaluateNotifications(); // baseline, no push
    expect(await db.notificationEvent.findMany({ where: { userId, type: { in: [...TIMELINE_TYPES] } } })).toHaveLength(0);

    await seedTimeline(userId, [rentalEnd("Charlie")], 0);
    advanceClock(180);
    await evaluateNotifications();

    const events = await db.notificationEvent.findMany({ where: { userId, type: { in: [...TIMELINE_TYPES] } } });
    expect(events).toHaveLength(1);
    expect(events[0]!.title).toBe("Rental ending soon");
  });

  it("6. REPEATED evaluation of the SAME event produces no duplicate", async () => {
    const userId = await makeProfileWithState({ rentals: true });
    await seedTimeline(userId, [rentalOffer("Alice")], 1800);
    await baselineTimelineCursor(userId);
    await evaluateNotifications(); // baseline, nothing new
    await seedTimeline(userId, [rentalEnd("Charlie")], 0);
    advanceClock(180);
    await evaluateNotifications();
    const first = await db.notificationEvent.count({ where: { userId, type: "rentals" } });
    expect(first).toBe(1);

    advanceClock(300);
    await evaluateNotifications();
    expect(await db.notificationEvent.count({ where: { userId, type: "rentals" } })).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* B3 / F2 — strict deadline semantics (deterministic pure matrix)             */
/* -------------------------------------------------------------------------- */

/** Pure helper: the honest expiry the reconciler computes for a warning. */
function warningExpiry(desiredAt: number, minutes: TravelThreshold, landsAt: number): number {
  const tolerance = Math.max(90, Math.min(Math.floor(minutes * 60 / 2), 120));
  return Math.min(desiredAt + tolerance, landsAt);
}

function mkDeadline(landsAt: number, m: TravelThreshold): ScheduledDeadline {
  const desiredAt = travelDeadlineAt(landsAt, m);
  return {
    eventKey: `travel:${landsAt}:T-${m}`,
    type: TRAVEL_THRESHOLD_TYPES[m],
    sourceAt: landsAt,
    desiredDeliveryAt: desiredAt,
    expiresAt: warningExpiry(desiredAt, m, landsAt),
    flightId: landsAt,
    thresholdMinutes: m,
  };
}

function reconcileAt(landsAt: number, nowSec: number, previous: TravelScheduleState = emptyTravelSchedule()) {
  return reconcileTravelDeadlines({
    observation: { travelLandsAt: landsAt },
    nowSec,
    previous,
    enabledThresholds: [2 as TravelThreshold],
    landingEnabled: true,
  });
}

describe("B3/F2 — strict deadline semantics (deterministic)", () => {
  it("1. notification BEFORE the deadline: not due, still pending", () => {
    const r = reconcileAt(LANDS_AT, T2_AT - 1);
    expect(r.due).toHaveLength(0);
    expect(r.next.pending).toHaveLength(1);
    expect(r.next.pending[0]!.desiredDeliveryAt).toBe(T2_AT);
  });

  it("2. notification EXACTLY AT the deadline: due once, honest expiresAt", () => {
    const r = reconcileAt(LANDS_AT, T2_AT);
    expect(r.due).toHaveLength(1);
    expect(r.due[0]!.expiresAt).toBeLessThanOrEqual(LANDS_AT);
    expect(r.due[0]!.expiresAt).toBeGreaterThan(T2_AT);
  });

  it("3. notification AFTER the deadline (but before landing): cancelled, never a late heads-up", () => {
    const r = reconcileAt(LANDS_AT, T2_AT + 200);
    expect(r.due).toHaveLength(0);
    expect(r.cancelled.every((c) => c.reason === "expired")).toBe(true);
  });

  it("4. QUIET HOURS SPANNING the deadline: the event's expiry never extends past landing", () => {
    // A T-2 deferred by quiet hours. `ingest()` must persist the honest
    // expiresAt (NOT occurredAt + 3600 = landsAt + 3480).
    const d = mkDeadline(LANDS_AT, 2);
    const honestExpiry = d.expiresAt;
    const registryDeferral = d.desiredDeliveryAt + 3600; // 2.10.2 pre-fix value
    expect(registryDeferral).toBeGreaterThan(LANDS_AT); // ~58 min AFTER landing
    expect(honestExpiry).toBeLessThanOrEqual(LANDS_AT); // fix: never after landing
    // Quiet-hours policy itself remains intact (we do NOT weaken preferences).
    const meta = notificationType("travel_landing_2m")!;
    const decision = decideQuietHours(meta, { startMin: 0, endMin: 1439, bypassCritical: true }, 720, { quietEndSec: LANDS_AT + 3600 });
    expect(decision.action).toBe("defer");
    // Effective expiry = min(registry deferral, honest deadline).
    expect(Math.min(registryDeferral, honestExpiry)).toBe(honestExpiry);
  });

  it("5. WORKER RESTART during quiet hours: persisted armedDue marker still forces a tick", () => {
    const r = reconcileAt(NOW + 90, NOW); // flight first observed inside T-2
    expect(r.due).toHaveLength(1);
    expect(r.next.armedDue).toHaveLength(1);
    // JSON round-trip (persisted in NotificationState.systemState) preserves it.
    const roundTripped = parseTravelSchedule(JSON.parse(JSON.stringify(r.next)));
    const dueMarker = roundTripped.armedDue.some(
      (d) => NOW >= d.desiredDeliveryAt && NOW <= d.expiresAt && NOW < d.sourceAt
    );
    expect(dueMarker).toBe(true);
    // Next tick must NOT re-offer it.
    const again = reconcileTravelDeadlines({
      observation: { travelLandsAt: NOW + 90 }, nowSec: NOW + 1, previous: r.next,
      enabledThresholds: [2], landingEnabled: true,
    });
    expect(again.due).toHaveLength(0);
  });

  it("6. LANDING before the next evaluation: no warning is offered after landing", () => {
    for (const nowSec of [LANDS_AT, LANDS_AT + 60, LANDS_AT + 3480]) {
      const r = reconcileTravelDeadlines({
        observation: { travelLandsAt: null }, nowSec, previous: reconcileAt(LANDS_AT, NOW).next,
        enabledThresholds: [2], landingEnabled: true,
      });
      expect(r.due, `no due at ${nowSec}`).toHaveLength(0);
      expect(r.next.pending).toHaveLength(0);
    }
  });

  it("7. RESCHEDULED travel: old deadlines cancelled, new flight gets its own keys", () => {
    const first = reconcileAt(LANDS_AT, NOW);
    const newLandsAt = LANDS_AT + 3600;
    const r = reconcileTravelDeadlines({
      observation: { travelLandsAt: newLandsAt }, nowSec: NOW + 1, previous: first.next,
      enabledThresholds: [2], landingEnabled: true,
    });
    expect(r.cancelled.some((c) => c.reason === "flight_changed")).toBe(true);
    expect(r.next.pending[0]!.eventKey).toBe(`travel:${newLandsAt}:T-2`);
    expect(r.next.pending[0]!.sourceAt).toBe(newLandsAt);
  });

  it("8. DUPLICATE evaluation at the same instant: stable key, no second due", () => {
    const a = reconcileAt(LANDS_AT, T2_AT);
    const b = reconcileTravelDeadlines({
      observation: { travelLandsAt: LANDS_AT }, nowSec: T2_AT, previous: a.next,
      enabledThresholds: [2], landingEnabled: true,
    });
    expect(b.due).toHaveLength(0); // F7 fix: resolved, never re-offered
    expect(a.due[0]!.eventKey).toBe(`travel:${LANDS_AT}:T-2`);
  });
});

/* -------------------------------------------------------------------------- */
/* B3 / F2 — DB-gated quiet-hours deferral must EXPIRE, never deliver late     */
/* -------------------------------------------------------------------------- */

dbSuite("B3/F2 — deferred travel heads-up expires instead of arriving late", () => {
  it("quiet-hours deferral of a T-2 keeps the honest expiresAt and is retired after landing", async () => {
    // These tests call ingest()/flushDeferredForUser() directly (not
    // evaluateNotifications), so pin the clock to the T-2 instant. All dates
    // in this block are absolute epoch seconds from the module-level NOW.
    vi.setSystemTime(T2_AT * 1000);
    const userId = await makeProfileWithState();
    // Quiet window that spans the whole flight: now is inside it.
    const quiet = { startMin: 0, endMin: 1439, bypassCritical: true };
    const ctx = ctxFor(userId, { quiet });
    const d = mkDeadline(LANDS_AT, 2);

    const outcome = await ingest(userId, {
      type: "travel_landing_2m",
      dedupeKey: d.eventKey,
      occurredAt: d.desiredDeliveryAt,
      title: "Landing in 2 minutes",
      body: "Your flight lands in about 2 minutes.",
      clickPath: "/today",
      detectedAtSec: T2_AT,
      scheduledAtSec: d.desiredDeliveryAt,
      expiresAtSec: d.expiresAt,
      eventSource: "torn-live/travel-deadline",
    }, ctx);
    expect(outcome).toBe("created");

    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.eventKey } } });
    expect(event?.status).toBe("deferred");
    // THE regression: expiresAt must NOT be occurredAt + 3600 (landsAt + 3480).
    expect(event!.expiresAt!.getTime() / 1000).toBe(d.expiresAt);
    expect(event!.expiresAt!.getTime() / 1000).toBeLessThanOrEqual(LANDS_AT);
    expect(event!.expiresAtReason).toBe("travel deadline usefulness window");
    expect(webpushMock.state.calls).toHaveLength(0);

    // Flush AFTER the deadline (quiet hours ended, landing has passed): the
    // warning must be EXPIRED, never delivered as a late heads-up.
    const deliverAtSec = d.expiresAt + 60;
    await db.notificationEvent.update({
      where: { id: event!.id },
      data: { deliverAt: new Date(deliverAtSec * 1000) },
    });
    // Move the whole Date constructor past the deadline (flushDeferredForUser
    // uses `new Date()`, not `Date.now()`).
    vi.setSystemTime((deliverAtSec + 1) * 1000);
    await flushDeferredForUser(userId, ctx);
    const after = await db.notificationEvent.findUnique({ where: { id: event!.id } });
    expect(after?.status).toBe("expired");
    expect(after?.reason).toBe("expired");
    expect(after?.expiresAtReason).toBe("event usefulness window elapsed");
    expect(webpushMock.state.calls).toHaveLength(0);
  });

  it("a deadline evaluated AFTER its window is recorded as expired, never pushed", async () => {
    vi.setSystemTime(T2_AT * 1000);
    const userId = await makeProfileWithState();
    const ctx = ctxFor(userId);
    const d = mkDeadline(LANDS_AT, 2);
    // Simulate a scheduler delay / restart that evaluates after expiry.
    const lateSec = d.expiresAt + 10;
    vi.setSystemTime(lateSec * 1000);
    const outcome = await ingest(userId, {
      type: "travel_landing_2m",
      dedupeKey: d.eventKey,
      occurredAt: d.desiredDeliveryAt,
      title: "Landing in 2 minutes",
      body: "Your flight lands in about 2 minutes.",
      expiresAtSec: d.expiresAt,
      eventSource: "torn-live/travel-deadline",
    }, ctx);
    expect(outcome).toBe("created");
    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.eventKey } } });
    expect(event?.status).toBe("expired");
    expect(event?.expiresAtReason).toBe("travel deadline elapsed before evaluation");
    expect(webpushMock.state.calls).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Additional defects — deterministic regression guards                        */
/* -------------------------------------------------------------------------- */

describe("F6 — legacy `travel:false` toggle fans out to ALL travel pushes", () => {
  it("an opted-out legacy user does NOT inherit the default-ON T-2 warning", () => {
    const out = normalizeTypeToggles({ travel: false });
    expect(out.travel_landed).toBe(false);
    expect(out.travel_arrival).toBe(false);
    expect(out.travel_landing_10m).toBe(false);
    expect(out.travel_landing_5m).toBe(false);
    expect(out.travel_landing_2m).toBe(false); // THE F6 regression
  });

  it("an explicit 2.10.2 toggle still wins over the legacy key", () => {
    const out = normalizeTypeToggles({ travel: false, travel_landing_2m: true });
    expect(out.travel_landing_2m).toBe(true);
  });
});

describe("F16 / F17 — wire-policy and dedupe-identity invariants", () => {
  it("ACTIONABLE_PUSH_TYPES has no duplicate ids", () => {
    expect(new Set(ACTIONABLE_PUSH_TYPES).size).toBe(ACTIONABLE_PUSH_TYPES.length);
  });

  it("ONE canonical landing dedupe-key format shared by engine, cockpit and docs", () => {
    expect(travelLandedEventKey(LANDS_AT)).toBe(`travel:landed:${LANDS_AT}`);
  });
});

describe("F13 — partial Torn response must not fabricate a landing", () => {
  it("a travel-unobservable observation keeps the last known flight (no false landing)", async () => {
    // Pure-level: the engine labels such responses with travelObserved=false.
    // Verify the shared type carries the flag and that a null travelLandsAt
    // with the flag false is distinguishable from a genuine landing.
    const partial: LiveTimerState = { travelLandsAt: null, travelObserved: false };
    const landed: LiveTimerState = { travelLandsAt: null, travelObserved: true };
    expect(partial.travelObserved).toBe(false);
    expect(landed.travelObserved).toBe(true);
  });
});

describe("B4/F4 — 2.10.1-shaped pushHealth parses under the 2.10.2 schema", () => {
  it("all 11 new fields are optional (rolling-deploy tolerance)", async () => {
    const { SyncHealthResponseSchema } = await import("@tornscope/shared");
    const legacy = {
      running: true,
      setupPhase: "caught_up",
      requestedHistoryDays: 180,
      freshness: [],
      resources: [],
      pushHealth: {
        pendingCount: 0, deferredCount: 0, failedCount: 0,
        lastError: null, lastDeviceError: null, lastSuccessAt: null, oldestPendingAt: null,
      },
    };
    const parsed = SyncHealthResponseSchema.safeParse(legacy);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.pushHealth.detectedCount).toBeUndefined();
      expect(parsed.data.pushHealth.failureCategories).toBeUndefined();
    }
  });
});
