# TornScope Trading Foundation (2.14.0) + Market Intelligence (2.14.1)

Status: 2.14.0 implemented on `feat/trading-2.14.0-foundation` (in production
since 2026-12-12, merge `4ae0a30b`); 2.14.1 implemented on
`feat/trading-2.14.1-market-intelligence` (base: `main` @ `4978399`).
Scope guard (historical, at time of writing §1–6): Deal Finder (2.14.2), the
browser userscript (2.14.3) and Trading Intelligence (2.14.4) were explicitly
*not* built in this foundation; the data model was shaped so each could land
additively later. **All three have since shipped** — §9–10 document Deal
Finder and the Trading Companion, and 2.15.2 P0 adds scoring-integrity fixes,
writer-integrity guards and a Market Overview (see
`docs/roadmap/2.15.2-P0-IMPLEMENTATION-REPORT.md`). §7–8 document the 2.14.1 additions.

## 1. Repository audit (summary)

Base: `feat/2.13.3-quality-notifications-live-ux` @ `6234083` (ahead of `main`).

Reusable, unchanged:

- **Item catalog** — `TornItemCatalog{itemId, name, type, marketPrice BigInt?,
  updatedAt}` (global, daily Torn sync). Single current price only; **no price
  history, no item images** exist anywhere in the product. `marketPrice = null`
  is the house spelling of "unpriced".
- **Economy semantics** — `docs/ECONOMY-ANALYTICS.md`, `packages/shared/src/
  finance.ts`, `packages/analytics/src/money.ts`: cash movement ≠ asset
  conversion ≠ economic effect; conversions are never profit; unknown values
  are `null`/excluded, never `0`.
- **User-scoped CRUD pattern** — Goals: shared Zod schemas in
  `@tornscope/shared`, pure calculations in `@tornscope/analytics`, service in
  `apps/api/src/services/*` taking `userId` first, routes in
  `apps/api/src/routes.ts` via `currentUser(req).id`, foreign ids → 404,
  writes rate-limited, BigInt in DB / number + unix-seconds at the API boundary.
- **Alerts framework** — `AlertRule` is unique per `(userId, triggerType)`, so
  per-item price targets cannot be rules (cf. `goal_milestone`: one rule
  evaluating many stored targets). Trading price targets therefore get their
  own table, ready to be evaluated by a future `trading_price_target` trigger
  inside the existing 60 s alerts tick — no new queue in 2.14.0.
- **MoneyEvent ledger is read-only for Trading.** Trading never writes fake
  ledger rows; the ledger stays derived from Torn logs.
- **Frontend** — client-fetch pages (`$state`/`$effect` + `createLoadGuard`),
  `endpoints.*` in `apps/web/src/lib/api.ts`, shared DTOs, `PageHeader/Panel/
  KpiCard/StatStrip/SegmentedControl/StateMessage/Notice/ConfirmDialog`,
  `formatMoneyCompact` etc. Null renders `—`; estimates are labelled.

New in 2.14.0: four additive tables, one pure analytics module, one API
service + routes, one `/trading` page (nav-test requires a single top-level
route; Overview/Watchlist/Portfolio/Transactions/Item Intelligence are tabs).

## 2. Data model

All tables are user-scoped (`userId` FK, cascade delete), ids are cuid
strings, money is `BigInt`, `itemId` is a loose Torn item id (house precedent:
`TravelItemEvent` — catalog rows may not exist yet and "unpriced" must remain
representable).

- `TradingWatchlistItem` — unique `(userId, itemId)`; `note`, planning prices
  (`desiredBuyPrice`, `desiredSellPrice`, `minPrice`, `maxPrice`, all nullable
  BigInt), `active`.
- `TradingPriceTarget` — alert-ready thresholds: `direction`
  (`below`|`above`), `thresholdPrice`, `note`, `enabled`. (Watchlist planning
  prices are *intent*; price targets are the evaluable objects.)
- `TradingTransaction` — the ledger, source of truth. `type`
  (`buy|sell|adjustment|deposit|withdrawal`), `itemId?`, `quantity` (signed
  for adjustments), `unitPrice?`, `fee` (default 0), computed `totalValue`,
  `occurredAt`, `source` (`manual|imported|system`), optional `externalRef`
  idempotency key unique per user, `note`. Unique `(userId, externalRef)`
  (Postgres allows many NULLs) makes replays and retries idempotent.
- `TradingPosition` — stored projection of one item's transactions, recomputed
  by replay inside the same DB transaction as every transaction mutation:
  `quantity`, `totalCostBasis` (meaningful only when `costBasisKnown`),
  `costBasisKnown`, `realizedPnl`, `realizedPnlComplete`,
  `quantitySource` (`manual|imported|mixed`), `note`.
- `TornItemPriceSnapshot` (2.14.1, §7) — **global** (no userId): one daily
  observation of Torn's reported `market_price` per item, written by the
  worker catalog sync. `itemId` loose Int (house precedent), `price` BigInt
  (> 0 only), `observedAt`, `observedDay` (UTC date), `source`, `quality`,
  unique `(itemId, observedDay)`.

## 3. Financial rules (hard requirements)

Implemented in `packages/analytics/src/trading.ts` (`replayItemTransactions`),
covered by unit tests. All amounts are integer dollars.

- **Buy = conversion, never expense.** Cost basis increases by
  `quantity × unitPrice + fee` (buy fees are part of acquisition cost).
- **Sell proceeds ≠ income.** Only `proceeds − costOfSoldUnits − fee` is
  realized P&L (meaning `economic`). Selling more than held: the known-basis
  portion realizes normally; the excess is flagged (`realizedPnlComplete =
  false`) and contributes nothing — never valued at market price.
- **Weighted-average cost.** `averageCost = totalCostBasis / quantity` over
  current holdings. `costOfSold = round(totalCostBasis × soldQty /
  quantityBefore)`; selling everything drains the basis exactly (no dust).
- **Unknown basis stays unknown.** A buy/adjustment/deposit without a price
  makes the basis unknown (`costBasisKnown = false`): unrealized P&L is then
  `null`, realized P&L from affected sells is excluded and flagged incomplete.
  Unknown is never `0` and never silently replaced by the market price.
- **Adjustments** carry a signed quantity. With a price, basis moves by
  `delta × price`; without, a positive delta makes basis unknown and a
  negative delta reduces basis proportionally (when known).
- **Deposits/withdrawals** (item-less cash, or gifted items) never count as
  profit or loss. Item deposits enter holdings with unknown basis.
- **Unrealized P&L = valuation, not realized profit.** Computed at read time
  as `quantity × currentCatalogPrice − totalCostBasis`, only when both the
  basis and a positive catalog price exist; otherwise `null` with provenance
  `estimated` and the catalog `updatedAt` as freshness. It is never merged
  into realized figures.
- **Oversell / negative quantity** is representable (opening stock you never
  recorded) and flagged, not clamped to zero.
- **No price history in 2.14.0** (superseded by 2.14.1, §7–8): Item
  Intelligence showed the current catalog price and its freshness, and stated
  plainly that historical prices were not available yet. `updatedAt` is
  last-sync-touch, not price-changed-at, and is labelled as such — snapshots
  carry their own `observedAt` and never reuse `updatedAt` as a price time.
- **Replay order** is `occurredAt`, then `createdAt`, then `id` — deterministic
  and stable under edits; editing/deleting a transaction recomputes the
  affected item(s) from scratch, so no double-processing or drift is possible.
- **Rounding:** integer dollars everywhere; the only fractional step is the
  weighted-average division inside `costOfSold`, rounded to the nearest dollar.

## 4. API (all scoped to the session user; foreign ids → 404)

- `GET /api/trading/overview` — KPIs with coverage/confidence (§5).
- `GET /api/trading/catalog?q=&limit=` — catalog search for the item picker.
- `GET/POST /api/trading/watchlist`, `PATCH/DELETE /api/trading/watchlist/:id`
- `GET/POST /api/trading/targets`, `PATCH/DELETE /api/trading/targets/:id`
- `GET /api/trading/portfolio` — positions + unrealized at current prices.
- `PATCH /api/trading/portfolio/:itemId` — position note only (quantity/basis
  change exclusively through transactions, so the projection cannot drift).
- `GET/POST /api/trading/transactions`, `PATCH/DELETE /api/trading/transactions/:id`
  — filters: `itemId`, `type`, `from`, `to`; keyset pagination.
- `GET /api/trading/items/:itemId` — Item Intelligence payload
  (`priceHistoryAvailable` is now computed from snapshot presence, 2.14.1).
- `GET /api/trading/items/:itemId/price-history?range=24h|7d|30d|90d|all`
  (2.14.1) — observed points + window statistics + coverage (§8); default
  range `30d`, unknown range → 400. Trading Overview additionally returns
  `watchlistMovers` (7d, ≥2 observations per item).

## 5. Honesty/confidence surface

Every estimated figure carries `provenance: "estimated"`; every KPI carries
availability (`ok|incomplete|unavailable`) plus coverage counts (priced vs
unpriced positions, known-basis share). The overview never presents an
unknown total as `$0`. Watchlist/target rows show whether the current catalog
price currently satisfies the target ("below target now") — evaluation only;
firing alerts is a later release (2.14.x, via the alerts engine).

## 6. Known limitations / follow-ups

- No item images (catalog has none); items render as name + type.
- No Torn-derived holdings: all positions are user-entered (`manual`) until a
  future release proves a reliable derivation; never invented.
- Price history exists since 2.14.1 but is **forward-only**: it starts empty
  at deploy and grows by one daily observation per item (§7–8). Short
  windows honestly report thin coverage.
- `quantity` is `Int`; quantities beyond ±2^31 are out of scope for Torn items.

## 7. Market Intelligence collection engine (2.14.1)

**Source.** The worker's existing `torn_catalog` sync already fetches
`torn/items?cat=All` (one request, public key) on every credentialed user's
daily cadence. The engine (`apps/worker/src/sync/priceSnapshots.ts`) records
observations from that same in-memory payload inside `syncTornCatalog` —
**zero marginal Torn API calls**, and a snapshot can never diverge from the
catalog price it snapshots. No new queue, job or credential handling.

**Cadence (documented choice).** Torn recalculates its headline
`market_price` on a daily cycle (the formula itself is undocumented — see
§8), so sub-daily re-observation would mostly re-read the same value. The
engine therefore stores **at most one observation per item per UTC day**:
the first catalog sync of the day that sees a positive price wins, and
`observedAt` is that sync's real timestamp (never a bucket midnight).
Guaranteed floor: each user's daily `torn_catalog` cadence; in fleets the
first-of-day sync is simply whichever user syncs first. Storage is bounded
by the priced catalog (~934 items in production) × 1 row/day.

**Rules.**

- Only **positive** prices are observations. Torn's `0` and a missing/null
  `market_price` mean "no market price reported" and produce **no row** —
  an unobserved item-day is a gap, never a $0 point.
- Idempotent: the ≤1/day guarantee is enforced by the database —
  `@@unique([itemId, observedDay])` + `createMany(skipDuplicates)` in
  400-row chunks — so retries, manual syncs, many-users-same-day and even
  concurrent writers converge on one row per item-day, independent of
  worker topology. The engine's day-window read is a sequential-path
  optimization, not the guarantee.
- Fault isolation: snapshot recording runs after the catalog upsert inside
  try/catch — failures are logged at error level (no user/key data) and
  never fail the catalog sync. Success counts are logged per run.
- Freshness is visible: per-item `lastObservedAt` (max snapshot time) in the
  API/UI, plus the existing per-user `torn_catalog` SyncState
  (`lastSuccessAt`) for collection health. No new global sync bookkeeping.

**No backfill.** The table starts empty at deploy; history grows forward
from the first post-deploy sync. Nothing reconstructs past prices from
today's catalog value. (Torn also exposes a per-item daily-average history
endpoint, `/v2/market/{id}/itemhistory` — official but API-marked
*Unstable* and priced at ~1 request per item per window. It is a credible
future backfill source under its own `source` value; 2.14.1 deliberately
does not use it, per the forward-only mandate and to keep the two series
unmixed until their relationship is verified live.)

## 8. Market Intelligence semantics, API and UI (2.14.1)

**What a snapshot is — and is not.** Four concepts stay strictly separate:

| Concept | Meaning | Where it lives |
|---|---|---|
| Current catalog price | Torn's latest reported `market_price` (one overwritten value) | `TornItemCatalog.marketPrice` |
| Historical observation | What Torn reported when TornScope asked, at `observedAt` | `TornItemPriceSnapshot` (`priceHistoryAvailable`, history endpoint) |
| Estimated valuation | Quantity × current price (unrealized P&L input) | Trading positions, labelled `estimated` |
| Actual transaction | User-recorded buy/sell (journal) or Torn money log | `TradingTransaction` / `MoneyEvent` |

A snapshot is **not** a transaction, a listing/order-book entry, or a
holding. Torn does not document the `market_price` formula (checked against
the official OpenAPI v6.24.1 spec, 2026-12-12 — the field carries no
description); the closest documented relative is `itemhistory`'s "daily
average sale price", which is a different endpoint this release does not
call. UI copy therefore says "Torn's reported market price" — never "sale
price", never "what you paid".

**API.** `GET /api/trading/items/:itemId/price-history?range=…` returns the
window's points (ascending, ≤1000), coverage (`points`, `from`, `to`),
`lastObservedAt` overall, and statistics from the pure analytics
summarizer (`packages/analytics/src/trading.ts`): first/last/min/max,
average (mean of observations, whole dollars), absolute change and percent
change (2dp). With 0 points → `availability: "unavailable"`; with 1 →
`"incomplete"` and null change; ≥2 → `"ok"`. Unknown items get the same
explicit unavailable payload (the 2.14.0 loose-itemId design, retained).
Statistics are computed over observations only — never from the catalog's
current price, and never across a gap as if it were data. Overview
`watchlistMovers` applies the same summarizer per active-watchlist item
over 7 days (≥2 points), ranked by absolute percent movement, top 5.

**UI.** Item Intelligence shows a "Price history" panel (period selector
24h/7d/30d/90d/all, shared ECharts `Chart` wrapper + `charts.ts` language,
Paper/Ink-safe) with last/min/max/average/change/coverage. Missing days are
absent categories on the house category axis — the line connects
observations (gaps compressed, full timestamps in tooltips), never
zero-fills. The "not available yet" notice remains only while zero
observations exist. Series are capped at the newest 1000 points
(`truncated` flag; ~2.7 years at daily cadence).

**Known limitations.** (1) History is empty until collection runs — thin
early coverage is the honest state, not a bug. (2) The 24h window usually
holds a single point by design (daily engine). (3) No volume/circulation is
captured: the `torn/items` payload used here carries no sales-volume field
(`itemhistory` does, a further reason it stays a possible future source).
(4) Legacy catalog fields still surface Torn's literal `0` for unpriced
items in pre-2.14.1 displays; the snapshot engine and all 2.14.1 statistics
treat ≤0 as "no price", and aligning the legacy rendering is left to a
later 2.14.x change to avoid disturbing valuation semantics.

## 9. Deal Finder (2.14.2)

**Principle.** Reliability over deal count: an empty opportunity list is a
correct result while observation history is thin. The scanner computes on
read from `TornItemPriceSnapshot` (no persisted evaluations, no extra Torn
calls): batched reads (priced catalog, the user's watchlist/positions/
targets, a 30-day snapshot window plus a last-observed groupBy) with
JS-side aggregation, pure
summarization in `packages/analytics/src/deal-finder.ts`, keyset paging.

**Hard gates (all must pass, checked before any scoring):** ≥7 observations
in 30 days; last observation ≤48h old; current catalog price present
(>0); 30-day median exists. Gate failures are returned as machine reasons
(`insufficient_observations`, `stale_observation`, `no_current_price`,
`no_reference_price`) and shown verbatim in Item Analysis. Failing items
never appear in Opportunities.

**Reference & margin.** Reference price = 30-day median of observations.
Deviation = (current − median)/median ×100 (2dp). Theoretical margin =
`calculateDeal(buy=current, sell=median, qty=1, fee=Item Market preset)`
per unit — an assumption-labelled what-if; selling at the median is never
promised. Signals (`sharp_7d_drop|rise`, `below|above_30d_range`) are
labels, not score points.

**Opportunity Score (0–100, always itemised).** deviation ≤30 (dip vs
median, capped at −25%), theoretical margin ≤25 (≥20% ≙ max), data
confidence ≤15 (complete 15 / partial 8 / unavailable 0), freshness ≤10
(≤24h 10, ≤48h 5), liquidity ≤10 (strong 10 / moderate 6 / limited 2 /
unknown 0), stability ≤10 (CV bands ≤0.1/≤0.3/≤0.5/>0.5 → 10/7/4/1).
Score is null when gates fail. It is a ranking aid — **never a profit
probability** — and the three axes (Score / Data Confidence / Liquidity
Confidence) are never merged into one another.

**Liquidity Confidence** classifies observation evidence only (Torn
exposes no per-item sales volume on any endpoint — verified against the
full OpenAPI v6.24.1 path inventory), exactly as `classifyLiquidity`
implements it: Unknown (<3 obs/30d or >7d stale), Limited (<50% distinct
observation days in 30d or >48h old), Strong (≥14 obs **and** ≥80%
distinct-day coverage — i.e. ≥24 days at the daily cadence — ≤24h old,
CV <30%); Moderate is the remaining fallthrough (in practice ≥15 distinct
days for the ≥50% coverage leg). Missing evidence scores low by
construction; unknown liquidity never counts as good liquidity.

**Profit Calculator** (`calculateDeal`, `@tornscope/shared` — one
implementation for browser and server). Integer dollars;
`fee = floor(grossSell × feeBps / 10000)` (Torn's rounding is
undocumented; floor is the stated convention); net = grossSell − grossBuy
− fee − otherCosts; break-evens solved exactly against the same rule
(100% fee has no sell break-even and surfaces the buy price). Fee presets
are **dated assumptions**, never API facts (Torn publishes no fee schedule;
the 5% Item Market fee arrived via a 2025 announcement ramp): Item Market
500 bps, anonymous listing 1500 bps (5% + 10% surcharge; combined total =
corroborated inference), Own Bazaar 0 bps, direct trade 0 bps (secondary
sources). All fees are user-overridable per calculation; no trade-window
tax is modelled (no official evidence found). Scenarios
(conservative/realistic/optimistic vs the 30-day median) are user
assumptions, labelled as such.

**Saved Deals** (`SavedDeal`, migration 39). Personal plans with inputs +
calculator expectation computed at save and recomputed on any
price/fee/quantity edit (status/note edits leave it untouched); status
labels only (watching/interested/purchased/sold/rejected). A saved deal NEVER creates
a `TradingTransaction`, position movement, or realized/unrealized change —
the journal remains the only path into positions.

**Alerts.** `watchlist_opportunity` trigger (per-episode dedupe, default
minScore 70): the worker evaluator scores only the user's active watchlist
(≤200 items, batched stored-data reads, zero Torn calls), fires once per
episode via the existing quiet-hours/cooldown/dedupe commit path, and
re-arms when the score drops below threshold or data goes stale/thin.
Insufficient data never fires. It is a level trigger (like the imminent
family): enabling it may fire immediately for already-qualifying items —
documented exception to the first-observation-baseline contract, not a
transition detector. Inherited engine semantics, documented:
rule state advances even when a draft is blocked by the rule cooldown
(the shared commit path drops cooldown-blocked drafts without a trace),
so a crossing during cooldown does not re-fire for that episode.

**Known limitations.** (1) History starts 2026-12-13 — early on, gates
legitimately empty Opportunities. (2) No live `itemmarket` listings view
(deferred: needs a torn-api client addition; scanner/analysis use
observations only). (3) `itemhistory` (Unstable) is not called; its
null-price-day illiquidity signal remains a documented future candidate.
(4) Fee presets carry inference risk (§9 calculator paragraph).
(5) Alert scanning is watchlist-scoped by design.

## 10. TornScope Companion (2.14.3; Core in 2.15.0)

A read-only Tampermonkey/Violentmonkey/Greasemonkey 4 userscript overlay on Torn.com
(Item Market, Trade, Bazaar) backed by the same calculations as this
document describes — no second engine, no Companion database, no Torn
API key in the browser. Pairing uses scoped, revocable bearer tokens
(SHA-256 hashes at rest, migration
`20261212171745_companion_tokens`): a token authenticates only
`/api/companion/*` context + watchlist-add endpoints (scope-checked,
rate-limited), never sessions or Torn. Missing snapshots render as
`unavailable`; unknown cost basis is never replaced by a current price;
a trade side the page does not identify is valued `unlabeled`, never
guessed. The worker additionally enqueues one early `torn_catalog`
sync on the first tick of any UTC day without a snapshot (idempotent
via the §7 unique constraint; opt out with
`SNAPSHOT_EARLY_TRIGGER_ENABLED=false`). Disable the whole surface with
`COMPANION_ENABLED=false`. Full architecture/security/API reference and
installation guide: `docs/TRADING-COMPANION.md`,
`docs/COMPANION-INSTALL.md`, `docs/SNAPSHOT-EARLY-TRIGGER.md`.

## 11. Trading Intelligence (2.18.0)

Additive v2 opportunity intelligence beside the unchanged v1 Deal Finder
contract (§9): migration 43 captures real Torn-reported `circulation` from the
existing daily `/torn/items?cat=All` sync (zero extra Torn calls), and
`packages/analytics/src/trading-intelligence.ts` computes deterministic BigInt
opportunity economics, an 8-factor explainable score with exact numeric
evidence, and independent data-quality/freshness/outlier classifications. The
Trading hub gains an **Intelligence** tab, `GET /api/trading/intelligence/dashboard`,
and v2 Deal Finder filters/sorts (`minNetProfit`, `minRoiPct`, `channel`,
`quantity`, `feeBps`, `sellPriceBasis`, `sort=roi|netProfit`). Selling activity
stays 0 with an explicit reason until real `itemhistory` sale days exist
(2.18.1). Full formulas, provenance, caps and semantics:
[TRADING-INTELLIGENCE.md](TRADING-INTELLIGENCE.md).

## 12. 2.18.5 corrective patch (API & data boundaries)

Additive migration 47 adds real user FKs with `ON DELETE CASCADE` to
`TradingBacktestRun` and `AiAnalystQuery`, so profile deletion no longer leaves
orphaned audit rows. `GET /api/trading/market/expansion?window=30d|90d|180d&items=50`
returns `{ heatmap, trends, liquidity, anomalies }` from one bounded DB snapshot
(3 reads instead of 12); the four individual `/api/trading/market/*` endpoints
remain unchanged. Market responses append explicit truncation disclosures when
any bounded read (2000 catalog items / 20,000 sale rows / 40,000 snapshots) is
hit. Portfolio allocation shares/HHI now use one consistent valuation basis,
journal replay keeps the newest 2000 transactions, and unknown cash amounts
stay `null`. Backtest sale-day evidence is evaluated point-in-time
(`observedDay <= decisionDay`). Optional AI provider mode is DNS-pinned with no
redirects and deterministic fact-grounded claims. See
[RELEASE-NOTES-2.18.5.md](RELEASE-NOTES-2.18.5.md) and
[TRADING-INTELLIGENCE.md](TRADING-INTELLIGENCE.md).

> **2.18.6 correction:** the independent audit of 2.18.5 concluded NOT APPROVED.
> Backtest sale evidence shown above as `observedDay <= decisionDay` is
> superseded by the strictly prior UTC-day window (H-1); signals circulation
> evidence is newest-first capped (10,000) with `truncation.circulation` metadata
> and disclosure (M-1); AI counts come from final retained claims (M-2), the
> validator covers `missing_information` and signed/bare numeric statements
> (L-1), IPv6 SSRF validation parses canonical bytes (L-2); portfolio
> `averageHoldingDays` is `null` with disclosure when acquisition history is
> incomplete (L-4); storage/tests use explicit UTC wall times, frozen clocks and
> isolated repeatable-read bucket probes, including Deal Finder raw
> market-overview window literals under non-UTC DB sessions (L-3). See
> [RELEASE-NOTES-2.18.6.md](RELEASE-NOTES-2.18.6.md) and
> [TRADING-INTELLIGENCE.md](TRADING-INTELLIGENCE.md). Migration 47 remains gated
> on production-copy rehearsal and release-owner approval.
