/**
 * Market Intelligence (2.14.1) price-collection engine.
 *
 * Records forward-only daily observations of Torn's reported item market
 * prices from the SAME payload the catalog sync already fetched
 * (`torn/items?cat=All`): zero marginal Torn API calls and a snapshot can
 * never diverge from the catalog price it snapshots.
 *
 * Cadence + honesty rules (docs/TRADING.md §7):
 * - Source quality: Torn reports one headline `market_price` per item on a
 *   daily recalculation cycle (formula undocumented by Torn; observed here
 *   as reported). Sub-daily re-observation would mostly re-read the same
 *   value, so the engine stores AT MOST ONE observation per item per UTC
 *   day — the first catalog sync of the day that sees a positive price.
 *   `observedAt` is that sync's real timestamp, never a bucket midnight.
 * - Only positive prices are observations. Torn's 0 (and a missing/null
 *   market price) means "no market price reported" — it never becomes a
 *   $0 point. Items without a positive price have a GAP, not a zero.
 * - Idempotency: the ≤1/day guarantee is enforced by the DATABASE
 *   (`@@unique([itemId, observedDay])` + `skipDuplicates`), independent of
 *   worker topology or concurrency — concurrent writers cannot duplicate a
 *   day. The in-engine day-window read is an optimization that avoids
 *   emitting already-covered rows in the sequential common case; retries,
 *   manual syncs and multi-user catalog storms converge on one row per
 *   item-day regardless. Re-running with the same inputs inserts nothing.
 * - Failure isolation: callers wrap this in try/catch — a snapshot failure
 *   must never fail the catalog sync that carries the payload.
 */

import type { CatalogEntry, PrismaClientType } from "@tornscope/database";

/** Provenance recorded on every 2.14.1 snapshot row. A future source (e.g.
 *  Torn's itemhistory daily averages) must use its own source value so
 *  series never silently mix. */
export const PRICE_SNAPSHOT_SOURCE = "torn_items_market_price";
export const PRICE_SNAPSHOT_QUALITY_OBSERVED = "observed";

export interface PriceSnapshotRow {
  itemId: number;
  price: bigint;
  observedAt: Date;
  /** UTC date of observedAt — the DB uniqueness key with itemId. */
  observedDay: Date;
  source: string;
  quality: string;
  /** 2.18.0: circulation observed in the same /torn/items payload (nullable). */
  circulation?: bigint | null;
}

export interface RecordPriceSnapshotsResult {
  /** Rows actually inserted by this call. */
  inserted: number;
  /** Positive-price entries skipped because today already has a row. */
  skippedAlreadyObservedToday: number;
  /** Entries with no positive price — no observation possible. */
  skippedNoPositivePrice: number;
}

/** Minimal structural DB surface (the real Prisma client satisfies it). */
export interface PriceSnapshotDb {
  tornItemPriceSnapshot: {
    findMany(args: {
      where: { observedAt: { gte: Date; lt: Date }; itemId: { in: number[] } };
      select: { itemId: true };
    }): Promise<Array<{ itemId: number }>>;
    createMany(args: { data: PriceSnapshotRow[]; skipDuplicates: true }): Promise<{ count: number }>;
  };
}

/**
 * 2.15.2 writer integrity: parse one raw Torn `value.market_price` into a
 * storable catalog price. Semantics are explicit and total (never throws):
 * - positive finite integer within safe-integer range → BigInt(value)
 * - 0, negative, non-integer float, non-finite, beyond safe range,
 *   non-number, null/undefined → null ("no usable price")
 * Null is preserved by the catalog upsert (COALESCE) and skipped by the
 * snapshot selector, so a 0/malformed reading can never wipe a stored
 * price or abort the whole catalog sync the way `BigInt(12.5)` would.
 * No silent rounding: fractional values are rejected, not truncated.
 */
export function parseCatalogMarketPrice(raw: unknown): bigint | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw)) return null;
  if (raw <= 0 || raw > Number.MAX_SAFE_INTEGER) return null;
  return BigInt(raw);
}

/**
 * 2.18.0: parse Torn's reported `circulation` (real integer count of items
 * in circulation). Unlike price, 0 is a legitimate observation (an item
 * nobody holds); negative, fractional, non-finite or oversized values are
 * treated as unknown (null), never clamped or guessed.
 */
export function parseCatalogCirculation(raw: unknown): bigint | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw)) return null;
  if (raw < 0 || raw > Number.MAX_SAFE_INTEGER) return null;
  return BigInt(raw);
}

/**
 * AUD-47 (2.17.0) write-side sanity band: a new catalog price STRICTLY
 * more than 10× or STRICTLY less than 0.1× the stored catalog price is
 * treated as a glitch READING for catalog purposes. Exactly 10× / 0.1×
 * still writes. No stored price (first price ever, or stored null/0)
 * can never be an outlier.
 */
export const CATALOG_PRICE_OUTLIER_FACTOR = 10n;

/** True when `newPrice` is outside the 10× band around `storedPrice`. */
export function isCatalogPriceOutlier(
  newPrice: bigint | null,
  storedPrice: bigint | null | undefined
): boolean {
  if (newPrice == null || newPrice <= 0n) return false;
  if (storedPrice == null || storedPrice <= 0n) return false;
  return newPrice > storedPrice * CATALOG_PRICE_OUTLIER_FACTOR || newPrice * CATALOG_PRICE_OUTLIER_FACTOR < storedPrice;
}

/** Within-band check between two positive prices (either direction). */
function withinOutlierBand(a: bigint, b: bigint): boolean {
  return a > 0n && b > 0n && a <= b * CATALOG_PRICE_OUTLIER_FACTOR && b <= a * CATALOG_PRICE_OUTLIER_FACTOR;
}

/**
 * AUD-47 (2.17.0): catalog-entry sanity pass over one sync payload.
 * Outlier readings (see isCatalogPriceOutlier) become `marketPrice:
 * null` — "unknown" for the catalog upsert, whose COALESCE then
 * preserves the stored price. The INPUT entries are never mutated:
 * snapshot recording must keep using the raw entries (evidence
 * integrity — a rejected-for-catalog day is still recorded raw, and
 * the read-side outlier cleaning decides what statistics use).
 *
 * Regime recovery (one daily cycle late, by design): a genuine >10×
 * regime jump is held on its first day, but that day's snapshot records
 * the jump raw. The caller passes the latest PRE-TODAY snapshot price
 * per item as `corroboratingPrices`; when it corroborates the
 * candidate (within the same 10× band) the new price writes through.
 * Requiring a previous-day snapshot means a same-day glitch reading
 * corroborated only by itself is still held for the whole day, while
 * a sustained regime is accepted from the next day's sync onward.
 */
export function applyCatalogPriceSanity(
  entries: readonly CatalogEntry[],
  storedPrices: ReadonlyMap<number, bigint>,
  corroboratingPrices?: ReadonlyMap<number, bigint>
): CatalogEntry[] {
  return entries.map((entry) => {
    if (!isCatalogPriceOutlier(entry.marketPrice, storedPrices.get(entry.itemId))) return entry;
    const corroborating = corroboratingPrices?.get(entry.itemId);
    if (corroborating !== undefined && withinOutlierBand(entry.marketPrice!, corroborating)) return entry;
    return { ...entry, marketPrice: null };
  });
}

/** UTC start of the day containing `d` — the dedupe window boundary. */
export function utcDayStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** UTC start of the NEXT day — the exclusive upper bound of `d`'s day window. */
export function utcDayEnd(d: Date): Date {
  return new Date(utcDayStart(d).getTime() + 86_400_000);
}

/**
 * AUD-47/C-15: the "today" window is [dayStart, dayEnd) — UPPER-bounded.
 * Without `lt`, a future-dated row (clock skew, manual backfill, buggy
 * writer) counts as "already observed today" and suppresses today's real
 * observation for that item (and makes the early trigger believe today is
 * covered). Future rows stay in the table; they just never claim a past or
 * current day. Idempotence is unchanged: (itemId, observedDay) unique.
 */
export function utcDayWindow(d: Date): { gte: Date; lt: Date } {
  return { gte: utcDayStart(d), lt: utcDayEnd(d) };
}

/**
 * Pure row selector: positive-price entries not already observed today
 * become snapshot rows at `observedAt`. Duplicate itemIds within one
 * payload keep the first POSITIVE price (a leading 0/null duplicate never
 * suppresses a later positive one); payloads are unique by itemId in
 * practice — this keeps the function total and deterministic regardless.
 */
export function selectPriceSnapshotRows(
  entries: readonly CatalogEntry[],
  observedAt: Date,
  alreadyObservedToday: ReadonlySet<number>
): PriceSnapshotRow[] {
  const rows: PriceSnapshotRow[] = [];
  const seenPositive = new Set<number>();
  for (const entry of entries) {
    if (entry.marketPrice == null || entry.marketPrice <= 0n) continue;
    if (seenPositive.has(entry.itemId)) continue;
    seenPositive.add(entry.itemId);
    if (alreadyObservedToday.has(entry.itemId)) continue;
    rows.push({
      itemId: entry.itemId,
      price: entry.marketPrice,
      observedAt,
      observedDay: utcDayStart(observedAt),
      source: PRICE_SNAPSHOT_SOURCE,
      quality: PRICE_SNAPSHOT_QUALITY_OBSERVED,
      circulation: entry.circulation ?? null,
    });
  }
  return rows;
}

/**
 * Record today's observations for one catalog payload. Bulk reads (one
 * day-window query) + bulk writes (400-row chunks, mirroring the catalog
 * upsert) — never per-item queries.
 */
export async function recordCatalogPriceSnapshots(
  db: PriceSnapshotDb | PrismaClientType,
  entries: readonly CatalogEntry[],
  observedAt: Date
): Promise<RecordPriceSnapshotsResult> {
  const positiveIds = [...new Set(entries.filter((e) => e.marketPrice != null && e.marketPrice > 0n).map((e) => e.itemId))];

  const alreadyRows =
    positiveIds.length === 0
      ? []
      : await db.tornItemPriceSnapshot.findMany({
          // AUD-47/C-15: upper-bounded window — future rows never block today.
          where: { observedAt: utcDayWindow(observedAt), itemId: { in: positiveIds } },
          select: { itemId: true },
        });
  const alreadyObservedToday = new Set(alreadyRows.map((r) => r.itemId));

  const rows = selectPriceSnapshotRows(entries, observedAt, alreadyObservedToday);

  let inserted = 0;
  const chunkSize = 400;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const result = await db.tornItemPriceSnapshot.createMany({ data: chunk, skipDuplicates: true });
    inserted += result.count;
  }

  const distinctItems = new Set(entries.map((e) => e.itemId)).size;
  return {
    inserted,
    skippedAlreadyObservedToday: positiveIds.filter((id) => alreadyObservedToday.has(id)).length,
    skippedNoPositivePrice: distinctItems - positiveIds.length,
  };
}
