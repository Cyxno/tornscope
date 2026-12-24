import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { getPrismaClient, type Prisma } from "@tornscope/database";
import {
  defaultDeps,
  maybeEnsureDailyCatalogSnapshot,
  SNAPSHOT_CLAIM_TTL_MS,
  type SnapshotTriggerDeps,
} from "../src/sync/snapshotTrigger.js";
import { utcDayStart } from "../src/sync/priceSnapshots.js";

/**
 * Atomic-claim integration suite (snapshot-trigger hardening).
 * Real PostgreSQL when TEST_DATABASE_URL is set. The claim/finalize/
 * release SQL is the REAL defaultDeps implementation; only the snapshot
 * count and credential lookup are stubbed (shared test DBs accumulate
 * other suites' day-0 snapshot fixtures, and credential presence varies
 * by seed). Multi-process proof spawns real child node processes with
 * a file-counting fake queue: exactly one line may ever be appended.
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();

// 2.18.6: fixed UTC day and exact-key cleanup. Earlier tests used the real
// clock and deleted ALL snapshot_ensure:* rows, racing snapshot-retention's
// 2099 fixtures in the shared parallel test DB. Fixed TEST_NOW + TEST_KEY
// isolates this suite without weakening claim/stale-race assertions.
const TEST_NOW = new Date("2088-03-15T12:00:00.000Z");
const dayKeyFor = (d: Date) => `snapshot_ensure:${utcDayStart(d).toISOString().slice(0, 10)}`;
const TODAY_KEY = dayKeyFor(TEST_NOW);
const NOW_OPTS = { now: TEST_NOW };

function stubbedDeps(): SnapshotTriggerDeps {
  return {
    ...defaultDeps(),
    snapshotsToday: async () => 0,
    firstCredentialUserId: async () => "user-stub",
  };
}

async function clearDayRows(): Promise<void> {
  await db.appSetting.deleteMany({ where: { userId: "", key: TODAY_KEY } });
}

async function seedClaim(value: Prisma.InputJsonValue, updatedAt: Date): Promise<void> {
  // Prisma writes DateTime params as UTC wall time; production raw SQL was
  // hardened the same way (to_timestamp(...) AT TIME ZONE 'UTC').
  await db.appSetting.upsert({
    where: { userId_key: { userId: "", key: TODAY_KEY } },
    create: { userId: "", key: TODAY_KEY, value, updatedAt },
    update: { value, updatedAt },
  });
}

function countingQueue(counter: { n: number }) {
  return {
    add: async () => {
      counter.n += 1;
      return { id: "job" };
    },
  };
}

beforeAll(async () => {
  if (!dbUrl) return;
  await clearDayRows();
});

afterAll(async () => {
  if (!dbUrl) return;
  await clearDayRows().catch(() => undefined);
  await db.$disconnect();
});

suite("snapshot trigger atomic claim (real PostgreSQL)", () => {
  it("same-process burst of 5 concurrent calls enqueues exactly once", async () => {
    await clearDayRows();
    const counter = { n: 0 };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => maybeEnsureDailyCatalogSnapshot(countingQueue(counter) as never, stubbedDeps(), NOW_OPTS))
    );
    expect(counter.n).toBe(1);
    expect(results.filter((r) => r.enqueued)).toHaveLength(1);
    expect(results.filter((r) => r.reason === "already-attempted")).toHaveLength(4);
  });

  it("fresh claim by a dead worker goes stale and is stolen after the TTL", async () => {
    await clearDayRows();
    const aged = new Date(TEST_NOW.getTime() - SNAPSHOT_CLAIM_TTL_MS - 60_000);
    await seedClaim({ state: "claimed", attemptId: "dead-worker", updatedAt: aged.toISOString() }, aged);
    const counter = { n: 0 };
    const res = await maybeEnsureDailyCatalogSnapshot(countingQueue(counter) as never, stubbedDeps(), NOW_OPTS);
    expect(res.enqueued).toBe(true);
    expect(counter.n).toBe(1);
  });

  it("fresh claim by another worker is respected (held, no enqueue)", async () => {
    await clearDayRows();
    const now = new Date(TEST_NOW.getTime() - 30_000);
    await seedClaim({ state: "claimed", attemptId: "other-worker", updatedAt: now.toISOString() }, now);
    const counter = { n: 0 };
    const res = await maybeEnsureDailyCatalogSnapshot(countingQueue(counter) as never, stubbedDeps(), NOW_OPTS);
    expect(res.enqueued).toBe(false);
    expect(res.reason).toBe("already-attempted");
    expect(counter.n).toBe(0);
  });

  it("an aged claim finalized to done (same attemptId) is never stolen (re-review M1)", async () => {
    await clearDayRows();
    const aged = new Date(TEST_NOW.getTime() - SNAPSHOT_CLAIM_TTL_MS - 60_000);
    await seedClaim({ state: "done", attemptId: "finisher", updatedAt: aged.toISOString() }, aged);
    const counter = { n: 0 };
    const res = await maybeEnsureDailyCatalogSnapshot(countingQueue(counter) as never, stubbedDeps(), NOW_OPTS);
    expect(res.enqueued).toBe(false);
    expect(res.reason).toBe("already-attempted");
    expect(counter.n).toBe(0);
  });

  it("legacy boolean flag row counts as done (pre-claim format)", async () => {
    await clearDayRows();
    await seedClaim(true, new Date(TEST_NOW.getTime() - SNAPSHOT_CLAIM_TTL_MS - 60_000));
    const counter = { n: 0 };
    const res = await maybeEnsureDailyCatalogSnapshot(countingQueue(counter) as never, stubbedDeps(), NOW_OPTS);
    expect(res.enqueued).toBe(false);
    expect(res.reason).toBe("already-attempted");
    expect(counter.n).toBe(0);
  });

  it("three independent processes racing produce exactly one enqueue", async () => {
    await clearDayRows();
    const dir = mkdtempSync(join(tmpdir(), "ts-snapclaim-"));
    const eventsFile = join(dir, "events.txt");
    writeFileSync(eventsFile, "");
    const triggerAbs = join(process.cwd(), "apps/worker/src/sync/snapshotTrigger.ts");
    const runner = join(dir, "runner.mts");
    writeFileSync(
      runner,
      [
        `import { appendFileSync } from "node:fs";`,
        `import { defaultDeps, maybeEnsureDailyCatalogSnapshot } from ${JSON.stringify(triggerAbs)};`,
        `const deps = { ...defaultDeps(), snapshotsToday: async () => 0, firstCredentialUserId: async () => "user-stub" };`,
        `const queue = { add: async () => { appendFileSync(process.env.SMOKE_EVENTS, "x\\n"); return { id: "j" }; } };`,
        `const res = await maybeEnsureDailyCatalogSnapshot(queue, deps, { now: new Date(process.env.TEST_NOW_ISO) });`,
        `process.stdout.write("\\n" + JSON.stringify(res) + "\\n");`,
        ``,
      ].join("\n")
    );
    const runChild = promisify(execFile);
    try {
      const children = await Promise.all(
        Array.from({ length: 3 }, () =>
          runChild(process.execPath, ["--import", "tsx", runner], {
            cwd: process.cwd(),
            timeout: 60_000,
            env: { ...process.env, SMOKE_EVENTS: eventsFile, TEST_NOW_ISO: TEST_NOW.toISOString() },
          }).then((r) => {
            // Child stdout interleaves pino log lines with our result JSON
            // (log lines can glue directly onto the JSON without a newline).
            const out = String(r.stdout);
            for (const line of out.trim().split("\n").reverse()) {
              try {
                const parsed = JSON.parse(line) as { enqueued?: boolean; reason?: string };
                if (typeof parsed.enqueued === "boolean") return parsed as { enqueued: boolean; reason: string };
              } catch { /* keep scanning */ }
            }
            const start = out.indexOf('{"enqueued"');
            if (start >= 0) {
              const end = out.indexOf("}", start);
              return JSON.parse(out.slice(start, end + 1)) as { enqueued: boolean; reason: string };
            }
            throw new Error(`child produced no result JSON: ${out.slice(0, 200)}`);
          })
        )
      );
      const lines = readFileSync(eventsFile, "utf8").split("\n").filter(Boolean);
      expect(lines).toHaveLength(1);
      expect(children.filter((c) => c.enqueued)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});
