import { describe, expect, it, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { getPrismaClient } from "../src/client.js";
import { insertNormalizedLogs, upsertFactionMemberRoster } from "../src/repositories/ingest.js";
import type { NormalizedLogWrites } from "../src/normalizers/logs.js";

/**
 * AUD-52 (D-7) + AUD-21 (J-4) ingest batching (WS4).
 *
 * - upsertFactionMemberRoster: bulk upsert (no per-member roundtrips),
 *   retire via one updateMany; departed members keep their row/name.
 * - insertNormalizedLogs: one createMany per non-empty family per PAGE
 *   (not per log) — the batched replacement for the per-log fanout loop.
 * DB-backed (skips without TEST_DATABASE_URL).
 */
const dbUrl = process.env.TEST_DATABASE_URL ?? "";
const suite = dbUrl ? describe : describe.skip;
const db = getPrismaClient();

const userIds: string[] = [];
const factionIds: number[] = [];

async function makeUser(): Promise<string> {
  const u = await db.user.create({ data: { displayName: `ingest-batch-${randomUUID().slice(0, 8)}`, role: "user" }, select: { id: true } });
  userIds.push(u.id);
  return u.id;
}

afterAll(async () => {
  for (const uid of userIds.splice(0)) {
    await db.factionMembership.deleteMany({ where: { userId: uid } }).catch(() => undefined);
    await db.moneyEvent.deleteMany({ where: { userId: uid } }).catch(() => undefined);
    await db.drugEvent.deleteMany({ where: { userId: uid } }).catch(() => undefined);
    await db.timelineEvent.deleteMany({ where: { userId: uid } }).catch(() => undefined);
    await db.user.deleteMany({ where: { id: uid } }).catch(() => undefined);
  }
  for (const fid of factionIds.splice(0)) {
    await db.faction.deleteMany({ where: { id: fid } }).catch(() => undefined);
  }
});

suite("faction roster batching (AUD-52)", () => {
  it("bulk upserts 120 members, updates changed fields, retires departed in bulk", async () => {
    const uid = await makeUser();
    const factionId = 399_100_001;
    factionIds.push(factionId);
    await db.faction.upsert({ where: { id: factionId }, create: { id: factionId, name: "Batch Faction" }, update: { name: "Batch Faction" } });

    const members = Array.from({ length: 120 }, (_, i) => ({
      memberId: 5_000_000 + i,
      name: `Member ${i}`,
      position: i === 0 ? "Leader" : "Member",
      level: 20 + (i % 10),
      daysInFaction: 30 + i,
      lastActionAt: new Date(),
      lastActionStatus: "Online",
    }));
    const now = new Date();
    expect(await upsertFactionMemberRoster(db, uid, factionId, members, now)).toBe(120);
    const active1 = await db.factionMembership.count({ where: { userId: uid, factionId, isActive: true } });
    expect(active1).toBe(120);
    const m0 = await db.factionMembership.findFirst({ where: { userId: uid, factionId, memberId: 5_000_000 } });
    expect(m0?.position).toBe("Leader");
    expect(m0?.leftAt).toBeNull();

    // Second sync: first 100 remain (one renamed), 20 departed.
    const next = members.slice(0, 100).map((m) => (m.memberId === 5_000_001 ? { ...m, name: "Renamed One" } : m));
    expect(await upsertFactionMemberRoster(db, uid, factionId, next, new Date(now.getTime() + 60_000))).toBe(100);
    expect(await db.factionMembership.count({ where: { userId: uid, factionId, isActive: true } })).toBe(100);
    const departed = await db.factionMembership.findFirst({ where: { userId: uid, factionId, memberId: 5_000_119 } });
    expect(departed?.isActive).toBe(false);
    expect(departed?.leftAt).not.toBeNull();
    expect(departed?.name).toBe("Member 119"); // historical name retained
    const renamed = await db.factionMembership.findFirst({ where: { userId: uid, factionId, memberId: 5_000_001 } });
    expect(renamed?.name).toBe("Renamed One");
    expect(renamed?.isActive).toBe(true);
  });

  it("empty roster retires all tracked member rows", async () => {
    const uid = await makeUser();
    const factionId = 399_100_002;
    factionIds.push(factionId);
    await db.faction.upsert({ where: { id: factionId }, create: { id: factionId, name: "Empty Faction" }, update: { name: "Empty Faction" } });
    await upsertFactionMemberRoster(db, uid, factionId, [{ memberId: 7_777_777, name: "Solo" }]);
    expect(await upsertFactionMemberRoster(db, uid, factionId, [])).toBe(0);
    expect(await db.factionMembership.count({ where: { userId: uid, factionId, isActive: true } })).toBe(0);
  });
});

suite("page-level log ingest batching (AUD-21/J-4)", () => {
  it("inserts a whole page per family once, idempotently", async () => {
    const uid = await makeUser();
    const at = new Date();
    const page: NormalizedLogWrites[] = Array.from({ length: 30 }, (_, i) => ({
      activityEvents: [],
      drugEvents: [{ occurredAt: at, drugItemId: 206, drugName: "Xanax", outcome: "success" as const, sourceRef: `page:drug:${uid}:${i}`, raw: null }],
      consumptionEvents: [],
      crimeEvents: [],
      rehabEvents: [],
      travelTransitions: [],
      travelItemEvents: [],
      moneyEvents: [{ occurredAt: at, category: "salary", subcategory: null, direction: "income", amount: 1000n, sourceRef: `page:money:${uid}:${i}`, description: "Salary", raw: null }],
      timelineEvents: [{ occurredAt: at, type: "log", category: null, title: `Log ${i}`, description: null, amount: null, sourceRef: `page:tl:${uid}:${i}`, raw: null }],
      unmapped: 0,
    }));
    const inserted = await insertNormalizedLogs(db, uid, page);
    expect(inserted).toBe(90); // 30 logs × (money + drug + timeline)
    expect(await db.moneyEvent.count({ where: { userId: uid } })).toBe(30);
    expect(await db.drugEvent.count({ where: { userId: uid } })).toBe(30);
    expect(await db.timelineEvent.count({ where: { userId: uid } })).toBe(30);
    // Replay is a no-op (skipDuplicates on the unique sourceRef).
    expect(await insertNormalizedLogs(db, uid, page)).toBe(0);
  });
});
