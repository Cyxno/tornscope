import {
  TtlMap,
  periodLabel,
  resolveDateRange,
  worstConfidence,
  type DataConfidenceMeta,
  type DateRangeInput,
  type PersonalRecordsResponse,
  type SyncResource,
} from "@tornscope/shared";
import { buildPersonalRecords } from "@tornscope/analytics";
import { gatherRecordsFacts, getPrismaClient } from "@tornscope/database";
import { loadAvailabilityContext } from "./availability.js";
import { resourceConfidence } from "./confidence.js";

/**
 * Personal Records service (C-02). All-time records are computed over the
 * full stored history by `gatherRecordsFacts` (see Decision 3 in the
 * implementation plan: the legacy 92d Economy gather is fixed separately
 * for its own records fields; this surface never reuses bounded gathers
 * for all-time claims). Period records reuse the same definitions over
 * the requested range. Cached briefly per (user, RESOLVED range) with
 * single-flight between concurrent cold misses; invalidation sweeps every
 * cached range key for the user (review M8/M9).
 */

const CACHE_TTL_MS = 300_000;
const cache = new TtlMap<PersonalRecordsResponse>({ ttlMs: CACHE_TTL_MS });
const inflight = new Map<string, Promise<PersonalRecordsResponse>>();
const keysByUser = new Map<string, Set<string>>();

async function buildPersonalRecordsResponse(
  userId: string,
  range: { from: number; to: number },
  label: string,
): Promise<PersonalRecordsResponse> {
  const db = getPrismaClient();
  const now = Math.floor(Date.now() / 1000);
  const period = { from: range.from, to: range.to, label };
  const facts = await gatherRecordsFacts(db, userId, now, period);
  const records = buildPersonalRecords(facts);

  const ctx = await loadAvailabilityContext(userId);
  const moneyConf = resourceConfidence(ctx, "money_logs" as SyncResource, {
    range: records.financialWindow.from !== null && records.financialWindow.to !== null
      ? { from: records.financialWindow.from, to: records.financialWindow.to }
      : undefined,
  });
  const networthConf = resourceConfidence(ctx, "networth" as SyncResource);
  const drugsConf = resourceConfidence(ctx, "drugs" as SyncResource, {
    range: records.streaks.window.from !== null && records.streaks.window.to !== null
      ? { from: records.streaks.window.from, to: records.streaks.window.to }
      : undefined,
  });
  // Training records derive from bars+stats coverage — include bars so a
  // stale bars feed cannot badge the section complete (review L7).
  const barsConf = resourceConfidence(ctx, "bars" as SyncResource);
  const confidence: DataConfidenceMeta = worstConfidence([moneyConf, networthConf, drugsConf, barsConf]) ?? moneyConf;

  return {
    generatedAt: now,
    financialWindow: records.financialWindow,
    financial: records.financial,
    periodFinancial: records.periodFinancial,
    training: records.training,
    streaks: records.streaks,
    tornHighWaters: records.tornHighWaters,
    confidence,
  };
}

export async function getPersonalRecords(userId: string, rangeInput: DateRangeInput): Promise<PersonalRecordsResponse> {
  const range = resolveDateRange(rangeInput);
  const label = periodLabel(rangeInput.preset);
  const key = `${userId}:${range.from}:${range.to}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const pending = inflight.get(key);
  if (pending) return pending;
  const promise = buildPersonalRecordsResponse(userId, range, label)
    .then((response) => {
      cache.set(key, response);
      let set = keysByUser.get(userId);
      if (!set) {
        set = new Set();
        keysByUser.set(userId, set);
      }
      set.add(key);
      return response;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

/** Invalidate every cached range for a user (review M9: keys are per-range). */
export function invalidateRecordsCache(userId: string): void {
  const set = keysByUser.get(userId);
  if (set) {
    for (const key of set) cache.delete(key);
    set.clear();
  }
}
