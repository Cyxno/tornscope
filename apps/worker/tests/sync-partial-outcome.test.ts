import { describe, expect, it, beforeAll, afterAll, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { getPrismaClient } from "@tornscope/database";

/**
 * F-03: category-walk failures must surface as partial/failed outcomes —
 * never as a clean "sync success". The runner is exercised with a fake
 * worker context and a controllable mocked handler (no Torn traffic, no
 * Redis); SyncState/SyncRun assertions run against the throwaway test DB
 * like runtime-capability-loss.test.ts. Skips cleanly without
 * TEST_DATABASE_URL (CI provides it).
 */

const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;

const handlerImpl = vi.hoisted(() => ({
  current: null as null | ((...args: unknown[]) => Promise<Record<string, unknown>>),
}));

const fakeCtx = {
  db: getPrismaClient(),
  rateLimiter: {},
  initialHistoryDays: 180,
  decryptCredential: () => "test-api-key",
  createTorn: () => ({
    endpoints: {} as never,
    metrics: { requests: 3, denied: 0, timeouts: 0, retries: 0 },
  }),
};

vi.mock("../src/context.js", () => ({ getWorkerContext: () => fakeCtx }));
vi.mock("../src/sync/handlers.js", () => ({
  SYNC_HANDLERS: {
    money_logs: (...args: unknown[]) => {
      if (!handlerImpl.current) throw new Error("test handler not configured");
      return handlerImpl.current(...args);
    },
  },
}));

const { runResourceSync } = await import("../src/sync/runner.js");

const db = getPrismaClient();
const cleanupIds: string[] = [];

const FULL_CAPS = {
  canReadUserBasic: true, canReadUserMerits: true, canReadUserStocks: true, canReadUserBars: true,
  canReadUserCooldowns: true, canReadUserEducation: true,
  canReadUserTravel: true, canReadUserMoney: true, canReadUserLogs: true, canReadUserAttacks: true,
  canReadUserNetworth: true, canReadUserEvents: true, canReadUserPersonalStats: true,
  canReadFactionBasic: false, canReadFactionMembers: false, canReadFactionRankedWars: false,
  canReadFactionChains: false, canReadFactionCrimes: false, canReadFactionArmoryNews: false,
  canReadFactionBalance: false, canReadFactionLogs: false,
};

async function seedUser(): Promise<string> {
  const user = await db.user.create({ data: { displayName: `PARTIAL-${Date.now()}-${Math.random()}`, role: "user" } });
  cleanupIds.push(user.id);
  await db.apiCredential.create({
    data: {
      userId: user.id,
      encryptedKey: randomBytes(16).toString("hex"),
      iv: randomBytes(8).toString("hex"),
      authTag: randomBytes(8).toString("hex"),
      keyPreview: "TEST",
      logAccessAvailable: true,
      accessLevel: 4,
      capabilities: FULL_CAPS,
      validatedAt: new Date(),
    },
  });
  return user.id;
}

async function latestRun(userId: string) {
  return db.syncRun.findFirst({ where: { userId, resource: "money_logs" }, orderBy: { startedAt: "desc" } });
}

beforeAll(async () => {
  process.env.API_KEY_ENCRYPTION_KEY = process.env.API_KEY_ENCRYPTION_KEY ?? "a".repeat(64);
});

afterAll(async () => {
  for (const id of cleanupIds.splice(0)) {
    await db.syncRun.deleteMany({ where: { userId: id } });
    await db.syncState.deleteMany({ where: { userId: id } });
    await db.apiCredential.deleteMany({ where: { userId: id } });
    await db.user.delete({ where: { id } }).catch(() => undefined);
  }
});

suite("sync outcome roll-up (F-03)", () => {
  it("some categories failed => partial: degraded SyncState, partial SyncRun, handled outcome", async () => {
    const userId = await seedUser();
    const cursor = BigInt(Math.floor(Date.now() / 1000) - 3600);
    handlerImpl.current = async () => ({
      records: 7,
      pagesWalked: 3,
      lastTimestamp: cursor,
      stopReason: "api_error",
      failedCategories: 1,
      totalCategories: 10,
      categoriesDue: 4,
      categoriesProcessed: 4,
      categoriesSkipped: 0,
    });

    const outcome = await runResourceSync(userId, "money_logs");
    expect(outcome).toMatchObject({ ok: true, status: "partial", records: 7 });

    const state = await db.syncState.findUnique({ where: { userId_resource: { userId, resource: "money_logs" } } });
    expect(state).toMatchObject({ status: "idle", lastErrorKind: "category_failure", errorCount: 1 });
    // A partial run must not present the resource as freshly successful.
    expect(state!.lastSuccessAt).toBeNull();
    expect(state!.errorMessage).toContain("Partial sync");
    // m7: the runner enforces cursor non-advancement itself — the mocked
    // handler returned a NEW cursor, which must be ignored on partial.
    expect(state!.lastTimestamp).toBeNull();
    // Progress from successful categories is committed (records landed).
    expect(state!.recordsCollected).toBe(7);
    expect(state!.nextRunAt).not.toBeNull();

    const run = await latestRun(userId);
    expect(run).toMatchObject({ status: "partial", recordsCollected: 7 });
    expect(run!.stats).toMatchObject({ outcome: "partial", failedCategories: 1, errorKind: "category_failure" });
  });

  it("every attempted category failed => failed run, failed SyncState, handled failure outcome", async () => {
    const userId = await seedUser();
    handlerImpl.current = async () => ({
      records: 0,
      pagesWalked: 4,
      lastTimestamp: null,
      stopReason: "api_error",
      failedCategories: 4,
      totalCategories: 10,
      categoriesDue: 4,
      categoriesProcessed: 4,
      categoriesSkipped: 0,
    });

    const outcome = await runResourceSync(userId, "money_logs");
    expect(outcome).toMatchObject({ ok: false, status: "failed" });
    expect(outcome.error).toContain("all 4 attempted categories failed");

    const state = await db.syncState.findUnique({ where: { userId_resource: { userId, resource: "money_logs" } } });
    expect(state).toMatchObject({ status: "failed", lastErrorKind: "category_failure", errorCount: 1 });

    const run = await latestRun(userId);
    expect(run).toMatchObject({ status: "failed", recordsCollected: 0 });
    expect(run!.stats).toMatchObject({ outcome: "failed", failedCategories: 4 });
  });

  it("recovery: partial then a clean run resets error state and records success", async () => {
    const userId = await seedUser();
    handlerImpl.current = async () => ({
      records: 2,
      pagesWalked: 2,
      lastTimestamp: null,
      stopReason: "api_error",
      failedCategories: 1,
      totalCategories: 10,
      categoriesDue: 4,
      categoriesProcessed: 4,
      categoriesSkipped: 0,
    });
    const first = await runResourceSync(userId, "money_logs");
    expect(first.status).toBe("partial");

    const cursor = BigInt(Math.floor(Date.now() / 1000) - 60);
    handlerImpl.current = async () => ({
      records: 5,
      pagesWalked: 4,
      lastTimestamp: cursor,
      stopReason: "source_exhausted",
      failedCategories: 0,
      totalCategories: 10,
      categoriesDue: 4,
      categoriesProcessed: 4,
      categoriesSkipped: 0,
    });
    const second = await runResourceSync(userId, "money_logs");
    expect(second).toMatchObject({ ok: true, status: "success", records: 5 });

    const state = await db.syncState.findUnique({ where: { userId_resource: { userId, resource: "money_logs" } } });
    expect(state).toMatchObject({ status: "idle", lastErrorKind: null, errorCount: 0 });
    expect(state!.lastSuccessAt).not.toBeNull();
    expect(state!.errorMessage).toBeNull();

    const runs = await db.syncRun.findMany({ where: { userId, resource: "money_logs" }, orderBy: { startedAt: "asc" } });
    expect(runs.map((r) => r.status)).toEqual(["partial", "success"]);
  });
});
