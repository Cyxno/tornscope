import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";

/**
 * 2.10.2 deadline-aware notification engine — DB-gated integration suite.
 *
 * Follows the exact gating pattern of notifications-engine.test.ts: skipped
 * entirely when TEST_DATABASE_URL is unset (so it always COMPILES), and run
 * against the real Prschema schema when a test DB is configured.
 *
 * web-push is MOCKED. evaluateTimerAndDeadlines is called DIRECTLY (bypassing
 * evaluateNotifications / the generic 120s throttle) with an injected
 * `deps.nowSec` and `deps.fetcher`, so there is NO real Torn API call and NO
 * real waiting. All instants are fixed epoch seconds relative to a module-load
 * captured NOW (the engine's `ingest` re-reads the real clock for its stale
 * gate, so fixtures must be anchored close to it; ASSERTIONS use the injected
 * deps.nowSec / the captured NOW, never a fresh Date.now()).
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

import {
  evaluateTimerAndDeadlines,
  type IngestContext,
} from "../src/notifications/engine.js";
import {
  normalizeTypeToggles,
  DEFAULT_TYPE_TOGGLES,
  TRAVEL_SCHEDULE_KEY,
  parseTravelSchedule,
  type LiveTimerState,
  type TravelScheduleState,
} from "@tornscope/shared";

const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;

const db = getPrismaClient();
const createdUsers: string[] = [];

/** Captured once: a fixed epoch base for every fixture in this file. */
const NOW = Math.floor(Date.now() / 1000);
/** A flight landing 10 minutes after NOW; T-2 is the enabled default. */
const LANDS_AT = NOW + 600;
const T2_AT = LANDS_AT - 2 * 60;

const FULL_CAPS: Record<string, boolean> = {
  canReadUserBasic: true, canReadUserBars: true, canReadUserCooldowns: true, canReadUserEducation: true,
  canReadUserTravel: true, canReadUserMoney: true, canReadUserLogs: true, canReadUserAttacks: true,
  canReadUserNetworth: true, canReadUserEvents: true, canReadUserPersonalStats: true,
  canReadFactionBasic: true, canReadFactionMembers: false, canReadFactionRankedWars: false,
  canReadFactionChains: false, canReadFactionCrimes: false, canReadFactionArmoryNews: false,
  canReadFactionBalance: false, canReadFactionLogs: false,
};

/** Deterministic ctx. Toggles are pure defaults: T-2 + travel_landed + all
 *  three cooldowns are ON; T-10/T-5 are OFF (opt-in). No quiet hours. */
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

async function makeProfile(toggles: Record<string, boolean> = {}): Promise<string> {
  const userId = `deadline-${randomUUID()}`;
  createdUsers.push(userId);
  await db.user.create({ data: { id: userId, displayName: "deadline-test", timezone: "UTC" } });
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
  // evaluateTimerAndDeadlines uses `notificationState.update`, so the row MUST
  // already exist (it does not upsert the main state write).
  await db.notificationState.create({ data: { userId, lastTimelineSeq: 0n, systemState: {} } });
  await db.pushSubscription.create({
    data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/deadline-${userId}`, p256dh: "k".repeat(90), auth: "a".repeat(20) },
  });
  return userId;
}

/** Re-read persisted state and shape it exactly as evaluateUser passes it. */
async function stateOf(userId: string): Promise<{
  previousState: unknown;
  nextEligibleAt: Date | null;
  systemState: unknown;
} | null> {
  const row = await db.notificationState.findUnique({ where: { userId } });
  if (!row) return null;
  return { previousState: row.previousState, nextEligibleAt: row.nextEligibleAt, systemState: row.systemState };
}

async function scheduleOf(userId: string): Promise<TravelScheduleState> {
  const row = await db.notificationState.findUnique({ where: { userId }, select: { systemState: true } });
  return parseTravelSchedule((row?.systemState as Record<string, unknown> | null)?.[TRAVEL_SCHEDULE_KEY]);
}

/** A fetcher that always returns the SAME in-progress flight (no Torn call). */
function flightFetcher(landsAt = LANDS_AT) {
  return async (): Promise<LiveTimerState | null> => ({ travelLandsAt: landsAt });
}

let cleanup: (() => Promise<void>) | null = null;

beforeAll(async () => {
  // Connectivity gate like the other DB suites.
  await db.user.count();
  // evaluateTimerAndDeadlines early-returns unless pushReady() is true, which
  // reads VAPID env at CALL time. vitest.setup deletes them for DB runs, so
  // set harmless test values here (the mocked web-push ignores them).
  process.env.VAPID_PUBLIC_KEY = "test-vapid-public";
  process.env.VAPID_PRIVATE_KEY = "test-vapid-private";
  cleanup = async () => {
    for (const id of createdUsers) {
      await db.notificationDelivery.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.notificationEvent.deleteMany({ where: { userId: id } }).catch(() => undefined);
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
});

beforeEach(() => {
  webpushMock.state.calls.length = 0;
});

suite("evaluateTimerAndDeadlines — persisted T-2 recovery (2.10.2)", () => {
  it("first evaluation schedules the T-2 deadline; no event is fired early", async () => {
    const userId = await makeProfile();
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: NOW,
      fetcher: flightFetcher(),
    });

    const schedule = await scheduleOf(userId);
    // Only T-2 is enabled by default → exactly one pending deadline.
    expect(schedule.pending).toHaveLength(1);
    expect(schedule.pending[0]!.eventKey).toBe(`travel:${LANDS_AT}:T-2`);
    expect(schedule.pending[0]!.desiredDeliveryAt).toBe(T2_AT);
    expect(schedule.pending[0]!.type).toBe("travel_landing_2m");
    expect(schedule.flightId).toBe(LANDS_AT);
    // Nothing is delivered before the desired instant.
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(0);
  });

  it("advancing deps.nowSec to desiredAt creates a travel_landing_2m event with the exact title", async () => {
    const userId = await makeProfile();
    // Tick 1: schedule.
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: NOW,
      fetcher: flightFetcher(),
    });
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(0);

    // Tick 2: call DIRECTLY at the due instant (bypassing evaluateNotifications
    // and its generic 120s throttle). The persisted deadline MUST be recovered
    // on this first tick after the fact becomes due.
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: T2_AT,
      fetcher: flightFetcher(),
    });

    const events = await db.notificationEvent.findMany({ where: { userId, type: "travel_landing_2m" } });
    expect(events).toHaveLength(1);
    expect(events[0]!.title).toBe("Landing in 2 minutes");
    expect(events[0]!.body).toBe("Your flight lands in about 2 minutes.");
    expect(events[0]!.dedupeKey).toBe(`travel:${LANDS_AT}:T-2`);
    expect(events[0]!.eventSource).toBe("torn-live/travel-deadline");
  });

  it("worker restart: re-reading state at the SAME due time produces NO duplicate event", async () => {
    const userId = await makeProfile();
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: NOW, fetcher: flightFetcher(),
    });
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: T2_AT, fetcher: flightFetcher(),
    });
    expect(await db.notificationEvent.count({ where: { userId, type: "travel_landing_2m" } })).toBe(1);

    // Simulate a restart: re-read everything from the DB and evaluate again at
    // the identical instant. The stable dedupeKey must absorb the re-offer.
    const callsBefore = webpushMock.state.calls.length;
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: T2_AT, fetcher: flightFetcher(),
    });
    expect(await db.notificationEvent.count({ where: { userId, type: "travel_landing_2m" } })).toBe(1);
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(1);
    expect(webpushMock.state.calls.length).toBe(callsBefore); // no extra push
  });
});

suite("evaluateTimerAndDeadlines — restored timer-transition loop", () => {
  /**
   * To observe a cooldown transition the FRESH observation (`current`) must
   * show the timer as NULL/ended while `previousState` had it active just past
   * its end. A null FETCHER (API failure) intentionally SKIPS this loop
   * entirely — that case is asserted separately below.
   */
  it("drug cooldown active → ended creates ONE drug_cooldown event with the exact generic body", async () => {
    const userId = await makeProfile();
    // Seed a previous observation with a cooldown that just crossed its end.
    await db.notificationState.update({
      where: { userId },
      data: { previousState: { cooldownDrugEndsAt: NOW - 10 } as never },
    });
    const ended = async (): Promise<LiveTimerState | null> => ({ cooldownDrugEndsAt: null });

    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: NOW,
      fetcher: ended,
    });

    const events = await db.notificationEvent.findMany({ where: { userId, type: "drug_cooldown" } });
    expect(events).toHaveLength(1);
    expect(events[0]!.title).toBe("Drug cooldown ready");
    expect(events[0]!.body).toBe("Your drug cooldown has finished. You can use drugs again.");
    // The generic copy must NEVER name a specific drug.
    expect(events[0]!.body).not.toMatch(/Xanax|Ecstasy|Vicodin/);
    expect(events[0]!.eventSource).toBe("torn-live/timer-transition");
    expect(events[0]!.dedupeKey).toContain("cooldownDrugEndsAt:ended:");
  });

  it("medical + booster + drug completing simultaneously → THREE distinct events", async () => {
    const userId = await makeProfile();
    await db.notificationState.update({
      where: { userId },
      data: {
        previousState: {
          cooldownDrugEndsAt: NOW - 1,
          cooldownMedicalEndsAt: NOW - 2,
          cooldownBoosterEndsAt: NOW - 3,
        } as never,
      },
    });
    const allEnded = async (): Promise<LiveTimerState | null> => ({
      cooldownDrugEndsAt: null, cooldownMedicalEndsAt: null, cooldownBoosterEndsAt: null,
    });

    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: NOW,
      fetcher: allEnded,
    });

    const events = await db.notificationEvent.findMany({ where: { userId } });
    expect(events).toHaveLength(3);
    const types = events.map((e) => e.type).sort();
    expect(types).toEqual(["booster_cooldown", "drug_cooldown", "medical_cooldown"]);
    expect(new Set(events.map((e) => e.dedupeKey)).size).toBe(3);
    const byType = new Map(events.map((e) => [e.type, e]));
    expect(byType.get("drug_cooldown")!.body).toBe("Your drug cooldown has finished. You can use drugs again.");
    expect(byType.get("medical_cooldown")!.body).toBe("Your medical cooldown has finished. You can use medical items again.");
    expect(byType.get("booster_cooldown")!.body).toBe("Your booster cooldown has finished. You can use boosters again.");
  });
});

suite("evaluateTimerAndDeadlines — API failure fabricates nothing", () => {
  it("fetcher returns null → NO NotificationEvent and the persisted schedule is UNCHANGED", async () => {
    const userId = await makeProfile();
    // First establish a persisted T-2 deadline.
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: NOW, fetcher: flightFetcher(),
    });
    const before = await scheduleOf(userId);
    expect(before.pending).toHaveLength(1);

    // A failed /user fetch (deps.fetcher resolves null). Evaluate BEFORE the
    // deadline is due, so any event would be a fabrication.
    const failing = async (): Promise<LiveTimerState | null> => null;
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), {
      nowSec: NOW + 30,
      fetcher: failing,
    });

    expect(await db.notificationEvent.count({ where: { userId } })).toBe(0);
    const after = await scheduleOf(userId);
    expect(after.flightId).toBe(before.flightId);
    expect(after.pending.map((d) => d.eventKey)).toEqual(before.pending.map((d) => d.eventKey));
    expect(after.pending[0]!.desiredDeliveryAt).toBe(T2_AT);
    // No landing was inferred.
    expect(after.pending).toHaveLength(1);
  });
});

suite("evaluateTimerAndDeadlines — unobserved selection carry-forward (2.13.3 final audit)", () => {
  it("a cooldown ending during a partial response fires exactly once on the next observed tick", async () => {
    const userId = await makeProfile();
    const END = NOW + 300;
    let phase: LiveTimerState = { cooldownDrugEndsAt: END, cooldownsObserved: true };
    const fetcher = async (): Promise<LiveTimerState | null> => phase;

    // Tick 1: cooldown active.
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), { nowSec: NOW, fetcher });
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(0);

    // Tick 2: partial response — cooldowns unobserved, end reads null.
    // Nothing may fire, and the active baseline must be CARRIED forward.
    phase = { cooldownDrugEndsAt: null, cooldownsObserved: false };
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), { nowSec: NOW + 360, fetcher });
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(0);
    const carried = (await db.notificationState.findUnique({ where: { userId }, select: { previousState: true } }))?.previousState as { cooldownDrugEndsAt?: number | null } | null;
    expect(carried?.cooldownDrugEndsAt).toBe(END);

    // Tick 3: selection observable again, cooldown ready → exactly one event,
    // stamped with the TRUE fact time (the carried end), not tick-3 time.
    phase = { cooldownDrugEndsAt: null, cooldownsObserved: true };
    await evaluateTimerAndDeadlines(userId, ctxFor(userId), await stateOf(userId), { nowSec: NOW + 1000, fetcher });
    const events = await db.notificationEvent.findMany({ where: { userId, type: "drug_cooldown" } });
    expect(events).toHaveLength(1);
    expect(Math.floor(events[0]!.occurredAt.getTime() / 1000)).toBe(END);
    expect(events[0]!.body).toContain("drug cooldown has finished");
  });
});
