import { describe, expect, it, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { getPrismaClient } from "../src/client.js";
import { gatherRecordsFacts } from "../src/repositories/intelligence-facts.js";

/**
 * AUD-09 (J-2): gatherRecordsFacts must not load unbounded user history.
 * Caps mirror the already-capped siblings (20k newest-first) plus a
 * trailing data window (3y). Fixture >cap asserts the partial result:
 * newest 20k money rows retained, oldest + out-of-window rows dropped.
 * DB-backed (skips without TEST_DATABASE_URL).
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();

const DAY = 86_400;
const nowSec = Math.floor(Date.now() / 1000);
const userIds: string[] = [];

afterAll(async () => {
  for (const uid of userIds.splice(0)) {
    await db.moneyEvent.deleteMany({ where: { userId: uid } }).catch(() => undefined);
    await db.networthSnapshot.deleteMany({ where: { userId: uid } }).catch(() => undefined);
    await db.user.deleteMany({ where: { id: uid } }).catch(() => undefined);
  }
});

suite("gatherRecordsFacts caps (AUD-09)", () => {
  it("money/networth reads are capped newest-first and window-bounded", async () => {
    const user = await db.user.create({ data: { displayName: `facts-cap-${randomUUID().slice(0, 8)}`, role: "user" }, select: { id: true } });
    userIds.push(user.id);
    const uid = user.id;

    // 20_005 money rows over the last ~14 days: oldest 5 @ 777_000, rest @ 100.
    const base = nowSec - 14 * DAY;
    const rows = Array.from({ length: 20_005 }, (_, i) => ({
      userId: uid,
      occurredAt: new Date((base + i * 60) * 1000),
      category: "salary",
      direction: "income",
      amount: i < 5 ? 777_000n : 100n,
      source: "test",
      sourceRef: `facts-cap:${uid}:${i}`,
    }));
    // 3 ancient rows (4y ago, outside the 3y datavenster) @ 999_000.
    for (let i = 0; i < 3; i += 1) {
      rows.push({
        userId: uid,
        occurredAt: new Date((nowSec - 4 * 365 * DAY + i * 3600) * 1000),
        category: "salary",
        direction: "income",
        amount: 999_000n,
        source: "test",
        sourceRef: `facts-cap:old:${uid}:${i}`,
      });
    }
    // createMany in chunks (single statement fine, but keep batches modest).
    for (let i = 0; i < rows.length; i += 5000) {
      await db.moneyEvent.createMany({ data: rows.slice(i, i + 5000), skipDuplicates: true });
    }
    await db.networthSnapshot.createMany({
      data: [
        { userId: uid, capturedAt: new Date((nowSec - 4 * 365 * DAY) * 1000), total: 424_242_424n, wallet: 1n, inventory: 2n, stockMarket: 3n },
        { userId: uid, capturedAt: new Date((nowSec - DAY) * 1000), total: 1_000_000n, wallet: 1n, inventory: 2n, stockMarket: 3n },
        { userId: uid, capturedAt: new Date(nowSec * 1000), total: 2_000_000n, wallet: 1n, inventory: 2n, stockMarket: 3n },
      ],
      skipDuplicates: true,
    });

    const facts = await gatherRecordsFacts(db, uid, nowSec);
    // Newest-first cap: exactly 20k retained, oldest 5 + ancient dropped.
    expect(facts.moneyEvents).toHaveLength(20_000);
    expect(facts.moneyEvents.some((e) => e.amount === 777_000)).toBe(false);
    expect(facts.moneyEvents.some((e) => e.amount === 999_000)).toBe(false);
    expect(Math.max(...facts.moneyEvents.map((e) => e.amount))).toBe(100);
    // Retained rows are ascending again (downstream consumers expect asc).
    const times = facts.moneyEvents.map((e) => e.occurredAt);
    expect(times[0]).toBeLessThan(times[times.length - 1]!);
    // Networth: 4y-old snapshot outside the datavenster is excluded.
    expect(facts.networthSnapshots).toHaveLength(2);
    expect(Math.max(...facts.networthSnapshots.map((s) => s.total))).toBe(2_000_000);
    // Cap-hit (20k) also raises the AUD-09 disclosure flag.
    expect(facts.truncated).toBe(true);
  }, 60_000);

  it("AUD-09 review F3: sparse ancient-only history discloses truncated via window exclusion (no cap hit)", async () => {
    const user = await db.user.create({ data: { displayName: `facts-window-${randomUUID().slice(0, 8)}`, role: "user" }, select: { id: true } });
    userIds.push(user.id);
    const uid = user.id;
    const rows = [
      ...Array.from({ length: 10 }, (_, i) => ({
        userId: uid,
        occurredAt: new Date((nowSec - 4 * 365 * DAY + i * 3600) * 1000),
        category: "salary",
        direction: "income",
        amount: 999_000n,
        source: "test",
        sourceRef: `facts-window:old:${uid}:${i}`,
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        userId: uid,
        occurredAt: new Date((nowSec - i * 3600) * 1000),
        category: "salary",
        direction: "income",
        amount: 100n,
        source: "test",
        sourceRef: `facts-window:new:${uid}:${i}`,
      })),
    ];
    await db.moneyEvent.createMany({ data: rows, skipDuplicates: true });

    const facts = await gatherRecordsFacts(db, uid, nowSec);
    // Far below every row cap — only the 3y window excludes rows.
    expect(facts.truncated).toBe(true);
    expect(facts.moneyEvents).toHaveLength(10);
    expect(facts.moneyEvents.every((e) => e.amount === 100)).toBe(true);
  }, 60_000);
});
