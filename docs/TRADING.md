# TornScope Trading Foundation (2.14.0)

Status: implemented on `feat/trading-2.14.0-foundation` (base 2.13.3, `6234083`).
Scope guard: this release is the **foundation only**. Market-price history
(2.14.1), Deal Finder (2.14.2), the browser userscript (2.14.3) and Trading
Intelligence (2.14.4) are explicitly *not* built here; the data model is shaped
so each can land additively later.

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
- **No price history in 2.14.0:** Item Intelligence shows the current catalog
  price and its freshness, and states plainly that historical prices are not
  available yet (planned 2.14.1). `updatedAt` is last-sync-touch, not
  price-changed-at, and is labelled as such.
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
- `GET /api/trading/items/:itemId` — Item Intelligence payload.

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
- No price history/charts until 2.14.1 snapshots catalog prices in the worker.
- `quantity` is `Int`; quantities beyond ±2^31 are out of scope for Torn items.
