import { describe, expect, it, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { getPrismaClient, setLogCategories } from "@tornscope/database";

/**
 * C1/C2 handler-level regression (DB-backed, CI): the migration bridge
 * must not skip initial backfills for newly enabled categories, and a
 * dense (>40k rows / >300 pages) category must drain segment-by-segment
 * via persisted resume state — including across a simulated worker
 * restart (fresh handler invocation reading only DB state) — without
 * starving sibling categories or advancing the cursor mid-walk.
 *
 * The fake Torn paginator mirrors `paginateBackward` semantics:
 * newest-first pages, `from`/`to` window clamp, boundary finish,
 * max_pages finish with the covered-boundary conversion.
 */

const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();

const DAY = 86_400;
const nowSec = Math.floor(Date.now() / 1000);
const VAULT_ID = 9101;
const HUNTING_ID = 9102;

interface FakeLog {
  id: string;
  timestamp: number;
  details: { id: number; title: string; category: string };
  data: Record<string, unknown>;
  params: Record<string, unknown>;
}

let datasets = new Map<number, FakeLog[]>();
let failAt: { categoryId: number; page: number } | null = null;

function makeLogs(categoryId: number, title: string, category: string, count: number, startId: number, makeData: (i: number) => Record<string, unknown>): FakeLog[] {
  const rows: FakeLog[] = [];
  // Anchor fixtures at creation time, not module-import time: the handler's
  // 180d window is computed from execution nowSec, and the oldest fixture log
  // sits exactly on the window edge — with import-anchored timestamps it
  // falls outside once import→test elapsed exceeds the 120s cursor overlap
  // (post-merge CI flake: expected 50 hunting logs, got 49).
  const baseSec = Math.floor(Date.now() / 1000);
  for (let i = 0; i < count; i++) {
    // Spread over the last 180 days, newest last (sorted desc by paginator).
    const ts = baseSec - Math.floor((count - i) * (180 * DAY) / count);
    rows.push({ id: String(startId + i), timestamp: ts, details: { id: 1, title, category }, data: makeData(i), params: {} });
  }
  return rows;
}

const fakeTorn = {
  iterateUserLogsBackward: async (
    query: { category: number; from?: number; to?: number; limit?: number },
    onPage: (logs: FakeLog[], metadata: undefined) => Promise<void>,
    opts: { maxPages?: number; boundaryTs?: number } = {},
  ) => {
    const all = (datasets.get(query.category) ?? [])
      .filter((l) => (query.from === undefined || l.timestamp >= query.from) && (query.to === undefined || l.timestamp <= query.to))
      .sort((a, b) => b.timestamp - a.timestamp);
    const limit = query.limit ?? 100;
    const maxPages = opts.maxPages ?? 500;
    const boundaryTs = opts.boundaryTs ?? null;
    let pages = 0;
    let oldest: number | null = null;
    let newest: number | null = null;
    const finish = (reason: string) => {
      if (reason === "max_pages" && boundaryTs !== null && oldest !== null && oldest <= boundaryTs) reason = "history_boundary_reached";
      return { pages, oldestTimestamp: oldest, newestTimestamp: newest, stopReason: reason as never };
    };
    for (let offset = 0; offset < all.length && pages < maxPages; offset += limit) {
      pages += 1;
      if (failAt && failAt.categoryId === query.category && failAt.page === pages) throw new Error("simulated Torn failure");
      const page = all.slice(offset, offset + limit);
      for (const l of page) {
        if (oldest === null || l.timestamp < oldest) oldest = l.timestamp;
        if (newest === null || l.timestamp > newest) newest = l.timestamp;
      }
      await onPage(page, undefined);
      const pageOldest = Math.min(...page.map((l) => l.timestamp));
      if (boundaryTs !== null && pageOldest <= boundaryTs) return finish("history_boundary_reached");
      if (page.length < limit) return finish("history_boundary_reached");
    }
    if (all.length === 0) return finish(boundaryTs !== null ? "history_boundary_reached" : "source_exhausted");
    return finish("max_pages");
  },
};

const fakeCtx = {
  db,
  initialHistoryDays: 180,
  torn: () => fakeTorn,
  decryptCredential: () => "test-api-key",
  createTorn: () => ({ endpoints: fakeTorn, metrics: { requests: 0, denied: 0, timeouts: 0, retries: 0 } }),
};

vi.mock("../src/context.js", () => ({ getWorkerContext: () => fakeCtx }));

const { SYNC_HANDLERS } = await import("../src/sync/handlers.js");

const cleanupIds: string[] = [];

async function makeUserWithWatermark(): Promise<string> {
  const userId = `walk-resume-${randomUUID()}`;
  cleanupIds.push(userId);
  await db.user.create({ data: { id: userId, displayName: "walk-resume-test", role: "user" } });
  await db.syncState.upsert({
    where: { userId_resource: { userId, resource: "money_logs" } },
    create: {
      userId,
      resource: "money_logs",
      status: "idle",
      lastTimestamp: BigInt(nowSec - 600), // established user: watermark ~now
      frequencySeconds: 600,
    },
    update: { lastTimestamp: BigInt(nowSec - 600) },
  });
  return userId;
}

beforeAll(async () => {
  await setLogCategories(db, [
    { id: VAULT_ID, title: "Vault" },
    { id: HUNTING_ID, title: "Hunting" },
  ]);
});

afterAll(async () => {
  for (const id of cleanupIds) {
    await db.user.delete({ where: { id } }).catch(() => undefined);
  }
});

const vaultData = () => ({ balance: 999, deposited: 100 });
const huntingData = () => ({ cost: 10, income: 25, session_type: "standard", hunting_skill: 1 });

suite("walk resume + bridge seeding (C1/C2)", () => {
  it("C1: existing user gets a genuine initial walk for newly enabled categories (not just newest 100)", async () => {
    datasets = new Map([
      [HUNTING_ID, makeLogs(HUNTING_ID, "Hunting", "Hunting", 250, 100000, huntingData)],
      [VAULT_ID, makeLogs(VAULT_ID, "Property vault deposit", "Vault", 120, 200000, vaultData)],
    ]);
    failAt = null;
    const userId = await makeUserWithWatermark();
    const result = await SYNC_HANDLERS.money_logs({
      userId,
      apiKey: "test",
      torn: fakeTorn as never,
      lastTimestamp: BigInt(nowSec - 600),
      force: true,
    });
    const huntingStored = await db.timelineEvent.count({ where: { userId, category: "Hunting" } });
    const vaultStored = await db.timelineEvent.count({ where: { userId, category: "Vault" } });
    expect(huntingStored).toBe(250);
    expect(vaultStored).toBe(120);
    expect(result.failedCategories ?? 0).toBe(0);
  });

  it("C2: dense category (45k rows > 300-page budget) drains via resume across runs without starving siblings", { timeout: 180_000 }, async () => {
    datasets = new Map([
      [VAULT_ID, makeLogs(VAULT_ID, "Property vault deposit", "Vault", 45_000, 300000, vaultData)],
      [HUNTING_ID, makeLogs(HUNTING_ID, "Hunting", "Hunting", 250, 400000, huntingData)],
    ]);
    failAt = null;
    const userId = await makeUserWithWatermark();
    const handler = SYNC_HANDLERS.money_logs;
    const args = { userId, apiKey: "test", torn: fakeTorn as never, lastTimestamp: BigInt(nowSec - 600), force: true };

    // Run 1: budget shared across the 2 due categories (150 pages each max):
    // vault segment = 15k rows, cursor held at bridge seed, resume persisted.
    // Hunting (250 rows = 3 pages) completes in the same run.
    await handler(args);
    const vaultAfter1 = await db.timelineEvent.count({ where: { userId, category: "Vault" } });
    expect(vaultAfter1).toBe(15_000);
    const huntingAfter1 = await db.timelineEvent.count({ where: { userId, category: "Hunting" } });
    expect(huntingAfter1).toBe(250);
    const vaultState1 = await db.syncCategoryState.findUnique({
      where: { userId_resource_categoryId: { userId, resource: "money_logs", categoryId: VAULT_ID } },
    });
    expect(vaultState1?.walkResumeBefore).not.toBeNull();
    expect(vaultState1?.walkBoundary).not.toBeNull();
    expect(Number(vaultState1?.lastTimestamp)).toBeLessThan(nowSec - 170 * DAY);

    // Run 2 == worker restart (fresh invocation, state only from DB):
    // hunting (hot, 1-page incremental) goes first; vault resumes with the
    // remaining budget (299 pages = 29,900 rows).
    await handler(args);
    const vaultAfter2 = await db.timelineEvent.count({ where: { userId, category: "Vault" } });
    // 44,899 distinct: segment 2 re-fetches the boundary row at resumeBefore
    // (inclusive `to`), which dedups — fetched 29,900, newly stored 29,899.
    expect(vaultAfter2).toBe(44_899);

    // Run 3: final 101-row segment completes the drain.
    await handler(args);
    const vaultAfter3 = await db.timelineEvent.count({ where: { userId, category: "Vault" } });
    expect(vaultAfter3).toBe(45_000);
    const vaultState3 = await db.syncCategoryState.findUnique({
      where: { userId_resource_categoryId: { userId, resource: "money_logs", categoryId: VAULT_ID } },
    });
    expect(vaultState3?.walkResumeBefore).toBeNull();
    // Completion cursor from CHAIN-global newest (≈ now), not segment-local.
    expect(Number(vaultState3?.lastTimestamp)).toBeGreaterThan(nowSec - 2 * DAY);

    // Run 4 (fixed-point regression): steady-state incremental — a couple of
    // pages, NOT another 300-page re-walk.
    const run4 = await handler(args);
    expect(run4.pagesWalked ?? 99).toBeLessThanOrEqual(4);
    const vaultAfter4 = await db.timelineEvent.count({ where: { userId, category: "Vault" } });
    expect(vaultAfter4).toBe(45_000);
  });

  it("API failure mid-walk: cursor and resume state unchanged, sibling categories still processed", async () => {
    datasets = new Map([
      [VAULT_ID, makeLogs(VAULT_ID, "Property vault deposit", "Vault", 500, 500000, vaultData)],
      [HUNTING_ID, makeLogs(HUNTING_ID, "Hunting", "Hunting", 50, 600000, huntingData)],
    ]);
    const userId = await makeUserWithWatermark();
    failAt = { categoryId: VAULT_ID, page: 3 };
    try {
      const result = await SYNC_HANDLERS.money_logs({
        userId,
        apiKey: "test",
        torn: fakeTorn as never,
        lastTimestamp: BigInt(nowSec - 600),
        force: true,
      });
      expect(result.failedCategories).toBe(1);
      // Resource watermark held back on failure.
      expect(result.lastTimestamp).toBe(BigInt(nowSec - 600));
      const vaultState = await db.syncCategoryState.findUnique({
        where: { userId_resource_categoryId: { userId, resource: "money_logs", categoryId: VAULT_ID } },
      });
      expect(vaultState?.status).toBe("failed");
      // Sibling still processed despite the failure.
      const huntingStored = await db.timelineEvent.count({ where: { userId, category: "Hunting" } });
      expect(huntingStored).toBe(50);
    } finally {
      failAt = null;
    }
  });
});
