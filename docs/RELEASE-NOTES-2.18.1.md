# TornScope 2.18.1 — Market Intelligence Expansion

2.18.1 adds real, opt-in sale observations from Torn's public
`/market/{id}/itemhistory` (marked **Unstable** by Torn) and exposes
window-bounded market analytics with explicit coverage, freshness and
definitions. Catalog-price observations and sale observations stay in separate
tables, sources and statistics — they are never mixed.

**Upgrading:** pull the updated images, run the one-shot `migrate` service
(migration 44 is expand-only: one new table + indexes), then start
api/worker/web. No new environment variables, no backfill, no automatic
Torn polling. Application-only rollback (ADR-0001).

## What changed

### Expand-only migration 44

`20261225120000_market_sale_observations` creates `TornItemSaleObservation`
with `itemId`, `observedDay` (UTC date), `observedAt`, nullable `salePrice`,
nullable `circulation`, `source`, `quality`, `createdAt`, unique
`(itemId, observedDay, source)` and two supporting indexes. No existing row,
table, constraint or index is altered. `salePrice = NULL` is an explicit
**no-sales-that-day** observation from Torn, never a $0 sale and never missing
data. First observation for a day wins (`skipDuplicates`); stored history is
never silently rewritten.

### Bounded, opt-in collection

- `POST /api/trading/market/collect-sale-history` accepts 1–5 catalog item IDs
  (plus optional `from`/`to` unix-second bounds) and calls
  `/market/{id}/itemhistory` through the user's server-side stored key —
  credentials are never returned or logged.
- **Zero scheduled Torn calls**: no background polling, no worker sync addition.
- Rate limit: 6 collection calls / 10 min / user (worst case 30 item requests
  / 10 min / user, far below Torn's ~100 req/min cap); 24h per-item cache;
  per-item single-flight; per-item error isolation on the Unstable endpoint
  (failures never overwrite stored observations).
- Multiple same-day entries average the positive prices; an all-null day stays
  an explicit no-sale observation. Junk, pre-2010 and >1-day-future timestamps
  are ignored.

### Pure market analytics (`packages/analytics/src/market-intelligence.ts`)

- Exact UTC window bounds for `7d`, `30d`, `90d`, `180d`, with an explicit
  `supported` flag and `unsupportedReason` (history must reach the window
  start and meet the minimum distinct-day gate: 3 / 7 / 14 / 21 days).
  Unsupported windows are never extrapolated or zero-filled.
- `buildCategoryHeatmap`: per-type observed sale-day density (observation
  rate, **not** sales volume), median observed sale price, and median 7d
  catalog-price change — with exact evidence strings.
- `buildMarketTrends`: day-by-day medians of observed sale prices AND catalog
  prices, strictly separate, plus a 7d-vs-prior-7d sale-median change.
- `buildMarketLiquidity`: real sale days, explicit no-sale days, real Torn
  circulation, average/last observed sale price, and `inferredDaysToSell`
  (`observed days ÷ sale days`) explicitly graded `estimate`, never a
  predicted fill time.
- `buildMarketAnomalies`: misleading catalog prices (>3× divergence from the
  observed sale median), sale-price spikes/drops (>2× / ≤0.5×) and real
  circulation changes (≥1.5× / ≤0.5×), each with exact numeric evidence.
- `assessSaleCoverage` / `classifyFreshness` keep freshness (`fresh ≤24h`,
  `aging ≤48h`, `stale`) and provenance (`observed`) visible on every response.

### API

- `GET /api/trading/market/heatmap?window=30d`
- `GET /api/trading/market/trends?window=30d`
- `GET /api/trading/market/liquidity?window=30d&items=50`
- `GET /api/trading/market/anomalies?window=30d`
- `POST /api/trading/market/collect-sale-history` (Zod-validated, rate-limited)
- Additive `liquidityEvidence.saleDaysObserved30d` on the 2.18.0 intelligence
  DTO; the 2.18.0 `sellingActivity` score factor and item score breakdown now
  use real observed sale days once collected, with source provenance listing
  `market_itemhistory_daily_average`. Without collection the factor stays 0
  with an explicit reason — no invented sales activity.

### UI

The Trading **Market** tab gains a Market Intelligence Expansion panel with a
`7d / 30d / 90d / 180d` window selector, coverage/freshness KPI banners,
supported/unsupported warnings, an opt-in collection input for ≤5 catalog IDs,
category heatmap, separate sale/catalog trends, observed liquidity, anomalies
with misleading-price flags, and the full definitions/provenance disclosure.

### Testing

- `packages/analytics/tests/market-intelligence.test.ts`: exact window bounds,
  coverage gates, explicit no-sale days, separate series, determinism,
  liquidity estimates and anomaly flags.
- `apps/api/tests/market-intelligence.test.ts`: day aggregation, bounded
  collection with 24h cache and per-item failure isolation, 6 calls/10min rate
  limit, 404 on unknown catalog IDs, all four HTTP endpoints with Zod
  validation, Deal Finder selling-activity integration, and query timing.
- `packages/database/tests/migration-safety.test.ts`: migration 44 static pin.

## Known limitations

- Torn marks `/market/{id}/itemhistory` **Unstable**: individual item failures
  are isolated and disclosed; the endpoint can change without notice.
- Torn publishes no per-item sales volume, order book or executable price.
  `activityDensityPct` and `inferredDaysToSell` are observation-based
  estimates, not volumes or fill-time guarantees.
- History is forward-only from the first explicit collection; most windows
  legitimately report `unsupported` until observations span the window start.

See `docs/TRADING-INTELLIGENCE.md` §8 for definitions and semantics.
