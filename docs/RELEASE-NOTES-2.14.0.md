# TornScope 2.14.0 — Trading Foundation

2.14.0 opens the **Trading Series**: every trading release from here on ships
under `2.14.x` (2.14.1 Market Intelligence, 2.14.2 Deal Finder, 2.14.3 Trading
Companion, 2.14.4 Trading Intelligence), not as separate major releases.

This release is the **foundation only** — the durable core the rest of the
series builds on: a user-entered trade journal, positions derived from it by
replay, a watchlist with planning prices, alert-ready price targets, and one
honest trading surface. It deliberately contains no price history, no deal
scoring and no browser userscript; each of those has its own 2.14.x release
and a clean seam in this design (see §5).

Full financial rules and the repository audit: [`TRADING.md`](TRADING.md).

## 1. What changed

### 1.1 Trading section (`/trading`)

One hub page with five tabs, integrated into the existing navigation
(Economy family, masthead, Sections index), built entirely from the current
design system (Graphite Ledger tokens, dual themes, existing components):

- **Overview** — portfolio value, invested value, realized P&L, unrealized
  P&L, holdings/watchlist counts, targets satisfied now, best/worst
  performers, recent transactions. Every figure carries completeness
  (`ok | incomplete | unavailable`) plus coverage counts; unknowns render
  "—", never $0.
- **Watchlist** — catalog-backed items with notes, desired buy/sell prices,
  min–max ranges, active/inactive state, price-target chips, search/filter/
  sort. Market prices are labelled estimates with catalog freshness.
- **Portfolio** — per-item quantity, weighted-average cost, total basis,
  estimated market value, unrealized P&L and realized P&L. Sortable; closed
  positions hideable; unknown basis says so.
- **Transactions** — the journal: buy / sell / adjustment / deposit /
  withdrawal with quantity, price each, fee, total, date, source, note.
  Add/edit/delete, filters by type and item, server-side keyset pagination
  on the API.
- **Item intelligence** — one-item view: current catalog price + freshness,
  your position (basis, realized, unrealized), watchlist status and
  planning prices, price targets (add/enable/delete), position note, and
  recent transactions. It states plainly that historical prices do not
  exist yet (2.14.1) instead of reconstructing them.

### 1.2 Financial semantics (the hard part)

The journal is the source of truth; `TradingPosition` is a stored projection
recomputed by replaying that item's journal inside the same database
transaction as every mutation (edits and deletes included — no drift, no
double-processing, optional `externalRef` idempotency key per user).

Rules, all unit-tested in `packages/analytics/src/trading.ts`:

- Buy = conversion into basis (`qty × price + fee`), never an expense.
- Sell realizes only `net proceeds − cost of sold units`; proceeds are
  never income. Sell fees reduce proceeds; unknown-basis or oversold units
  contribute nothing and flag the result incomplete.
- Weighted-average cost; selling everything drains basis exactly.
- Unknown purchase price ⇒ unknown basis (unrealized `null`, realized
  partial) — never 0, never today's market price.
- Adjustments/deposits/withdrawals move quantity/basis without realizing
  P&L; item-less cash movements never affect P&L at all.
- Unrealized P&L is a valuation at the *current* catalog price, labelled
  `estimated`, and is never merged into realized figures.

The Torn money ledger (`MoneyEvent`) is read-only for this feature and is
never written; trading rows are user records, clearly sourced `manual`.

### 1.3 Price targets, ready for alerts

`TradingPriceTarget` stores alert-ready thresholds per item
(`below`/`above`). 2.14.0 manages them and reports whether the current
catalog price satisfies each one. Firing through the alerts engine is a
later 2.14.x step: it needs no schema change — one
`trading_price_target` rule evaluating many target rows, exactly like
`goal_milestone` (the existing `AlertRule` uniqueness per trigger type
makes per-item rules impossible by design).

### 1.4 API

All routes scope to the session user (foreign ids → 404, never data);
writes are rate-limited; inputs are strict shared Zod schemas (unknown
fields rejected — no mass assignment; totals are always server-computed):

- `GET /api/trading/overview`, `GET /api/trading/catalog`
- Watchlist CRUD: `/api/trading/watchlist[/:id]`
- Price-target CRUD: `/api/trading/targets[/:id]`
- `GET /api/trading/portfolio`, `PATCH /api/trading/portfolio/:itemId` (note only)
- Transaction CRUD: `/api/trading/transactions[/:id]` (filters + keyset pagination)
- `GET /api/trading/items/:itemId` (item intelligence)

## 2. Scope and compatibility

- **One additive migration**: `20261212140000_trading_foundation` creates
  four new user-scoped tables with cascade FKs and indexes. No existing
  table/column/index is altered; no backfill. Production baseline moves
  from 36 to 37 migrations. Inventory: `docs/DATABASE-MIGRATIONS.md` §2.14.0.
- No new dependencies, queues, workers or environment variables.
- No item images: the catalog has none, so items render as name + type.
  Holdings are never derived from Torn data in this release (all positions
  are user-entered); there is no price history (see 2.14.1).
- Existing Economy/Alerts behaviour is unchanged; the only shared-code
  additions are the new trading contracts, analytics module and DTOs.

## 3. Validation performed

Local (this branch, no production resources touched):

- `pnpm lint`, `pnpm typecheck`, `pnpm check:web` (svelte-check 0/0)
- `pnpm test` — full suite, including new suites: analytics replay engine
  (19 tests: weighted average, fees both sides, unknown basis, oversell,
  sell-all exact drain, adjustments, deposits/withdrawals, replay order),
  shared input-schema rules (9), web trading-view helpers (9), nav
  coverage for the new route. The DB-backed trading service suite (8 tests:
  flows, dedupe, cash movements, cross-user 404 isolation) self-skips
  without `TEST_DATABASE_URL` per house convention and runs in CI against
  a migrated test database; the migration SQL was generated by
  `prisma migrate diff` old→new schema and reviewed expand-only.
- `pnpm build` (production web build) and `scripts/version-check.mjs`

Evidence caveat: no PostgreSQL was available in the development
environment for this branch session, so the migration was not executed
against a live database locally. Before production deployment, run the
standard pre-release upgrade rehearsal (`docs/DATABASE-MIGRATIONS.md`):
apply the migration to a production-copy database, confirm row counts and
that the four new tables are empty, then `migrate deploy` again (no-op).

## 4. Known limitations

- Prices are the daily-synced catalog snapshot: freshness is "last sync
  touch", values can be up to ~24h old, and unpriced items stay unpriced.
- Price targets evaluate on read; they do not notify yet (later 2.14.x).
- Quantities are `Int` (±2^31) — far beyond any Torn item holding.
- Demo view: mutations are blocked by the existing shared-demo guard;
  reads show the visitor's own (empty) trading data.

## 5. Prepared seams for 2.14.x

- **2.14.1 Market Intelligence**: snapshot catalog prices in the existing
  `torn_catalog` worker sync into a new history table; Item Intelligence
  already returns `priceHistoryAvailable: false` so the UI contract grows
  additively.
- **2.14.2 Deal Finder**: reads the same catalog + targets; margin math
  reuses the fee/basis rules here.
- **2.14.3 Trading Companion**: the userscript must never hold a Torn API
  key; a future scoped, revocable pairing token endpoint would sit beside
  the session auth — nothing in 2.14.0 precludes it, and no API key is
  ever exposed to the browser today.
- **2.14.4 Trading Intelligence**: personal statistics over the journal
  (the ledger was designed as their single source of truth).

## 10. Operator upgrade runbook (Unraid production)

Applies once this release is explicitly authorized for deployment
(not done by this branch):

1. Back up PostgreSQL/Redis per the standard runbook.
2. Update image pins to `TORNSCOPE_VERSION=2.14.0`; run the `migrate`
   service once (`20261212140000_trading_foundation` applies; 37 total).
3. Recreate `api`, `worker`, `web` (`--no-deps`); PostgreSQL/Redis untouched
   beyond the migration.
4. Verify `/trading` loads for the owner profile and that an empty journal
   shows the empty state (no fabricated rows).
5. Rollback before any trading data exists: previous version pins (schema
   change is additive; new tables can be left dormant). After trading data
   exists: roll forward only.
