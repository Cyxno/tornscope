# Trading Intelligence (2.18.0) — formulas, provenance and semantics

Builds directly on [TRADING.md](TRADING.md) §9 (Deal Finder) and §7–8 (Market
Intelligence). The v1 Deal Finder contract, hard gates, alert evaluator,
`SavedDeal` plans and journal replay rules are unchanged; everything here is
additive.

## 1. Data sources (never mixed)

| Value | Source | Storage | Meaning |
|---|---|---|---|
| Current catalog price | `/torn/items?cat=All` (`value.market_price`) | `TornItemCatalog.marketPrice` | Torn's latest reported headline price |
| Daily price observation | same payload, ≤1/item/UTC day | `TornItemPriceSnapshot.price` | Torn's reported `market_price` at `observedAt`, never a sale |
| Observed circulation | same payload (`circulation`) | `TornItemCatalog.circulation`, `TornItemPriceSnapshot.circulation` | Real Torn-reported item count; 0 is a real observation, null is unknown |
| Realized/unrealized journal | user-entered ledger | `TradingTransaction` / `TradingPosition` | Sole source of truth for personal holdings |

No sales volume, order book, executable price or liquidity multiplier is
invented. Missing observations are `null`/absent, never 0.

## 2. Hard gates (unchanged)

Before any intelligence is computed, an item must have: positive current
catalog price, ≥7 distinct UTC observation days in the exact trailing 30 days,
a 30-day median reference, and a latest observation ≤48 hours old (with
impossible future points discarded beyond the 300 s tolerance). Failing items
never appear in opportunity lists; their reasons remain visible in Item
Analysis.

## 3. Deterministic economics

`calculateOpportunityEconomics` (`packages/analytics/src/trading-intelligence.ts`)
calls the single `calculateDeal` BigInt implementation in `@tornscope/shared`:

- `grossBuy = buyPrice × quantity` where `buyPrice` = current catalog price.
- `grossSell = expectedSellPrice × quantity`, where `expectedSellPrice` is one
  of: `median_30d` (30-day median of observations), `conservative_quartile_30d`
  (p25 of ≥4 observed prices, falling back to `median_30d`), or
  `latest_observed`.
- `saleFee = floor(grossSell × feeBps / 10000)` (house rounding convention;
  Torn's rounding is undocumented). Fee presets are source-dated assumptions
  from `DEAL_FEE_PRESETS` and are always user-overridable.
- `netProfit = grossSell − grossBuy − saleFee − otherCosts`,
  `netPct = roiPct = net / grossBuy × 100` (2dp), plus exact
  `breakEvenSellPrice`.
- Amounts outside `Number.MAX_SAFE_INTEGER` return `null` — never rounded
  money. Provenance is always `"estimated"`.

## 4. Explainable 2.18.0 score (0–100)

`scoreOpportunityIntelligence` returns `score`, `scoreCap` and 8 itemised
factors whose `evidence` strings carry the exact inputs and formula bands:

| Factor | Max | Definition |
|---|---:|---|
| `netProfit` | 20 | Banded theoretical net profit for the chosen quantity: >$0→4, ≥$1k→8, ≥$10k→12, ≥$100k→16, ≥$1M→20, else 0 |
| `roi` | 20 | `clamp(roiPct / 25 × 20, 20)` — 25% ROI earns full points |
| `priceStability` | 12 | 30d CV bands: ≤0.10→12, ≤0.20→9, ≤0.30→6, ≤0.50→3, else 0 |
| `volatilityTrend` | 8 | 8 when 7d CV ≤ 30d CV; otherwise scaled down by the relative increase; 0 when <2 points in either window |
| `observationCoverage` | 12 | `distinctDays30d / 30 × 12` |
| `liquidityEvidence` | 12 | Observation-evidence tier: strong→12, moderate→8, limited→3, unknown→0; real circulation of 0 forces `unknown` |
| `sellingActivity` | 6 | `saleDaysObserved30d / 30 × 6` from real `itemhistory` sale days; **0 with explicit reason** when no sale observations exist |
| `freshness` | 10 | ≤24h→10, ≤48h→5, else 0 |

**Integrity caps (applied after the raw factor sum, visible as `scoreCap`):**
30d distinct-day coverage <25% → 39; 25–<50% → 59; ≥50% → 100. A current price
outside 3× / 1/3× the 30-day median is flagged as `current_price_outlier_vs_30d_median`
and caps the score at 59. Score is `null` when hard gates fail. The score is a
ranking aid — **never a probability of profit**.

Three axes stay separate and never merge: Opportunity Score (v1 and v2 are
both returned), Data Confidence (from `summarizeDealObservations`) and
Liquidity Confidence (`liquidityEvidence.tier`).

## 5. Data quality & freshness

`assessDataQuality` grades evidence independently of attractiveness:
`insufficient` (any hard gate fails), `low` (coverage <15/30 days, age >24h, or
outlier), `medium` (coverage <22/30 days or 30d CV >0.3), `high` (otherwise).
Every grade carries machine-readable `qualityReasons`. `classifyFreshness`
reports `fresh` (≤24h), `aging` (≤48h), `stale` (>48h) or `unknown`.

## 6. API and UI

- `GET /api/trading/intelligence/dashboard` — top by score / ROI / net profit,
  observed 7-day activity, watchlist opportunities, enabled target summary,
  portfolio exposure (overlapping known cost basis and estimated market value),
  quality distribution and explicit assumption/limitation disclosures.
- `GET /api/trading/deals/opportunities` — additive `intelligence` per row plus
  `minNetProfit`, `minRoiPct`, `channel`, `quantity`, `feeBps`,
  `sellPriceBasis`, `sort=roi|netProfit`.
- `GET /api/trading/items/:itemId/analysis` — additive `intelligence` block.
- Trading hub **Intelligence** tab (`IntelligenceDashboardPanel`) and
  expandable factor breakdown in Deal Finder Opportunities.

## 7. Migration 43

`20261224120000_trading_intelligence_circulation` adds nullable
`circulation BIGINT` to `TornItemCatalog` and `TornItemPriceSnapshot` —
metadata-only expand-only change (ADR-0001), no row rewrite, no new Torn
requests. Documented in `docs/DATABASE-MIGRATIONS.md`.
