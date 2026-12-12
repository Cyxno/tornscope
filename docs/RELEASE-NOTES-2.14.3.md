# TornScope 2.14.3 — Trading Companion

## Summary

TornScope comes to Torn.com. The Trading Companion is a read-only
userscript overlay that shows your TornScope market context — reference
prices, theoretical margins, Opportunity Scores, both confidences,
your price targets and watchlist status — directly on Item Market,
Trade and Bazaar pages, computed entirely by the existing TornScope
backend through a revocable, scope-limited pairing token. The
userscript contains no trading engine and no Torn API key; it cannot
send, accept or modify trades. Missing history is shown as unavailable,
unknown cost stays unknown. One additive migration (40); existing users
without the userscript notice nothing.

## Added

- **Item Market overlay** — per-item current/reference prices,
  deviation, theoretical net after the labelled fee preset, score when
  data gates pass (named gate reasons otherwise), Data/Liquidity
  Confidence, enabled price targets, watchlist status + one-click
  watchlist add.
- **Trade receipt** — side-attributed (or explicitly unlabelled)
  valuation: market value, known purchase value, estimated net
  proceeds, with partial totals flagged; fee assumption stated. Sides
  are never guessed when the page structure does not expose them.
- **Bazaar valuation** — stock at market value vs known historical
  cost basis, capped at your journal-recorded quantity (stock beyond
  it stays unknown — today's price is never substituted), estimated
  net under the bazaar fee preset, targets/scores where available.
- **Pairing management** in Settings → Trading Companion: create/read/
  revoke tokens (SHA-256 hashes at rest, plaintext shown once), scopes,
  last-used visibility, optional expiry (30/90/365 days), max 10 active
  tokens, install link for the userscript served by your own instance
  at `/companion/tornscope-companion.user.js` (guide:
  `docs/COMPANION-INSTALL.md`).

## Improved

- **Early daily snapshots** — the first worker tick of a UTC day
  without any snapshot enqueues one catalog sync instead of waiting for
  the per-user daily anchor (still ≤1 observation/item/day via the DB
  unique constraint). The per-day claim behind this is atomic across
  worker processes (`INSERT … ON CONFLICT` on the settings unique key):
  exactly one caller claims the day, a failed enqueue releases the
  claim for the next tick, and a crashed claim goes stale after a
  10-minute TTL and is stolen by a later tick. A holder stalled beyond
  that TTL before enqueueing can cause at most one extra idempotent
  catalog call — duplicate snapshots remain impossible via the unique
  constraint. Disable with `SNAPSHOT_EARLY_TRIGGER_ENABLED=false`.

## Technical

- Migration `20261212171745_companion_tokens` (40th, additive only;
  verified against a rehearsal restore of production: row counts
  identical except the new empty table and the migration ledger).
- New package `apps/companion` (TypeScript userscript, esbuild bundle in
  the web image); contracts in `@tornscope/shared` (`companion.ts`).
- New env switches: `COMPANION_ENABLED` (default on),
  `SNAPSHOT_EARLY_TRIGGER_ENABLED` (default on).
- Tests: token lifecycle/scope/session-rejection HTTP suite, trade +
  bazaar valuation honesty (unknown = null), parser fixtures for Torn
  page variants, wire-format regression tests, snapshot-trigger
  atomic-claim suites (unit + real-PostgreSQL multi-process race).
  Full suite green (210 files / 2,646 tests),
  CI verify + docker green on the merge commit, production build green,
  browser fixture E2E 38/38.

## Compatibility & known limitations

- **No breaking changes:** API, data model (one additive table) and
  existing UI flows are unchanged without the userscript. Behaviour
  changes are limited to the early snapshot sync timing above and the
  two new opt-out env switches (both default on).
- **Live Torn.com validation pending at merge time:** the overlay was
  validated end-to-end against Torn-shaped fixture pages in a real
  browser (38/38 checks), but not yet against a live Torn.com session.
  Parsers are defensive: unrecognized markup degrades to an empty
  state, never to invented figures. A short guided live check (see
  `docs/COMPANION-LIVE-TEST.md`) is recommended before broad rollout.
- Trade money amounts offered alongside items are not valued in this
  release; the receipt covers items only and says so.

## Upgrade notes

- Standard flow: backup → `migrate` (migration 40) → roll web/api/worker.
  Migration is additive; rollback is drop-table while no tokens exist,
  roll-forward afterwards (both paths rehearsed against a production
  copy).
- No configuration is required. Operators who do not want the Companion
  surface set `COMPANION_ENABLED=false`.
- After upgrade, the first scheduler tick may enqueue one catalog sync
  for today's snapshot (by design; idempotent).
