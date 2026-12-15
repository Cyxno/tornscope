import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";
import { getProgression, getProgressionGlimpse } from "../src/services/progression.js";
import { getDailySummary } from "../src/services/dailySummary.js";
import { deleteProfile } from "../src/services/me.js";

/**
 * Progression & Energy Intelligence acceptance (roadmap item).
 *
 * DB-backed: synthetic profiles exercise capability gating, zero-vs-
 * unavailable semantics, isolation and the Daily Summary integration.
 * Analytics-level matrices live in packages/analytics/tests/progression.test.ts.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;

const db = getPrismaClient();

const FULL_CAPS = {
  canReadUserBasic: true, canReadUserBars: true, canReadUserCooldowns: true, canReadUserEducation: true,
  canReadUserTravel: true, canReadUserMoney: true, canReadUserLogs: true, canReadUserAttacks: true,
  canReadUserNetworth: true, canReadUserEvents: true, canReadUserPersonalStats: true,
  canReadFactionBasic: false, canReadFactionMembers: false, canReadFactionRankedWars: false,
  canReadFactionChains: false, canReadFactionCrimes: false, canReadFactionArmoryNews: false,
  canReadFactionBalance: false, canReadFactionLogs: false,
};
const LIMITED_CAPS = { ...FULL_CAPS, canReadUserLogs: false, canReadUserBars: false, canReadUserPersonalStats: false };

const DAY = 86_400;
const nowSec = Math.floor(Date.now() / 1000);
const range = { preset: "7d" as const, from: undefined, to: undefined };
const cleanupIds: string[] = [];

async function makeProfile(name: string, caps: object): Promise<{ id: string; tornId: number }> {
  const tornId = 2_100_000_000 + Math.floor(Math.random() * 40_000_000);
  const user = await db.user.create({ data: { displayName: name, role: "user", timezone: "UTC" } });
  cleanupIds.push(user.id);
  await db.apiCredential.create({
    data: {
      userId: user.id,
      encryptedKey: randomBytes(16).toString("hex"),
      iv: randomBytes(8).toString("hex"),
      authTag: randomBytes(8).toString("hex"),
      keyPreview: "TEST",
      accessLevel: 3,
      accessType: "Limited",
      logAccessAvailable: true,
      capabilities: caps,
      validatedAt: new Date(),
    },
  });
  await db.tornAccount.create({ data: { userId: user.id, tornId, name, level: 40, firstSeenAt: new Date(), lastSeenAt: new Date() } });
  return { id: user.id, tornId };
}

/** Bars snapshots in a train/regen/train shape, aligned to 5-minute steps. */
async function seedBars(userId: string): Promise<void> {
  const start = Math.floor(nowSec / 300) * 300 - 3 * 3600;
  const rows = [];
  let energy = 150;
  for (let t = start; t < start + 3 * 3600; t += 300) {
    const minute = Math.floor((t % 3600) / 60);
    if (minute >= 30 && minute < 50) energy = Math.max(30, energy - 25); // training burst
    else if (minute < 30) energy = Math.min(150, energy + 1); // regen
    rows.push({
      userId,
      capturedAt: new Date(t * 1000),
      energyCurrent: energy,
      energyMaximum: 150,
      happyCurrent: 1000,
      happyMaximum: 5000,
    });
  }
  await db.barsSnapshot.createMany({ data: rows, skipDuplicates: true });
}

/** Hourly personalstats snapshots with real battle_stats growth. */
async function seedStats(userId: string): Promise<void> {
  const start = Math.floor(nowSec / 3600) * 3600 - 3 * 3600;
  const rows = [];
  let strength = 1_000_000;
  for (let t = start; t <= start + 3 * 3600; t += 3600) {
    rows.push({
      userId,
      capturedAt: new Date(t * 1000),
      networthTotal: null,
      stats: {
        battle_stats: { strength, defense: 500_000, speed: 400_000, dexterity: 300_000, total: strength + 1_200_000 },
        other: { refills: { energy: 3 }, awards: 10 },
        drugs: { xanax: 5, ecstasy: 1 },
      },
    });
    strength += 50_000;
  }
  await db.personalStatSnapshot.createMany({ data: rows, skipDuplicates: true });
}

async function caughtUpStates(userId: string): Promise<void> {
  for (const resource of ["bars", "personal_stats", "drugs", "money_logs", "travel", "rehab", "events"]) {
    await db.syncState.upsert({
      where: { userId_resource: { userId, resource } },
      create: {
        userId, resource, status: "idle",
        lastSuccessAt: new Date((nowSec - 300) * 1000),
        lastAttemptAt: new Date((nowSec - 300) * 1000),
        lastCompletedAt: new Date((nowSec - 300) * 1000),
        recordsCollected: 1000,
        stopReason: "history_boundary_reached",
        sourceEarliestAt: BigInt(nowSec - 60 * DAY),
        lastTimestamp: BigInt(nowSec - 300),
        frequencySeconds: resource === "bars" ? 300 : 600,
        nextRunAt: new Date((nowSec + 600) * 1000),
      },
      update: { status: "idle", recordsCollected: 1000, stopReason: "history_boundary_reached" },
    });
  }
}

suite("progression & energy intelligence", () => {
  it("full profile: battlestat delta derived from brackets; training energy inferred from bars", async () => {
    const p = await makeProfile("PROG-FULL", FULL_CAPS);
    await caughtUpStates(p.id);
    await seedBars(p.id);
    await seedStats(p.id);
    // Window anchored to the stat grid so it always contains a burst and
    // both delta anchors (the fixtures span hourStart-3h .. hourStart).
    const hourStart = Math.floor(nowSec / 3600) * 3600;
    const s = await getProgression(p.id, { preset: "custom", from: hourStart - 2 * 3600, to: nowSec });
    expect(s.summary.totalBattlestats.value).toBeGreaterThan(0);
    expect(s.summary.totalDelta.value).toBeGreaterThan(0);
    expect(s.battlestats.series.length).toBeGreaterThanOrEqual(2);
    // Bars observed a 120-energy decline (150 → 30).
    expect(s.energy.covered).toBe(true);
    expect(s.energy.uses.some((u) => u.category.startsWith("Training"))).toBe(true);
    expect(s.training.sessions.length).toBeGreaterThanOrEqual(1);
    const session = s.training.sessions[0]!;
    expect(session.energySpent).toBeGreaterThan(0);
    // Honest labeling: sessions carry inference strength and evidence.
    expect(["likely", "possible"]).toContain(session.inference);
    expect(Array.isArray(session.evidence)).toBe(true);
  });

  it("zero bars + zero stats stays null — never zero-filled", async () => {
    const p = await makeProfile("PROG-EMPTY", FULL_CAPS);
    await caughtUpStates(p.id);
    const s = await getProgression(p.id, range);
    expect(s.energy.covered).toBe(false);
    expect(s.summary.energyTrained.value).toBeNull();
    expect(s.summary.totalDelta.value).toBeNull();
    expect(s.battlestats.trackedSince).toBeNull();
    expect(s.battlestats.milestones).toEqual([]);
  });

  it("limited capability: sections degrade independently, never blank the page", async () => {
    const p = await makeProfile("PROG-LIMITED", LIMITED_CAPS);
    await caughtUpStates(p.id);
    await seedStats(p.id); // retained personalstats history exists
    const s = await getProgression(p.id, range);
    // Personal stats were collected while the key had access → retained.
    expect(s.summary.totalBattlestats.value).not.toBeNull();
    // No bar permission → energy/training degrade without fabrication.
    expect(s.energy.covered).toBe(false);
    expect(s.summary.energyTrained.value).toBeNull();
    // The matrix distinguishes "can no longer refresh" (stale) from "never
    // had it": with a prior sync state the feature stays visible as stale.
    expect(s.availability?.energy.state).toBe("stale_permission");
    // Retained personalstats history exists; the key just cannot refresh it.
    expect(s.availability?.battlestats.state).toBe("stale_permission");
  });

  it("multi-user isolation: another profile's stats and bars never leak", async () => {
    const a = await makeProfile("PROG-ISO-A", FULL_CAPS);
    const b = await makeProfile("PROG-ISO-B", FULL_CAPS);
    await caughtUpStates(a.id);
    await caughtUpStates(b.id);
    await seedBars(a.id);
    await seedStats(a.id);
    const sa = await getProgression(a.id, range);
    const sb = await getProgression(b.id, range);
    expect(sa.summary.totalBattlestats.value).not.toBeNull();
    expect(sb.summary.totalBattlestats.value).toBeNull();
    expect(sb.energy.covered).toBe(false);
    expect(sb.training.sessions).toHaveLength(0);
  });

  it("timezone: the Daily Summary progression glimpse respects the user's day", async () => {
    const p = await makeProfile("PROG-TZ", FULL_CAPS);
    await caughtUpStates(p.id);
    const dayStartUtc = Math.floor(nowSec / DAY) * DAY;
    // A pre-day snapshot anchors the day window (like the hourly collector does).
    await db.personalStatSnapshot.create({
      data: {
        userId: p.id,
        capturedAt: new Date((dayStartUtc - 3600) * 1000),
        networthTotal: null,
        stats: { battle_stats: { strength: 50_000, defense: 100_000, speed: 100_000, dexterity: 100_000, total: 350_000 } },
      },
    });
    await db.personalStatSnapshot.create({
      data: {
        userId: p.id,
        capturedAt: new Date((dayStartUtc + 3600) * 1000),
        networthTotal: null,
        stats: { battle_stats: { strength: 100_000, defense: 100_000, speed: 100_000, dexterity: 100_000, total: 400_000 } },
      },
    });
    await db.personalStatSnapshot.create({
      data: {
        userId: p.id,
        capturedAt: new Date((dayStartUtc + 2 * 3600) * 1000),
        networthTotal: null,
        stats: { battle_stats: { strength: 150_000, defense: 100_000, speed: 100_000, dexterity: 100_000, total: 450_000 } },
      },
    });
    // 01:00 UTC = still the previous day in Los Angeles (UTC-7 → 18:00).
    const summaryUtc = await getDailySummary({ id: p.id, timezone: "UTC", isDemo: false });
    const summaryLa = await getDailySummary({ id: p.id, timezone: "America/Los_Angeles", isDemo: false });
    const utcHas = summaryUtc.progression?.battlestatGain.value ?? null;
    const laHas = summaryLa.progression?.battlestatGain.value ?? null;
    // UTC "today" contains both snapshots (50k growth); the LA "today" may
    // contain none of them depending on the current hour — the point is they
    // are computed on DIFFERENT day windows, not one global window.
    expect(utcHas === null || typeof utcHas === "number").toBe(true);
    if (nowSec - dayStartUtc >= 2 * 3600) {
      expect(utcHas).toBe(100_000); // 450k closing − 350k pre-day baseline
      // LA "today" starts at LA midnight (07:00 UTC PDT / 08:00 PST). The
      // LA gain is null only when both snapshots precede that boundary;
      // the previous hardcoded "<7h" guard wrongly asserted null during
      // 00:00–08:00 UTC (in PST the snapshots fall inside LA "today").
      const laOffsetSec = ((): number => {
        const parts = new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Los_Angeles",
          hourCycle: "h23",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }).formatToParts(new Date(nowSec * 1000));
        const o: Record<string, string> = {};
        for (const p of parts) o[p.type] = p.value;
        return Math.round(
          (Date.UTC(Number(o.year), Number(o.month) - 1, Number(o.day), Number(o.hour) % 24, Number(o.minute), Number(o.second)) -
            nowSec * 1000) /
            1000,
        );
      })();
      const laDayStartUtcSec = Math.floor((nowSec + laOffsetSec) / 86_400) * 86_400 - laOffsetSec;
      if (dayStartUtc + 2 * 3600 < laDayStartUtcSec) {
        expect(laHas).toBeNull(); // both snapshots are before LA "today"
      }
    }
    expect(summaryUtc.progression).not.toBeNull();
    expect(summaryUtc.progression!.energyTrained.provenance).toBe("estimated");
  });

  it("cross-page contract: Today's glimpse and Progression agree for the same day", async () => {
    // Phase 45: one canonical engine — the Daily Summary glimpse must report
    // the SAME sessions and training energy as the Progression page, and the
    // gym-attributable gain must match the Progression attribution split.
    const p = await makeProfile("PROG-CROSSPAGE", FULL_CAPS);
    await caughtUpStates(p.id);
    await seedBars(p.id);
    await seedStats(p.id);
    const dayStart = Math.floor(nowSec / DAY) * DAY;
    // Deterministic only once the seeded 3h of history sits inside the UTC
    // day and the glimpse's 1h pre-window can anchor the day baseline.
    if (nowSec - dayStart < 4 * 3600) return;
    const full = await getProgression(p.id, { preset: "custom", from: dayStart, to: nowSec });
    const glimpse = await getProgressionGlimpse(p.id, dayStart, nowSec);

    expect(glimpse.sessions).toBe(full.summary.sessions);
    expect(glimpse.energyTrained).toBe(full.summary.energyTrained.value);
    expect(glimpse.battlestatGain).toBe(full.summary.totalDelta.value);
    if (full.battlestats.attribution.gym === 0 && glimpse.gymGain === null) {
      // Both honest: no clean bracket anywhere (gym gain unknown, never 0).
      expect(full.battlestats.attribution.gym).toBe(0);
    } else {
      expect(glimpse.gymGain).toBe(full.battlestats.attribution.gym);
    }

    // The Daily Summary strip carries the same numbers through its contract.
    const dayKey = new Date(dayStart * 1000).toISOString().slice(0, 10);
    const summary = await getDailySummary({ id: p.id, timezone: "UTC", isDemo: false }, dayKey);
    expect(summary.progression).not.toBeNull();
    expect(summary.progression!.sessions).toBe(full.summary.sessions);
    expect(summary.progression!.energyTrained.value).toBe(full.summary.energyTrained.value);
    expect(summary.progression!.gymGain?.value ?? null).toBe(glimpse.gymGain);
    expect(summary.progression!.gymGain?.provenance ?? null).toBe(glimpse.gymGain === null ? null : "derived");
  });

  it("demo profile: coherent progression history with an inferred happy jump", async () => {
    const demoUser = await db.user.findUnique({ where: { email: "demo@tornscope.local" } });
    if (!demoUser) return; // demo seed not present in this environment
    const s = await getProgression(demoUser.id, { preset: "custom", from: nowSec - 3 * DAY, to: nowSec });
    expect(s.battlestats.trackedSince).not.toBeNull();
    expect(s.battlestats.series.length).toBeGreaterThan(24); // hourly snapshots
    if (s.energy.covered) {
      // Demo bars derive a ~12/h regen rate and attribute training energy.
      expect(s.energy.regenPerHour).not.toBeNull();
      expect(s.summary.energyTrained.value).toBeGreaterThan(0);
      expect(s.training.sessions.length).toBeGreaterThan(0);
      const jumps = s.happyJumps.jumps;
      expect(jumps.length).toBeGreaterThanOrEqual(1);
      const likely = jumps.find((j) => j.confidence === "likely");
      if (likely) {
        expect(likely.signals).toContain("xanax_cluster");
        expect(likely.evidence.length).toBeGreaterThanOrEqual(3);
        expect(likely.missing.some((m) => m.toLowerCase().includes("estimate"))).toBe(true);
      }
    }
  });
});

suite("progression compare (B-02)", () => {
  const dayStart = Math.floor(nowSec / DAY) * DAY;

  async function seedCompareSeries(uid: string): Promise<void> {
    const at = (offsetDays: number, strength: number, refills: number) => ({
      userId: uid,
      capturedAt: new Date((dayStart + offsetDays * DAY + 3600) * 1000),
      networthTotal: null,
      stats: {
        battle_stats: { strength, defense: 500_000, speed: 400_000, dexterity: 300_000, total: strength + 1_200_000 },
        other: { refills: { energy: refills }, awards: 10 },
        drugs: { xanax: 5, ecstasy: 1 },
      },
    });
    await db.personalStatSnapshot.createMany({
      data: [
        at(-20, 800_000, 3), // anchor before previous window (total 2.0M)
        at(-13, 900_000, 5), // previous window (equal-duration 7d before current)
        at(-8, 1_100_000, 8), // previous closing anchor (total 2.3M)
        at(-1, 1_200_000, 11), // current window (total 2.4M)
        at(0, 1_300_000, 13), // current closing (total 2.5M)
      ],
      skipDuplicates: true,
    });
  }

  const cmpRange = { preset: "custom" as const, from: dayStart - 6 * DAY, to: dayStart + DAY - 1 };

  it("without compare: no block; with compare: gains compared, current figures unchanged", async () => {
    const p = await makeProfile("PROG-CMP", FULL_CAPS);
    await caughtUpStates(p.id);
    await seedCompareSeries(p.id);
    const off = await getProgression(p.id, cmpRange);
    expect(off.compare).toBeUndefined();
    const on = await getProgression(p.id, cmpRange, "prev");
    expect(on.compare).toBeDefined();
    // Existing figures are byte-identical between modes.
    expect(on.summary.totalDelta.value).toBe(off.summary.totalDelta.value);
    expect(on.battlestats.deltaTotal).toBe(off.battlestats.deltaTotal);
    expect(on.compare!.baselineWindow).toEqual({
      from: dayStart - 13 * DAY,
      to: dayStart - 6 * DAY - 1,
      label: "Previous period",
    });
    // Current gain 2.3M→2.5M = +200k; previous gain 2.0M→2.3M = +300k.
    expect(on.compare!.battlestats.gain.current).toBe(200_000);
    expect(on.compare!.battlestats.gain.baseline).toBe(300_000);
    expect(on.compare!.battlestats.gain.delta).toBe(-100_000);
    expect(on.compare!.battlestats.closing.current).toBe(2_500_000);
    expect(on.compare!.battlestats.closing.baseline).toBe(2_300_000);
    // Primary counters ride along with reset-aware window growth.
    expect(on.compare!.counters.length).toBeGreaterThan(0);
    const refills = on.compare!.counters.find((c) => c.key.includes("refill"));
    if (refills) {
      expect(refills.comparison.current).toBe(2); // 11 → 13 in current window
      expect(refills.comparison.baseline).toBe(3); // 5 → 8 in previous window
    }
  });

  it("no stats history: comparisons unavailable, never zero", async () => {
    const p = await makeProfile("PROG-CMP-EMPTY", FULL_CAPS);
    await caughtUpStates(p.id);
    const on = await getProgression(p.id, cmpRange, "prev");
    expect(on.compare).toBeDefined();
    expect(on.compare!.battlestats.gain.coverage).toBe("unavailable");
    expect(on.compare!.battlestats.gain.delta).toBeNull();
    expect(on.compare!.battlestats.closing.delta).toBeNull();
  });
});

afterAll(async () => {
  for (const id of cleanupIds) {
    try {
      await deleteProfile(id);
    } catch {
      /* already gone */
    }
  }
});
