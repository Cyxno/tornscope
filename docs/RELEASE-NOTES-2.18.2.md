# TornScope 2.18.2 — Portfolio Intelligence

2.18.2 adds a read-only Portfolio Intelligence layer over the existing
authoritative transaction journal and positions. There is **no new migration**
and no change to accounting: the journal remains the sole source of truth,
positions remain its replay, unknown cost basis stays unknown, and every
market valuation is labelled `estimated`.

**Upgrading:** no database migration; pull the updated images and restart
api/worker/web. No new environment variables. Application-only rollback.

> **Corrected in 2.18.5:** the original HHI/allocation denominator mixed fresh
> market values with historical cost bases (HHI could exceed 1), cash amounts
> of `null` were treated as `$0`, the journal query kept the *oldest* 2000
> transactions instead of the newest, and `allocationChanges` backfilled
> today's category labels onto past checkpoints. See
> [RELEASE-NOTES-2.18.5.md](RELEASE-NOTES-2.18.5.md).

## What changed

### Pure analytics (`packages/analytics/src/portfolio-intelligence.ts`)

- **Performance:** known invested cost, estimated market value, unrealized
  and realized P&L (with `realizedPnlComplete`), total return, ROI, weighted
  average holding days (informative estimate), and a bounded as-of equity
  curve (`≤27` checkpoints) over `30d / 90d / 180d / all`.
- **Strict no look-ahead:** `replayPortfolioAsOf` replays only journal entries
  and price observations at or before each checkpoint's `asOfSec`; no future
  transaction, catalog price or snapshot can influence an earlier point. A
  checkpoint with no fresh (`≤48h`) price reports `marketValue: null` — never
  `$0`. Coverage percentage is disclosed on every curve point.
- **Capital allocation:** journal-reconstructed cash (`cashBalance`,
  `cashComplete`), invested capital, total capital, concentration HHI,
  category distribution, top-10 item exposure, and explicit historical
  category/cash allocation checkpoints. Item deposits, withdrawals and
  adjustments are asset conversions, **never** cash movements or losses.
  Cash becomes incomplete (null) when a priced buy/sell has no unit price.
- **Investment analysis:** best/worst performers by unrealized %,
  underperformers, long-held positions, and an explicitly `inferred`
  opportunity-cost comparison against gated opportunity ROI (never a
  recommendation).
- **Informational risk flags with exact evidence:** concentration (share
  ≥25% or HHI ≥0.25), low observed liquidity (<3 sale days/30d), large
  unrealized loss (≤−30%), unknown basis, stale valuation (>48h/no price),
  and tied-up capital.

### API & UI

- `GET /api/trading/portfolio/intelligence?window=30d|90d|180d|all` (default
  `90d`), Zod-validated and strictly user-scoped.
- New **Portfolio intelligence** section in the Trading Portfolio tab with a
  window selector, KPIs, allocation/equity tables, investment analysis, risk
  flags and full provenance disclosures; refreshes after journal edits.

### Testing

- `packages/analytics/tests/portfolio-intelligence.test.ts`: determinism,
  bounded checkpoints, strict no-look-ahead (future transaction and future
  price ignored), cash-flow isolation from asset conversions, unknown basis
  and incomplete realized P&L, stale valuation, large loss, concentration/HHI
  and inferred opportunity cost.
- `apps/api/tests/portfolio-intelligence.test.ts`: DB-backed replay,
  unknown-basis sale and unpriced item deposit, profile isolation, HTTP
  window validation/disclosures, and a 500-transaction rebuild timing test.

## Known limitations

- Historical checkpoints use recorded `TornItemPriceSnapshot` observations
  (which begin at the first engine run); missing or stale prices leave
  `marketValue` null and reduce `coveragePct`, never zero-filled.
- Holding periods and opportunity-cost comparisons are informative
  estimates/inferences, not tax, trading or investment advice.
- Risk flags are informational descriptions of observed evidence, not
  predictions of liquidity or future returns.
