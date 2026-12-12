# TornScope 2.14.1 — Market Intelligence

2.14.1 is the second release of the Trading Series. It builds the historical
market-price infrastructure 2.14.0 deliberately left room for: from first
collection onward, TornScope records what Torn reports as each item's market
price, once per day, and Item Intelligence turns those observations into an
honest price history. Deal Finder (2.14.2) will build on this series; nothing
here scores deals yet.

The hard rule of this release: **history is observed, never reconstructed.**
The new table starts empty at deploy. Days without an observation are absent
from the chart — never $0, never carried forward, never backfilled from
today's catalog price.

Full design, cadence rationale and semantics: [`TRADING.md`](TRADING.md) §7–8.

## 1. What changed

### 1.1 Price collection engine (worker)

Inside the existing `torn_catalog` sync — from the same `torn/items?cat=All`
payload that already refreshes the item catalog, so the marginal Torn API
cost is **zero** and a snapshot can never disagree with the catalog price it
snapshots:

- At most **one observation per item per UTC day** (first sync of the day
  wins, real timestamp kept). Rationale: Torn recalculates its headline
  market price daily (formula undocumented by Torn), so sub-daily sampling
  would mostly re-read one value; daily matches the source's own cadence and
  bounds storage to the priced catalog (~934 items in production).
- Only **positive** reported prices become rows. Torn's `0` / missing price
  is "no market price reported" — a gap, not a data point.
- Idempotent under retries, manual syncs and many users syncing the same
  day (unique constraint + skip-duplicates bulk inserts).
- Fault-isolated: snapshot failures log at error level and never fail the
  catalog sync itself.

### 1.2 API

- `GET /api/trading/items/:itemId/price-history?range=24h|7d|30d|90d|all`
  (default `30d`) — ascending observed points plus window statistics
  (first, last, min, max, average, absolute and percentage change), coverage
  and the most recent observation overall. Zero points →
  `availability: "unavailable"`; one point → `"incomplete"` with null change;
  values are computed by a pure analytics summarizer over exactly the points
  returned. Unknown ranges → 400.
- Item Intelligence `priceHistoryAvailable` is now computed from collected
  snapshots instead of the 2.14.0 hardcoded `false`.
- Trading Overview gains `watchlistMovers`: active watchlist items ranked by
  absolute 7-day observed percent movement (≥2 observations required; the
  list is legitimately empty until collection gathers history).

### 1.3 Item Intelligence UI

A "Price history" panel replaces the 2.14.0 placeholder notice: shared
ECharts chart (Graphite Ledger theme language, dual Paper/Ink safe,
responsive), period selector, and a statistics strip — last observed price
with age, min, max, average, change (absolute + %), observation count and
covered date range. Empty and single-observation states say so plainly.
Copy keeps the four concepts separate throughout: an observation is not a
trade, a listing, or a valuation.

### 1.4 Data model

One additive, global table — `TornItemPriceSnapshot` (migration
`20261212150000_market_price_snapshots`, 38 total): `itemId` (loose Int,
house precedent), `price` BigInt, `observedAt`, `observedDay` (UTC date),
`source` (`torn_items_market_price`), `quality` (`observed`), unique
`(itemId, observedDay)` — the one-per-day guarantee lives in the database.
No existing table is altered; **no backfill** —
history starts at first collection. Rollback before first collection is
drop-table; afterwards, roll forward only. The provenance fields are the
seam for future sources (e.g. Torn's unstable `itemhistory` daily-average
endpoint) without mixing series.

## 2. Scope and compatibility

Additive only: new endpoint, two additive DTO fields (`watchlistMovers`,
widened `priceHistoryAvailable`), one new table. No changes to the
transaction journal, replay semantics, Economy/MoneyEvent, queues, or
environment variables. Existing Trading surfaces keep their 2.14.0
semantics (including the pre-existing catalog `0`-price rendering, §4).

## 3. Validation performed

- Lint, `tsc -b`, svelte-check: clean.
- New tests: analytics summarizer (availability states, gap/zero handling,
  dedupe, rounding), snapshot-engine selection + idempotency against an
  in-memory fake honoring the table's semantics, shared range-schema
  contract, web display helpers and page honesty contracts.
- DB-backed API tests against a real migrated PostgreSQL (38 migrations):
  window slicing, statistics, single-point incompleteness, unavailable
  payloads, `priceHistoryAvailable` flip, watchlist movers, and cleanup.
- Full suite + production web build green (see release report for counts).

## 4. Known limitations

- History is empty on day one and grows daily; early windows legitimately
  report `unavailable`/`incomplete`.
- The 24h window normally holds one observation (daily engine cadence).
- No volume/circulation is captured — the `torn/items` payload used here
  carries none. Torn's per-item `itemhistory` endpoint (daily average sale
  price + circulation) is documented but *Unstable* and per-item priced;
  it is recorded as a future candidate, not used in 2.14.1.
- `market_price`'s formula is undocumented by Torn; snapshots are labelled
  "Torn's reported market price" everywhere.
- Legacy displays still render Torn's literal catalog `0` for unpriced
  items (pre-existing); all 2.14.1 statistics treat ≤0 as no price.

## 5. Operator notes

Deployment: run the migrate service once (migration 38), recreate
api/worker/web. PostgreSQL/Redis untouched. Expect the first catalog sync
after deploy to create the first day of snapshots; verify via the worker log
("market price snapshots recorded") and Item Intelligence on any priced
item. No new environment variables.
