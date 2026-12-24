# TornScope 2.18.0 — Trading Intelligence Foundation

2.18.0 finishes the Trading Intelligence layer introduced as a partial draft on
`feat/2.18.x-trading-intelligence`. It turns the Deal Finder observation scanner
into an explainable opportunity engine with deterministic economics, data-quality
and freshness disclosures, real Torn-reported circulation, a dedicated
Intelligence tab in the Trading hub, and an Intelligence dashboard API.

**Upgrading:** pull the updated images, run the one-shot `migrate` service
(migration 43 is expand-only and adds two nullable `circulation` columns), then
start api/worker/web. No new environment variables, no backfill, no change to
journal/replay semantics, no new Torn API requests. Application-only rollback
(ADR-0001): older code ignores the new columns.

## What changed

### Real circulation data (zero extra Torn calls)

Torn's public `/torn/items?cat=All` payload (already fetched by the daily
`torn_catalog` sync) reports an integer `circulation` per item. 2.18.0 parses it
defensively (`parseCatalogCirculation`: non-negative safe integers including 0;
junk → `null`) and stores it in `TornItemCatalog.circulation` and
`TornItemPriceSnapshot.circulation`. Migration
`20261224120000_trading_intelligence_circulation` is additive and nullable;
`upsertCatalogEntries` preserves stored circulation via `COALESCE` when a sync
omits it. Unknown circulation stays `null` — never 0.

### Deterministic opportunity economics & explainable scoring

- `packages/analytics/src/trading-intelligence.ts` (pure, no I/O):
  - `calculateOpportunityEconomics` uses the single existing `calculateDeal`
    BigInt implementation: gross buy/sell, floor sale fee, other costs, exact
    net profit, net/ROI %, break-even sell price and capital required for any
    quantity and sale channel. Out-of-safe-range magnitudes return `null`,
    never rounded money.
  - `expectedSalePriceFromPoints` supports the observed 30-day median, a
    conservative lower-quartile of observed prices, or the latest observation —
    every basis is labelled as an assumption, never a promised fill price.
  - `scoreOpportunityIntelligence` produces an 8-factor, 0–100 score whose
    factors each carry exact numeric evidence (net profit, ROI, 30d CV price
    stability, 7d-vs-30d volatility change, distinct-day coverage,
    observation-based liquidity evidence, real sale-day activity, freshness).
    Coverage caps (39 thin / 59 partial / 100 uncapped) and an explicit
    low-quality/outlier cap (59) remain visible as `scoreCap`.
  - `assessDataQuality`, `classifyFreshness`, `classifyPriceOutlier` grade the
    evidence separately from score; insufficient/stale items are hard-gated out.
  - No sales volume, estimated liquidity or market-wide activity is invented:
    selling-activity factor is 0 with an explanatory reason until real
    `itemhistory` sale observations exist (2.18.1).
- The existing v1 Deal Finder fields and `opportunityScore` remain unchanged;
  the `intelligence` block on `DealEvaluationView` and `DealItemAnalysis` is
  strictly additive. Existing watchlist opportunity alerts are unaffected.

### API

- `GET /api/trading/intelligence/dashboard?channel=&quantity=&feeBps=&sellPriceBasis=`
  — top opportunities by explainable score, potential ROI and potential net
  profit; observed 7-day market activity; watchlist opportunities; enabled target
  satisfaction; portfolio exposure overlapping gated opportunities; quality
  distribution and explicit assumption/freshness disclosures.
- `GET /api/trading/deals/opportunities` gains `minNetProfit`, `minRoiPct`,
  `channel`, `quantity`, `feeBps`, `sellPriceBasis`, `sort=roi|netProfit` and
  the additive `intelligence` block per row.
- All routes remain session-authenticated, user-scoped and Zod-validated.

### Frontend (Trading hub)

- New **Intelligence** tab with assumption controls (sale channel, quantity,
  expected sale price basis), loading/error/empty states and
  `IntelligenceDashboardPanel`: leaderboards, observed market activity,
  watchlist opportunities, target/exposure summary, data disclosures and an
  expandable factor breakdown with exact evidence.
- Deal Finder Opportunities gains minimum net profit / ROI filters, v1/v2
  score columns, extra sort options and a per-item expandable score breakdown
  showing factors, economics, liquidity evidence, freshness and quality reasons.
- Paper/Ink themes, responsive tables and existing Editorial Financial
  Intelligence components are preserved.

### Testing

- `packages/analytics/tests/trading-intelligence.test.ts` (13 unit tests):
  economics, fee/quantity/break-even, safe-integer overflow, sale-price bases,
  data quality, freshness, outlier detection, score determinism, factor caps,
  provenance and absent sale activity.
- `apps/api/tests/trading-intelligence.test.ts` (real PostgreSQL): circulation
  persistence and COALESCE upsert, opportunity enrichment, v2 filters/sorts,
  item-analysis enrichment, dashboard aggregation and profile isolation,
  deterministic option handling, HTTP route validation/guest isolation.
- `apps/worker/tests/price-snapshots.test.ts`: `parseCatalogCirculation` and
  circulation passthrough into snapshot rows.
- `packages/database/tests/migration-safety.test.ts` now includes migration 43
  in the pending expand-only inventory.

## Known limitations

- Circulation is a Torn-reported count, not a sales volume. Liquidity evidence
  is still observation-density/circulation based until 2.18.1 collects real
  `itemhistory` sale days.
- Expected sale prices (median / lower quartile / latest observed) are
  assumptions: Torn publishes no executable order-book history through the
  endpoints used here.
- Fee presets remain source-dated assumptions (Torn publishes no fee schedule);
  every figure displays its fee assumption and supports user overrides.
- History remains forward-only from the first collection sync; empty
  opportunity lists are the correct honest state while coverage builds.

See `docs/TRADING-INTELLIGENCE.md` for formulas, definitions and semantics.
