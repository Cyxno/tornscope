# TornScope Trading Foundation (2.14.0) + Market Intelligence (2.14.1)

Status: 2.14.0 implemented on `feat/trading-2.14.0-foundation` (in production
since 2026-12-12, merge `4ae0a30b`); 2.14.1 implemented on
`feat/trading-2.14.1-market-intelligence` (base: `main` @ `4978399`).
Scope guard: Deal Finder (2.14.2), the browser userscript (2.14.3) and Trading
Intelligence (2.14.4) are explicitly *not* built here; the data model is shaped
so each can land additively later. §7–8 document the 2.14.1 additions.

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
