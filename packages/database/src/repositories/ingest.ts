import { Prisma } from "../generated/client/client.js";
import type { PrismaClientType } from "../client.js";
import { rejectImplausibleRows, isPlausibleIngestedDate } from "../normalizers/guards.js";
import type {
  ActivityEventInput,
  ConsumptionEventInput,
  CrimeEventInput,
  DrugEventInput,
  MoneyEventInput,
  RehabEventInput,
  TimelineEventInput,
  TravelItemEventInput,
  TravelTransitionInput,
} from "../normalizers/logs.js";

/**
 * Ingestion repositories. All writes are idempotent: unique constraints on
 * (userId, source, sourceRef) let workers re-run or overlap without creating
 * duplicates.
 */

export async function insertDrugEvents(db: PrismaClientType, userId: string, events: DrugEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.drugEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      drugItemId: e.drugItemId,
      drugName: e.drugName,
      outcome: e.outcome,
      source: "torn_log",
      sourceRef: e.sourceRef,
      raw: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export async function insertConsumptionEvents(db: PrismaClientType, userId: string, events: ConsumptionEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.consumptionEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      itemId: e.itemId,
      itemName: e.itemName,
      category: e.category,
      quantity: e.quantity,
      unitValue: e.unitValue,
      totalValue: e.totalValue,
      valuationMethod: e.valuationMethod,
      provenance: e.provenance,
      source: e.source,
      sourceRef: e.sourceRef,
      // metadata carries the raw Torn log for reference; structured notes
      // (e.g. container/yield provenance) merge alongside it under `rawLog`.
      metadata:
        e.metadata !== undefined && e.metadata !== null && typeof e.metadata === "object"
          ? { ...(e.metadata as Record<string, unknown>), rawLog: (e.raw === undefined ? Prisma.JsonNull : e.raw) as Prisma.InputJsonValue }
          : e.raw === undefined
            ? Prisma.JsonNull
            : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export async function insertCrimeEvents(db: PrismaClientType, userId: string, events: CrimeEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.crimeEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      crimeId: e.crimeId,
      crimeName: e.crimeName,
      crimeCategory: e.crimeCategory,
      success: e.success,
      nerveUsed: e.nerveUsed,
      moneyDelta: e.moneyDelta,
      itemsValue: e.itemsValue,
      jailSeconds: e.jailSeconds,
      hospitalSeconds: e.hospitalSeconds,
      skillGain: e.skillGain,
      sourceRef: e.sourceRef,
      metadata: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

/** Combat event from the /v2/user/attacks endpoint (source torn_api). */
export interface CombatEventInput {
  occurredAt: Date;
  attackId: number;
  direction: "outgoing" | "incoming";
  opponentId: number | null;
  opponentName: string | null;
  result: string;
  respectDelta: number | null;
  modifiers: Record<string, unknown> | null;
  raw: unknown;
}

export async function insertCombatEvents(db: PrismaClientType, userId: string, events: CombatEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => `attack:${e.attackId}`);
  if (plausible.length === 0) return 0;
  const result = await db.combatEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      direction: e.direction,
      opponentId: e.opponentId,
      opponentName: e.opponentName,
      result: e.result,
      respectDelta: e.respectDelta,
      modifiers: e.modifiers === null ? Prisma.JsonNull : (e.modifiers as Prisma.InputJsonValue),
      sourceRef: `attack:${e.attackId}`,
      metadata: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export async function insertRehabEvents(db: PrismaClientType, userId: string, events: RehabEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.rehabEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      rehabPercent: e.rehabPercent,
      cost: e.cost,
      sessions: e.sessions,
      addictionPointsRemoved: e.addictionPointsRemoved,
      source: "torn_log",
      sourceRef: e.sourceRef,
      raw: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export async function insertTravelTransitions(db: PrismaClientType, userId: string, events: TravelTransitionInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.travelTransition.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      type: e.type,
      country: e.country,
      countryId: e.countryId,
      source: "torn_log",
      sourceRef: e.sourceRef,
      metadata: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export async function insertTravelItemEvents(db: PrismaClientType, userId: string, events: TravelItemEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.travelItemEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      destination: e.destination,
      category: e.category,
      itemId: e.itemId,
      itemName: e.itemName,
      quantity: e.quantity,
      unitCost: e.unitCost,
      totalCost: e.totalCost,
      source: "torn_log",
      sourceRef: e.sourceRef,
      raw: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export async function insertMoneyEvents(db: PrismaClientType, userId: string, events: MoneyEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.moneyEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      category: e.category,
      subcategory: e.subcategory,
      direction: e.direction,
      amount: e.amount,
      source: "torn_log",
      sourceRef: e.sourceRef,
      description: e.description,
      // MoneyEvent stores the raw Torn log under `metadata` (there is no raw column).
      metadata: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export async function insertTimelineEvents(db: PrismaClientType, userId: string, events: TimelineEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.timelineEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      type: e.type,
      category: e.category,
      title: e.title,
      description: e.description,
      amount: e.amount,
      source: "torn_log",
      sourceRef: e.sourceRef,
      metadata: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
    })),
    skipDuplicates: true,
  });
  return result.count;
}

/* -------------------------------------------------------------------------- */
/* Snapshots                                                                  */
/* -------------------------------------------------------------------------- */

export interface UserProfileState {
  level: number;
  rank: string | null;
  factionId: number | null;
  status: unknown;
  raw: unknown;
}

/**
 * Persist a user snapshot only when state changed or the last snapshot is
 * older than an hour, avoiding a snapshot per 5-minute poll with no change.
 */
export async function snapshotUserState(
  db: PrismaClientType,
  userId: string,
  state: UserProfileState,
  now = new Date()
): Promise<boolean> {
  const last = await db.userSnapshot.findFirst({
    where: { userId },
    orderBy: { capturedAt: "desc" },
  });

  const statusJson = state.status === undefined ? Prisma.JsonNull : (state.status as Prisma.InputJsonValue);
  const sameState =
    last &&
    last.level === state.level &&
    last.rank === state.rank &&
    last.factionId === state.factionId;
  const stale = !last || now.getTime() - last.capturedAt.getTime() > 3_600_000;

  if (sameState && !stale) return false;

  await db.userSnapshot.create({
    data: {
      userId,
      capturedAt: now,
      level: state.level,
      rank: state.rank,
      factionId: state.factionId,
      status: statusJson,
      raw: state.raw === undefined ? Prisma.JsonNull : (state.raw as Prisma.InputJsonValue),
    },
  });
  return true;
}

export interface NetworthSnapshotInput {
  capturedAt: Date;
  total: bigint;
  pending: bigint;
  wallet: bigint;
  vault: bigint;
  bookie: bigint;
  cityBank: bigint;
  caymanBank: bigint;
  piggyBank: bigint;
  loans: bigint;
  unpaidFees: bigint;
  inventory: bigint;
  displayCase: bigint;
  bazaar: bigint;
  trades: bigint;
  itemMarket: bigint;
  auctionHouse: bigint;
  enlistedCars: bigint;
  property: bigint;
  stockMarket: bigint;
  company: bigint;
  points: bigint;
  raw: unknown;
}

export async function insertNetworthSnapshot(db: PrismaClientType, userId: string, input: NetworthSnapshotInput): Promise<void> {
  if (!isPlausibleIngestedDate(input.capturedAt)) {
    console.warn(`[ingest-guard] rejected implausible networth snapshot timestamp ${input.capturedAt.toISOString()} — snapshot dropped, never persisted`);
    return;
  }
  await db.networthSnapshot.upsert({
    where: { userId_capturedAt: { userId, capturedAt: input.capturedAt } },
    create: { userId, ...input, raw: input.raw === undefined ? Prisma.JsonNull : (input.raw as Prisma.InputJsonValue) },
    update: { ...input, raw: input.raw === undefined ? Prisma.JsonNull : (input.raw as Prisma.InputJsonValue) },
  });
}

export async function insertPersonalStatSnapshot(
  db: PrismaClientType,
  userId: string,
  capturedAt: Date,
  stats: Record<string, unknown>,
  networthTotal: bigint | null
): Promise<void> {
  const json = stats as Prisma.InputJsonValue;
  await db.personalStatSnapshot.upsert({
    where: { userId_capturedAt: { userId, capturedAt } },
    create: { userId, capturedAt, stats: json, networthTotal },
    update: { stats: json, networthTotal },
  });
}

export interface BarsSnapshotInput {
  capturedAt: Date;
  energyCurrent: number;
  energyMaximum: number;
  happyCurrent: number;
  happyMaximum: number;
}

/** Bars are captured at poll time (capturedAt = now); upsert dedupes retries. */
export async function insertBarsSnapshot(db: PrismaClientType, userId: string, input: BarsSnapshotInput): Promise<void> {
  await db.barsSnapshot.upsert({
    where: { userId_capturedAt: { userId, capturedAt: input.capturedAt } },
    create: { userId, ...input },
    update: { ...input },
  });
}

export interface MoneySnapshotInput {
  capturedAt: Date;
  points: bigint;
  wallet: bigint;
  company: bigint;
  vault: bigint;
  caymanBank: bigint;
  cityBankAmount: bigint | null;
  cityBankProfit: bigint | null;
  cityBankDuration: number | null;
  cityBankInterestRate: number | null;
  cityBankUntil: Date | null;
  cityBankInvestedAt: Date | null;
  factionMoney: bigint | null;
  factionPoints: bigint | null;
  dailyNetworth: bigint;
  raw: unknown;
}

/** /user/money snapshot (poll-time capturedAt); upsert dedupes retries. */
export async function insertMoneySnapshot(db: PrismaClientType, userId: string, input: MoneySnapshotInput): Promise<void> {
  if (!isPlausibleIngestedDate(input.capturedAt)) {
    console.warn(`[ingest-guard] rejected implausible money snapshot timestamp ${input.capturedAt.toISOString()} — snapshot dropped, never persisted`);
    return;
  }
  const raw = input.raw === undefined ? Prisma.JsonNull : (input.raw as Prisma.InputJsonValue);
  await db.moneySnapshot.upsert({
    where: { userId_capturedAt: { userId, capturedAt: input.capturedAt } },
    create: { userId, ...input, raw },
    update: { ...input, raw },
  });
}

export interface EducationSnapshotInput {
  capturedAt: Date;
  complete: number[];
  currentId: number | null;
  currentUntil: Date | null;
  raw: unknown;
}

/** Defensive read of a stored `complete` JSON value as a course-id set. */
export function educationCompleteSet(value: unknown): Set<number> {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.filter((v): v is number => typeof v === "number" && Number.isFinite(v)));
}

/**
 * Pure change detection for the education snapshot gate: the completed-set,
 * current course, or its Torn-published completion estimate differs.
 */
export function educationStateChanged(
  last: { complete: unknown; currentId: number | null; currentUntil: Date | null },
  next: { complete: readonly number[]; currentId: number | null; currentUntil: Date | null },
): boolean {
  if (last.currentId !== next.currentId) return true;
  const lastUntil = last.currentUntil?.getTime() ?? null;
  const nextUntil = next.currentUntil?.getTime() ?? null;
  // M11: seconds-remaining-shaped `until` values jitter by fetch latency
  // (±seconds) — treat ≤5s drift as unchanged, not a state change.
  if (lastUntil !== nextUntil && (lastUntil === null || nextUntil === null || Math.abs(lastUntil - nextUntil) > 5_000)) return true;
  const lastSet = educationCompleteSet(last.complete);
  if (lastSet.size !== next.complete.length) return true;
  return next.complete.some((id) => !lastSet.has(id));
}

/**
 * Persist an education snapshot only when state changed or the last
 * snapshot is older than an hour (mirrors snapshotUserState gating), so
 * a completion is dated to the (prevCapturedAt, capturedAt] poll window
 * without a row per hourly poll in steady state. Returns true if written.
 */
export async function snapshotEducationState(
  db: PrismaClientType,
  userId: string,
  state: EducationSnapshotInput,
  now = new Date(),
): Promise<boolean> {
  if (!isPlausibleIngestedDate(state.capturedAt)) {
    console.warn(`[ingest-guard] rejected implausible education snapshot timestamp ${state.capturedAt.toISOString()} — snapshot dropped, never persisted`);
    return false;
  }
  const last = await db.educationSnapshot.findFirst({
    where: { userId },
    orderBy: { capturedAt: "desc" },
  });
  // M11: staleness must exceed the hourly poll cadence (was 1h ≈ cadence,
  // so nearly every poll wrote a row) — use 2h.
  const stale = !last || now.getTime() - last.capturedAt.getTime() > 7_200_000;
  if (last && !stale && !educationStateChanged(last, state)) return false;

  await db.educationSnapshot.create({
    data: {
      userId,
      capturedAt: state.capturedAt,
      complete: state.complete as Prisma.InputJsonValue,
      currentId: state.currentId,
      currentUntil: state.currentUntil,
      raw: state.raw === undefined ? Prisma.JsonNull : (state.raw as Prisma.InputJsonValue),
    },
  });
  return true;
}

/* -------------------------------------------------------------------------- */
/* Faction                                                                    */
/* -------------------------------------------------------------------------- */

export interface FactionBasicInput {
  id: number;
  name: string;
  tag: string | null;
  leaderId: number | null;
  coLeaderId: number | null;
  respect: number | null;
  daysOld: number | null;
  capacity: number | null;
  members: number | null;
  bestChain: number | null;
}

export async function upsertFaction(db: PrismaClientType, faction: FactionBasicInput): Promise<void> {
  await db.faction.upsert({
    where: { id: faction.id },
    create: faction,
    update: {
      name: faction.name,
      tag: faction.tag,
      leaderId: faction.leaderId,
      coLeaderId: faction.coLeaderId,
      respect: faction.respect,
      daysOld: faction.daysOld,
      capacity: faction.capacity,
      members: faction.members,
      bestChain: faction.bestChain,
    },
  });
}

/** Record current faction membership; closes previous membership rows. */
export async function upsertFactionMembership(
  db: PrismaClientType,
  userId: string,
  factionId: number,
  sourceRef: string,
  joinedAt: Date | null,
  now = new Date()
): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.factionMembership.updateMany({
      where: { userId, factionId: { not: factionId }, isActive: true },
      data: { isActive: false, leftAt: now },
    });
    const existing = await tx.factionMembership.findFirst({
      where: { userId, factionId, isActive: true },
    });
    if (!existing) {
      await tx.factionMembership.create({
        data: { userId, factionId, joinedAt, isActive: true, sourceRef },
      });
    }
  });
}

export interface FactionRosterMemberInput {
  memberId: number;
  name?: string | null;
  position?: string | null;
  level?: number | null;
  daysInFaction?: number | null;
  lastActionAt?: Date | null;
  lastActionStatus?: string | null;
}

/**
 * Store the faction ROSTER (one row per member with identity fields), keyed
 * by (userId, factionId, sourceRef="member:<tornId>"). Rows no longer on the
 * roster are marked inactive so historical members keep their stored display
 * name — the only name source for members who later leave.
 */
export async function upsertFactionMemberRoster(
  db: PrismaClientType,
  userId: string,
  factionId: number,
  members: readonly FactionRosterMemberInput[],
  now = new Date()
): Promise<number> {
  for (const m of members) {
    const sourceRef = `member:${m.memberId}`;
    const data = {
      memberId: m.memberId,
      name: m.name ?? null,
      position: m.position ?? null,
      level: m.level ?? null,
      daysInFaction: m.daysInFaction ?? null,
      lastActionAt: m.lastActionAt ?? null,
      lastActionStatus: m.lastActionStatus ?? null,
      isActive: true,
      leftAt: null,
    };
    await db.factionMembership.upsert({
      where: { userId_factionId_sourceRef: { userId, factionId, sourceRef } },
      create: { userId, factionId, sourceRef, ...data },
      update: data,
    });
  }
  // Retire roster rows whose member is gone (keeps their name for history).
  const keep = new Set(members.map((m) => `member:${m.memberId}`));
  const tracked = await db.factionMembership.findMany({
    where: { userId, factionId, isActive: true, sourceRef: { startsWith: "member:" } },
    select: { id: true, sourceRef: true },
  });
  for (const row of tracked) {
    if (!keep.has(row.sourceRef)) {
      await db.factionMembership.update({ where: { id: row.id }, data: { isActive: false, leftAt: now } });
    }
  }
  return members.length;
}

export interface FactionArmoryEventInput {
  factionId: number;
  memberId: number | null;
  memberName: string | null;
  itemId: number | null;
  itemName: string | null;
  action: string;
  quantity: number;
  value: bigint | null;
  sourceRef: string;
  occurredAt: Date;
  raw: unknown;
}

/**
 * Store faction armory news events (idempotent by sourceRef = news id).
 * Provenance source for faction-sponsored consumption — never a DrugUse
 * duplicate.
 */
export async function upsertFactionArmoryEvents(db: PrismaClientType, userId: string, events: readonly FactionArmoryEventInput[]): Promise<number> {
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  let stored = 0;
  for (const e of plausible) {
    const existing = await db.factionArmoryEvent.findUnique({ where: { userId_source_sourceRef: { userId, source: "torn_faction_news", sourceRef: e.sourceRef } }, select: { id: true } });
    if (existing) continue;
    await db.factionArmoryEvent.create({
      data: {
        userId,
        factionId: e.factionId,
        memberId: e.memberId,
        memberName: e.memberName,
        itemId: e.itemId,
        itemName: e.itemName,
        action: e.action,
        quantity: e.quantity,
        value: e.value,
        source: "torn_faction_news",
        sourceRef: e.sourceRef,
        occurredAt: e.occurredAt,
        raw: e.raw === undefined ? Prisma.JsonNull : (e.raw as Prisma.InputJsonValue),
      },
    });
    stored += 1;
  }
  return stored;
}

export async function insertFactionSnapshot(
  db: PrismaClientType,
  userId: string,
  factionId: number,
  capturedAt: Date,
  members: number | null,
  respect: number | null,
  raw: unknown
): Promise<void> {
  await db.factionSnapshot.upsert({
    where: { userId_capturedAt: { userId, capturedAt } },
    create: { userId, factionId, capturedAt, members, respect, raw: raw === undefined ? Prisma.JsonNull : (raw as Prisma.InputJsonValue) },
    update: { members, respect, raw: raw === undefined ? Prisma.JsonNull : (raw as Prisma.InputJsonValue) },
  });
}

/* -------------------------------------------------------------------------- */
/* Torn account                                                               */
/* -------------------------------------------------------------------------- */

export interface TornAccountUpsert {
  tornId: number;
  name: string;
  level: number;
  rank: string | null;
  donatorStatus: number | null;
  gender: string | null;
  property: string | null;
  factionId: number | null;
  status: unknown;
  seenAt: Date;
  /**
   * Marks the synthetic demo identity (excluded from the tornId uniqueness
   * invariant). Never set for real players; updates preserve the stored flag.
   */
  isDemo?: boolean;
}

export async function upsertTornAccount(db: PrismaClientType, userId: string, account: TornAccountUpsert): Promise<void> {
  const existing = await db.tornAccount.findUnique({ where: { userId } });
  if (!existing) {
    await db.tornAccount.create({
      data: {
        userId,
        tornId: account.tornId,
        isDemo: account.isDemo ?? false,
        name: account.name,
        level: account.level,
        rank: account.rank,
        donatorStatus: account.donatorStatus,
        gender: account.gender,
        property: account.property,
        factionId: account.factionId,
        status: account.status === undefined ? Prisma.JsonNull : (account.status as Prisma.InputJsonValue),
        firstSeenAt: account.seenAt,
        lastSeenAt: account.seenAt,
      },
    });
    return;
  }
  await db.tornAccount.update({
    where: { userId },
    data: {
      tornId: account.tornId,
      name: account.name,
      level: account.level,
      rank: account.rank,
      donatorStatus: account.donatorStatus,
      gender: account.gender,
      property: account.property,
      factionId: account.factionId,
      status: account.status === undefined ? Prisma.JsonNull : (account.status as Prisma.InputJsonValue),
      lastSeenAt: account.seenAt,
    },
  });
}

export async function insertActivityEvents(db: PrismaClientType, userId: string, events: ActivityEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const plausible = rejectImplausibleRows(events, (e) => e.occurredAt, (e) => e.sourceRef);
  if (plausible.length === 0) return 0;
  const result = await db.activityEvent.createMany({
    data: plausible.map((e) => ({
      userId,
      occurredAt: e.occurredAt,
      domain: e.domain,
      activityType: e.activityType,
      activityLabel: e.activityLabel,
      subtype: e.subtype,
      outcome: e.outcome,
      game: e.game,
      wheel: e.wheel,
      opponentId: e.opponentId,
      cashInput: e.cashInput,
      cashReward: e.cashReward,
      pointsReward: e.pointsReward,
      tokensReward: e.tokensReward,
      // Generic non-cash reward components (2.7.0): semantic + unpriced at
      // rest; catalog pricing happens at read time. The long-dangling
      // nonPriceable descriptor rides along as a kind="other" component.
      // (?? [] — hand-built inputs from older call sites may omit the field.)
      otherRewards: (
        (e.otherRewards ?? []).length > 0
          ? e.otherRewards
          : e.nonPriceable
            ? [{ kind: "other", itemId: null, label: e.nonPriceable, quantity: 1 }]
            : []
      ) as never,
      inputValue: e.inputValue,
      rewardValue: e.rewardValue,
      netValue: e.netValue,
      valuation: e.valuation,
      provenance: e.provenance,
      source: "torn_log",
      sourceRef: e.sourceRef,
      metadata: e.metadata as never,
    })),
    skipDuplicates: true,
  });
  return result.count;
}
