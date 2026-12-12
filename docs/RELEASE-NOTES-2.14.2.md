# TornScope 2.14.2 — Deal Finder

2.14.2 is the third release of the Trading Series. It turns the 2.14.1
snapshot history into a decision surface: a Deal Finder that surfaces only
opportunities the data can actually support, explains every score, and
refuses to invent the rest. Reliability of the underlying observations is
the product; an empty opportunity list is a correct answer while history
is thin.

Full audit, formulas and semantics: [`TRADING.md`](TRADING.md) §9.

## 1. What changed

### 1.1 Opportunity Scanner

Computed on read from `TornItemPriceSnapshot` (batched reads with JS-side
aggregation over the priced catalog; no persisted evaluations, no extra
Torn calls):

- **Hard gates first:** ≥7 observations in 30 days, last observation ≤48h
  old, current catalog price present, 30-day median exists. Failing items
  never appear — they remain inspectable in Item Analysis with the exact
  gate reasons.
- **Reference price:** 30-day median of observations. Deviation =
  (current − median) / median. Theoretical margin assumes buying at the
  current catalog price and selling at the median after the standard 5%
  sale-fee assumption — labelled theoretical everywhere; selling at the
  median is never promised.
- **Filters/sorts:** search, minimum score, minimum theoretical margin,
  maximum buy price, data confidence, watchlist-only, portfolio-only;
  sort by score, margin, biggest dip or freshness; keyset pagination.

### 1.2 Scoring — three separately reported axes

- **Opportunity Score (0–100):** itemised factors (deviation ≤30,
  theoretical margin ≤25, data confidence ≤15, freshness ≤10, liquidity
  evidence ≤10, price stability ≤10), returned per item so the UI can show
  the breakdown. It is a ranking aid, **not** a profit probability.
- **Data Confidence:** complete/partial/unavailable from observation
  coverage and freshness, with machine-readable reasons.
- **Liquidity Confidence:** Unknown / Limited / Moderate / Strong evidence
  from observation density, coverage, age and volatility only. Torn
  exposes no per-item sales volume; none is estimated anywhere.

### 1.3 Profit Calculator

One pure implementation shared by browser and server
(`calculateDeal` in `@tornscope/shared`):

- Sale channels with source-dated default fee assumptions: Item Market
  5% (500 bps, announcement ramp completed 2025-06-22), anonymous listing
  15% (1500 bps = 5% + 10% surcharge; combined total is corroborated
  inference), Own Bazaar 0%, direct trade 0% (secondary sources). Fees are
  **not** published in the Torn API and can change by announcement — every
  calculation exposes the override and states its assumption. No
  trade-window tax is modelled (no official evidence found).
- Exact break-even buy/sell prices solved against the same rule;
  sale fee floors to whole dollars (stated convention — Torn's rounding
  is undocumented).
- Scenarios (conservative/realistic/optimistic vs the 30-day median) are
  user assumptions, labelled as such.

### 1.4 Item Analysis & Saved Deals

- Item Analysis: median/average/min/max/volatility/deviation over own
  observations, position quantity and average cost when the basis is
  known, target states, all three axes with gate reasons, one-click into
  the calculator or Item Intelligence.
- `SavedDeal` (migration 39): personal plans with at-save expected net
  frozen from inputs; statuses are labels only. Saved deals never create
  journal transactions or alter positions/figures.

### 1.5 Alerts

New `watchlist_opportunity` trigger: per active-watchlist item, fires once
per episode when the Opportunity Score reaches the rule threshold
(default 70), re-arms after dropping below. Bounded evaluation (≤200
watchlist items, batched reads, no Torn calls), existing quiet-hours,
cooldown and dedupe machinery reused. Insufficient/stale data never fires.

## 2. Scope and compatibility

Additive: one new table, new endpoints, one new tab, one alert trigger.
No changes to journal/replay semantics, snapshot collection, Economy, or
existing Trading surfaces. No new dependencies or environment variables.
Scanner needs **zero** additional Torn requests; the alert evaluator
likewise reads only stored observations.

## 3. Validation performed

- Lint 0 errors; typecheck and svelte-check clean; production build green.
- Full suite against real PostgreSQL (39 migrations): scanner gates,
  scoring itemisation, calculator money rules (break-evens, floors,
  negatives, large amounts, invalid input), liquidity tiers, Saved Deals
  CRUD + cross-user isolation, alert episode lifecycle (fire/dedupe/
  re-arm/thin-data), migration safety, frontend contracts.
- Performance: synthetic 1,500 items × 90 days of snapshots (135k rows)
  seeded into the test DB; opportunity aggregation + keyset paging
  measured in-suite (see release report for the number).
- Independent read-only diff review before commits.

## 4. Known limitations

- **History starts 2026-12-13.** Until ~7 daily observations exist per
  item, Opportunities is legitimately near-empty; Item Analysis shows why.
- No live listing fetch in this release: the on-demand `itemmarket`
  listings view planned in the audit is deferred (needs a torn-api client
  addition + key plumbing); scanner/analysis use observations only.
- No sales-volume/velocity signal exists from Torn; liquidity tiers are
  observation-evidence only, by design.
- Fee presets are dated assumptions (see §1.3), not API-fed facts; the
  anonymous-listing 15% total and bazaar/trade 0% carry inference risk.
- Alert evaluation covers the active watchlist only (≤200 items); a
  whole-catalog opportunity watch is future work.

## 5. Operator notes

Deployment: migrate service once (migration 39), recreate api/worker/web.
No backfill, no new env vars. Expect Opportunities to be empty until the
first week of snapshots lands — that is the designed honest state.
