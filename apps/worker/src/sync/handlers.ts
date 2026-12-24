import { TornApiError, normalizeDonatorStatus, type TornEndpoints, type TornRequestParams, type BackwardStopReason, type TornUserMoney } from "@tornscope/torn-api";
import { normalizeTornTimestamp, type KeyCapabilities, type SyncResource } from "@tornscope/shared";
import {
  encryptionFromEnv,
  insertNormalizedLogs,
  type NormalizedLogWrites,
  insertNetworthSnapshot,
  insertPersonalStatSnapshot,
  insertBarsSnapshot,
  insertMoneySnapshot,
  snapshotEducationState,
  type MoneySnapshotInput,
  insertTimelineEvents,
  insertFactionSnapshot,
  loadItemIdByName,
  loadItemNameMap,
  loadItemTypeMap,
  loadMarketPrices,
  normalizeLogEntry,
  normalizeTornEvent,
  setLogCategories as cacheLogCategories,
  snapshotUserState,
  upsertCatalogEntries,
  upsertFaction,
  upsertFactionMembership,
  upsertFactionMemberRoster,
  upsertFactionArmoryEvents,
  type FactionArmoryEventInput,
  upsertTornAccount,
  getLogCategories,
  getSyncCategoryState,
  getSyncCategoryStates,
  upsertSyncCategoryState,
  insertCombatEvents,
  assembleTripsFromTransitions,
  upsertFactionBalanceSnapshot,
  upsertFactionChain,
  upsertOrganizedCrime,
  upsertRankedWar,
} from "@tornscope/database";
import { parseArmoryNews } from "@tornscope/database";
import { isCategoryDue, nextCategorySchedule, SCHEDULE_THRESHOLDS } from "./schedule.js";
import { applyCatalogPriceSanity, isCatalogPriceOutlier, parseCatalogCirculation, parseCatalogMarketPrice, recordCatalogPriceSnapshots, utcDayStart } from "./priceSnapshots.js";
import { getWorkerContext } from "../context.js";
import { throwIfAborted } from "./deadline.js";
import { logger } from "../env.js";

/**
 * Sync handlers. Each handler returns the number of records collected.
 *
 * Incremental log-based resources use sync_state.lastTimestamp as cursor and
 * rely on unique constraints (userId, source, sourceRef) for deduplication:
 * re-processing or overlapping ranges is always safe. Handlers report
 * progress through `onProgress(cumulativeRecords)` after every page so the
 * Sync Status view shows live backfill state and crashed runs are detected
 * by heartbeat instead of a fixed timeout.
 */

export interface SyncHandlerArgs {
  userId: string;
  apiKey: string;
  torn: TornEndpoints;
  lastTimestamp: bigint | null;
  /** Resumable-walk state from SyncState (P0-07): events/attacks resume
   *  an interrupted backward walk instead of restarting at the top. */
  walkBoundary?: bigint | null;
  walkResumeBefore?: bigint | null;
  walkInitial?: boolean | null;
  walkNewestSeen?: bigint | null;
  /** Report cumulative records successfully written so far. */
  /** Manual "Sync Now": walk every category, ignoring adaptive nextRunAt. */
  force?: boolean;
  /**
   * Detected key capabilities (null when detection failed). Composite
   * handlers use this to skip sub-fetches the key cannot answer instead of
   * burning Torn quota on guaranteed access-denied responses.
   */
  capabilities?: KeyCapabilities | null;
  onProgress?: (recordsSoFar: number) => void;
  /**
   * AUD-20 cooperative deadline signal: aborted when the hard job deadline
   * fires. Handlers check it at fetch/write boundaries (throwIfAborted) so a
   * deadline zombie stops instead of writing beside the retry attempt.
   * Undefined in direct/unit calls (checkpoints become no-ops).
   */
  signal?: AbortSignal;
  /**
   * Mark the current sub-step so a hard job deadline (see deadline.ts) can
   * report exactly which await was still pending when it fired.
   */
  setPhase?: (phase: string) => void;
}

export type SyncHandlerResult = {
  records: number;
  /** Total Torn API pages fetched during this sync (lightweight-check). */
  pagesWalked?: number;
  lastTimestamp?: bigint | null;
  /** Why the historical backward walk stopped (coverage reporting). */
  stopReason?: BackwardStopReason | "api_error";
  /** Oldest source timestamp seen during the walk. */
  sourceEarliestAt?: bigint | null;
  /** Resumable-walk state to persist (P0-07): nulls clear on completion,
   *  undefined leaves state untouched (snapshot handlers). */
  walkBoundary?: bigint | null;
  walkResumeBefore?: bigint | null;
  walkInitial?: boolean | null;
  walkNewestSeen?: bigint | null;
  /** Categories that failed this sync (each recorded in its own state). */
  failedCategories?: number;
  totalCategories?: number;
  /** Adaptive scheduling metrics for this run. */
  categoriesDue?: number;
  categoriesProcessed?: number;
  categoriesSkipped?: number;
};

type SyncHandler = (args: SyncHandlerArgs) => Promise<SyncHandlerResult>;

/* -------------------------------------------------------------------------- */
/* torn_catalog: item names + market prices, log category catalog             */
/* -------------------------------------------------------------------------- */

export const syncTornCatalog: SyncHandler = async ({ torn, signal }) => {
  const ctx = getWorkerContext();
  let records = 0;

  const catalog = await torn.tornItems("All");
  throwIfAborted(signal); // AUD-20: no zombie write after deadline
  const entries = catalog.map((item) => ({
    itemId: item.id,
    name: item.name,
    type: item.type,
    // 2.15.2: guarded conversion — 0/malformed/fractional readings become
    // null (preserve stored price) instead of wiping it or throwing.
    marketPrice: parseCatalogMarketPrice(item.value?.market_price),
    // 2.18.0: real circulation from the same payload — zero marginal calls.
    circulation: parseCatalogCirculation(item.circulation),
  }));
  // AUD-47 (2.17.0): write-side price sanity for the CATALOG only — a
  // reading >10× / <0.1× the stored catalog price is treated as unknown
  // (null → COALESCE preserves the stored price) unless a previous
  // day's raw snapshot already corroborates the new regime. Snapshot
  // recording below still receives the RAW entries, unchanged.
  const storedRows =
    entries.length === 0
      ? []
      : await ctx.db.tornItemCatalog.findMany({
          where: { itemId: { in: entries.map((e) => e.itemId) } },
          select: { itemId: true, marketPrice: true },
        });
  const storedPrices = new Map<number, bigint>(
    storedRows.filter((r) => r.marketPrice != null && r.marketPrice > 0n).map((r) => [r.itemId, r.marketPrice as bigint])
  );
  const outlierIds = [
    ...new Set(entries.filter((e) => isCatalogPriceOutlier(e.marketPrice, storedPrices.get(e.itemId))).map((e) => e.itemId)),
  ];
  let corroboratingPrices = new Map<number, bigint>();
  if (outlierIds.length > 0) {
    // Latest PRE-TODAY snapshot per outlier item (groupBy-max + one
    // matching findMany — never per-item queries).
    const groups = await ctx.db.tornItemPriceSnapshot.groupBy({
      by: ["itemId"],
      where: { itemId: { in: outlierIds }, observedAt: { lt: utcDayStart(new Date()) } },
      _max: { observedAt: true },
    });
    const maxByItem = new Map<number, Date>(groups.flatMap((g) => (g._max.observedAt ? [[g.itemId, g._max.observedAt]] : [])));
    if (maxByItem.size > 0) {
      const times = [...new Set([...maxByItem.values()].map((d) => d.getTime()))];
      const rows = await ctx.db.tornItemPriceSnapshot.findMany({
        where: { itemId: { in: [...maxByItem.keys()] }, observedAt: { in: times.map((t) => new Date(t)) } },
        select: { itemId: true, price: true, observedAt: true },
      });
      corroboratingPrices = new Map(
        rows
          .filter((r) => maxByItem.get(r.itemId)?.getTime() === r.observedAt.getTime())
          .map((r) => [r.itemId, r.price])
      );
    }
  }
  const catalogEntries = applyCatalogPriceSanity(entries, storedPrices, corroboratingPrices);
  const heldCount = catalogEntries.filter((e, i) => e.marketPrice === null && entries[i]!.marketPrice !== null).length;
  if (heldCount > 0) {
    logger.warn(
      { held: heldCount, itemIds: catalogEntries.filter((e, i) => e.marketPrice === null && entries[i]!.marketPrice !== null).map((e) => e.itemId).slice(0, 20) },
      "catalog price sanity: outlier readings held as unknown for the catalog (raw snapshots unaffected)"
    );
  }
  await upsertCatalogEntries(ctx.db, catalogEntries);
  records += catalog.length;

  // Market Intelligence (2.14.1): record today's price observations from
  // the payload just fetched — no extra Torn call. Fault-isolated: a
  // snapshot failure is logged loudly but must never fail the catalog
  // sync itself (the catalog is the more critical write).
  try {
    const snapshots = await recordCatalogPriceSnapshots(ctx.db, entries, new Date());
    if (snapshots.inserted > 0 || snapshots.skippedNoPositivePrice > 0) {
      logger.info(
        { inserted: snapshots.inserted, skippedAlreadyObservedToday: snapshots.skippedAlreadyObservedToday, skippedNoPositivePrice: snapshots.skippedNoPositivePrice },
        "market price snapshots recorded"
      );
    }
  } catch (err) {
    logger.error({ err: (err as Error).message }, "market price snapshot recording failed (catalog sync unaffected)");
  }

  throwIfAborted(signal);
  const categories = await torn.tornLogCategories();
  await cacheLogCategories(
    ctx.db,
    categories.map((c) => ({ id: c.id, title: c.title }))
  );
  records += categories.length;

  return { records };
};

/* -------------------------------------------------------------------------- */
/* profile: identity, state snapshot, faction membership                      */
/* -------------------------------------------------------------------------- */

export const syncProfile: SyncHandler = async ({ userId, torn, capabilities, signal }) => {
  const ctx = getWorkerContext();
  const now = new Date();
  let records = 0;

  const profile = await torn.userProfile();
  throwIfAborted(signal);
  const p = profile.profile;

  await upsertTornAccount(ctx.db, userId, {
    tornId: p.id,
    name: p.name,
    level: p.level,
    rank: p.rank ?? null,
    donatorStatus: normalizeDonatorStatus(p.donator_status),
    gender: p.gender ?? null,
    property: p.property?.name ?? null,
    factionId: p.faction_id ?? null,
    status: p.status,
    seenAt: now,
  });
  records += 1;

  await snapshotUserState(
    ctx.db,
    userId,
    {
      level: p.level,
      rank: p.rank ?? null,
      factionId: p.faction_id ?? null,
      status: p.status,
      raw: p,
    },
    now
  );

  if (p.faction_id !== null && p.faction_id !== undefined) {
    // Capability-aware: a key without faction basic access would burn one
    // guaranteed access-denied Torn call here on EVERY profile sync (every
    // 5 minutes) — the single largest avoidable cost of a Limited key on the
    // serialized worker pipeline. Membership is still recorded from the
    // profile payload, which needs no extra permission.
    const canFetchFaction = capabilities ? capabilities.canReadFactionBasic : true;
    if (canFetchFaction) {
      throwIfAborted(signal);
      try {
        const faction = await torn.factionBasic();
        const f = faction.basic;
        if (f.id === p.faction_id) {
          await upsertFaction(ctx.db, {
            id: f.id,
            name: f.name,
            tag: (f.tag as string | undefined) ?? null,
            leaderId: (f.leader_id as number | undefined) ?? null,
            coLeaderId: (f.co_leader_id as number | null | undefined) ?? null,
            respect: (f.respect as number | undefined) ?? null,
            daysOld: (f.days_old as number | undefined) ?? null,
            capacity: (f.capacity as number | undefined) ?? null,
            members: (f.members as number | undefined) ?? null,
            bestChain: (f.best_chain as number | undefined) ?? null,
          });
          await insertFactionSnapshot(ctx.db, userId, f.id, now, f.members ?? null, f.respect ?? null, f);
          records += 2;
        }
      } catch (err) {
        // Faction details need permissions the key may not grant; profile sync
        // must not fail because of it.
        logger.warn({ err: (err as Error).message, userId }, "faction basic fetch failed during profile sync");
      }
    }
    throwIfAborted(signal);
    await upsertFactionMembership(ctx.db, userId, p.faction_id, `profile:${p.id}`, null, now);
  }

  return { records };
};

/* -------------------------------------------------------------------------- */
/* networth: exact Torn-provided snapshot with category breakdown             */
/* -------------------------------------------------------------------------- */

export const syncNetworth: SyncHandler = async ({ userId, torn, signal }) => {
  const ctx = getWorkerContext();
  const result = await torn.userNetworth();
  throwIfAborted(signal);
  const nw = result.networth;

  await insertNetworthSnapshot(ctx.db, userId, {
    capturedAt: new Date(nw.timestamp * 1000),
    total: BigInt(nw.total),
    pending: BigInt(nw.money.pending),
    wallet: BigInt(nw.money.wallet),
    vault: BigInt(nw.money.vault),
    bookie: BigInt(nw.money.bookie),
    cityBank: BigInt(nw.money.city_bank),
    caymanBank: BigInt(nw.money.cayman_bank),
    piggyBank: BigInt(nw.money.piggy_bank),
    loans: BigInt(nw.money.loans),
    unpaidFees: BigInt(nw.money.unpaid_fees),
    inventory: BigInt(nw.items.inventory),
    displayCase: BigInt(nw.items.display_case),
    bazaar: BigInt(nw.items.bazaar),
    trades: BigInt(nw.items.trades),
    itemMarket: BigInt(nw.items.item_market),
    auctionHouse: BigInt(nw.items.auction_house),
    enlistedCars: BigInt(nw.items.enlisted_cars),
    property: BigInt(nw.assets.property),
    stockMarket: BigInt(nw.assets.stock_market),
    company: BigInt(nw.assets.company),
    points: BigInt(nw.points),
    raw: nw,
  });

  return { records: 1 };
};

/* -------------------------------------------------------------------------- */
/* personal_stats                                                             */
/* -------------------------------------------------------------------------- */

export const syncPersonalStats: SyncHandler = async ({ userId, torn, signal }) => {
  const ctx = getWorkerContext();
  const result = await torn.userPersonalStats("all");

  const latestNetworth = await ctx.db.networthSnapshot.findFirst({
    where: { userId },
    orderBy: { capturedAt: "desc" },
    select: { total: true },
  });

  throwIfAborted(signal);
  await insertPersonalStatSnapshot(ctx.db, userId, new Date(), result.personalstats, latestNetworth?.total ?? null);
  return { records: 1 };
};

/* -------------------------------------------------------------------------- */
/* bars                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Energy/happy bar snapshot — the ONLY historical record of bar state (Torn
 * exposes bars live-only). Five-minute cadence captures regen/spend shape at
 * the resolution the energy analytics need (docs/PROGRESSION-ENERGY.md).
 */
export const syncBars: SyncHandler = async ({ userId, torn, signal }) => {
  const ctx = getWorkerContext();
  const result = await torn.userBars();
  throwIfAborted(signal);
  const now = new Date();
  await insertBarsSnapshot(ctx.db, userId, {
    capturedAt: now,
    energyCurrent: result.bars.energy.current,
    energyMaximum: result.bars.energy.maximum,
    happyCurrent: result.bars.happy.current,
    happyMaximum: result.bars.happy.maximum,
  });
  return { records: 1 };
};

/* -------------------------------------------------------------------------- */
/* money + education snapshots (P0-01/P0-02)                                   */
/* -------------------------------------------------------------------------- */

/** Pure payload conversion for /user/money (exported for unit tests). */
export function moneySnapshotInputFrom(
  money: TornUserMoney["money"],
  capturedAt: Date,
  nowSec: number,
): MoneySnapshotInput {
  const city = money.city_bank;
  const invested = city?.invested_at ?? null;
  const bi = (n: number): bigint => BigInt(Math.round(n));
  return {
    capturedAt,
    points: bi(money.points),
    wallet: bi(money.wallet),
    company: bi(money.company),
    vault: bi(money.vault),
    caymanBank: bi(money.cayman_bank),
    cityBankAmount: city ? bi(city.amount) : null,
    cityBankProfit: city?.profit != null ? bi(city.profit) : null,
    cityBankDuration: city ? city.duration : null,
    cityBankInterestRate: city ? city.interest_rate : null,
    cityBankUntil: city?.until != null ? new Date(normalizeTornTimestamp(city.until, nowSec) * 1000) : null,
    cityBankInvestedAt: invested !== null && invested >= 1e9 ? new Date(normalizeTornTimestamp(invested, nowSec) * 1000) : null,
    factionMoney: money.faction ? bi(money.faction.money) : null,
    factionPoints: money.faction ? bi(money.faction.points) : null,
    dailyNetworth: bi(money.daily_networth),
    raw: money,
  };
}

/**
 * /user/money snapshot (hourly, poll-time capturedAt — the payload carries
 * no Torn timestamp). Until this resource existed the endpoint was live-only
 * (Today reads) and bank-position history was discarded.
 */
export const syncMoney: SyncHandler = async ({ userId, torn, signal }) => {
  const ctx = getWorkerContext();
  const now = new Date();
  const result = await torn.userMoney();
  throwIfAborted(signal);
  await insertMoneySnapshot(ctx.db, userId, moneySnapshotInputFrom(result.money, now, Math.floor(now.getTime() / 1000)));
  return { records: 1 };
};

/**
 * /user/education snapshot, change-gated (P0-02): a row is written only
 * when the completed-set/current course changes or the last row is >1h old.
 * A course entering `complete` is thereby dated to the poll window
 * (prevCapturedAt, capturedAt] — never an exact instant.
 */
export const syncEducation: SyncHandler = async ({ userId, torn, signal }) => {
  const ctx = getWorkerContext();
  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const result = await torn.userEducation();
  throwIfAborted(signal);
  const current = result.education.current;
  const written = await snapshotEducationState(ctx.db, userId, {
    capturedAt: now,
    complete: [...new Set(result.education.complete)],
    currentId: current?.id ?? null,
    currentUntil: current ? new Date(normalizeTornTimestamp(current.until, nowSec) * 1000) : null,
    raw: result.education,
  }, now);
  return { records: written ? 1 : 0 };
};

/* -------------------------------------------------------------------------- */
/* Log-based resources                                                        */
/* -------------------------------------------------------------------------- */

/** A resolvable log category for a resource. */
export interface ResolvedCategory {
  id: number;
  title: string;
}

/** Resolve log categories whose titles match any keyword (catalog-driven). */
async function resolveCategoryIds(userId: string, keywords: readonly string[]): Promise<ResolvedCategory[]> {
  const ctx = getWorkerContext();
  let categories = await getLogCategories(ctx.db);
  if (!categories) {
    // Catalog not synced yet - bootstrap it inline so the first sync works.
    // The catalog is global, but the key that fetches it belongs to THIS
    // job's user: one user's credential must never be spent for another's.
    await syncTornCatalog({ userId: "", apiKey: "", torn: ctx.torn(await getCurrentApiKey(userId)), lastTimestamp: null });
    categories = await getLogCategories(ctx.db);
  }
  if (!categories) return [];
  return categories
    .filter((c) => keywords.some((kw) => c.title.toLowerCase().includes(kw)))
    .map((c) => ({ id: c.id, title: c.title }));
}

/** Decrypt the credential of THIS job's user only (never "any latest key"). */
async function getCurrentApiKey(userId: string): Promise<string> {
  const ctx = getWorkerContext();
  const credential = await ctx.db.apiCredential.findFirst({
    where: { userId, revokedAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (!credential) return "";
  return encryptionFromEnv().decrypt(credential);
}

/**
 * Requested history boundary (unix seconds) for a resource-level sync.
 *
 * - Initial backfill (lastTimestamp null): now - initialHistoryDays. The walk
 *   stops at this boundary and only rows INSIDE the window are persisted —
 *   the boundary-crossing page may contain much older rows (a low-volume
 *   category's entire history fits on one page, potentially years back),
 *   and those are filtered out unless explicitly configured otherwise.
 * - Incremental (lastTimestamp set): the last successful cursor. Torn has no
 *   server-side lower-bound filter, so the walk pages down from the newest
 *   page until it reaches the cursor — normally one page, never a deep walk.
 */
export function historyBoundaryTs(lastTimestamp: bigint | null, initialHistoryDays: number, nowSec = Math.floor(Date.now() / 1000)): number {
  return lastTimestamp !== null ? Number(lastTimestamp) : nowSec - initialHistoryDays * 86_400;
}

/**
 * Per-category cursor plan.
 *
 * CURSOR SEMANTICS — a category's stored lastTimestamp means:
 *   "all log rows above this successfully persisted point are known to be
 *    stored" (minus CURSOR_OVERLAP_SECONDS, which the next walk re-fetches
 *    so rows sharing the cursor second can never straddle a page boundary
 *    unnoticed). Dedup via (userId, source, sourceRef) makes the overlap
 *    replay idempotent.
 *
 * It is advanced only AFTER a category's page data has been normalized and
 * inserted; a crash mid-walk leaves the previous cursor intact and the next
 * run replays that category safely. Categories are independent: one failing
 * category never rolls back or blocks another.
 */
export const CURSOR_OVERLAP_SECONDS = 120;

export interface CategoryWalkPlan {
  /** Initial (full window) backfill vs incremental from the own cursor. */
  initial: boolean;
  /** The walk stops when a page's oldest row is at/before this. */
  boundaryTs: number;
  /** Rows older than this are not persisted (initial backfills only). */
  persistFromTs: number;
}

export function planCategoryWalk(lastTimestamp: bigint | null, initialHistoryDays: number, nowSec = Math.floor(Date.now() / 1000)): CategoryWalkPlan {
  if (lastTimestamp === null) {
    const boundaryTs = Math.max(0, nowSec - initialHistoryDays * 86_400);
    return { initial: true, boundaryTs, persistFromTs: boundaryTs };
  }
  const boundaryTs = Math.max(0, Number(lastTimestamp) - CURSOR_OVERLAP_SECONDS);
  return { initial: false, boundaryTs, persistFromTs: 0 };
}

/** Advance a category cursor to (newest seen - overlap); never move backwards. */
export function advanceCursor(maxSeen: number | null, previous: bigint | null): bigint | null {
  if (maxSeen === null || maxSeen <= 0) return previous;
  const overlapped = Math.max(0, maxSeen - CURSOR_OVERLAP_SECONDS);
  if (previous !== null && BigInt(overlapped) < previous) return previous;
  return BigInt(overlapped);
}

/**
 * Did a backward walk provably reach its lower boundary?
 *
 * Only `history_boundary_reached` (stopped at the planned boundary) and
 * `source_exhausted` (Torn served everything it holds) prove the segment
 * below the newest seen row was walked. `max_pages` / `cursor_stalled` /
 * `callback_stop` mean the segment [boundaryTs, oldestSeen) was NOT walked.
 */
export function walkReachedBoundary(stopReason: BackwardStopReason): boolean {
  return stopReason === "history_boundary_reached" || stopReason === "source_exhausted";
}

/**
 * Cursor advance gated on walk completeness (P0-06).
 *
 * Advancing past an un-walked segment (the old unconditional behaviour)
 * permanently skipped those rows: the next walk plans its boundary from
 * the advanced cursor and never revisits the gap. On an incomplete walk
 * the previous cursor is kept — null stays null, so an initial backfill
 * remains `initial` and replays from the top (dedup makes replay safe).
 * The walk's rows are still persisted; only the cursor does not move.
 */
export function gatedAdvanceCursor(
  maxSeen: number | null,
  previous: bigint | null,
  stopReason: BackwardStopReason,
): bigint | null {
  return walkReachedBoundary(stopReason) ? advanceCursor(maxSeen, previous) : previous;
}

/* -------------------------------------------------------------------------- */
/* Resumable walks (P0-07, review correction C2)                               */
/* -------------------------------------------------------------------------- */

export interface WalkResumeFields {
  walkBoundary: bigint | null;
  walkResumeBefore: bigint | null;
  walkInitial: boolean | null;
  /** Newest timestamp seen by ANY segment of this walk chain (completion
   *  cursor base — segment-local max would fixed-point below true newest). */
  walkNewestSeen: bigint | null;
}

export const EMPTY_WALK_RESUME: WalkResumeFields = {
  walkBoundary: null,
  walkResumeBefore: null,
  walkInitial: null,
  walkNewestSeen: null,
};

/** Chain-global newest seen across walk segments (null when nothing seen). */
export function chainNewestSeen(previous: WalkResumeFields, segmentNewest: number | null): number | null {
  const prev = previous.walkNewestSeen != null ? Number(previous.walkNewestSeen) : null;
  if (prev === null) return segmentNewest;
  if (segmentNewest === null) return prev;
  return Math.max(prev, segmentNewest);
}

export interface ResolvedWalkPlan extends CategoryWalkPlan {
  /** When set, this run resumes an interrupted walk: page down from `to`
   *  (inclusive upper bound) toward the ORIGINAL boundary instead of
   *  restarting at the newest page. */
  resumeBefore: number | null;
}

/**
 * Plan a backward walk honoring persisted resume state. A resumed walk
 * keeps its ORIGINAL boundary and persist filtering (walkInitial), so a
 * multi-run backfill drains segment-by-segment to exactly the target the
 * first run chose — never a moving boundary. Without resume state this is
 * exactly `planCategoryWalk`.
 */
export function resolveWalkPlan(
  lastTimestamp: bigint | null,
  resume: WalkResumeFields,
  initialHistoryDays: number,
  nowSec = Math.floor(Date.now() / 1000),
): ResolvedWalkPlan {
  if (resume.walkResumeBefore !== null && resume.walkBoundary !== null) {
    const boundaryTs = Number(resume.walkBoundary);
    const initial = resume.walkInitial === true;
    return {
      initial,
      boundaryTs,
      persistFromTs: initial ? boundaryTs : 0,
      resumeBefore: Number(resume.walkResumeBefore),
    };
  }
  return { ...planCategoryWalk(lastTimestamp, initialHistoryDays, nowSec), resumeBefore: null };
}

/**
 * Next resume state after a walk segment. Completed walks clear the state.
 * Incomplete walks persist (boundary, oldestSeen + overlap, initial) so
 * the next run resumes just below the oldest row seen — the overlap
 * re-covers the boundary second (dedup makes replay idempotent). An
 * incomplete walk that saw NO rows keeps the previous state untouched.
 */
export function nextWalkResume(
  plan: CategoryWalkPlan,
  stopReason: BackwardStopReason,
  oldestTimestamp: number | null,
  segmentNewest: number | null,
  previous: WalkResumeFields,
): WalkResumeFields {
  const chainNewest = chainNewestSeen(previous, segmentNewest);
  if (walkReachedBoundary(stopReason)) return { ...EMPTY_WALK_RESUME };
  if (oldestTimestamp === null) {
    // No rows this segment: keep prior resume position, but never lose a
    // newer chain-global observation.
    return chainNewest !== null && (previous.walkNewestSeen === null || BigInt(chainNewest) > previous.walkNewestSeen)
      ? { ...previous, walkNewestSeen: BigInt(chainNewest) }
      : previous;
  }
  const rawResumeBefore = oldestTimestamp + CURSOR_OVERLAP_SECONDS;
  // Monotone clamp: resumeBefore never regresses upward across segments
  // (a sub-overlap segment would otherwise re-walk upward forever).
  const resumeBefore =
    previous.walkResumeBefore !== null ? Math.min(Number(previous.walkResumeBefore), rawResumeBefore) : rawResumeBefore;
  return {
    walkBoundary: BigInt(plan.boundaryTs),
    walkResumeBefore: BigInt(resumeBefore),
    walkInitial: plan.initial,
    walkNewestSeen: chainNewest !== null ? BigInt(chainNewest) : null,
  };
}

/**
 * Per-category page allowance for one run: never more than the run budget
 * remaining, so one dense category cannot consume the whole 300-page
 * budget and starve sibling categories on every run (review C2). The
 * 400-page absolute walk cap still applies as the outer bound.
 */
export function categoryPageAllowance(
  pagesWalkedThisRun: number,
  runBudget: number,
  absoluteCap = 400,
  remainingCategories = 1,
): number {
  const remaining = runBudget - pagesWalkedThisRun;
  if (remaining <= 0) return 1; // caller already budget-gates starts; keep ≥1 for a bounded segment
  // Share the remaining budget across still-due categories so one dense
  // category drains in segments WITHOUT consuming every run whole
  // (review C2/MEDIUM-1): siblings progress every cycle.
  const share = Math.max(1, Math.floor(remaining / Math.max(1, remainingCategories)));
  return Math.min(absoluteCap, share);
}

/**
 * Bridge-seed timestamp for a stateless category (review C1): capped at
 * the initial-history window start so seeding NEVER skips the backfill
 * window for categories that were never walked (the seven added in
 * P0-03). Categories genuinely migrated from resource-level sync simply
 * re-walk to the window start once — dedup makes that idempotent.
 */
export function bridgeSeedTimestamp(
  resourceCursor: bigint,
  initialHistoryDays: number,
  nowSec: number,
): bigint {
  const windowStart = BigInt(Math.max(0, nowSec - initialHistoryDays * 86_400));
  return resourceCursor < windowStart ? resourceCursor : windowStart;
}

/**
 * Incremental + historical log sync, CATEGORY-AWARE.
 *
 * Torn's /user/log returns the NEWEST page first and exposes older pages
 * only through `links.prev` — the old forward-only pagination silently
 * truncated every category to its first page. Each (user, resource,
 * category) now owns its cursor in SyncCategoryState:
 * - no category state yet + no resource cursor: initial backfill — walk the
 *   configured window, persist only rows inside it
 * - no category state + resource cursor present (migration bridge): seed the
 *   category from the resource watermark — the resource-level backfill
 *   already covered the window, so no deep re-walk is needed
 * - category state present: incremental — walk down to the category's own
 *   cursor (plus the overlap window); most categories need one page
 *
 * A failing category is recorded in its own state and DOES NOT stop the
 * others; the resource-level result aggregates pages, records and the worst
 * stop reason for the existing SyncState UI.
 */
async function syncLogsByCategories(args: SyncHandlerArgs, resource: SyncResource, categoryIds: Array<{ id: number; title: string }>): Promise<SyncHandlerResult> {
  const ctx = getWorkerContext();
  const [itemNameById, itemTypeById, itemMarketPriceById, itemIdByName] = await Promise.all([
    loadItemNameMap(ctx.db),
    loadItemTypeMap(ctx.db),
    loadMarketPrices(ctx.db),
    loadItemIdByName(ctx.db),
  ]);

  const nowSec = Math.floor(Date.now() / 1000);
  const resourceCursor = args.lastTimestamp;

  // Adaptive scheduling: load every category state once, decide due/skip.
  const allStates = await getSyncCategoryStates(ctx.db, args.userId, resource);
  const stateByCategory = new Map(allStates.map((st) => [st.categoryId, st]));

  interface DueCategory { category: { id: number; title: string }; state: (typeof allStates)[number] | null; priority: number }
  const dueCategories: DueCategory[] = [];
  let categoriesSkipped = 0;

  for (const category of categoryIds) {
    const state = stateByCategory.get(category.id) ?? null;
    if (!args.force && !isCategoryDue(state?.nextRunAt ?? null, nowSec)) {
      categoriesSkipped += 1;
      continue;
    }
    const schedule = nextCategorySchedule({
      lastNetNewRecords: null,
      lastActivityAt: state?.lastActivityAt ? Math.floor(state.lastActivityAt.getTime() / 1000) : null,
      consecutiveEmptyRuns: state?.consecutiveEmptyRuns ?? 0,
      status: state?.status ?? "active",
      now: nowSec,
    });
    // P0-07: a category with a walk in flight resumes after hot categories
    // (priority 2, retry tier) so its bounded segments rotate with siblings
    // instead of starving them (review C2).
    const priority = state?.walkResumeBefore != null ? 2 : schedule.priority;
    dueCategories.push({ category, state, priority });
  }
  dueCategories.sort((a, b) => a.priority - b.priority);

  let records = 0;
  let pagesWalked = 0;
  let maxTimestamp = resourceCursor !== null ? Number(resourceCursor) : 0;
  const stopReasons: BackwardStopReason[] = [];
  let sourceEarliest: number | null = null;
  let failedCategories = 0;
  let anyIncompleteCategory = false;
  const totalCategories = categoryIds.length;
  let categoriesProcessed = 0;

  for (const { category, state: existingState } of dueCategories) {
    // AUD-20: a deadline-aborted zombie stops here instead of starting the
    // next category (outside the per-category try, so no failure bookkeeping
    // is written by the zombie either).
    throwIfAborted(args.signal);
    // Rate budget: stop starting optional categories once this run reached
    // the page budget — they stay due and run next cycle. The global request
    // spacing / rate limiter is unaffected.
    if (pagesWalked >= SCHEDULE_THRESHOLDS.RUN_PAGE_BUDGET) {
      categoriesSkipped += 1;
      continue;
    }
    categoriesProcessed += 1;
    let state = existingState;
    if (state === null && resourceCursor !== null) {
      // Migration bridge (C1-corrected): seed from the resource watermark
      // CAPPED at the initial-history window start. Seeding at the raw
      // watermark silently skipped the backfill window for categories that
      // were never walked (e.g. the seven added in P0-03) — dense ones lost
      // everything below the newest page. The cap makes seeding mean
      // "walk to the window start", identical to an initial walk; genuinely
      // migrated categories re-walk once (dedup-safe).
      await upsertSyncCategoryState(ctx.db, args.userId, resource, category.id, {
        categoryTitle: category.title,
        status: "active",
        lastTimestamp: bridgeSeedTimestamp(resourceCursor, ctx.initialHistoryDays, nowSec),
        lastSuccessAt: new Date(),
      });
      state = await getSyncCategoryState(ctx.db, args.userId, resource, category.id);
      logger.info({ userId: args.userId, resource, category: category.id }, "category cursor seeded from resource watermark (window-capped)");
    }

    const previousResume: WalkResumeFields = {
      walkBoundary: state?.walkBoundary ?? null,
      walkResumeBefore: state?.walkResumeBefore ?? null,
      walkInitial: state?.walkInitial ?? null,
      walkNewestSeen: state?.walkNewestSeen ?? null,
    };
    const plan = resolveWalkPlan(state?.lastTimestamp ?? null, previousResume, ctx.initialHistoryDays, nowSec);
    let categoryRecords = 0;
    let maxSeen: number | null = null;

    try {
      const walk = await args.torn.iterateUserLogsBackward(
        {
          category: category.id,
          from: plan.boundaryTs,
          ...(plan.resumeBefore !== null ? { to: plan.resumeBefore } : {}),
          limit: 100,
        },
        async (logs, _metadata) => {
          // AUD-20 checkpoint (page boundary) — preserved with the AUD-21
          // batching below: an aborted zombie stops BEFORE this page's
          // writes; a deadline firing mid-page lands at the next boundary
          // and the in-flight page replay is idempotent by unique sourceRef.
          throwIfAborted(args.signal);
          logger.debug({ userId: args.userId, category: category.id, page: logs.length, stage: "page_received" }, "log page received");
          if (logs.length === 0) return;
          // AUD-21 (J-4): accumulate the whole page, then ONE
          // insertNormalizedLogs call (≤1 createMany per non-empty family)
          // instead of 9 awaited insert* calls per log (~800 roundtrips per
          // 100-row page worst case before). Idempotent writes: a category's
          // cursor only advances after its page data is safely persisted
          // (the upsert happens below, after the whole walk succeeded); a
          // failed page inserts nothing new on replay (skipDuplicates).
          const pageWrites: NormalizedLogWrites[] = [];
          let pageMaxTimestamp = 0;
          for (const log of logs) {
            if (log.timestamp > (maxSeen ?? 0)) maxSeen = log.timestamp;
            if (plan.initial && log.timestamp < plan.persistFromTs) continue;
            pageWrites.push(normalizeLogEntry(log, { itemNameById, itemTypeById, itemMarketPriceById, itemIdByName }));
            if (log.timestamp > pageMaxTimestamp) pageMaxTimestamp = log.timestamp;
          }
          if (pageWrites.length > 0) {
            await insertNormalizedLogs(ctx.db, args.userId, pageWrites);
            categoryRecords += pageWrites.length;
            if (pageMaxTimestamp > maxTimestamp) maxTimestamp = pageMaxTimestamp;
          }
          args.onProgress?.(records + categoryRecords);
        },
        {
          maxPages: categoryPageAllowance(
            pagesWalked,
            SCHEDULE_THRESHOLDS.RUN_PAGE_BUDGET,
            400,
            Math.max(1, dueCategories.length - categoriesProcessed + 1),
          ),
          boundaryTs: plan.boundaryTs,
        }
      );

      pagesWalked += walk.pages;
      stopReasons.push(walk.stopReason);
      if (walk.oldestTimestamp !== null && (sourceEarliest === null || walk.oldestTimestamp < sourceEarliest)) {
        sourceEarliest = walk.oldestTimestamp;
      }
      records += categoryRecords;
      // Activity: rows above the category's previous cursor are genuinely new.
      const previousCursor = state?.lastTimestamp ?? null;
      const netNew = maxSeen !== null && (previousCursor === null || maxSeen > Number(previousCursor));
      const consecutiveEmptyRuns = netNew ? 0 : (state?.consecutiveEmptyRuns ?? 0) + 1;
      const lastActivityAt = netNew ? new Date() : state?.lastActivityAt ?? null;
      const schedule = nextCategorySchedule({
        lastNetNewRecords: netNew ? categoryRecords : 0,
        lastActivityAt: lastActivityAt ? Math.floor(lastActivityAt.getTime() / 1000) : null,
        consecutiveEmptyRuns,
        status: "active",
        now: nowSec,
      });
      // P0-06: an incomplete walk (page cap hit before the boundary) must
      // not advance the cursor past the un-walked segment, and the category
      // stays promptly due so the next run resumes the drain instead of
      // sleeping at a decayed adaptive interval.
      const incompleteWalk = !walkReachedBoundary(walk.stopReason);
      if (incompleteWalk) anyIncompleteCategory = true;
      const resume = nextWalkResume(plan, walk.stopReason, walk.oldestTimestamp, maxSeen, previousResume);
      await upsertSyncCategoryState(ctx.db, args.userId, resource, category.id, {
        categoryTitle: category.title,
        status: walk.stopReason === "source_exhausted" ? "source_exhausted" : "active",
        // Completion cursor from the CHAIN-global newest seen (C2 HIGH-1):
        // segment-local max fixed-points below the true newest row.
        lastTimestamp: gatedAdvanceCursor(chainNewestSeen(previousResume, maxSeen), previousCursor, walk.stopReason),
        walkBoundary: resume.walkBoundary,
        walkResumeBefore: resume.walkResumeBefore,
        walkInitial: resume.walkInitial,
        walkNewestSeen: resume.walkNewestSeen,
        lastSuccessAt: new Date(),
        lastWalkPages: walk.pages,
        lastRecordsInserted: categoryRecords,
        sourceEarliestAt: walk.oldestTimestamp !== null ? BigInt(walk.oldestTimestamp) : null,
        errorMessage: null,
        nextRunAt: new Date((incompleteWalk ? nowSec + SCHEDULE_THRESHOLDS.HOT_FREQUENCY : schedule.nextRunAt) * 1000),
        frequencySeconds: incompleteWalk ? SCHEDULE_THRESHOLDS.HOT_FREQUENCY : schedule.nextFrequencySeconds,
        lastActivityAt,
        consecutiveEmptyRuns,
      });
      logger.info(
        { userId: args.userId, resource, category: category.id, title: category.title, pages: walk.pages, inserted: categoryRecords, stopReason: walk.stopReason, initial: plan.initial },
        "category walk complete"
      );
    } catch (err) {
      // AUD-20: aborted (deadline) — unwind without zombie bookkeeping.
      if (args.signal?.aborted) throw err;
      // One failed category must not prevent the others from completing —
      // record it in its own state and move on.
      const denied = err instanceof TornApiError && err.kind === "access_denied";
      // Pages this category already inserted before failing ARE recorded
      // (progress heartbeats already committed them) — result.records must
      // count them or run history under-reports what landed (m5).
      records += categoryRecords;
      failedCategories += 1;
      const consecutiveEmptyRuns = (state?.consecutiveEmptyRuns ?? 0) + 1;
      const retrySchedule = nextCategorySchedule({
        lastNetNewRecords: 0,
        lastActivityAt: state?.lastActivityAt ? Math.floor(state.lastActivityAt.getTime() / 1000) : null,
        consecutiveEmptyRuns,
        status: denied ? "access_denied" : "failed",
        now: nowSec,
      });
      await upsertSyncCategoryState(ctx.db, args.userId, resource, category.id, {
        categoryTitle: category.title,
        status: denied ? "access_denied" : "failed",
        errorMessage: (err as Error).message.slice(0, 300),
        nextRunAt: new Date(retrySchedule.nextRunAt * 1000),
        frequencySeconds: retrySchedule.nextFrequencySeconds,
        consecutiveEmptyRuns,
      });
      logger.warn({ userId: args.userId, resource, category: category.id, err: (err as Error).message }, "category walk failed; continuing");
    }
  }

  // Trips are assembled from transitions, never written per log — rebuild
  // them after a travel-domain fetch so new flights close out. Other log
  // resources never produce flight transitions; re-assembling there would
  // reload every transition + purchase for nothing.
  if (categoryIds.length > 0 && (resource === "travel" || resource === "rehab")) {
    const assembly = await assembleTripsFromTransitions(ctx.db, args.userId);
    if (assembly.trips > 0) {
      logger.debug({ userId: args.userId, trips: assembly.trips, unmatched: assembly.unmatchedTransitions }, "travel trips assembled");
    }
  }

  const walkStopReason = aggregateStopReason(stopReasons);
  return {
    records,
    pagesWalked,
    // P0-06: with any incomplete category the resource watermark must not
    // advance either — it seeds new categories (migration bridge), and a
    // gapped watermark would mis-seed them past un-walked history.
    lastTimestamp: anyIncompleteCategory || failedCategories > 0 ? resourceCursor : maxTimestamp > 0 ? BigInt(maxTimestamp) : null,
    stopReason: failedCategories > 0 ? "api_error" : walkStopReason,
    sourceEarliestAt: sourceEarliest !== null ? BigInt(sourceEarliest) : null,
    failedCategories,
    totalCategories,
    categoriesDue: dueCategories.length,
    categoriesProcessed,
    categoriesSkipped,
  };
}

/**
 * Aggregate per-category stop reasons into one resource-level reason,
 * prioritizing incompleteness: any incomplete category must be visible.
 */
export function aggregateStopReason(reasons: BackwardStopReason[]): BackwardStopReason {
  if (reasons.length === 0) return "source_exhausted";
  if (reasons.includes("max_pages")) return "max_pages";
  if (reasons.includes("cursor_stalled")) return "cursor_stalled";
  if (reasons.includes("callback_stop")) return "callback_stop";
  if (reasons.includes("history_boundary_reached")) return "history_boundary_reached";
  return "source_exhausted";
}

// Consumable item use (EDVD, energy drinks, candy, boosters, medical items
// and other consumables) is filed under the dedicated "Item use ..." log
// categories. They are fetched with the drugs resource so consumption
// economics cover every consumable, not only drugs.
export const syncDrugLogs: SyncHandler = async (args) => syncLogsByCategories(args, "drugs", await resolveCategoryIds(args.userId, ["drug", "item use"]));

// Torn has NO rehab log category: rehab visits are filed under the "Travel"
// category with the title "Rehab". The keyword list therefore mirrors the
// travel resource; the normalizer routes by title.
export const syncRehabLogs: SyncHandler = async (args) =>
  syncLogsByCategories(args, "rehab", await resolveCategoryIds(args.userId, ["travel", "abroad", "fly", "flight", "rehab", "rehabilitation"]));

export const syncTravelLogs: SyncHandler = async (args) =>
  syncLogsByCategories(args, "travel", await resolveCategoryIds(args.userId, ["travel", "abroad", "fly", "flight"]));

// Financial surface. Beyond the obvious money keywords this includes the real
// category names observed in a live 180-day history: "Company", "Job",
// "Property", "Shops", "Item market", "Donator", "Offshore bank", "Piggy
// bank", "Loan", "Gym". The normalizer decides which entries are actual
// movements.
// P0-03: the final seven keywords complete the walk scope — Vault (money
// route, neutral transfers), the five domain families whose normalisers
// already route by exact category (hunting/missions/racing/bounties/
// education → ActivityEvent, cash stays semantic-only by doctrine), and
// Ammo (routed by P0-04). Fetching is per-category cursor-safe: new
// categories backfill their Torn-retained window on first walk.
export const MONEY_LOG_KEYWORDS: readonly string[] = [
  "trade", "money", "bazaar", "bank", "casino", "stock", "salary", "points", "auction", "crime", "mug", "payout",
  "company", "job", "property", "shop", "item market", "donator", "offshore", "piggy", "loan", "upkeep", "faction", "attacking",
  "gym", "vault", "hunting", "missions", "racing", "bounties", "education", "ammo",
];

export const syncMoneyLogs: SyncHandler = async (args) =>
  syncLogsByCategories(args, "money_logs", await resolveCategoryIds(args.userId, MONEY_LOG_KEYWORDS));

/* -------------------------------------------------------------------------- */
/* events (Torn events -> timeline)                                           */
/* -------------------------------------------------------------------------- */



/** Normalized combat event (pre-persistence). */
export interface NormalizedAttack {
  occurredAt: Date;
  attackId: number;
  direction: "incoming" | "outgoing";
  opponentId: number | null;
  opponentName: string | null;
  result: string;
  respectDelta: number | null;
  modifiers: Record<string, unknown> | null;
  raw: unknown;
}

/**
 * Pure attack payload -> combat event projection. Direction comes from the
 * payload side naming the account; the opponent may be unknown (Torn nulls
 * some attacker profiles) and is never fabricated. Respect is the net
 * gain-loss swing; raw both-direction values stay in metadata.
 */
export function normalizeAttack(a: { id: number; started: number; ended?: number; attacker?: { id?: number; name?: string } | null; defender?: { id?: number; name?: string } | null; result: string; respect_gain?: number | null; respect_loss?: number | null; modifiers?: Record<string, unknown> | null }, myId: number): NormalizedAttack {
  const defenderId = typeof a.defender?.id === "number" ? a.defender.id : null;
  const incoming = defenderId === myId;
  const opponent = (incoming ? a.attacker : a.defender) ?? null;
  const opponentId = typeof opponent?.id === "number" ? opponent.id : null;
  const opponentName = typeof opponent?.name === "string" ? opponent.name : null;
  const respectDelta =
    a.respect_gain !== null && a.respect_gain !== undefined ? (a.respect_gain ?? 0) - (a.respect_loss ?? 0) : a.respect_loss !== null && a.respect_loss !== undefined ? -(a.respect_loss ?? 0) : null;
  return {
    occurredAt: new Date((a.ended || a.started) * 1000),
    attackId: a.id,
    direction: incoming ? "incoming" : "outgoing",
    opponentId,
    opponentName,
    result: a.result,
    respectDelta,
    modifiers: (a.modifiers ?? null) as Record<string, unknown> | null,
    raw: a,
  };
};

/**
 * Combat sync from /v2/user/attacks (backward pagination, own resource
 * cursor). Direction: the payload side naming the account decides
 * outgoing/incoming; opponents Torn nulls render as "Unknown opponent".
 * Mug cash is NOT written here — it flows through the mug logs into
 * MoneyEvent (category mugging), keeping one canonical ledger row.
 */
export const syncAttacks: SyncHandler = async (args) => {
  const ctx = getWorkerContext();
  const account = await ctx.db.tornAccount.findUnique({ where: { userId: args.userId }, select: { tornId: true } });
  if (!account) {
    logger.info({ userId: args.userId }, "attacks sync skipped: no torn account yet");
    return { records: 0, pagesWalked: 0 };
  }
  const myId = account.tornId;
  const previousResume: WalkResumeFields = {
    walkBoundary: args.walkBoundary ?? null,
    walkResumeBefore: args.walkResumeBefore ?? null,
    walkInitial: args.walkInitial ?? null,
    walkNewestSeen: args.walkNewestSeen ?? null,
  };
  const plan = resolveWalkPlan(args.lastTimestamp, previousResume, ctx.initialHistoryDays);
  const boundaryTs = plan.boundaryTs;

  let records = 0;
  let maxSeen: number | null = null;

  const walk = await args.torn.iterateUserAttacksBackward(
    { from: boundaryTs, ...(plan.resumeBefore !== null ? { to: plan.resumeBefore } : {}), limit: 100 },
    async (attacks) => {
      throwIfAborted(args.signal);
      if (attacks.length === 0) return;
      const inputs = attacks.map((a) => normalizeAttack(a, myId));
      await insertCombatEvents(ctx.db, args.userId, inputs);
      records += attacks.length;
      for (const a of attacks) {
        const ts = a.ended || a.started;
        if (ts > (maxSeen ?? 0)) maxSeen = ts;
      }
      args.onProgress?.(records);
    },
    { maxPages: 200, boundaryTs }
  );
  logger.info({ userId: args.userId, pages: walk.pages, stopReason: walk.stopReason, oldest: walk.oldestTimestamp }, "attacks backward walk finished");

  const resume = nextWalkResume(plan, walk.stopReason, walk.oldestTimestamp, maxSeen, previousResume);
  return {
    records,
    pagesWalked: walk.pages,
    // P0-06: never advance past a segment the page cap left un-walked.
    // Completion advances from the chain-global newest (C2 HIGH-1).
    lastTimestamp: gatedAdvanceCursor(chainNewestSeen(previousResume, maxSeen), args.lastTimestamp, walk.stopReason),
    walkBoundary: resume.walkBoundary,
    walkResumeBefore: resume.walkResumeBefore,
    walkInitial: resume.walkInitial,
    walkNewestSeen: resume.walkNewestSeen,
    stopReason: walk.stopReason,
    sourceEarliestAt: walk.oldestTimestamp !== null ? BigInt(walk.oldestTimestamp) : null,
  };
};

export const syncEvents: SyncHandler = async (args) => {
  const ctx = getWorkerContext();
  const previousResume: WalkResumeFields = {
    walkBoundary: args.walkBoundary ?? null,
    walkResumeBefore: args.walkResumeBefore ?? null,
    walkInitial: args.walkInitial ?? null,
    walkNewestSeen: args.walkNewestSeen ?? null,
  };
  const plan = resolveWalkPlan(args.lastTimestamp, previousResume, ctx.initialHistoryDays);
  const boundaryTs = plan.boundaryTs;
  const enforceBoundary = plan.initial;

  let records = 0;
  let maxTimestamp = args.lastTimestamp !== null ? Number(args.lastTimestamp) : 0;

  const walk = await args.torn.iterateUserEventsBackward(
    { from: boundaryTs, ...(plan.resumeBefore !== null ? { to: plan.resumeBefore } : {}), limit: 100 },
    async (events) => {
      throwIfAborted(args.signal);
      if (events.length === 0) return;
      const inWindow = enforceBoundary ? events.filter((e) => e.timestamp >= boundaryTs) : events;
      if (inWindow.length === 0) return;
      await insertTimelineEvents(ctx.db, args.userId, inWindow.map((event) => normalizeTornEvent(event)));
      records += inWindow.length;
      for (const event of inWindow) {
        if (event.timestamp > maxTimestamp) maxTimestamp = event.timestamp;
      }
      args.onProgress?.(records);
    },
    { maxPages: 200, boundaryTs }
  );
  logger.debug({ userId: args.userId, pages: walk.pages, stopReason: walk.stopReason, oldest: walk.oldestTimestamp }, "events backward walk finished");

  const resume = nextWalkResume(plan, walk.stopReason, walk.oldestTimestamp, maxTimestamp > 0 ? maxTimestamp : null, previousResume);
  return {
    records,
    pagesWalked: walk.pages,
    // P0-06: never advance past a segment the page cap left un-walked.
    lastTimestamp: gatedAdvanceCursor(chainNewestSeen(previousResume, maxTimestamp > 0 ? maxTimestamp : null), args.lastTimestamp, walk.stopReason),
    walkBoundary: resume.walkBoundary,
    walkResumeBefore: resume.walkResumeBefore,
    walkInitial: resume.walkInitial,
    walkNewestSeen: resume.walkNewestSeen,
    stopReason: walk.stopReason,
    sourceEarliestAt: walk.oldestTimestamp !== null ? BigInt(walk.oldestTimestamp) : null,
  };
};

/* -------------------------------------------------------------------------- */
/* faction_basic                                                              */
/* -------------------------------------------------------------------------- */

export const syncFactionBasic: SyncHandler = async ({ userId, torn, signal }) => {
  const ctx = getWorkerContext();
  const account = await ctx.db.tornAccount.findUnique({ where: { userId } });
  if (!account?.factionId) return { records: 0 };

  const faction = await torn.factionBasic();
  throwIfAborted(signal);
  const f = faction.basic;
  await upsertFaction(ctx.db, {
    id: f.id,
    name: f.name,
    tag: (f.tag as string | undefined) ?? null,
    leaderId: (f.leader_id as number | undefined) ?? null,
    coLeaderId: (f.co_leader_id as number | null | undefined) ?? null,
    respect: (f.respect as number | undefined) ?? null,
    daysOld: (f.days_old as number | undefined) ?? null,
    capacity: (f.capacity as number | undefined) ?? null,
    members: (f.members as number | undefined) ?? null,
    bestChain: (f.best_chain as number | undefined) ?? null,
  });
  await insertFactionSnapshot(ctx.db, userId, f.id, new Date(), f.members ?? null, f.respect ?? null, f);
  return { records: 1 };
};


/* -------------------------------------------------------------------------- */
/* Faction sync (basic/members/balance, ranked wars, chains, OC)               */
/* -------------------------------------------------------------------------- */

/**
 * Faction profile + members + bank balance snapshot. Members are recorded as
 * FactionMembership rows keyed by faction-member id, so historical members
 * keep their identity when they leave the current roster.
 */
export const syncFaction: SyncHandler = async (args) => {
  const ctx = getWorkerContext();
  const caps = args.capabilities ?? null;
  const setPhase = args.setPhase ?? (() => undefined);
  setPhase("faction:torn_fetch");
  const [basicFull, members, balance] = await Promise.all([
    args.torn.factionBasicFull(),
    // Skip sub-fetches the key cannot answer — never hammer denied endpoints.
    caps && !caps.canReadFactionMembers ? Promise.resolve(null) : args.torn.factionMembers().catch(() => null),
    caps && !caps.canReadFactionBalance ? Promise.resolve(null) : args.torn.factionBalance().catch(() => null),
  ]);
  throwIfAborted(args.signal);
  const f = basicFull.basic;
  if (typeof f.id !== "number") return { records: 0 };

  setPhase("faction:db_upsert_faction");
  await upsertFaction(ctx.db, {
    id: f.id,
    name: String(f.name ?? ""),
    tag: f.tag !== null && f.tag !== undefined ? String(f.tag) : null,
    leaderId: typeof f.leader_id === "number" ? f.leader_id : null,
    coLeaderId: typeof f.co_leader_id === "number" ? f.co_leader_id : null,
    respect: typeof f.respect === "number" ? f.respect : null,
    daysOld: typeof f.days_old === "number" ? f.days_old : null,
    capacity: typeof f.capacity === "number" ? f.capacity : null,
    members: typeof f.members === "number" ? f.members : null,
    bestChain: typeof f.best_chain === "number" ? f.best_chain : null,
  });
  setPhase("faction:db_snapshot");
  await insertFactionSnapshot(ctx.db, args.userId, f.id, new Date(), typeof f.members === "number" ? f.members : null, typeof f.respect === "number" ? f.respect : null, f);

  let memberRows = 0;
  if (members) {
    // Roster with real identity (Torn id, name, position, level, days in
    // faction, last action) — names persist for members who later leave.
    throwIfAborted(args.signal);
    setPhase("faction:db_member_roster");
    memberRows = await upsertFactionMemberRoster(
      ctx.db,
      args.userId,
      f.id,
      members.map((m) => ({
        memberId: m.id,
        name: m.name ?? null,
        position: m.position ?? null,
        level: m.level ?? null,
        daysInFaction: m.days_in_faction ?? null,
        lastActionAt: m.last_action?.until !== null && m.last_action?.until !== undefined ? new Date(m.last_action.until * 1000) : null,
        lastActionStatus: m.last_action?.status ?? m.status ?? null,
      }))
    );
  }

  let balanceRows = 0;
  if (balance?.balance) {
    const input = {
      factionId: f.id,
      money: balance.balance.faction?.money !== null && balance.balance.faction?.money !== undefined ? BigInt(balance.balance.faction.money) : null,
      points: balance.balance.faction?.points ?? null,
      scope: balance.balance.faction?.scope ?? null,
      members: (balance.balance.members ?? []) as unknown as never,
      capturedAt: new Date(),
    };
    throwIfAborted(args.signal);
    setPhase("faction:db_balance_snapshot");
    await upsertFactionBalanceSnapshot(ctx.db, args.userId, input);
    balanceRows = 1;
  }

  // Armory news walk (cat=armoryAction): first-class provenance for
  // faction-sponsored consumption (e.g. armory Xanax). Incremental: walks
  // backward until a page whose entries are all already stored. Skipped
  // entirely (not "failed") when the key lacks armorynews access.
  let armoryEvents = 0;
  if (caps && !caps.canReadFactionArmoryNews) {
    logger.debug({ userId: args.userId }, "faction armory news skipped: key lacks armorynews access");
  } else {
    try {
      setPhase("faction:armory_news_walk");
      armoryEvents = await walkFactionArmoryNews(args, ctx.db, f.id);
    } catch (err) {
      if (args.signal?.aborted) throw err; // AUD-20: zombie unwinds, no "continuing"
      logger.warn({ err: (err as Error).message, userId: args.userId }, "faction armory news walk failed; continuing");
    }
  }

  return { records: 1 + memberRows + balanceRows + armoryEvents, stopReason: "history_boundary_reached" };
}

/**
 * Walk /faction/news?cat=armoryAction backward (from/to windows), parse each
 * entry and store FactionArmoryEvent rows. Idempotent by news id; stops when
 * a page adds nothing new (already stored), when the feed ends, or after
 * `maxPages`. Rate limiting is handled by the API client.
 */
export async function walkFactionArmoryNews(
  args: { userId: string; torn: TornEndpoints; signal?: AbortSignal },
  db: ReturnType<typeof getWorkerContext>["db"],
  factionId: number,
  opts: { maxPages?: number } = {}
): Promise<number> {
  const maxPages = opts.maxPages ?? 60;
  const [itemIdByName, marketPrices] = await Promise.all([loadItemIdByName(db), loadMarketPrices(db)]);
  let to: number | null = Math.floor(Date.now() / 1000);
  let stored = 0;
  let oldest: number | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    throwIfAborted(args.signal);
    const params: TornRequestParams = {};
    if (to !== null) params.to = to;
    const { news } = await args.torn.factionArmoryNewsPage(params);
    if (news.length === 0) break;
    let newOnPage = 0;
    let pageOldest = Infinity;
    const inputs: FactionArmoryEventInput[] = [];
    for (const n of news) {
      pageOldest = Math.min(pageOldest, n.timestamp);
      const parsed = parseArmoryNews(n.text);
      if (!parsed) continue;
      const itemId = itemIdByName.get(parsed.itemName) ?? itemIdByName.get(parsed.itemName.toLowerCase()) ?? null;
      const unitPrice = itemId !== null ? marketPrices.get(itemId) : undefined;
      inputs.push({
        factionId,
        memberId: parsed.memberId,
        memberName: parsed.memberName,
        itemId,
        itemName: parsed.itemName,
        action: parsed.action,
        quantity: parsed.quantity,
        value: unitPrice !== undefined ? BigInt(Math.round(Number(unitPrice)) * parsed.quantity) : null,
        sourceRef: n.id,
        occurredAt: new Date(n.timestamp * 1000),
        raw: { text: n.text },
      });
    }
    // The upsert returns how many rows were GENUINELY new. Parsing again on
    // an already-stored page must not count as progress — otherwise this walk
    // would never early-stop and would burn Torn quota every hour forever.
    newOnPage = await upsertFactionArmoryEvents(db, args.userId, inputs);
    stored += newOnPage;
    oldest = pageOldest === Infinity ? oldest : pageOldest;
    // Older-than-everything page: every parsed entry was already stored.
    if (newOnPage === 0) break;
    if (pageOldest === Infinity) break;
    to = pageOldest - 1;
  }
  return stored;
};

/**
 * Ranked war history: upsert every war keyed by Torn war id. Completed wars
 * are permanent — Torn pruning the history endpoint never removes them.
 */
export const syncRankedWars: SyncHandler = async (args) => {
  const ctx = getWorkerContext();
  const factionId = await resolveUserFactionId(ctx.db, args.userId);
  if (factionId === null) return { records: 0 };
  let wars = 0;
  await args.torn.iterateFactionRankedWars(async (page) => {
    throwIfAborted(args.signal);
    for (const w of page) {
      const ours = w.factions.find((f) => f.id === factionId) ?? null;
      const opp = w.factions.find((f) => f.id !== factionId) ?? null;
      await upsertRankedWar(ctx.db, {
        tornWarId: w.id,
        factionId,
        opponentFactionId: opp?.id ?? null,
        opponentName: opp?.name ?? null,
        startedAt: new Date(w.start * 1000),
        endedAt: w.end ? new Date(w.end * 1000) : null,
        winnerFactionId: w.winner ?? null,
        targetScore: w.target ?? null,
        ourScore: ours?.score ?? null,
        opponentScore: opp?.score ?? null,
        ourChain: ours?.chain ?? null,
        opponentChain: opp?.chain ?? null,
        raw: w as object,
      });
      wars += 1;
    }
  }, { maxPages: 20 });
  logger.info({ userId: args.userId, wars }, "ranked wars synced");
  return { records: wars, stopReason: "history_boundary_reached" };
};

export async function resolveUserFactionId(db: ReturnType<typeof getWorkerContext>["db"], userId: string): Promise<number | null> {
  const account = await db.tornAccount.findUnique({ where: { userId }, select: { factionId: true } });
  return account?.factionId ?? null;
}

/** Historical faction chains. */
export const syncChains: SyncHandler = async (args) => {
  const ctx = getWorkerContext();
  const factionId = await resolveUserFactionId(ctx.db, args.userId);
  if (factionId === null) return { records: 0 };
  let chains = 0;
  await args.torn.iterateFactionChains(async (page) => {
    throwIfAborted(args.signal);
    for (const c of page) {
      await upsertFactionChain(ctx.db, args.userId, {
        factionId,
        chainId: c.id,
        chain: c.chain,
        respect: c.respect ?? null,
        startedAt: new Date(c.start * 1000),
        endedAt: new Date(c.end * 1000),
      });
      chains += 1;
    }
  }, { maxPages: 20 });
  logger.info({ userId: args.userId, chains }, "faction chains synced");
  return { records: chains, stopReason: "history_boundary_reached" };
};

/** Organized crimes (OC 2.0) with participants and rewards. */
export const syncOrganizedCrimes: SyncHandler = async (args) => {
  const ctx = getWorkerContext();
  const factionId = await resolveUserFactionId(ctx.db, args.userId);
  if (factionId === null) return { records: 0 };
  let crimes = 0;
  await args.torn.iterateFactionOrganizedCrimes(async (page) => {
    throwIfAborted(args.signal);
    for (const c of page) {
      await upsertOrganizedCrime(ctx.db, args.userId, {
        factionId,
        ocId: c.id,
        name: c.name,
        difficulty: c.difficulty ?? null,
        status: c.status,
        createdAt: c.created_at ? new Date(c.created_at * 1000) : null,
        planningAt: c.planning_at ? new Date(c.planning_at * 1000) : null,
        executedAt: c.executed_at ? new Date(c.executed_at * 1000) : null,
        readyAt: c.ready_at ? new Date(c.ready_at * 1000) : null,
        expiredAt: c.expired_at ? new Date(c.expired_at * 1000) : null,
        rewards: (c.rewards ?? null) as never,
        slots: (c.slots ?? null) as never,
      });
      crimes += 1;
    }
  }, { maxPages: 20 });
  logger.info({ userId: args.userId, crimes }, "organized crimes synced");
  return { records: crimes, stopReason: "history_boundary_reached" };
};

/* -------------------------------------------------------------------------- */
/* Registry                                                                   */
/* -------------------------------------------------------------------------- */

export const SYNC_HANDLERS: Record<SyncResource, SyncHandler> = {
  profile: syncProfile,
  bars: syncBars,
  personal_stats: syncPersonalStats,
  networth: syncNetworth,
  drugs: syncDrugLogs,
  travel: syncTravelLogs,
  rehab: syncRehabLogs,
  money_logs: syncMoneyLogs,
  events: syncEvents,
  attacks: syncAttacks,
  faction: syncFaction,
  ranked_wars: syncRankedWars,
  chains: syncChains,
  organized_crimes: syncOrganizedCrimes,
  faction_basic: syncFactionBasic,
  torn_catalog: syncTornCatalog,
  money: syncMoney,
  education: syncEducation,
};
