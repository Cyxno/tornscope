# TornScope 2.15.2 — Market Intelligence

Market Intelligence integrity release: scores can no longer be manufactured
from thin or impossible data, catalog prices can no longer be wiped by
zero/malformed readings, and a new Market Overview shows market coverage
honestly while history builds. The Companion gains score detail on item
cards and hardening for its settings lifecycle. **No database migration and
no new environment variables** — existing deployments upgrade by replacing
the application images; snapshot history continues seamlessly.

## Market Intelligence

### Scoring integrity

- **Distinct-days gate:** the ≥7-evidence gate now counts at least 7
  *distinct UTC calendar days* in the last 30 days instead of raw
  observation points. Seven same-day observations can no longer pass as
  sufficient history (the database already enforced ≤1 snapshot per item
  per day; the pure scoring function now enforces the same invariant).
- **Future timestamp guard:** observations more than 300 seconds in the
  future are discarded entirely, and an impossible latest-observation
  timestamp degrades to “stale” instead of earning freshness/liquidity
  credit. Points within tolerance are treated as “now” for freshness.
- **Coverage score caps:** 30-day distinct-day coverage caps the
  Opportunity Score absolutely — below 25% coverage (≤7 distinct days) the
  score is capped at **39**, at 25–<50% coverage it is capped at **59**,
  and only ≥50% coverage (≥15 distinct days) is uncapped. Score factors
  remain itemised and visible; the cap is a separate integrity rule, and
  the confidence axis already exposes the coverage classification.
- **Confidence filter:** `minConfidence: partial` now acts as a real floor
  (partial or complete), like `complete` already did.
- **Margin cursor:** keyset paging uses finite sentinels instead of
  ±Infinity, so paging no longer breaks (HTTP 400) on the page after an
  unscored/overflow item whose margin serializes to JSON `null`.

### Writer integrity

- Catalog market prices are accepted only as **positive safe integers**.
  Zero, negative, fractional, non-finite or oversize readings become
  “no usable price” (`null`) — never silently rounded, never throwing,
  never aborting the whole catalog sync the way `BigInt(12.5)` did.
- The catalog upsert normalizes zero/negative prices to `null`, so a
  zero/malformed reading can **never wipe a stored valid price**
  (COALESCE preserves it). Existing stored zero prices are left untouched
  by this release; they are replaced only when Torn reports a real price
  again. Snapshot writing already skipped non-positive values and still
  does.

### Market Overview

- New `GET /api/trading/market/overview` (session-authenticated, same
  rules as the other trading routes) and a **Market tab** in Trading
  showing:
  - coverage aggregates — priced catalog items, items with ≥7/≥14
    distinct snapshot days in the trailing 30 days, distinct snapshot
    days and first/last observed day;
  - **catalog-wide 7-day movers** (items with ≥7 distinct days in 30d and
    ≥2 observations in 7d, ranked by absolute 7-day change);
  - **strongest gated signals** — the top gated opportunities from the
    same scanner used by Deal Finder.
- While history is still building (no item has 7 distinct days yet), the
  tab says so explicitly and movers/scores stay unavailable. Nothing is
  estimated; all figures derive from stored catalog/snapshot data only.

## Companion

- Item cards now render the evaluation detail the API already sends:
  **score factors** (deviation/margin/confidence/freshness/liquidity/
  volatility, itemised points), **signals** (sharp 7-day moves, below/
  above 30-day range), **30-day range**, **30-day average and CV**, and
  **confidence notes** (including the thin-coverage explanation when
  applicable). No new endpoints, scopes or permissions.
- Trade and bazaar lines show a compact **`(Score N)`** marker when the
  item is scored, or **`(thin data)`** when its confidence is partial
  without a score.
- **Settings lifecycle hardening:** the open settings form now survives
  HUD timer ticks and page churn — including external detachment of the
  panel host node (the same node is re-attached with form state and typed
  input intact), accidental Space/Enter re-activation of the gear/collapse
  buttons, and repeated settings-open calls (typed input is no longer
  reset by rebuilding the form).

> **Honest limitation:** the settings-close behaviour reported on live
> Torn pages could not be reproduced in the fixture browser harness; the
> host-detachment class *is* reproduced and fixed, and the remaining
> live-trigger verification is a required manual live test after this
> release is published (see `docs/roadmap/COMPANION-LIVE-TEST.md`). No
> live validation is claimed by these notes.

## Known limitations

- **Snapshot history still building:** scoring, movers and signals need
  at least 7 distinct observation days per item; with only a few days of
  history they correctly report “insufficient/building” instead of
  inventing opportunities. Coverage builds automatically at one snapshot
  per item per UTC day.
- **Existing zero prices:** catalog rows stored as `0` by older versions
  remain `0` until Torn reports a positive price (or a separate,
  explicitly-approved cleanup runs). They are treated as “unpriced”
  everywhere in 2.15.2 scoring/overview paths; a few legacy readers may
  still display $0 valuations for them.
- **Market Overview movers:** candidates are evaluated over a bounded,
  deterministic catalog window (lowest 500 item IDs once more than 500
  items qualify) — “biggest movers” can therefore miss higher-ID items at
  very large scale; top signals always come from the full gated scanner.
- **Overview performance:** aggregates compute on read without caching;
  cost grows with snapshot history and is intended to be revisited before
  history becomes large.
- **Companion live validation pending:** see the note under Companion
  above. The settings hardening is covered by browser-fixture regression
  tests (S14), not by a live Torn/Tampermonkey run.
