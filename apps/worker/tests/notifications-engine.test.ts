import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";

/**
 * Notification platform regression matrix (roadmap #7).
 *
 * DB-backed: the real ingest pipeline, quiet-hours deferral + expiry,
 * dedupe, bounded retry, invalid-subscription handling, and the stored-data
 * producers (energy bars, sync system, progression, daily summary, economy).
 *
 * web-push is MOCKED: no real push is ever sent from tests, and each suite
 * script controls success / transient failure / 404 / 410.
 */

vi.mock("web-push", () => {
  type Behavior = "ok" | "transient" | "gone404" | "gone410";
  /** 2.10.1: capture the THIRD argument so tests can assert TTL/urgency/topic. */
  type Options = { TTL?: number; urgency?: string; topic?: string } | undefined;
  const state: { behavior: Behavior; calls: Array<{ endpoint: string; payload: string; options: Options }> } = {
    behavior: "ok",
    calls: [],
  };
  const webpush = {
    setVapidDetails: () => undefined,
    sendNotification: async (sub: { endpoint: string }, payload: string, options?: Options) => {
      state.calls.push({ endpoint: sub.endpoint, payload, options });
      if (state.behavior === "transient") {
        const err = new Error("queue overflow") as Error & { statusCode?: number };
        err.statusCode = 500;
        throw err;
      }
      if (state.behavior === "gone404") {
        const err = new Error("not found") as Error & { statusCode?: number };
        err.statusCode = 404;
        throw err;
      }
      if (state.behavior === "gone410") {
        const err = new Error("gone") as Error & { statusCode?: number };
        err.statusCode = 410;
        throw err;
      }
      return {};
    },
    state,
  };
  return { default: webpush };
});

// The engine reads VAPID env through process.env at call time; tests call
// ingest/deliver/flush directly so pushReady() is not required — but the
// mocked module needs to exist for import.
const webpushMock = (await import("web-push")).default as unknown as {
  state: {
    behavior: "ok" | "transient" | "gone404" | "gone410";
    calls: Array<{ endpoint: string; payload: string; options: { TTL?: number; urgency?: string; topic?: string } | undefined }>;
  };
};

import {
  flushDeferredForUser,
  ingest,
  retryFailedForUser,
  deliverEvent,
  evaluateNotifications,
  evaluateUser,
  timelineActivationBoundary,
  BARS_MAX_AGE_SECONDS,
  RETRY_BACKOFF_MINUTES,
  type IngestContext,
  type NotificationDraft,
} from "../src/notifications/engine.js";
import {
  evaluateEnergyProducer,
  evaluateSystemProducer,
  evaluateProgressionProducer,
  evaluateEconomyProducer,
  evaluateDailySummaryProducer,
  evaluateWeeklySummaryProducer,
} from "../src/notifications/producers.js";
import { nextWallClockOccurrence, localMinutesInZone, normalizeTypeToggles, pushDeliveryOptions } from "@tornscope/shared";

const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;

const db = getPrismaClient();
const createdUsers: string[] = [];

const FULL_CAPS = {
  canReadUserBasic: true, canReadUserBars: true, canReadUserCooldowns: true, canReadUserEducation: true,
  canReadUserTravel: true, canReadUserMoney: true, canReadUserLogs: true, canReadUserAttacks: true,
  canReadUserNetworth: true, canReadUserEvents: true, canReadUserPersonalStats: true,
  canReadFactionBasic: true, canReadFactionMembers: false, canReadFactionRankedWars: false,
  canReadFactionChains: false, canReadFactionCrimes: false, canReadFactionArmoryNews: false,
  canReadFactionBalance: false, canReadFactionLogs: false,
};

const nowSec = Math.floor(Date.now() / 1000);

async function makeProfile(opts: { devices?: number; toggles?: Record<string, boolean>; caps?: Record<string, boolean> | null; quiet?: { start: number | null; end: number | null; bypass?: boolean } } = {}): Promise<string> {
  const userId = `notif-${randomUUID()}`;
  createdUsers.push(userId);
  await db.user.create({ data: { id: userId, displayName: "notification-test", timezone: "UTC" } });
  await db.notificationPreference.create({
    data: {
      userId,
      categories: { ...(opts.toggles ?? {}) },
      quietStartMin: opts.quiet?.start ?? null,
      quietEndMin: opts.quiet?.end ?? null,
      bypassCritical: opts.quiet?.bypass ?? true,
      enabledAt: new Date((nowSec - 3600) * 1000),
    },
  });
  if (opts.caps !== null) {
    await db.apiCredential.create({
      data: { userId, encryptedKey: "x", iv: "x", authTag: "x", keyPreview: "…", logAccessAvailable: true, capabilities: opts.caps ?? FULL_CAPS },
    });
  }
  for (let i = 0; i < (opts.devices ?? 0); i++) {
    await db.pushSubscription.create({
      data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/test-${userId}-${i}`, p256dh: "k".repeat(90), auth: "a".repeat(20) },
    });
  }
  return userId;
}

async function ctxFor(userId: string, overrides: Partial<IngestContext> = {}): Promise<IngestContext> {
  const [prefs, credential] = await Promise.all([
    db.notificationPreference.findUnique({ where: { userId } }),
    db.apiCredential.findFirst({ where: { userId, revokedAt: null }, select: { capabilities: true } }),
  ]);
  return {
    userId,
    timezone: "UTC",
    toggles: normalizeTypeToggles((prefs?.categories as Record<string, boolean> | null) ?? {}),
    sensitiveDetails: false,
    quiet: { startMin: null, endMin: null, bypassCritical: true },
    enabledAtSec: nowSec - 3600,
    capabilities: (credential?.capabilities as Record<string, boolean> | null) ?? FULL_CAPS,
    config: { nearFullThreshold: 135, cashThreshold: 50_000_000, networthThreshold: 100_000_000, summaryTimeMin: 480 },
    ...overrides,
  };
}

/**
 * 2.10.1: seed the persistent alert→push cursor. `makeProfile` deliberately
 * creates NO NotificationState, so without this helper the first
 * evaluateAlertDeliveriesForPush() call is the documented "first run after
 * upgrade" path — it seeds at now() and processes NOTHING (no deploy spam).
 * Tests that want to exercise delivery must simulate an already-upgraded
 * profile by seeding a cursor in the past.
 */
const ALERT_PUSH_CURSOR_KEY = "alertPushCursorAtSec";
async function seedAlertPushCursor(userId: string, cursorSec: number): Promise<void> {
  await db.notificationState.upsert({
    where: { userId },
    create: { userId, lastTimelineSeq: 0n, systemState: { [ALERT_PUSH_CURSOR_KEY]: cursorSec } },
    update: { systemState: { [ALERT_PUSH_CURSOR_KEY]: cursorSec } },
  });
}

function draft(overrides: Partial<NotificationDraft> = {}): NotificationDraft {
  return {
    type: "mail",
    dedupeKey: `mail:test-${randomUUID()}`,
    occurredAt: nowSec,
    title: "New Torn mail",
    body: "You received a new message.",
    ...overrides,
  };
}

let cleanup: (() => Promise<void>) | null = null;
beforeEach(async () => {
  webpushMock.state.calls.length = 0;
  webpushMock.state.behavior = "ok";
});

beforeAll(async () => {
  // basic connectivity gate like other DB suites
  await db.user.count();
  cleanup = async () => {
    for (const id of createdUsers) {
      await db.notificationDelivery.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.notificationEvent.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.notificationPreference.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.notificationState.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.pushSubscription.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.barsSnapshot.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.personalStatSnapshot.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.userSnapshot.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.syncState.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.moneyEvent.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.networthSnapshot.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.timelineEvent.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.apiCredential.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await db.user.deleteMany({ where: { id } }).catch(() => undefined);
    }
  };
});
afterAll(async () => {
  if (cleanup) await cleanup();
});

suite("notification ingest + dedupe", () => {
  it("11/13. one logical event → one event row, deliveries to every device, restart-stable", async () => {
    const userId = await makeProfile({ devices: 2, toggles: { mail: true } });
    const d = draft();
    const outcome = await ingest(userId, d, await ctxFor(userId));
    expect(outcome).toBe("created");
    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.dedupeKey } } });
    expect(event?.status).toBe("delivered");
    const deliveries = await db.notificationDelivery.findMany({ where: { eventId: event!.id } });
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((x) => x.status === "sent")).toBe(true);

    // 14/15/16. same logical event again (worker restart / retry / re-eval):
    expect(await ingest(userId, d, await ctxFor(userId))).toBe("duplicate");
    expect(await db.notificationEvent.findMany({ where: { userId, dedupeKey: d.dedupeKey } })).toHaveLength(1);
    expect(webpushMock.state.calls.length).toBe(2); // no extra pushes
  });

  it("1/2/3. disabled type → nothing recorded (explicit user choice)", async () => {
    const userId = await makeProfile({ toggles: { mail: false } });
    const outcome = await ingest(userId, draft(), await ctxFor(userId));
    expect(outcome).toBe("dropped_disabled");
    expect(await db.notificationEvent.findMany({ where: { userId } })).toHaveLength(0);
  });

  it("4/69. missing capability → suppressed with machine reason, recorded once", async () => {
    const userId = await makeProfile({ toggles: { mail: true }, caps: { ...FULL_CAPS, canReadUserEvents: false } });
    const d = draft();
    const outcome = await ingest(userId, d, await ctxFor(userId));
    expect(outcome).toBe("dropped_capability");
    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.dedupeKey } } });
    expect(event?.status).toBe("suppressed");
    expect(event?.reason).toBe("missing_capability");
    // No pushes, no deliveries.
    expect(await db.notificationDelivery.findMany({ where: { userId } })).toHaveLength(0);
  });

  it("46. stale source event (before activation boundary) never notifies", async () => {
    const userId = await makeProfile({ toggles: { mail: true } });
    const outcome = await ingest(userId, draft({ occurredAt: nowSec - 7200 }), await ctxFor(userId));
    expect(outcome).toBe("dropped_stale");
    expect(await db.notificationEvent.findMany({ where: { userId } })).toHaveLength(0);
  });
});

suite("quiet hours: deferral, expiry, bypass", () => {
  function quietWindowAroundNow(): { start: number; end: number; endSec: number } {
    const nowLocal = localMinutesInZone(nowSec, "UTC");
    const start = (nowLocal - 30 + 1440) % 1440;
    const end = (nowLocal + 30) % 1440;
    return { start, end, endSec: nextWallClockOccurrence(end, "UTC", nowSec) };
  }

  it("21/26. normal notification defers during quiet hours with deliverAt + expiresAt", async () => {
    const q = quietWindowAroundNow();
    const userId = await makeProfile({ toggles: { daily_summary_ready: true }, quiet: { start: q.start, end: q.end } });
    const d = draft({ type: "daily_summary_ready", dedupeKey: `daily-summary:test-${randomUUID()}` });
    expect(await ingest(userId, d, await ctxFor(userId, { quiet: { startMin: q.start, endMin: q.end, bypassCritical: true } }))).toBe("created");
    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.dedupeKey } } });
    expect(event?.status).toBe("deferred");
    expect(event?.deliverAt).not.toBeNull();
    // expiresAt = occurredAt + maxDeferralAge (4h for the summary type).
    expect(Math.floor((event!.expiresAt!.getTime() - event!.occurredAt.getTime()) / 1000)).toBe(4 * 3600);
    expect(webpushMock.state.calls).toHaveLength(0);
  });

  it("22. deferred notification is delivered when quiet hours end", async () => {
    const q = quietWindowAroundNow();
    const userId = await makeProfile({ devices: 1, toggles: { daily_summary_ready: true }, quiet: { start: q.start, end: q.end } });
    const d = draft({ type: "daily_summary_ready", dedupeKey: `daily-summary:test-${randomUUID()}` });
    await ingest(userId, d, await ctxFor(userId, { quiet: { startMin: q.start, endMin: q.end, bypassCritical: true } }));
    // Quiet hours "end": pull deliverAt into the past.
    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.dedupeKey } } });
    await db.notificationEvent.update({ where: { id: event!.id }, data: { deliverAt: new Date(Date.now() - 60_000) } });
    await flushDeferredForUser(userId, await ctxFor(userId));
    const after = await db.notificationEvent.findUnique({ where: { id: event!.id } });
    expect(after?.status).toBe("delivered");
    expect(webpushMock.state.calls).toHaveLength(1);
  });

  it("23. stale deferred notification expires instead of delivering useless morning alerts", async () => {
    const q = quietWindowAroundNow();
    const userId = await makeProfile({ devices: 1, toggles: { daily_summary_ready: true }, quiet: { start: q.start, end: q.end } });
    const d = draft({ type: "daily_summary_ready", dedupeKey: `daily-summary:test-${randomUUID()}` });
    await ingest(userId, d, await ctxFor(userId, { quiet: { startMin: q.start, endMin: q.end, bypassCritical: true } }));
    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.dedupeKey } } });
    await db.notificationEvent.update({
      where: { id: event!.id },
      data: { deliverAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() - 30_000) },
    });
    await flushDeferredForUser(userId, await ctxFor(userId));
    const after = await db.notificationEvent.findUnique({ where: { id: event!.id } });
    expect(after?.status).toBe("expired");
    expect(after?.reason).toBe("expired");
    expect(webpushMock.state.calls).toHaveLength(0);
  });

  it("29/30. disabled notification never queues; no devices → suppressed, not silently lost", async () => {
    const q = quietWindowAroundNow();
    // Disabled: dropped before any quiet-hours handling.
    const disabled = await makeProfile({ toggles: { daily_summary_ready: false }, quiet: { start: q.start, end: q.end } });
    expect(
      await ingest(disabled, draft({ type: "daily_summary_ready", dedupeKey: `d-${randomUUID()}` }), await ctxFor(disabled, { quiet: { startMin: q.start, endMin: q.end, bypassCritical: true } }))
    ).toBe("dropped_disabled");
    expect(await db.notificationEvent.findMany({ where: { userId: disabled } })).toHaveLength(0);

    // Enabled but zero devices: event recorded as suppressed device_disabled.
    const noDevices = await makeProfile({ toggles: { mail: true } });
    const d = draft();
    await ingest(noDevices, d, await ctxFor(noDevices));
    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId: noDevices, dedupeKey: d.dedupeKey } } });
    expect(event?.status).toBe("suppressed");
    expect(event?.reason).toBe("device_disabled");
  });
});

suite("delivery lifecycle: retry, invalid subscriptions", () => {
  it("32/33. transient failure retries with bounded backoff, then recovers", async () => {
    const userId = await makeProfile({ devices: 1, toggles: { mail: true } });
    webpushMock.state.behavior = "transient";
    const d = draft();
    await ingest(userId, d, await ctxFor(userId));
    let event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.dedupeKey } } });
    expect(event?.status).toBe("failed");
    let deliveries = await db.notificationDelivery.findMany({ where: { eventId: event!.id } });
    expect(deliveries[0]?.status).toBe("failed");
    expect(deliveries[0]?.attempts).toBe(1);
    expect(deliveries[0]?.nextAttemptAt).not.toBeNull();

    // Service recovers → the retry tick delivers.
    webpushMock.state.behavior = "ok";
    await db.notificationDelivery.updateMany({ where: { eventId: event!.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await retryFailedForUser(userId);
    event = await db.notificationEvent.findUnique({ where: { id: event!.id } });
    expect(event?.status).toBe("delivered");
    deliveries = await db.notificationDelivery.findMany({ where: { eventId: event!.id } });
    expect(deliveries[0]?.status).toBe("sent");
    expect(deliveries[0]?.attempts).toBe(2);
  });

  it("31. max retries reached: delivery stays failed, no endless retry", async () => {
    const userId = await makeProfile({ devices: 1, toggles: { mail: true } });
    webpushMock.state.behavior = "transient";
    const d = draft();
    await ingest(userId, d, await ctxFor(userId));
    const event = await db.notificationEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey: d.dedupeKey } } });
    // Exhaust all attempts with due timers.
    for (let i = 1; i < RETRY_BACKOFF_MINUTES.length; i++) {
      await db.notificationDelivery.updateMany({ where: { eventId: event!.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
      await retryFailedForUser(userId);
    }
    const deliveries = await db.notificationDelivery.findMany({ where: { eventId: event!.id } });
    expect(deliveries[0]?.attempts).toBe(RETRY_BACKOFF_MINUTES.length);
    expect(deliveries[0]?.nextAttemptAt).toBeNull();
    expect(webpushMock.state.calls.filter((c) => c.endpoint.includes(userId)).length).toBe(RETRY_BACKOFF_MINUTES.length);
    webpushMock.state.behavior = "ok";
  });

  it("34/35/28. 404/410 → invalid_subscription, subscription revoked, no more sends", async () => {
    for (const behavior of ["gone404", "gone410"] as const) {
      const userId = await makeProfile({ devices: 1, toggles: { mail: true } });
      webpushMock.state.behavior = behavior;
      const d = draft();
      await ingest(userId, d, await ctxFor(userId));
      const sub = await db.pushSubscription.findFirst({ where: { userId } });
      expect(sub?.revokedAt).not.toBeNull();
      const deliveries = await db.notificationDelivery.findMany({ where: { userId } });
      expect(deliveries[0]?.status).toBe("invalid_subscription");
      expect(deliveries[0]?.reason).toBe("invalid_subscription");
      webpushMock.state.behavior = "ok";
    }
  });

  it("37. structurally-internal endpoint is revoked, never POSTed", async () => {
    const userId = await makeProfile({ devices: 0, toggles: { mail: true } });
    await db.pushSubscription.create({
      data: { userId, endpoint: "https://169.254.169.254/latest/meta-data", p256dh: "k".repeat(90), auth: "a".repeat(20) },
    });
    const before = webpushMock.state.calls.length;
    const event = await db.notificationEvent.create({
      data: { userId, type: "mail", dedupeKey: `mail:ssrf-${randomUUID()}`, occurredAt: new Date(), title: "t", body: "b" },
      select: { id: true, dedupeKey: true },
    });
    await deliverEvent(userId, event.id, { type: "mail", dedupeKey: event.dedupeKey, occurredAt: nowSec, title: "t", body: "b" });
    const sub = await db.pushSubscription.findFirst({ where: { userId } });
    expect(sub?.revokedAt).not.toBeNull();
    expect(webpushMock.state.calls.length).toBe(before);
  });
});

suite("energy producer (bars snapshots: fresh, transition, re-arm)", () => {
  let barsSeq = 0;
  async function setBars(userId: string, current: number, max: number, ageSec = 60): Promise<void> {
    await db.barsSnapshot.deleteMany({ where: { userId } });
    // Distinct observation timestamps: the dedupe key is the observation time,
    // so a genuinely NEW snapshot is a NEW logical event.
    const age = ageSec + barsSeq * 5;
    barsSeq += 1;
    await db.barsSnapshot.create({
      data: { userId, capturedAt: new Date((nowSec - age) * 1000), energyCurrent: current, energyMaximum: max, happyCurrent: 0, happyMaximum: 0 },
    });
  }
  async function stateOf(userId: string): Promise<Record<string, unknown> | null> {
    const row = await db.notificationState.findUnique({ where: { userId } });
    return (row?.systemState ?? null) as Record<string, unknown> | null;
  }
  async function run(userId: string, ctx: IngestContext, systemState: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
    let updated: Record<string, unknown> | null = systemState;
    await evaluateEnergyProducer(ctx, systemState, async (patch) => {
      updated = { ...(updated ?? {}), ...patch };
    }, BARS_MAX_AGE_SECONDS);
    return updated;
  }

  it("48/49. first observation arms silently; old state after restart does not push", async () => {
    const userId = await makeProfile({ toggles: { energy_full: true } });
    await setBars(userId, 150, 150);
    const state = await run(userId, await ctxFor(userId, { toggles: { energy_full: true } }), null);
    expect((state as { energy?: { armedFull?: boolean } })?.energy?.armedFull).toBe(false); // already full → disarmed, no push
    expect(webpushMock.state.calls.filter((c) => c.payload.includes("Energy full"))).toHaveLength(0);
  });

  it("41/42/43. crossing fires once, staying full stays quiet, dropping re-arms", async () => {
    const userId = await makeProfile({ devices: 1, toggles: { energy_full: true } });
    const ctx = await ctxFor(userId, { toggles: { energy_full: true } });
    // Arm: below max.
    await setBars(userId, 100, 150);
    let state = await run(userId, ctx, null);
    expect((state as { energy?: { armedFull?: boolean } })?.energy?.armedFull).toBe(true);
    // Cross to full → exactly one push.
    await setBars(userId, 150, 150);
    state = await run(userId, ctx, state);
    const energyEvents = await db.notificationEvent.findMany({ where: { userId, type: "energy_full" } });
    expect(energyEvents).toHaveLength(1);
    expect(energyEvents[0]?.status).toBe("delivered");
    expect(energyEvents[0]?.dedupeKey).toContain("energy:full:");
    // Still full → disarmed, no duplicate.
    state = await run(userId, ctx, state);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "energy_full" } })).toHaveLength(1);
    // Drop well below → re-arm.
    await setBars(userId, 100, 150);
    state = await run(userId, ctx, state);
    expect((state as { energy?: { armedFull?: boolean } })?.energy?.armedFull).toBe(true);
    // Full again → second, distinct event.
    await setBars(userId, 150, 150);
    state = await run(userId, ctx, state);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "energy_full" } })).toHaveLength(2);
  });

  it("44. stale bars never drive energy notifications (confidence gating)", async () => {
    const userId = await makeProfile({ toggles: { energy_full: true } });
    const ctx = await ctxFor(userId, { toggles: { energy_full: true } });
    await setBars(userId, 100, 150);
    const state = await run(userId, ctx, null);
    await setBars(userId, 150, 150, BARS_MAX_AGE_SECONDS + 600);
    await run(userId, ctx, state);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "energy_full" } })).toHaveLength(0);
  });

  it("5/6. near-full threshold config: fires on crossing, not above", async () => {
    const userId = await makeProfile({ toggles: { energy_near_full: true } });
    const ctx = await ctxFor(userId, { toggles: { energy_near_full: true } });
    await setBars(userId, 100, 150);
    let state = await run(userId, ctx, null);
    await setBars(userId, 140, 150); // ≥135, not full
    state = await run(userId, ctx, state);
    const events = await db.notificationEvent.findMany({ where: { userId, type: "energy_near_full" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.title).toBe("Energy near full");
    expect(events[0]?.body).toBe("Your energy reached your chosen threshold.");
    // Sensitive variant carries exact numbers only in sensitiveBody drafts —
    // the stored default body stays generic (privacy).
    expect(events[0]?.body).not.toContain("140");
    void state;
  });
});

suite("system producer (grouped, once per episode, capability wording)", () => {
  async function ctxT(userId: string, toggles: Record<string, boolean>): Promise<IngestContext> {
    return await ctxFor(userId, { toggles });
  }

  it("48/51. first observation records footprint silently; degraded needs 2 consecutive failures", async () => {
    const userId = await makeProfile({ toggles: { sync_degraded: true } });
    await db.syncState.create({ data: { userId, resource: "money_logs", status: "failed", errorCount: 1, lastErrorKind: "transient" } });
    let state: Record<string, unknown> | null = null;
    const update = async (patch: Record<string, unknown>): Promise<void> => {
      state = { ...(state ?? {}), ...patch };
    };
    await evaluateSystemProducer((await ctxT(userId, { sync_degraded: true })), state, update);
    expect(await db.notificationEvent.findMany({ where: { userId } })).toHaveLength(0);
    // Second consecutive failure (errorCount ≥ 2) → one grouped alert.
    await db.syncState.update({ where: { userId_resource: { userId, resource: "money_logs" } }, data: { errorCount: 2 } });
    await evaluateSystemProducer((await ctxT(userId, { sync_degraded: true })), state, update);
    const events = await db.notificationEvent.findMany({ where: { userId, type: "sync_degraded" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.body).toContain("no longer updating");
    expect(events[0]?.body).not.toContain("money_logs"); // no raw machine enum in push text
  });

  it("54/57. multiple failures group into ONE notification; healthy state stays quiet", async () => {
    const userId = await makeProfile({ toggles: { sync_degraded: true } });
    for (const resource of ["money_logs", "drugs", "travel"]) {
      await db.syncState.create({ data: { userId, resource, status: "failed", errorCount: 2, lastErrorKind: "network" } });
    }
    const update = async (patch: Record<string, unknown>): Promise<void> => {
      void patch;
    };
    await evaluateSystemProducer((await ctxT(userId, { sync_degraded: true })), { system: { capability: [], degraded: [] } }, update);
    const events = await db.notificationEvent.findMany({ where: { userId, type: "sync_degraded" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.body).toContain("3 data sources");
  });

  it("52. recovery only fires when the user enabled it (default off)", async () => {
    const userId = await makeProfile({ toggles: { sync_degraded: true } });
    await db.syncState.create({ data: { userId, resource: "money_logs", status: "failed", errorCount: 2, lastErrorKind: "network" } });
    const update = async (patch: Record<string, unknown>): Promise<void> => {
      void patch;
    };
    const seeded = { system: { capability: [], degraded: ["money_logs"] } };
    await evaluateSystemProducer((await ctxT(userId, { sync_degraded: true })), seeded, update);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "sync_recovered" } })).toHaveLength(0);
    // The resource recovers in the DB; still no event while recovery is off.
    await db.syncState.update({ where: { userId_resource: { userId, resource: "money_logs" } }, data: { status: "success", errorCount: 0, lastErrorKind: null } });
    await evaluateSystemProducer((await ctxT(userId, { sync_degraded: true })), { system: { capability: [], degraded: ["money_logs"] } }, update);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "sync_recovered" } })).toHaveLength(0);
    // Recovery enabled explicitly → fires once.
    await evaluateSystemProducer((await ctxT(userId, { sync_degraded: true, sync_recovered: true })), { system: { capability: [], degraded: ["money_logs"] } }, update);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "sync_recovered" } })).toHaveLength(1);
  });

  it("53/20. capability loss uses the critical retained-history wording", async () => {
    const userId = await makeProfile({ toggles: { capability_lost: true } });
    await db.syncState.create({ data: { userId, resource: "money_logs", status: "capability_denied", errorCount: 1, lastErrorKind: "access_denied" } });
    const update = async (patch: Record<string, unknown>): Promise<void> => {
      void patch;
    };
    await evaluateSystemProducer((await ctxT(userId, { capability_lost: true })), { system: { capability: [], degraded: [] } }, update);
    const events = await db.notificationEvent.findMany({ where: { userId, type: "capability_lost" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.body).toContain("retained");
    expect(events[0]?.body.toLowerCase()).not.toContain("failed");
  });
});

suite("progression producer (milestones + level ups)", () => {
  const STATS_FULL = (v: number): Record<string, unknown> => ({
    battle_stats: { strength: v, defense: v, speed: v, dexterity: v, total: v * 4 },
  });

  it("63/64/17. milestone fires with crossing-window wording and permanent dedupe", async () => {
    const userId = await makeProfile({ toggles: { progression_milestone: true } });
    const t0 = nowSec - 3600;
    await db.personalStatSnapshot.create({
      data: { userId, capturedAt: new Date((t0 - 3600) * 1000), stats: STATS_FULL(9_500_000) },
    });
    let state: Record<string, unknown> | null = null;
    const update = async (patch: Record<string, unknown>): Promise<void> => {
      state = { ...(state ?? {}), ...patch };
    };
    // First observation: park cursor at the frontier.
    await evaluateProgressionProducer(await ctxFor(userId, { toggles: { progression_milestone: true } }), null, update);
    // New observation crossing 10M strength.
    await db.personalStatSnapshot.create({
      data: { userId, capturedAt: new Date(t0 * 1000), stats: STATS_FULL(10_100_000) },
    });
    await evaluateProgressionProducer(await ctxFor(userId, { toggles: { progression_milestone: true } }), state, update);
    const events = await db.notificationEvent.findMany({ where: { userId, type: "progression_milestone" } });
    expect(events.length).toBeGreaterThanOrEqual(1);
    const strength = events.find((e) => e.dedupeKey === "progression:strength:10000000");
    expect(strength).toBeDefined();
    expect(strength!.body).toMatch(/passed 10M between .+ and .+\./);
    expect(strength!.provenance).toBe("derived");
    // 17. permanent dedupe: re-evaluation never re-fires.
    await evaluateProgressionProducer(await ctxFor(userId, { toggles: { progression_milestone: true } }), state, update);
    expect(await db.notificationEvent.findMany({ where: { userId, dedupeKey: "progression:strength:10000000" } })).toHaveLength(1);
  });

  it("27. historical crossings far in the past are never notified as new", async () => {
    const userId = await makeProfile({ toggles: { progression_milestone: true } });
    const update = async (patch: Record<string, unknown>): Promise<void> => {
      void patch;
    };
    // Cursor already at the old snapshot's time; the crossing window ended >6h ago.
    const old = nowSec - 48 * 3600;
    await db.personalStatSnapshot.create({ data: { userId, capturedAt: new Date((old - 3600) * 1000), stats: STATS_FULL(9_000_000) } });
    await db.personalStatSnapshot.create({ data: { userId, capturedAt: new Date(old * 1000), stats: STATS_FULL(11_000_000) } });
    const state = { progression: { statCursor: old - 7200, lastLevel: null } };
    await evaluateProgressionProducer(await ctxFor(userId, { toggles: { progression_milestone: true } }), state, update);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "progression_milestone" } })).toHaveLength(0);
  });

  it("level up fires once per level identity", async () => {
    const userId = await makeProfile({ toggles: { level_up: true } });
    const update = async (patch: Record<string, unknown>): Promise<void> => {
      void patch;
    };
    const state = { progression: { statCursor: nowSec - 600, lastLevel: 41 } };
    await db.userSnapshot.create({ data: { userId, capturedAt: new Date((nowSec - 300) * 1000), level: 42 } });
    await evaluateProgressionProducer(await ctxFor(userId, { toggles: { level_up: true } }), state, update);
    expect(await db.notificationEvent.findMany({ where: { userId, dedupeKey: "level:42" } })).toHaveLength(1);
  });
});

suite("daily summary producer", () => {
  it("20/24. fires once per local day at/after the chosen local minute", async () => {
    const userId = await makeProfile({ toggles: { daily_summary_ready: true } });
    const ctx = await ctxFor(userId, { toggles: { daily_summary_ready: true } });
    const update = async (): Promise<void> => {};
    // Force the local minute past the default 08:00 by using summaryTimeMin 0.
    const ctxEarly = { ...ctx, config: { ...ctx.config, summaryTimeMin: 0 } };
    await evaluateDailySummaryProducer(ctxEarly, update);
    const events = await db.notificationEvent.findMany({ where: { userId, type: "daily_summary_ready" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.dedupeKey).toMatch(/^daily-summary:\d{4}-\d{2}-\d{2}$/);
    // Same day again → the event unique constraint (pre-check) blocks a second.
    await evaluateDailySummaryProducer(ctxEarly, update);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "daily_summary_ready" } })).toHaveLength(1);
  });
});

suite("weekly summary producer (E-03)", () => {
  // Fixed clocks: Mon 2026-12-07 09:00 UTC (fires) and Wed 2026-12-09 (no).
  const MONDAY = Date.UTC(2026, 11, 7, 9) / 1000;
  const WEDNESDAY = Date.UTC(2026, 11, 9, 9) / 1000;

  it("fires once on local Monday at/after summary time, deduped by content week", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(MONDAY * 1000);
      const userId = await makeProfile({ toggles: { weekly_summary_ready: true } });
      const ctx = await ctxFor(userId, { toggles: { weekly_summary_ready: true } });
      // Activation boundary must precede the faked Monday (ctxFor derives it
      // from the real clock, which is AFTER the fixed 2026-12-07 instant
      // in some environments — ingest would censor the event as pre-activation).
      const ctxEarly = { ...ctx, enabledAtSec: MONDAY - 86_400, config: { ...ctx.config, summaryTimeMin: 0 } };
      const update = async (): Promise<void> => {};
      await evaluateWeeklySummaryProducer(ctxEarly, update);
      const events = await db.notificationEvent.findMany({ where: { userId, type: "weekly_summary_ready" } });
      expect(events).toHaveLength(1);
      // Content = last completed Torn-UTC week (Mon 2026-11-30), never the running week.
      expect(events[0]?.dedupeKey).toBe("weekly-summary:2026-11-30");
      await evaluateWeeklySummaryProducer(ctxEarly, update);
      expect(await db.notificationEvent.findMany({ where: { userId, type: "weekly_summary_ready" } })).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not fire on non-Monday local days, before the chosen minute, or when toggled off", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const userId = await makeProfile({ toggles: { weekly_summary_ready: true } });
      const ctx = await ctxFor(userId, { toggles: { weekly_summary_ready: true } });
      const update = async (): Promise<void> => {};
      // Wednesday: no fire even past the minute.
      vi.setSystemTime(WEDNESDAY * 1000);
      await evaluateWeeklySummaryProducer({ ...ctx, config: { ...ctx.config, summaryTimeMin: 0 } }, update);
      expect(await db.notificationEvent.findMany({ where: { userId, type: "weekly_summary_ready" } })).toHaveLength(0);
      // Monday 09:00 UTC but summary time not reached (default 480 = 08:00 is reached; use 600 = 10:00).
      vi.setSystemTime(MONDAY * 1000);
      await evaluateWeeklySummaryProducer({ ...ctx, config: { ...ctx.config, summaryTimeMin: 600 } }, update);
      expect(await db.notificationEvent.findMany({ where: { userId, type: "weekly_summary_ready" } })).toHaveLength(0);
      // Toggle off on a qualifying Monday.
      const offCtx = await ctxFor(userId, { toggles: { weekly_summary_ready: false } });
      await evaluateWeeklySummaryProducer({ ...offCtx, config: { ...offCtx.config, summaryTimeMin: 0 } }, update);
      expect(await db.notificationEvent.findMany({ where: { userId, type: "weekly_summary_ready" } })).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

suite("economy producer (thresholds, conversions, net-worth wording)", () => {
  it("59/61. major cash movement respects threshold; conversions worded as asset sales", async () => {
    const userId = await makeProfile({ toggles: { major_cash_movement: true } });
    const ctx = await ctxFor(userId, { toggles: { major_cash_movement: true } });
    const update = async (): Promise<void> => {};
    // First observation: cursor parks silently.
    await db.moneyEvent.create({
      data: { userId, occurredAt: new Date((nowSec - 1800) * 1000), category: "faction", direction: "expense", amount: 82_400_000n, source: "money_logs", sourceRef: "ref-1" },
    });
    await evaluateEconomyProducer(ctx, null, update);
    expect(await db.notificationEvent.findMany({ where: { userId } })).toHaveLength(0);
    // New above-threshold outflow.
    await db.moneyEvent.create({
      data: { userId, occurredAt: new Date((nowSec - 600) * 1000), category: "faction", direction: "expense", amount: 82_400_000n, source: "money_logs", sourceRef: "ref-2" },
    });
    const ref1 = await db.moneyEvent.findFirst({ where: { userId, sourceRef: "ref-1" }, select: { id: true } });
    const seeded = { economy: { moneyCursor: { occurredAt: nowSec - 1800, id: ref1!.id }, networthCursor: null, lastNetworthTotal: null } };
    await evaluateEconomyProducer(ctx, seeded, update);
    const events = await db.notificationEvent.findMany({ where: { userId, type: "major_cash_movement" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.dedupeKey).toBe("cash:money_logs:ref-2");
    expect(events[0]?.body).toContain("$82.4m");
    // Below threshold → nothing, even when fresh.
    await db.moneyEvent.create({
      data: { userId, occurredAt: new Date((nowSec - 300) * 1000), category: "jobs", direction: "income", amount: 1_000n, source: "money_logs", sourceRef: "ref-3" },
    });
    const cursorNow = { economy: { moneyCursor: { occurredAt: nowSec - 600, id: "zzz" }, networthCursor: null, lastNetworthTotal: null } };
    await evaluateEconomyProducer(ctx, cursorNow, update);
    expect(await db.notificationEvent.findMany({ where: { userId, type: "major_cash_movement" } })).toHaveLength(1);
  });

  it("60/62. net-worth movement uses snapshot-delta wording, never 'profit'", async () => {
    const userId = await makeProfile({ toggles: { networth_movement: true } });
    const ctx = await ctxFor(userId, { toggles: { networth_movement: true } });
    const update = async (): Promise<void> => {};
    const seeded = { economy: { moneyCursor: null, networthCursor: nowSec - 3600, lastNetworthTotal: 1_000_000_000 } };
    await db.networthSnapshot.create({
      data: { userId, capturedAt: new Date((nowSec - 600) * 1000), total: 1_125_000_000n },
    });
    await evaluateEconomyProducer(ctx, seeded, update);
    const events = await db.notificationEvent.findMany({ where: { userId, type: "networth_movement" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.body).toContain("+$125m");
    expect(events[0]?.body.toLowerCase()).toContain("not a profit");
    expect(events[0]?.provenance).toBe("derived");
  });
});

suite("privacy + isolation", () => {
  it("69/76. delivery history and events are strictly user-scoped", async () => {
    const a = await makeProfile({ devices: 1, toggles: { mail: true } });
    const b = await makeProfile({ devices: 0, toggles: { mail: false } });
    await ingest(a, draft(), await ctxFor(a));
    const bEvents = await db.notificationEvent.findMany({ where: { userId: b } });
    expect(bEvents).toHaveLength(0);
    const aDeliveries = await db.notificationDelivery.findMany({ where: { userId: a } });
    expect(aDeliveries).toHaveLength(1);
    expect(await db.notificationDelivery.findMany({ where: { userId: b } })).toHaveLength(0);
  });

  it("72/73. payload and ledger never contain endpoint URLs or keys", async () => {
    const userId = await makeProfile({ devices: 1, toggles: { mail: true } });
    const d = draft();
    await ingest(userId, d, await ctxFor(userId));
    const events = await db.notificationEvent.findMany({ where: { userId } });
    const eventsText = JSON.stringify(events);
    expect(eventsText).not.toContain("fcm.googleapis.com");
    expect(eventsText).not.toContain("p256dh");
    const deliveries = await db.notificationDelivery.findMany({ where: { userId } });
    const deliveriesText = JSON.stringify(deliveries, Object.keys(deliveries[0] ?? {}).filter((k) => k !== "subscriptionId"));
    expect(deliveriesText).not.toContain("fcm.googleapis.com");
    void deliveriesText;
  });
});

/* -------------------------------------------------------------------------- */
/* 1.0.1 regression: timeline attention activation boundary                    */
/* -------------------------------------------------------------------------- */

suite("timeline attention boundary (1.0.1 regression)", () => {
  it("boundary stays in the milliseconds domain — never Date(ms)*1000", () => {
    // enabledAt 1h ago, as Prisma hands it over (epoch ms).
    const enabledAt = new Date((nowSec - 3600) * 1000);
    const boundary = timelineActivationBoundary(enabledAt);
    expect(boundary.getTime()).toBe(enabledAt.getTime() - 60_000);
    // The 1.0.0 bug produced Dates around year 58659 (≈1.79e15 ms). A sane
    // boundary for a 2026-era enabledAt can never be more than a minute
    // before it, and must always be representable far below the epoch-second
    // magnitude expressed in ms.
    expect(boundary.getTime()).toBeLessThan(4_000_000_000_000);
  });

  it("timeline attention query executes and advances the cursor (no frozen-cursor crash loop)", async () => {
    process.env.VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY ?? "test-vapid-public";
    process.env.VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? "test-vapid-private";
    const userId = await makeProfile({ devices: 1, toggles: { mail: true } });
    // Cursor frozen behind the newest row — exactly the 1.0.0 crash-loop state.
    await db.notificationState.create({ data: { userId, lastTimelineSeq: 0n } });
    const event = await db.timelineEvent.create({
      data: {
        userId,
        occurredAt: new Date((nowSec - 60) * 1000),
        type: "torn_event",
        title: "You received mail",
        source: "torn_log",
        sourceRef: `torn_event:regress-${userId}`,
      },
    });
    // Previously the enabledAt*1000 argument made this whole evaluation throw
    // (Prisma rejected the year-58659 Date), so the cursor never advanced and
    // the same user failed every tick. It must now complete cleanly.
    await evaluateNotifications();
    const state = await db.notificationState.findUnique({ where: { userId } });
    expect(state?.lastTimelineSeq).toBe(event.seq);
    const notification = await db.notificationEvent.findFirst({ where: { userId, type: "mail" } });
    expect(notification).not.toBeNull();
    // Second evaluation is idempotent: cursor already at the high-water mark.
    await evaluateNotifications();
    const again = await db.notificationEvent.findMany({ where: { userId, type: "mail" } });
    expect(again).toHaveLength(1);
  });

  // 2.13.3 P0 regression: timeline titles are templated constants
  // ("You received mail"), so title-keyed consumable dedupe suppressed
  // every repeat forever. Distinct timeline rows must each notify once.
  it("identical timeline titles from distinct rows each notify (2.13.3 dedupe)", async () => {
    process.env.VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY ?? "test-vapid-public";
    process.env.VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? "test-vapid-private";
    const userId = await makeProfile({ devices: 1, toggles: { mail: true } });
    await db.notificationState.create({ data: { userId, lastTimelineSeq: 0n } });
    for (const ref of [`mail-a-${userId}`, `mail-b-${userId}`]) {
      await db.timelineEvent.create({
        data: {
          userId,
          occurredAt: new Date((nowSec - 60) * 1000),
          type: "torn_event",
          title: "You received mail",
          source: "torn_log",
          sourceRef: `torn_event:${ref}`,
        },
      });
    }
    // Direct evaluateUser: bypasses the 120s evaluateNotifications tick
    // throttle (lastRunAt), which a prior test in this file already armed —
    // calling evaluateNotifications() here would no-op and see zero events.
    await evaluateUser(userId, "UTC");
    const events = await db.notificationEvent.findMany({ where: { userId, type: "mail" } });
    expect(events).toHaveLength(2);
    expect(new Set(events.map((e) => e.dedupeKey)).size).toBe(2);
  });
});

suite("2.10.0 proactive alerts → Web Push", () => {
  async function alertDeliveryRow(userId: string, triggerType: string, dedupeKey: string, occurredAtSec = nowSec): Promise<void> {
    const rule = await db.alertRule.upsert({
      where: { userId_triggerType: { userId, triggerType } },
      create: { userId, triggerType },
      update: {},
    });
    await db.alertDelivery.create({
      data: {
        userId,
        ruleId: rule.id,
        triggerType,
        dedupeKey,
        occurredAt: new Date(occurredAtSec * 1000),
        title: "Energy bar capped",
        message: "Your energy bar has been full for 30 minutes.",
        status: "sent",
      },
    });
  }

  it("a committed alert delivery pushes once per episode — re-offering the same row never double-pushes", async () => {
    process.env.VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY ?? "test-vapid-public";
    process.env.VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? "test-vapid-private";
    const userId = await makeProfile({ devices: 2, toggles: { alert_bar_capped: true } });
    // Simulate an already-upgraded profile: without the seeded cursor this is
    // the deliberate first-run no-op (no historical replay on deploy).
    await seedAlertPushCursor(userId, nowSec - 10);
    await alertDeliveryRow(userId, "bar_capped", "barcapped:energy:1750000000");
    const { evaluateAlertDeliveriesForPush } = await import("../src/notifications/engine.js");

    await evaluateAlertDeliveriesForPush(userId, await ctxFor(userId));
    const events = await db.notificationEvent.findMany({ where: { userId } });
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("alert_bar_capped");
    expect(events[0]!.dedupeKey).toBe("alert:barcapped:energy:1750000000");
    expect(events[0]!.status).toBe("delivered");
    expect(events[0]!.clickPath).toBe("/alerts");
    const deliveries = await db.notificationDelivery.findMany({ where: { userId } });
    expect(deliveries).toHaveLength(2); // one per device
    expect(deliveries.every((d) => d.status === "sent")).toBe(true);

    // Next tick / worker restart re-offers the SAME delivery: the profile
    // dedupe absorbs it — no second event, no second push.
    webpushMock.state.calls.length = 0;
    await evaluateAlertDeliveriesForPush(userId, await ctxFor(userId));
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(1);
    expect(webpushMock.state.calls.length).toBe(0);
  });

  it("push toggle off → no push and no ledger row (explicit user choice); quiet hours → DEFERRED with deliverAt, never dropped", async () => {
    process.env.VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY ?? "test-vapid-public";
    process.env.VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? "test-vapid-private";
    const { evaluateAlertDeliveriesForPush } = await import("../src/notifications/engine.js");

    // Toggle OFF: dropped without anything recorded — the user decided.
    const offUser = await makeProfile({ devices: 1, toggles: { alert_bar_capped: false } });
    await seedAlertPushCursor(offUser, nowSec - 10);
    await alertDeliveryRow(offUser, "bar_capped", "off:1");
    await evaluateAlertDeliveriesForPush(offUser, await ctxFor(offUser));
    expect(await db.notificationEvent.count({ where: { userId: offUser } })).toBe(0);
    expect(webpushMock.state.calls.length).toBe(0);

    // Quiet hours active: the push is DEFERRED — the ledger names the quiet end.
    // start == end means a full-day quiet window (the alerts convention):
    // the alert must DEFER with deliverAt, never drop.
    const utcMin = localMinutesInZone(nowSec, "UTC");
    const startMin = (utcMin + 30) % 1440;
    const endMin = startMin;
    const quietUser = await makeProfile({ devices: 1, toggles: { alert_bar_capped: true }, quiet: { start: startMin, end: endMin } });
    await seedAlertPushCursor(quietUser, nowSec - 10);
    await alertDeliveryRow(quietUser, "bar_capped", "quiet:1");
    webpushMock.state.calls.length = 0;
    await evaluateAlertDeliveriesForPush(quietUser, await ctxFor(quietUser, { quiet: { startMin, endMin, bypassCritical: true } }));
    const events = await db.notificationEvent.findMany({ where: { userId: quietUser } });
    expect(events).toHaveLength(1);
    expect(events[0]!.status).toBe("deferred");
    expect(events[0]!.deliverAt).not.toBeNull();
    expect(events[0]!.expiresAt).not.toBeNull();
    expect(webpushMock.state.calls.length).toBe(0); // nothing fires during the window
  });

  // 2.13.3: the bridge must respect the alert RULE's quiet hours — a row
  // committed as `deferred` must not push early, and the cursor must not
  // advance past it (it pushes once its quiet window ends).
  it("deferred alert rows do not push during rule quiet hours; cursor holds behind them", async () => {
    const { evaluateAlertDeliveriesForPush } = await import("../src/notifications/engine.js");
    const userId = await makeProfile({ devices: 1, toggles: { alert_bar_capped: true } });
    await seedAlertPushCursor(userId, nowSec - 10);
    const rule = await db.alertRule.upsert({
      where: { userId_triggerType: { userId, triggerType: "bar_capped" } },
      create: { userId, triggerType: "bar_capped" },
      update: {},
    });
    const deferredUntil = new Date((nowSec + 3600) * 1000);
    await db.alertDelivery.create({
      data: {
        userId, ruleId: rule.id, triggerType: "bar_capped",
        dedupeKey: "barcapped:deferred-quiet:1",
        occurredAt: new Date(nowSec * 1000),
        title: "Energy bar capped", message: "Your energy bar has been full for 30 minutes.",
        status: "deferred", deferredUntil,
      },
    });
    webpushMock.state.calls.length = 0;
    await evaluateAlertDeliveriesForPush(userId, await ctxFor(userId));
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(0);
    expect(webpushMock.state.calls.length).toBe(0);

    // Quiet window ends: the same row now pushes exactly once.
    await db.alertDelivery.updateMany({ where: { userId }, data: { status: "sent", deferredUntil: new Date((nowSec - 1) * 1000) } });
    await evaluateAlertDeliveriesForPush(userId, await ctxFor(userId));
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(1);
    expect(webpushMock.state.calls.length).toBe(1);
  });

  // 2.13.3 final audit — shared cross-engine dedupe: when the canonical
  // engine already delivered the same fact, the alert bridge must not
  // push it again; when it has not (toggle off ⇒ no canonical row, other
  // kind, or a far-away fact time), the alert push proceeds untouched.
  it("canonical-delivered facts suppress the duplicate alert push; independent facts still push", async () => {
    const { evaluateAlertDeliveriesForPush } = await import("../src/notifications/engine.js");
    const mkAlert = async (userId: string, key: string): Promise<void> => {
      const rule = await db.alertRule.upsert({
        where: { userId_triggerType: { userId, triggerType: "cooldown_ready" } },
        create: { userId, triggerType: "cooldown_ready" },
        update: {},
      });
      await db.alertDelivery.create({
        data: {
          userId, ruleId: rule.id, triggerType: "cooldown_ready", dedupeKey: key,
          occurredAt: new Date(nowSec * 1000), title: "Drug cooldown ready",
          message: "Your drug cooldown has finished. You can use drugs again.",
          payload: { cooldownKind: "drug" }, status: "sent",
        },
      });
    };
    const mkCanonical = async (userId: string, type: string, occurredAtSec: number): Promise<void> => {
      await db.notificationEvent.create({
        data: {
          userId, type, dedupeKey: `test-canonical:${type}:${occurredAtSec}`,
          occurredAt: new Date(occurredAtSec * 1000), title: "canonical", body: "canonical",
          status: "delivered",
        },
      });
    };

    // A: canonical drug_cooldown delivered 30s before the alert fact → suppressed.
    const a = await makeProfile({ devices: 1, toggles: { alert_cooldown_ready_drug: true, drug_cooldown: true } });
    await seedAlertPushCursor(a, nowSec - 10);
    await mkCanonical(a, "drug_cooldown", nowSec - 30);
    await mkAlert(a, "xengine:a:1");
    webpushMock.state.calls.length = 0;
    await evaluateAlertDeliveriesForPush(a, await ctxFor(a));
    expect(await db.notificationEvent.count({ where: { userId: a, type: "alert_cooldown_ready_drug" } })).toBe(0);
    expect(webpushMock.state.calls.length).toBe(0);

    // B: no canonical row (toggle was off) → alert pushes (preferences preserved).
    const b = await makeProfile({ devices: 1, toggles: { alert_cooldown_ready_drug: true, drug_cooldown: false } });
    await seedAlertPushCursor(b, nowSec - 10);
    await mkAlert(b, "xengine:b:1");
    webpushMock.state.calls.length = 0;
    await evaluateAlertDeliveriesForPush(b, await ctxFor(b));
    expect(await db.notificationEvent.count({ where: { userId: b, type: "alert_cooldown_ready_drug" } })).toBe(1);
    expect(webpushMock.state.calls.length).toBe(1);

    // C: canonical delivered a DIFFERENT kind (medical) → drug alert still pushes.
    const c = await makeProfile({ devices: 1, toggles: { alert_cooldown_ready_drug: true } });
    await seedAlertPushCursor(c, nowSec - 10);
    await mkCanonical(c, "medical_cooldown", nowSec - 30);
    await mkAlert(c, "xengine:c:1");
    webpushMock.state.calls.length = 0;
    await evaluateAlertDeliveriesForPush(c, await ctxFor(c));
    expect(await db.notificationEvent.count({ where: { userId: c, type: "alert_cooldown_ready_drug" } })).toBe(1);

    // D: canonical fact far outside the window (2h ago) → alert pushes.
    const d = await makeProfile({ devices: 1, toggles: { alert_cooldown_ready_drug: true } });
    await seedAlertPushCursor(d, nowSec - 10);
    await mkCanonical(d, "drug_cooldown", nowSec - 7200);
    await mkAlert(d, "xengine:d:1");
    webpushMock.state.calls.length = 0;
    await evaluateAlertDeliveriesForPush(d, await ctxFor(d));
    expect(await db.notificationEvent.count({ where: { userId: d, type: "alert_cooldown_ready_drug" } })).toBe(1);
  });

  it("first run after 2.10.1 seeds the cursor at now() and replays NO history (no deploy spam)", async () => {
    const { evaluateAlertDeliveriesForPush } = await import("../src/notifications/engine.js");
    const userId = await makeProfile({ devices: 1, toggles: { alert_cooldown_ready: true } });
    // Old committed alerts from before the upgrade.
    await alertDeliveryRow(userId, "cooldown_ready", "cooldown_ready:cooldown_drug:1", nowSec - 7200);
    await alertDeliveryRow(userId, "cooldown_ready", "cooldown_ready:cooldown_drug:2", nowSec - 3600);
    // Deliberately DO NOT seed a cursor — this is the upgrade path.
    webpushMock.state.calls.length = 0;
    await evaluateAlertDeliveriesForPush(userId, await ctxFor(userId));
    expect(await db.notificationEvent.count({ where: { userId } })).toBe(0);
    expect(webpushMock.state.calls.length).toBe(0);

    const state = await db.notificationState.findUnique({ where: { userId }, select: { systemState: true } });
    const cursor = (state?.systemState as Record<string, unknown> | null)?.[ALERT_PUSH_CURSOR_KEY];
    expect(typeof cursor).toBe("number");
  });

  it("processes a NEW alert even when >20 older alerts exist (2.10.1 cursor fix)", async () => {
    const { evaluateAlertDeliveriesForPush } = await import("../src/notifications/engine.js");
    const userId = await makeProfile({ devices: 1, toggles: { alert_cooldown_ready: true, alert_oc_ready: true } });
    const now = Math.floor(Date.now() / 1000);
    // Cursor BEFORE the backlog: every old row is genuinely eligible, so the
    // engine must DRAIN the backlog across ticks instead of starving the new
    // alert behind the same 20 oldest rows forever (the 2.10.0 bug).
    await seedAlertPushCursor(userId, now - 7200);
    const rule = await db.alertRule.upsert({
      where: { userId_triggerType: { userId, triggerType: "oc_ready" } },
      create: { userId, triggerType: "oc_ready" },
      update: {},
    });
    const oldRows = Array.from({ length: 25 }).map((_, i) => ({
      userId,
      ruleId: rule.id,
      triggerType: "oc_ready",
      dedupeKey: `old:${i}`,
      occurredAt: new Date((now - 3600 + i) * 1000),
      createdAt: new Date((now - 3600 + i) * 1000),
      title: "Old",
      message: "Old",
    }));
    await db.alertDelivery.createMany({ data: oldRows });
    await db.alertDelivery.create({
      data: {
        userId,
        ruleId: rule.id,
        triggerType: "cooldown_ready",
        dedupeKey: "new:1",
        occurredAt: new Date(now * 1000),
        createdAt: new Date(now * 1000),
        title: "New Cooldown",
        message: "Ready",
      },
    });

    const ctx = await ctxFor(userId);
    // Tick 1 drains the first 20; tick 2 reaches the remaining old rows AND
    // the new cooldown. A 2.10.0 engine would re-read the same 20 forever.
    await evaluateAlertDeliveriesForPush(userId, ctx);
    await evaluateAlertDeliveriesForPush(userId, ctx);

    const ingested = await db.notificationEvent.findFirst({
      where: { userId, dedupeKey: "alert:new:1" },
    });
    expect(ingested).not.toBeNull();
    expect(ingested?.type).toBe("alert_cooldown_ready");
  });

  it("registry-driven TTL / urgency / topic reach the push provider", async () => {
    const userId = await makeProfile({ devices: 1, toggles: { energy_full: true } });
    webpushMock.state.calls.length = 0;
    const d = draft({ type: "energy_full", dedupeKey: `energy:full:${randomUUID()}` });
    await ingest(userId, d, await ctxFor(userId));
    const options = webpushMock.state.calls[0]?.options;
    expect(options).toEqual({
      TTL: pushDeliveryOptions("energy_full").ttlSeconds,
      urgency: pushDeliveryOptions("energy_full").urgency,
      topic: pushDeliveryOptions("energy_full").topic,
    });
    expect(options?.TTL).toBe(3600);
    expect(options?.urgency).toBe("high");
    expect(options?.topic).toMatch(/^ts-/);
  });
});

suite("2.10.1 push expiry (no mosterd na de maaltijd)", () => {
  it("marks a deferred event past expiresAt as expired and never delivers it", async () => {
    const userId = await makeProfile({ devices: 1 });
    const past = new Date(Date.now() - 25 * 3600_000);
    const event = await db.notificationEvent.create({
      data: {
        userId,
        type: "alert_cooldown_ready",
        dedupeKey: `alert:expired:deferred:${randomUUID()}`,
        occurredAt: past,
        // flushDeferredForUser selects on deliverAt <= now — set it explicitly.
        deliverAt: past,
        expiresAt: past,
        status: "deferred",
        title: "Old cooldown",
        body: "Old",
      },
    });
    webpushMock.state.calls.length = 0;
    await flushDeferredForUser(userId, await ctxFor(userId));

    const updated = await db.notificationEvent.findUnique({ where: { id: event.id } });
    expect(updated?.status).toBe("expired");
    expect(updated?.reason).toBe("expired");
    expect(webpushMock.state.calls.length).toBe(0);
  });

  it("marks a FAILED event past its policy TTL as expired instead of retrying late", async () => {
    const userId = await makeProfile({ devices: 1 });
    const past = new Date(Date.now() - 25 * 3600_000);
    const event = await db.notificationEvent.create({
      data: {
        userId,
        type: "alert_cooldown_ready",
        dedupeKey: `alert:expired:failed:${randomUUID()}`,
        occurredAt: past,
        status: "failed",
        title: "Old cooldown",
        body: "Old",
      },
    });
    const sub = await db.pushSubscription.create({
      data: {
        userId,
        endpoint: `https://fcm.googleapis.com/fcm/send/expired-${randomUUID()}`,
        p256dh: "k".repeat(90),
        auth: "a".repeat(20),
      },
    });
    await db.notificationDelivery.create({
      data: {
        userId,
        subscriptionId: sub.id,
        eventKey: event.dedupeKey,
        notificationType: "alert_cooldown_ready",
        eventId: event.id,
        status: "failed",
        attempts: 1,
        nextAttemptAt: new Date(Date.now() - 60_000), // due NOW — would retry in 2.10.0
      },
    });
    webpushMock.state.calls.length = 0;
    await retryFailedForUser(userId);

    const updated = await db.notificationEvent.findUnique({ where: { id: event.id } });
    expect(updated?.status).toBe("expired");
    expect(updated?.reason).toBe("expired");
    expect(webpushMock.state.calls.length).toBe(0); // no late push
    const device = await db.notificationDelivery.findFirst({ where: { eventId: event.id } });
    expect(device?.status).toBe("suppressed");
    expect(device?.reason).toBe("expired");
  });
});
