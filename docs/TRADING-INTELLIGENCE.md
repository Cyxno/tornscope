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

## 8. Market Intelligence Expansion (2.18.1)

**Sources (never mixed).** `TornItemSaleObservation` stores real daily average
sale prices from Torn's public `/market/{id}/itemhistory` (Unstable) with
`source = "market_itemhistory_daily_average"`. `TornItemPriceSnapshot` keeps
Torn's reported `market_price` from `/torn/items?cat=All`. A `NULL` `salePrice`
is an explicit no-sales-that-day observation, never `$0` and never missing.

**Collection discipline.** Opt-in user action only (`POST
/api/trading/market/collect-sale-history`), ≤5 catalog IDs per call, 6 calls /
10 min / user, 24h per-item cache, per-item single-flight, server-side stored
key only, isolated per-item errors, `skipDuplicates` (first observation wins).
Zero scheduled Torn requests.

**Windows & coverage.** Exact UTC trailing `7d / 30d / 90d / 180d`. A window
is `supported` only when observations reach back to its start (≤2d slack) and
distinct observed days ≥ 3 / 7 / 14 / 21 respectively. Otherwise
`unsupportedReason` is returned verbatim; nothing is extrapolated or
zero-filled. Freshness: `fresh ≤24h`, `aging ≤48h`, `stale >48h`.

**Definitions.**

| Metric | Formula | Provenance |
|---|---|---|
| `activityDensityPct` | `observed sale days ÷ (items × window days) × 100` (observation density, **not** sales volume) | `observed` |
| `medianSalePrice` | Median of non-null observed daily sale averages in the cell/day | `observed` |
| `change7dSalePct` | Median of last-7d daily sale medians vs prior-7d, % change | `observed` |
| `change7dCatalogPct` | First vs last observed catalog-price median in window, % change | `observed` |
| `inferredDaysToSell` | `observed days ÷ sale days` (requires ≥3 sale days) | `estimate` |
| `misleading_catalog_price` | `catalog market_price / median observed sale price ≥ 3` or `≤ 1/3` (≥3 sale days) | anomaly flag with exact evidence |
| `sale_price_spike` / `sale_price_drop` | Daily sale average `≥2×` / `≤0.5×` window sale median (≥4 sale days) | anomaly flag |
| `circulation_change` | First vs last Torn-reported circulation `≥1.5×` / `≤0.5×` (≥2 points) | anomaly flag (not sales volume) |

**Bounded reads & truncation (2.18.5).** `loadMarketInputs` caps catalog at
2000 items (ordered by circulation desc, marketPrice desc, itemId asc), sale
observations at the newest 20,000 rows and snapshots at the newest 40,000 rows
(both newest-first, then reversed to chronological order). Each query takes
`limit + 1` to detect truncation; exact per-source truncation notes are
appended to `disclosures` on all four analytics responses and shown in the
Market panel. `GET /api/trading/market/expansion?window=…&items=50` computes
all four views from one snapshot (3 DB reads instead of 12); the four
individual endpoints remain available.

**UTC storage (2.18.6).** Catalog upserts write `updatedAt` as explicit UTC
wall time (`CURRENT_TIMESTAMP AT TIME ZONE 'UTC'`) and snapshot-trigger claims,
finalization, and stale-claim steals write `"updatedAt"` with explicit UTC
`to_timestamp(...) AT TIME ZONE 'UTC'` values. Prisma stores
timestamp-without-time-zone columns as UTC wall time, while a raw-query JS
`Date` parameter is bound using the session timezone; Deal Finder's raw
market-overview bucket and mover-candidate window queries therefore bind
explicit UTC wall-time literals (`utcWallTimestamp(...)::timestamp`) while its
ORM queries keep JS `Date` values. This keeps comparisons and freshness/stale
checks consistent when a PostgreSQL session uses a non-UTC `TimeZone` (for
example `Europe/Amsterdam`). Regression coverage runs catalog tests under a
non-UTC session timezone, adds a Deal Finder `SET LOCAL TIME ZONE
'Europe/Amsterdam'` transaction regression against the real
`getMarketOverview` service, isolates Deal Finder coverage-bucket boundary
probes in repeatable-read transactions with a frozen clock; it also freezes the
clock across economy compare baseline/current reads and fixes the keys in the
snapshot-trigger DB suite (2.18.6).

**Deal Finder integration.** Distinct observed sale days in the trailing 30d
feed `saleDaysObserved30d` and the `sellingActivity` factor (up to 6 points,
`saleDaysObserved30d / 30 × 6`) plus provenance sources. Until sale history is
collected the factor stays 0 with an explicit reason.

## 9. Portfolio Intelligence (2.18.2)

No migration. Pure `packages/analytics/src/portfolio-intelligence.ts` over the
authoritative journal + positions, exposed at
`GET /api/trading/portfolio/intelligence?window=30d|90d|180d|all` and rendered
in the Portfolio tab.

**Accounting invariants (unchanged).** `replayItemTransactions` is the single
replay engine; closed positions (`quantity ≤ 0`) contribute realized P&L only,
never current invested basis or allocation; unknown basis stays `null`, never
0; item deposits/withdrawals/adjustments are asset conversions and never
create cash or realized P&L. Market valuations are `estimated`.

**Strict no look-ahead.** `replayPortfolioAsOf(transactions, prices, asOf)`
replays only entries with `occurredAt ≤ asOf` and the last price observation
with `t ≤ asOf` within the 48h freshness bound. A checkpoint with no fresh
price yields `marketValue: null` (never `$0`); `coveragePct` reports the share
of open quantity with both known basis and fresh price. Checkpoints are
bounded to ≤27 per window.

**Definitions.**

| Metric | Definition | Provenance |
|---|---|---|
| `cashBalance` | cash deposits − withdrawals ± priced buy/sell gross ± fees; null when a cash deposit/withdrawal has unknown amount or a priced buy/sell lacks unitPrice (never `$0`) | journal `exact` / `unknown` |
| `investedCost` | sum of known cost basis across open positions; null if any open position has unknown basis | journal `exact` / `unknown` |
| `unrealizedPnl` | `marketValue − investedCost`; null unless basis and price are known for all open positions | `estimated` |
| `totalReturn` | `unrealizedPnl + realizedPnl`; null when unrealized is unknown **or** realized P&L is incomplete; not a time-weighted/capital-weighted period return | `estimated` |
| `roiPct` | `totalReturn ÷ investedCost` of current open holdings; null when either is unavailable | `estimated` |
| `hhi` | `∑ (position value / total holdings value)²` over open positions on **one consistent valuation basis** (uniform fresh market value, or uniform known cost basis when nothing is priced); always in `[0, 1]`; null for mixed/unknown/zero valuations | `calculated` |
| `averageHoldingDays` | approximate days since first journal acquisition, weighted by known basis or quantity; `null` (never a partial average or `NaN`) when any open position's acquisition is missing from retained journal history (2.18.6) | `estimate` / unknown |
| `opportunityCost` | median total position ROI vs median gated opportunity ROI | `inferred` |
| `riskFlags` | concentration ≥25% (share on the consistent basis), <3 observed sale days/30d, unrealized ≤−30%, unknown basis, stale valuation, tied-up capital | informational evidence |

Per-position views apply the same rule: `totalReturn`/`totalRoiPct` are null
when `unrealizedPnl` is unknown **or** `realizedPnlComplete` is false.

Journal replay is bounded to the **newest 2000 transactions** (reversed into
deterministic `occurredAt, createdAt, id` order); truncation is disclosed with
the earliest retained timestamp. `equityCurve.totalEquity` is estimated
holdings market value + known journal cash (null when market value or cash is
unknown; with partial price coverage `marketValue` and `totalEquity` include
priced holdings only, disclosed via `coveragePct`), and `allocationChanges`
does **not** fabricate historical category attribution (Torn publishes no daily
historical item categories). Every response includes `disclosures` stating
these definitions and limits. **Incomplete holding history (2.18.6):** when
newest-2000 truncation (or otherwise missing journal history) leaves any open
position without a determinable first acquisition, `averageHoldingDays` is
`null` rather than an average over only the known subset or a `NaN`/silently
missing value; the response discloses that the average holding period is
unavailable and that no partial-history average is reported.

## 10. Trading Signals & Backtesting (2.18.3)

Additive migration `20261227120000_trading_backtest_runs` (45th) creates
`TradingBacktestRun` (SHA-256 canonical input/result hashes, summary metrics,
limit disclosures; **no** personal trades, orders, executions or credentials).

**Signals** (`GET /api/trading/signals`, pure `trading-signals.ts`): seven
deterministic rules over separate observed series, graded exactly
`confirmed_observation` (direct Torn facts: sharp 7d move, no-sale streak,
real circulation change), `statistical_indicator` (30d MAD outlier, 7d/30d CV
volatility expansion), or `inferred_opportunity` (2.18.0 estimated economics
with explicit fee assumptions). Requires ≥7 distinct days in 30d and a fresh
(≤48h) observation; absent evidence yields no signal. Every signal states its
numeric evidence, sources, severity and evidence class; capped at 100.
Circulation changes use the newest 10,000 circulation-bearing observations
across all items (`observedDay desc, itemId asc, id asc`, `LIMIT+1`) and are
replayed chronologically after selection. Every Signals response carries
`truncation.circulation = { limit, returned, truncated, order }`; when
`truncated` is true, a disclosure states that earlier 30d circulation
observations were excluded so circulation-change signals may be incomplete, and
the Signals panel shows the same truncation warning (2.18.6).

**Backtests** (`POST/GET /api/trading/backtests`,
`GET /api/trading/backtests/compare`, pure `backtest.ts`): `dip_reversion`,
`momentum_breakout`, `mean_reversion_sale_confirmed`. Point-in-time no-look-ahead
(2.18.6) — at decision timestamp `t` only price observations with `obs.t <= t`
are visible, and sale-day evidence uses only priced sale observations with
`observedDay` **strictly before** `decisionDay`, in the 30 UTC calendar days
`decisionDay - 30` through `decisionDay - 1`. Same-day daily sale aggregates
are excluded because a whole-UTC-day average may include sales occurring after
an intraday decision; future-dated observations are also excluded. The API
sale-evidence query bounds are `day(fromSec) - 30d <= observedDay <
day(asOfSec)`. Missing sale evidence stays `null` and is distinct from explicit
no-sale days (`salePrice = null`). Sale observations are loaded bounded
(≤20,000 rows) with the exclusive upper bound above. Equity curves/drawdowns use a bounded 48h stale
catalog-price mark-to-market fill, an **estimated** value rather than an
executable fill price; symmetric flat `feeBps` assumption on both sides (Torn
publishes no fee schedule or order book); integer fee flooring; max-holding and
as-of mark-to-market close; equal-weight buy-and-hold benchmark on the same
candidate set. Results are `evidenceClass: "backtest"` only — never paper,
actual or personal journal trades, never recommendations. Rate-limited to
20 runs / 10 min / user; ≤1000 observations per simulation; profile-isolated
run history and comparison (foreign IDs → 404). Historical signals and
collection windows filter by `observedDay` (not the shared collection
`observedAt`), so a single 180-day collection cannot inflate 7d/30d windows.

## 11. AI Trading Analyst (2.18.4)

Additive migration `20261228120000_ai_analyst_audit` (46th) creates
`AiAnalystQuery` (SHA-256 hashed question, tool names, evidence-class counts,
citation count, status, duration — **no** raw prompts, keys or personal rows).

Optional and **disabled by default** (`AI_ANALYST_ENABLED=true` plus
`AI_ANALYST_BASE_URL`, `AI_ANALYST_API_KEY`, `AI_ANALYST_MODEL` for an
OpenAI-compatible adapter; see [CONFIGURATION.md](CONFIGURATION.md#ai-trading-analyst-optional-2184--2185)
for exact validation). 2.18.5 hardens the adapter: strict public-unicast
IPv4/IPv6 allowlist (incl. IPv4-mapped IPv6 and tunnels), DNS pinning via the
transport `lookup` hook preserving TLS SNI/Host, no redirects, 8s timeout,
64 KiB response cap; zero new runtime deps. Without a provider, deterministic
grounded synthesis runs unchanged; core app is unaffected.

Read-only tool registry (`apps/api/src/services/aiAnalystTools.ts`): 7 Zod
tools bound to `currentUser(req).id`, ≤4 calls/ask, 2.5s timeout/tool, 64 KiB
output cap, no mutating functions. Claims are graded
`verified_data | calculated_metric | historical_observation | estimate |
inference | missing_information` and carry citations (metric, window, asOf,
source, tool). `draftToClaim` ignores provider-authored prose and evidence
labels and synthesizes claim text and `evidenceClass` deterministically from
the cited fact; conflicting numeric values or evidence-class promotion are
rejected. `validateAnalystAnswer` additionally verifies exact source match,
evidence-class match, conflicting citations, and unsupported numeric
statements in claim prose; output that fails grounding is dropped and replaced
with an explicit `missing_information` gap. Provider output is an assistive
summarizer of tool facts, NOT an independent source of financial statements.

**Grounding and audit consistency (2.18.6).** `evidenceCounts` in the returned
answer is computed from the final retained claims after validation/cleanup, and
the persisted `AiAnalystQuery.evidenceClasses` audit row uses those same final
counts (no counts for dropped provider claims and no double-counting after a
re-push). Deterministic missing-fact gaps use the metric-based reason
`<metric> is unavailable`. `validateAnalystAnswer` also validates
`missing_information` claim prose and citations: a synthetic
`missing_information` citation is valid only on a `missing_information` claim
with `numericValue = null`, `window = "as_of"`, `source = "none"`, a non-empty
tool name, and no other citations; a `missing_information` claim may cite only
gap-class facts, never non-gap real facts, and conflicting gaps are rejected.
For every claim that cites facts, the validator strips each cited fact's
label, formatted value, source, window, tool and metric tokens from the prose,
then rejects any remaining currency (`$`), percent (`%`) or standalone numeric
token, including signed values such as `$-99999` or `-40%` and bare counts.

**Provider SSRF validation (2.18.6).** IPv6 literals are parsed to bytes
(canonical support for `::` compression and dotted IPv4 tails) before range
checks. IPv4-mapped addresses validate their embedded IPv4 against the private
and reserved ranges. Everything outside `2000::/3` is refused, as are
`2001::/23` (including Teredo, benchmarking and ORCHID ranges),
`2001:db8::/32` (documentation), `2002::/16` (6to4) and `3fff::/20`
(documentation). This closes compressed, zero-padded and non-canonical IPv6
forms that prefix checks previously missed.

API: `GET /api/ai-analyst/status`, `POST /api/ai-analyst/ask` (20 asks /
10 min / user). UI: optional Analyst tab with sample questions, citations,
evidence tags and capability status.
