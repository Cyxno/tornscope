import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Targeted regression for the missing T-10 / T-5 / T-2 pre-landing warnings.
 *
 * The live /user fetch is the FIRST failing stage: Torn API v2 returns the
 * travel selection as `{ time_left, arrival_at, departed_at, ... }` with NO
 * `traveling` boolean. `fetchLiveTimers()` used the legacy v1 field, so it
 * never observed a flight, never persisted a travel deadline, and the
 * deadline engine had nothing to evaluate. Cooldowns share the same call but
 * use `cooldowns.*`, which is why they kept working.
 *
 * Only the travel branch of the live fetch is exercised here; no DB, no real
 * network, no scheduler.
 */

process.env.API_KEY_ENCRYPTION_KEY ??= "a".repeat(64);

vi.mock("@tornscope/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tornscope/database")>();
  const credential = new actual.EncryptionService("a".repeat(64)).encrypt("torn-test-key");
  return {
    ...actual,
    getPrismaClient: () => ({
      apiCredential: { findFirst: async () => credential },
    }),
  };
});

vi.mock("web-push", () => ({
  default: { setVapidDetails: () => undefined, sendNotification: async () => ({}) },
}));

import { fetchLiveTimers } from "../src/notifications/engine.js";
import {
  TRAVEL_THRESHOLDS,
  TRAVEL_THRESHOLD_TYPES,
  emptyTravelSchedule,
  parseTravelSchedule,
  reconcileTravelDeadlines,
} from "@tornscope/shared";

const NOW = 1_800_000_000;
const LANDS_AT = NOW + 900;
const TIME_LEFT = 900;

function payload(travel: unknown): Record<string, unknown> {
  const body: Record<string, unknown> = {
    cooldowns: { drug: 0, medical: 0, booster: 0 },
    travel,
  };
  return body;
}

/** v2 /user travel selection (see packages/torn-api UserTravelSchema). */
const flyingV2 = { destination: "Argentina", method: "Airliner", departed_at: NOW - 300, arrival_at: LANDS_AT, time_left: TIME_LEFT };
const groundedV2 = { destination: "Torn", method: "Airliner", departed_at: NOW - 3600, arrival_at: NOW - 3000, time_left: 0 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW * 1000));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubUser(body: Record<string, unknown>): void {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
}

async function liveTravel(body: Record<string, unknown>) {
  stubUser(body);
  const state = await fetchLiveTimers("test-user", "https://api.torn.com/v2", 0);
  return { travelObserved: state?.travelObserved, travelLandsAt: state?.travelLandsAt ?? null };
}

describe("fetchLiveTimers — travel detection (2.10.2 v2 payload)", () => {
  it("an in-flight v2 travel selection yields an observed flight with its landing instant", async () => {
    const live = await liveTravel(payload(flyingV2));
    expect(live.travelObserved).toBe(true);
    expect(live.travelLandsAt).toBe(LANDS_AT);
  });

  it("a grounded v2 travel selection is observed as 'no flight' (not 'unobserved')", async () => {
    const live = await liveTravel(payload(groundedV2));
    expect(live.travelObserved).toBe(true);
    expect(live.travelLandsAt).toBeNull();
  });

  it("a missing travel selection is not observed (F13 — never fabricate a landing)", async () => {
    const body = payload(undefined);
    delete body.travel;
    const live = await liveTravel(body);
    expect(live.travelObserved).toBe(false);
    expect(live.travelLandsAt).toBeNull();
  });

  it("legacy v1 boolean payloads still resolve (backwards compatibility)", async () => {
    const live = await liveTravel(payload({ traveling: true, time_left: TIME_LEFT }));
    expect(live.travelObserved).toBe(true);
    expect(live.travelLandsAt).toBe(LANDS_AT);
  });

  it("a v2 flight observation schedules T-10, T-5 and T-2 and fires each once", async () => {
    const live = await liveTravel(payload(flyingV2));
    expect(live.travelObserved).toBe(true);

    const all = [...TRAVEL_THRESHOLDS];
    let previous = emptyTravelSchedule();
    const reconcile = (nowSec: number) =>
      reconcileTravelDeadlines({
        observation: { travelLandsAt: live.travelLandsAt },
        nowSec,
        previous,
        enabledThresholds: all,
        landingEnabled: true,
      });

    let r = reconcile(NOW);
    expect(r.due).toHaveLength(0);
    expect(r.next.pending.map((d) => d.type).sort()).toEqual(
      [...TRAVEL_THRESHOLDS].map((m) => TRAVEL_THRESHOLD_TYPES[m]).sort()
    );
    previous = r.next;

    for (const minutes of TRAVEL_THRESHOLDS) {
      const at = LANDS_AT - minutes * 60;
      r = reconcile(at);
      expect(r.due.map((d) => d.type)).toEqual([TRAVEL_THRESHOLD_TYPES[minutes]]);
      previous = r.next;
      // Duplicate evaluation of the same flight must not re-offer it.
      expect(reconcile(at).due).toHaveLength(0);
      // Persisted schedule survives a worker restart (JSON round-trip).
      previous = parseTravelSchedule(JSON.parse(JSON.stringify(previous)));
    }
  });
});
