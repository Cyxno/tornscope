/**
 * TornScope release history — the single structured source for the
 * user-facing Changelog page. Built from REAL repository history only:
 * annotated release tags (git tag), docs/RELEASE-NOTES-*.md and the commit
 * log between them. No invented versions, no invented dates.
 *
 * Order: latest release first. Intermediate development that shipped inside
 * a later release is presented as part of that release (the Public Beta 2
 * "v0.2" line never released as its own version — it culminated in 1.0.0).
 */

export type ChangelogKind = "Added" | "Improved" | "Fixed" | "Technical";

export interface ChangelogEntry {
  kind: ChangelogKind;
  text: string;
}

export interface ChangelogRelease {
  /** Exact release tag (e.g. "v2.2.0"); the current in-progress release uses its plain version ("2.1.3") until tagged. */
  version: string;
  /** True for the release this running deployment represents. */
  current?: boolean;
  /** One-paragraph positioning of the release. */
  summary?: string;
  changes: ChangelogEntry[];
}

export const CHANGELOG_KINDS: ChangelogKind[] = ["Added", "Improved", "Fixed", "Technical"];

export const CHANGELOG: ChangelogRelease[] = [
  {
    version: "2.18.11",
    current: true,
    summary:
      "Trading Intelligence series (2.18.0–2.18.11): read-only market, portfolio, signals, backtesting and optional AI Analyst tools built on additive migrations 43–47, plus correctness, security and validation remediation. Trading is descriptive and read-only — no recommendations, order execution or paper trading — and AI provider mode is disabled by default. 2.18.11 is a corrective release that adds no migration or schema change; production rollout remains gated, and upgrading from 2.17.0 (DB42) carries pending migrations 43–47, including gated migration 47.",
    changes: [
      { kind: "Added", text: "Trading Intelligence (2.18.0–2.18.4): Deal Finder opportunity economics, an 8-factor explainable score and real Torn-reported circulation (migration 43); opt-in, bounded market sale observations with liquidity, trend and anomaly views (migration 44); Portfolio Intelligence with as-of equity curves, allocation, concentration and risk flags; evidence-graded signals and simulated backtests with Signals and Backtesting tabs and hashed run history (migration 45); and an optional, disabled-by-default AI Trading Analyst with deterministic grounded synthesis, read-only tools and an Analyst tab (migration 46)." },
      { kind: "Added", text: "AI Analyst configuration: four optional AI_ANALYST_* environment variables enable provider mode (SSRF-guarded HTTPS, 8s timeout, 64 KiB response cap, zero new runtime dependencies); with them unset the deterministic analyst works unchanged. No new environment variables are required." },
      { kind: "Improved", text: "Portfolio and market truth: one consistent valuation basis keeps HHI within 0–1 and unknown/incomplete inputs stay null with disclosures; the newest 2,000 journal entries are replayed chronologically; bounded, fair per-item snapshot and sale reads include closed-today positions held at historical checkpoints and disclose truncation; unknown cash never becomes $0 and incomplete acquisition history never yields a partial holding-day average." },
      { kind: "Improved", text: "AI validation hardening (2.18.5–2.18.11): claims are grounded to cited facts; the provider adapter is DNS-pinned, refuses redirects and restricts public-unicast addresses; provider mode exposes rejected claims as providerRejectedClaims with a gap and disclosure, and falls back deterministically with explicit reason and audit status when no provider claim survives or the provider errors. 2.18.11 enforces an explicit residual-prose allowlist across raw and NFKC-normalized text, rejecting controls, residual numerals/symbols, magnitude/unit words, hidden-word bypasses, ambiguous accounting parentheses and unsupported sign forms while preserving cited tokens and ordinary finance prose." },
      { kind: "Fixed", text: "Signals and backtests: sale evidence is evaluated strictly point-in-time on observedDay (excluding the entire decision UTC day and future observations), backtest benchmarks are input-order independent, createBacktest no longer touches the live Deal Scan cache, completenessPct is bounded to the inclusive UTC-day window, and signal evidence counts and truncation metadata describe only returned signals." },
      { kind: "Fixed", text: "Reliability and security: migration 47 adds user foreign keys with ON DELETE CASCADE to TradingBacktestRun and AiAnalystQuery; ensureSyncStates uses concurrency-safe atomic createMany with skipDuplicates; database-backed test suites isolate shared-database fixtures; and UTC wall-time handling is explicit in raw market/compare queries." },
      { kind: "Technical", text: "Database: migrations 43–47 are expand-only; migration 47 remains gated pending production-copy rehearsal, zero-orphan preflight, lock-duration measurement, release-owner cascade-retention approval and rollback verification. 2.18.11 adds no migration of its own; production remains at 2.17.0 (DB42) until the release gates and an authorized rollout complete." },
      { kind: "Technical", text: "Release hardening: no new runtime dependencies and no new required environment variables; optional AI_ANALYST_* variables are documented in .env.example and docs/CONFIGURATION.md. The corrective 2.18.5–2.18.11 patches add no Companion, migration, schema or dependency change; no tag, GitHub Release, image publication, deployment or production database change has been performed." },
    ],
  },
  {
    version: "2.17.0",
    current: false,
    summary:
      "Reliability release: sync outcomes are now honest — a partially successful run reports as 'partial' instead of masquerading as 'success', and the resource cursor only advances on a fully clean run. Final job failures split into handled (business outcome, no retry) and technical (real processor errors, retried) in System Health. Torn API failures (including HTTP 403) are diagnosable from logs with category, status and a redacted body excerpt instead of a bare error. Production backups gain SHA-256 integrity metadata with a --verify mode. One additive migration (42) widens the SyncRun status CHECK with 'partial'; existing data is untouched. No new environment variables required.",
    changes: [
      { kind: "Fixed", text: "Sync honesty: category walks that finish with some due categories failed are recorded as 'partial' (new SyncRun status, migration 42) instead of 'success'. Successful categories' records are kept, the resource cursor does not advance, lastSuccessAt stays frozen, and the next clean run resets the error state. Incident derivation and success-rate metrics consume the same outcome, with partials counted separately (partials24h)." },
      { kind: "Fixed", text: "Queue honesty: final job failures are classified handled vs technical. Handled business outcomes complete without BullMQ retry (replay stays per-resource from Sync Status); technical processor failures retry with the shared policy and are counted separately. System Health shows the split when the API provides it; legacy snapshots keep the split unknown instead of inventing one." },
      { kind: "Improved", text: "Torn API diagnostics: HTTP errors are read once, bounded and never throw raw. Logs carry category (torn_error/http_403/http_429/http_5xx/invalid_json/…), status, content-type, a ≤512-char redacted body excerpt (API keys, bearer tokens, key=/secret=/password= patterns and emails redacted, including inside persisted Torn error messages) and truncation flags. Retry behaviour is unchanged: the client retries only retryable failures with exponential backoff." },
      { kind: "Technical", text: "Backups: the production backup script writes backup.meta (format version, timestamp, dump name/size/SHA-256, compose/env basenames, database) next to SHA256SUMS and verifies every backup it creates; --verify re-checks meta, sizes, gzip integrity and checksums read-only (exit 0 = intact). Retention stays conservative: only this script's own pre-<timestamp> directories, deleted only when beyond the newest 14 AND older than 30 days. Corruption detection is not tamper-evidence — store the digest off-host." },
      { kind: "Technical", text: "Database: migration 20261215130000_syncrun_partial_status widens the SyncRun status CHECK with 'partial' — expand-only (DROP+ADD of the same constraint), applied by the migrate one-shot before api/worker start. Application rollback needs no database restore: 2.16.0 writers only emit the old vocabulary and readers tolerate the new value." },
      { kind: "Improved", text: "Quality follow-up lands wholesale: strictly stricter TypeScript (unused locals, unchecked indexed access on web), lint warnings 47 → 0, digest-pinned base images with a pruned production stage, decimal-correct percentage rendering (1.005% now rounds to 1.01%), catalogue price sanity against glitch spikes, and a fail-closed GHCR Docker-config selection on deployment hosts (a preseeded wrong DOCKER_CONFIG can no longer silently break private image pulls)." },
    ],
  },
  {
    version: "2.16.0",
    summary:
      "Full quality remediation: all 58 findings from the 2.15.2 codebase audit are closed. Trading math can no longer present a negative cost basis as known, market movers are re-gated to the evidence rules their caption claims, every read path is bounded with honest disclosure instead of silent partial answers, and the worker/queue layer gained one shared retry factory, dead-letter counting and honest heartbeat semantics. One additive migration (17 CHECK constraints, rehearsed on a production copy). Companion tokens now expire after 90 days by default. Production dependency audit is clean.",
    changes: [
      { kind: "Fixed", text: "Trading integrity: priced negative journal corrections can no longer produce a negative cost basis presented as known (the audit's proven reproduction); future-dated journal entries are rejected beyond a 5-minute tolerance on schema, service and form alike; replay arithmetic is exact BigInt with safe-range withdrawal to 'unknown' instead of silent rounding; legacy rows with impossible basis present as unknown on every surface, including item analysis." },
      { kind: "Fixed", text: "Market truth: Market Overview movers are re-gated per item (priced, ≤48h fresh, ≥7 distinct days in the exact 30-day window, future rows excluded) and the caption now matches the code; the 500-candidate truncation and the 39/59 score caps are disclosed in the DTO and the UI instead of silently shaping results; portfolio/target valuation gates on real price-observation age where an observation exists; isolated price glitches are dropped while genuine regime shifts are kept." },
      { kind: "Improved", text: "Bounded reads with disclosure: dashboard, daily/weekly summaries and personal records now load newest-first capped windows (with analysisTruncated flags, availability downgrades and window labels) instead of unbounded full-history scans per request. Deal Finder scans are cached for 60s and reused by Market Overview instead of recomputing the catalog × 30 days per request." },
      { kind: "Fixed", text: "Worker reliability: API and worker producers share one queue factory (attempts/backoff/retention also on manual jobs); final job failures are counted, logged and surfaced in system health (owner-gated) with the failed set retained for replay; the 60s scheduler tick runs under a hard deadline and writes its heartbeat only after a completed tick, so a wedged engine can no longer look healthy; sync claims are compare-and-swap and zombie handlers stop at page boundaries via abort checkpoints." },
      { kind: "Technical", text: "Database: migration 20261215120000_db_check_constraints adds 17 CHECK constraints (status vocabularies, feeBps range, positive frequency) — expand-only, rehearsed on a production copy (all violation counts 0, row counts unchanged) and backward-compatible with 2.15.2 writers, so application rollback needs no database restore. Snapshot retention (default 730 days, newest observation per item always kept) and batched ingest (dense log walk ~10× faster) bound growth and latency." },
      { kind: "Fixed", text: "Security: production dependency audit is clean (zod, fastify and fast-uri patched; Prisma-pinned transitive advisories overridden to patched versions with the override scoped to the exact vulnerable pins); companion tokens default to a 90-day expiry with an explicit never-expire opt-out (existing tokens unchanged); GitHub Actions are SHA-pinned with least-privilege permissions and a high-severity audit gate; Redis persists via AOF + volume so restarts no longer lose queued work; the migrator container runs non-root and hardened." },
      { kind: "Improved", text: "Web and Companion: every API request time-boxes at 30s and range switches abort superseded loads; the item picker is fully keyboard operable (APG combobox); notification toggles are serialized against stale-payload races; accessibility basics landed (skip link, alert roles, aria-linked field errors with focus to first invalid field). The Companion can no longer overwrite a fresh cross-tab pairing from a stale tab, its lifecycle survives Torn replacing the page body, and its score cards disclose the confidence cap. Live Tampermonkey validation remains a separate manual step." },
      { kind: "Technical", text: "Known limitations (accepted, non-blocking): items with a catalog price but zero snapshots keep the legacy valuation path until their first observation; the notifications module keeps one documented import cycle; web component tests remain logic-level until a DOM harness lands; runtime images are not yet slimmed. No new environment variables are required; two are available (queue/scheduler tuning and snapshot retention) with safe defaults — see the release notes." },
    ],
  },
  {
    version: "2.15.2",
    summary:
      "Market Intelligence integrity: scores now require at least 7 distinct UTC observation days (same-day repeats can no longer pass as history), future-dated observations beyond a 5-minute tolerance are discarded, and thin evidence is capped (39 below 25% coverage, 59 at 25–50% coverage) so weak data can never present as a strong opportunity. A new Market tab shows catalog coverage honestly while history builds, with catalog-wide 7-day movers and the strongest gated signals. Catalog writes can no longer wipe a valid price with a zero or malformed reading, and the Companion gains score factors, signals and 30-day range on item cards plus compact score/thin-data markers on trade and bazaar lines. No database migration: deployments with existing history simply start gating/reporting correctly.",
    changes: [
      { kind: "Added", text: "Market Overview (Trading → Market): catalog coverage (priced items, items with ≥7/≥14 distinct days in the last 30 days, first/last observed day), 7-day movers (bounded candidate set; see release notes) and strongest gated signals — with an explicit 'history is still building' state while observation history is thin. Nothing is estimated." },
      { kind: "Added", text: "Companion item cards now show the server-computed score factors, signals, 30-day range/average/CV and confidence notes; trade and bazaar lines carry a compact (Score N) or (thin data) marker. No new endpoints or scopes; the Companion still performs no financial math." },
      { kind: "Fixed", text: "Scoring integrity: the ≥7-evidence gate counts distinct UTC days (not raw observations), observations more than 300 seconds in the future are discarded instead of earning freshness credit, scores are capped by 30-day coverage (39 below 25% coverage, 59 at 25–50% coverage), minConfidence 'partial' is a real floor, and margin-cursor sentinels no longer break paging after unscored items." },
      { kind: "Fixed", text: "Writer integrity: catalog prices are accepted only as positive safe integers — zero, negative, fractional or oversize readings become 'no usable price' and can neither wipe a stored valid price nor abort the catalog sync. Existing historical snapshot data is untouched; stored zero prices heal only when Torn reports a real price again." },
      { kind: "Fixed", text: "Companion settings lifecycle hardening: the open settings form (and typed input) survives HUD timer ticks, page churn and external removal of the panel host node; gear/collapse buttons no longer re-activate via Space/Enter after use." },
      { kind: "Technical", text: "No schema changes and no new dependencies or environment variables. Snapshot-based scoring and Market Overview need several days of accumulated daily observations before movers/signals populate — until then they report building history honestly instead of inventing signals." },
    ],
  },
  {
    version: "2.14.3",
    summary:
      "Trading Companion — a read-only userscript overlay that brings TornScope context onto Torn.com itself. On Item Market pages it shows each item's reference (30-day median) price, current price, your price targets, theoretical margin after fees, Opportunity Score when the data gates pass, both confidence axes and watchlist status — with one click to add an item to your TornScope watchlist. On Trade pages it renders a valuation receipt (market value, known purchase value, estimated proceeds after fees, kept strictly separate), and on your Bazaar page it values stock against known historical cost — unknown cost stays unknown, never replaced by today's price. The userscript holds no Torn API key and performs no financial math: every figure is computed by TornScope's existing shared calculator behind a revocable, scope-limited pairing token. Missing history is shown as unavailable, never invented. One additive migration (CompanionToken); two new opt-out environment switches; users who never install the Companion notice nothing.",
    changes: [
      { kind: "Added", text: "Item Market overlay: collapsible graphite panel (Paper/Ink themes follow your Torn theme settings) with per-item reference price, current price, deviation from the 30-day median, theoretical margin after the labelled fee assumption, Opportunity Score (only when the ≥7-observations/≤48h gates pass — otherwise the failing gate reasons are shown in plain words), Data and Liquidity Confidence, your enabled price targets with live state, and a one-click 'add to watchlist' that writes through the existing TornScope watchlist service." },
      { kind: "Added", text: "Trade receipt: when the trade page exposes its sides, offered items are valued per side with market value (catalog price), purchase value (your recorded TornScope cost basis where known), and estimated net proceeds (selling at the 30-day reference median with the Item Market fee preset) — four figures kept visibly separate, with partial totals flagged when any line lacks data. If the page structure does not identify a side, its items are valued but explicitly left unlabelled rather than guessed. The Companion never clicks Torn controls: it cannot accept, send or modify trades." },
      { kind: "Added", text: "Bazaar valuation: your listed stock valued at catalog market price, against known historical cost basis from your TornScope journal (scaled per unit, shown as unknown when the basis is unknown — today's price is never substituted), plus estimated net proceeds under the bazaar fee preset, your price targets, and score/confidence where the data gates allow." },
      { kind: "Added", text: "Pairing in Settings → Trading Companion: create a labelled pairing token (shown once, stored server-side only as a SHA-256 hash), see scopes and last-used time, and revoke any token instantly. Tokens authenticate only the Companion context endpoints — never your browser session, never token management, and never Torn. Rate-limited per token; the whole feature can be switched off with COMPANION_ENABLED=false." },
      { kind: "Improved", text: "Faster first snapshots after releases: on the first worker tick of a UTC day that has no price snapshot yet, one catalog sync is enqueued immediately instead of waiting for the per-user daily anchor (disable with SNAPSHOT_EARLY_TRIGGER_ENABLED=false). Still at most one observation per item per UTC day — the database unique constraint makes same-day repeats insert nothing." },
      { kind: "Technical", text: "Architecture: one additive table (CompanionToken, migration 20261212171745_companion_tokens, 40 total); the userscript (apps/companion, TypeScript, bundled by esbuild into the web image at /companion/tornscope-companion.user.js) contains no fee or scoring logic — it renders server-computed figures via GM_xmlhttpRequest with the token in script-manager storage only. Contracts live in @tornscope/shared (companion.ts); DB-backed suites cover token lifecycle, scope enforcement, session-cookie rejection on the token surface, trade/bazaar valuation honesty (unknown cost stays null), and the snapshot early-trigger decision." },
    ],
  },
  {
    version: "2.14.2",
    current: false,
    summary:
      "Deal Finder — the third Trading Series release. Trading gains a Deal Finder with four views: Opportunities (items passing hard data gates, ranked by a fully itemised Opportunity Score), Item Analysis (median/volatility/deviation against your own observations, position and targets), a Profit Calculator, and Saved Deals. Everything is computed from TornScope's own daily price observations: below 7 observations in 30 days or with a stale last observation, no opportunity is shown at all — an empty list is the honest result while history builds. Fees are labelled, source-dated assumptions you can override per calculation. One additive migration (SavedDeal); saved deals are personal plans and never touch your portfolio or journal.",
    changes: [
      { kind: "Added", text: "Opportunities scanner: items with at least 7 daily observations in the last 30 days and an observation within 48 hours, priced against their 30-day median observation. Filter by search, minimum score, minimum theoretical margin, maximum buy price, data confidence, watchlist/portfolio membership, and sort by score, margin, biggest dip or freshness. Each row shows the score's factor breakdown on hover; the score is a ranking aid, not a profit probability, and the theoretical margin assumes selling at the median price — never guaranteed." },
      { kind: "Added", text: "Item Analysis: 30-day median/average/min/max, volatility, deviation from median, position and average acquisition cost when known, your price targets with live state, and the three separate reliability axes — Opportunity Score, Data Confidence, and Liquidity Confidence (observation-evidence tiers from Unknown to Strong). Liquidity here describes how regularly TornScope could observe a price; Torn exposes no per-item sales volume, so none is claimed or estimated." },
      { kind: "Added", text: "Profit Calculator: buy/sell/quantity with sale-channel fee presets (Item Market 5% and anonymous-listing 15% assumptions from Torn's published ramp, Own Bazaar and direct trade at 0% — Torn publishes no fee schedule in its API, so every preset is source-dated, labelled and overridable in basis points), conservative/realistic/optimistic sell scenarios against the 30-day median, exact break-even buy and sell prices, and floor-rounding of the sale fee stated in the open. The same calculation code runs in the browser and on the server." },
      { kind: "Added", text: "Saved Deals: save any calculation as a personal plan (watching/interested/purchased/sold/rejected — labels only) with its expected net computed from the inputs and recomputed whenever prices or fees are edited. Saved deals are deliberately separate from your journal: they never create transactions, positions or profit figures. Plus a new watchlist_opportunity alert: when an active watchlist item's score first reaches your threshold, you get one alert per episode (quiet hours and deduplication included); thin or stale data never fires." },
      { kind: "Technical", text: "Data model: one additive user-scoped table (SavedDeal, migration 20261212160000_saved_deals, 39 total); the scanner computes on read from TornItemPriceSnapshot with batched reads and JS-side aggregation (verified against a synthetic 1,500-item × 90-day dataset) and keyset pagination — no persisted evaluations, no extra Torn calls. Scoring, gates and liquidity criteria are pure functions with unit tests; DB-backed suites cover gates, filters, cursor paging, Saved Deals CRUD with cross-user isolation, and the alert episode lifecycle. No new dependencies or environment variables; deliberately no live listing fetches, sales-volume estimates or deal scoring promises." },
    ],
  },
  {
    version: "2.14.1",
    current: false,
    summary:
      "Market Intelligence — the second release of the Trading Series. Item Intelligence gains real price history: TornScope records a daily observation of Torn's reported market price for every catalog item (collected inside the existing catalog sync — no extra Torn API calls), and charts it over 24h / 7d / 30d / 90d / all with minimum, maximum, average and change. History builds forward from the first collection and is never reconstructed: days without an observation stay absent, never drawn as $0, and a single observation honestly reports that a change needs at least two. Trading Overview gains watchlist movers once enough observations exist. One additive migration; no new dependencies or environment variables. Deal Finder (2.14.2) builds on this series next.",
    changes: [
      { kind: "Added", text: "Price history in Item Intelligence: an ECharts line chart of observed market prices with a period selector (24h, 7d, 30d, 90d, all), last observed price with its age, minimum, maximum, average, absolute and percentage change, and the observation coverage behind every figure. Each point is a day TornScope actually observed Torn's reported market price — the chart never invents, carries forward or zero-fills missing days, and says plainly when a window holds fewer than two observations." },
      { kind: "Added", text: "Watchlist movers on the Trading Overview: your active watchlist items ranked by their largest absolute observed price movement over the last 7 days, each linked to its Item Intelligence page. Items need at least two observations to appear — on a fresh deployment the panel simply stays empty until collection has gathered history, rather than showing invented movement." },
      { kind: "Technical", text: "Data collection: one new global table (TornItemPriceSnapshot, migration 20261212150000_market_price_snapshots, 38 total) stores forward-only observations written by the existing catalog sync from the same payload that refreshes item prices — at most one observation per item per UTC day (the first sync of the day wins), positive reported prices only, idempotent under retries and multi-user syncs. Every row carries its source and quality (observed Torn market price): an observation is not a transaction, a listing or a holding, and the series is labelled as such everywhere it appears. No backfill is performed — history starts at first collection. Window statistics (first/last/min/max/average/change) are computed server-side by a pure analytics module and covered by unit, engine-idempotency and DB-backed API tests, including explicit unavailable/incomplete coverage states." },
    ],
  },
  {
    version: "2.14.0",
    current: false,
    summary:
      "Trading Foundation — the first release of the Trading Series (all trading work now ships under 2.14.x). A new Trading section turns your item trading into one honest ledger: record buys, sells, adjustments, deposits and withdrawals; every position's cost basis, realized P&L and unrealized valuation is recomputed from that journal server-side, with unknown prices shown as unknown — never as $0 or today's market price. Includes a watchlist with planning prices and alert-ready price targets, plus per-item intelligence. Market-price history (2.14.1), Deal Finder (2.14.2), the browser companion (2.14.3) and Trading Intelligence (2.14.4) follow in this series; none of that is in 2.14.0. One additive database migration; no new dependencies or environment variables.",
    changes: [
      { kind: "Added", text: "Trading overview: portfolio value, invested value (known cost bases only), realized P&L, unrealized P&L as a labelled valuation, holdings and watchlist counts, targets currently satisfied, best/worst performers and recent transactions — each figure carries its completeness, and unknowns render as “—” with coverage counts instead of a fabricated total." },
      { kind: "Added", text: "Watchlist: follow catalog items with notes, desired buy/sell prices, a min–max range, an active/inactive state, and sorting/filtering. Market prices show their catalog freshness honestly (last sync touch, about daily — not a price-change time)." },
      { kind: "Added", text: "Portfolio: per-item quantity, weighted-average cost, total basis, current estimated value, unrealized P&L and realized P&L — all derived by replaying your transaction journal. Buying more of an item blends the average correctly; selling realizes only proceeds minus cost basis (a buy is a conversion, never an expense; sale proceeds are never income). Sales whose cost basis was never recorded are excluded and flagged partial, never estimated at today's price." },
      { kind: "Added", text: "Transaction journal: buy, sell, adjustment, deposit and withdrawal with quantity, price each, fee (buy fees count toward cost basis; sell fees reduce proceeds), date, source and note. Add, edit and delete with filters by item, type and period; every change recomputes the affected position from the full journal, and an optional client reference makes retries idempotent so a double-submit can never double-count." },
      { kind: "Added", text: "Price targets: alert-ready thresholds per item (“at or below $X” / “at or above $X”) with live satisfied-now state against the current catalog price. Firing them through the alerts engine arrives in a later 2.14.x release; the stored model is ready for it. Item intelligence brings it together per item: position, realized/unrealized, watchlist status, targets and recent history — and states plainly that historical prices are not available yet (2.14.1), rather than reconstructing them." },
      { kind: "Technical", text: "Data model: four additive user-scoped tables (TradingWatchlistItem, TradingPriceTarget, TradingPosition, TradingTransaction) in one expand-only migration (20261212140000_trading_foundation, 37 migrations total); no existing table is altered and no backfill is needed. Positions are a stored projection recomputed by replay inside the same database transaction as each journal change. The Torn money ledger (MoneyEvent) is untouched — trading entries are user records and never masquerade as Torn-log facts. Financial rules are documented in docs/TRADING.md and covered by unit tests (weighted average, fees, unknown basis, oversell, adjustments, rounding) plus a DB-backed API suite including cross-user isolation. No new dependencies, queues or environment variables; deliberately no price history, deal scoring or userscript in this foundation release." },
    ],
  },
  {
    version: "2.13.3",
    current: false,
    summary:
      "Quality, Notifications & Live UX: a complete audit of every notification type and delivery path, with destination-aware travel warnings (\"Landing in UAE in 2 minutes\"), several silently-dead timers repaired, and duplicate/stale-push paths closed. Live becomes the default landing page (Overview moves to /overview), the desktop live-resource strip wraps instead of clipping, and the PWA icon adopts the editorial ink-and-gold identity. No database migration, no new dependencies and no new environment variables.",
    changes: [
      { kind: "Fixed", text: "Travel notifications name the destination: warnings now read \"Landing in UAE in 2 minutes\" / \"Landing in Torn in 5 minutes\" (returning home) and actual landings read \"Landed in <place>\", resolved dynamically from Torn's canonical travel state (target country outbound, Torn while returning) and persisted with each scheduled deadline. When the destination is unknown, the honest generic wording is used — never a fabricated place, and never \"Landing from TornScope\"." },
      { kind: "Fixed", text: "Dead timers repaired: the worker's live fetch read non-existent Torn v2 fields for education (timeleft) and bars (fulltime), so education-complete, nerve-full and bar-capped notifications could never fire. They now read education.current.until and bars full_time, with the same timestamp normalization the Today service uses." },
      { kind: "Fixed", text: "Timeline notifications no longer suppress repeats forever: dedupe was keyed on templated timeline titles alone (\"Money receive\"), so the second identical event — ever — was silently dropped. Each real timeline row now carries its own stable identity. Education and bank maturity now have exactly one producer (the live timer), ending duplicate pushes with divergent wording." },
      { kind: "Fixed", text: "Delivery honesty: push provider TTL is now clamped to each fact's remaining usefulness window (a stale \"Landing in 2 minutes\" can no longer arrive fresh after landing, and the service worker drops expired pushes); a due travel warning still fires if the Torn API briefly fails at the due instant; alert-rule quiet hours are respected by the push bridge; timer events carry their true fact time so long-finished timers expire as stale after downtime; partial API responses can no longer fabricate landings/completions; a goal achievement is no longer consumed while its notification toggle is off, and a fact delivered by both the canonical notifications and a Proactive Alert rule now pushes only once (your settings on each surface are preserved)." },
      { kind: "Improved", text: "One wording everywhere: bank maturity (\"…has matured — collect your funds\"), education completion, energy near-full and OC-soon remaining time now read identically across push, the in-app inbox, delivery history and diagnostics; outgoing-payment amounts no longer double-negate; sync recovery names the resources that actually recovered." },
      { kind: "Added", text: "Live is the default landing page: opening TornScope (or the installed app) lands on Live, the compact live dashboard formerly at Today. The /today URL and all its date/weekly deep links are unchanged (the page is now titled Live), and Overview remains fully available at /overview. Old bookmarks to / redirect to Live; onboarding and demo flows are unchanged." },
      { kind: "Fixed", text: "Desktop live-resource strip: below the desktop breakpoint the familiar one-row finger-swipe is unchanged; at desktop widths the strip now wraps onto a second slim row instead of silently clipping trailing items (timers, Education, the Live link) beyond the container." },
      { kind: "Improved", text: "PWA branding refresh: the old cyan crosshair icon is retired. Favicon, installed-PWA icons (192/512/maskable), the Apple touch icon (now properly opaque) and the notification icon/badge now share the editorial identity — Dark Ink field, restrained gold T monogram, cream rule — generated from one script (scripts/generate-pwa-icons.mjs) so the assets can never drift apart again. Manifest theme/background colors follow (#16130f)." },
      { kind: "Technical", text: "No database migration (36 migrations, unchanged), no new dependencies and no new environment variables. The persisted travel-deadline JSON gains an optional destination field; older schedules without it keep working with generic wording. Extensive regression coverage: destination copy, v2 live-fetch fields, unobserved-selection guards, scheduler due-on-fetch-failure, push expiry TTL, timeline repeats, bridge deferral, goals gating, Live-first routing, hotbar wrap and PWA asset dimensions/colors." },
    ],
  },
  {
    version: "2.13.2",
    current: false,
    summary:
      "Live & Today: the Today page becomes a compact, mobile-first live operations dashboard inside the unchanged 2.13.1 editorial identity. Resources become scannable tiles with full-recovery countdowns, cooldowns gather into one ledger with unmistakable Ready states, travel collapses to a one-line status band, and your participating Organized Crime appears on Today for the first time. Overview still tells the story of your Torn life; Today now tells you what is happening right now — with substantially less scrolling on mobile. Presentation only: no API, database or data-collection changes, and no schema migration.",
    changes: [
      { kind: "Added", text: "ResourceBars on Today: Energy, Nerve, Happy and Life as compact tiles (2×2 on mobile, four across on desktop) showing current/maximum, percentage, a progress bar and the full-recovery countdown with its absolute completion time. Stacked bars keep their real over-cap numbers, a bar at its natural cap reads Full, and unknown regeneration reads as an honest dash — never a fabricated timer." },
      { kind: "Added", text: "Cooldown center (TimerLedger): drug, booster and medical cooldowns, your participating Organized Crime, education and bank investment now read as one compact ledger in a fixed order. Ready states are chips (a mature bank investment warns as Ready to collect), active rows show the countdown and completion time, and unavailable or inactive entries say so instead of disappearing. Bank rows keep the expected payout and projected profit; education rows name the course." },
      { kind: "Added", text: "Participating Organized Crime on Today: the at-a-glance OC row (name, tier, Planning/Recruiting state and ready-at countdown, linking to Faction) reuses the Overview cockpit's existing fetch. If that fetch fails, the row honestly reads Unavailable rather than silently vanishing." },
      { kind: "Improved", text: "Travel presentation: destination, landing countdown, arrival time and a thin flight-progress bar in one compact band on desktop beside the ledger and as a single line on mobile; at home, abroad and unavailable states each collapse to one honest line with links to Travel history and Torn." },
      { kind: "Improved", text: "Mobile density: the live section that previously pushed the first cooldown below a phone's first screen now fits resources, every cooldown, travel status and the upcoming list in roughly the first viewport at 390px — with no horizontal scrolling. The slim masthead keeps date, identity, status, sync state and Refresh in one glance." },
      { kind: "Technical", text: "Same live semantics, new projection: every state still derives from the one canonical live board shared with Overview (identical payload and clock, identical state), polling, stale-while-revalidate and server-clock correction are unchanged, and the Daily/Weekly account record remains on Today below the live dashboard. No API, database, worker or data-collection changes, and no schema migration. Evidence (32 before/after captures across themes, viewports and scenarios) lives in docs/ui-redesign-2.13/live-today/." },
    ],
  },
  {
    version: "2.13.1",
    current: false,
    summary:
      "Patch on 2.13.0 (Editorial Financial Intelligence): fixes a test pin that still referenced the retired Header component after the masthead migration. No behaviour, presentation or data changes — the 2.13.0 editorial redesign is unchanged.",
    changes: [
      { kind: "Fixed", text: "Hosted CI on the 2.13.0 merge commit failed in the DB-backed test step: the onboarding environment-presentation pin read the retired Header component file. The pin now reads the editorial Masthead, which carries the same PUBLIC_ENV_LABEL chip. Test-only fix; ships as 2.13.1 per the immutable-tag policy (2.13.0 was never deployed)." },
    ],
  },
  {
    version: "2.13.0",
    current: false,
    summary:
      "Editorial Financial Intelligence: a complete visual generation change, not a restyle. TornScope is now composed like a premium private financial publication — a newspaper masthead and section navigation instead of the sidebar, serif headline figures, ruled sections, charts as captioned analytical figures, and a dedicated Sections Index — across every route. The signature Then & Now figure aligns net-worth and total-battlestat history on one shared date axis. Presentation only: no API, database or data-collection changes, and no schema migration.",
    changes: [
      { kind: "Added", text: "Then & Now (Overview and Progression): net-worth development and total-battlestat development drawn on one shared date axis in a single captioned figure, with a linked tooltip reading both series at the same moment. Days without observations break the line rather than interpolating, each series' observed window is stated in the caption, and alignment implies a shared timeline, never causation." },
      { kind: "Added", text: "Sections Index (/sections): a newspaper-style contents page listing every route by desk — Finance, Character, Play, Record, System — with one-line descriptions, reachable from the gold Sections button in the masthead and designed to work at phone width." },
      { kind: "Improved", text: "New navigation architecture: the permanent sidebar, top header and bottom tab bar are replaced by an editorial masthead (dateline, player and level, sync status, alerts bell with unread count, identity) over a small-caps section row, plus a slim sticky live-status strip (energy, nerve, happy, life, ready cooldowns and upcoming timers) that keeps critical state visible on every page without dominating the reading column." },
      { kind: "Improved", text: "Flagship pages recomposed as editorial reports: Overview as an account headline with the net-worth figure, Then & Now, a drop-cap lede, the why-it-moved ledger and a Bulletin rail; Economy as a balance-sheet headline with the wallet bridge visualised above its exact reconciliation; Progression as a character report headed by the total-battlestats figure; Combat as facing directional columns with share bars and each figure stated once." },
      { kind: "Improved", text: "Paper and Ink editions: both themes were designed as first-class editions — warm paper with lifted sheets and gold rules in light, warm ink with cream type in dark — with serif figures leading statistics, ruled sections replacing card grids, and charts presented as captioned figures. Existing appearance preferences (theme, accent, canvas, density, motion) continue to work unchanged." },
      { kind: "Improved", text: "Every remaining route migrated in the same language — Today as a day report, Changelog as dated articles, Sync with a serif fleet-pulse headline, Alerts as ruled notices whose unread state is a gold rule, a dot and the word “Unread”, Welcome as an editorial cover — while dense ledgers, tables and settings stay dense and efficient. Mobile layouts were recomposed per page (no horizontal page overflow at 390px) rather than shrunk from desktop." },
      { kind: "Technical", text: "Presentation-only release: no API, database, worker or data-collection changes, no schema migration and no new dependencies; historical definitions, compare behaviour, URL state, permissions and alert behaviour are preserved. The retired sidebar/header/tab-bar components were removed (their safe-area handling moved to the masthead/layout); the LiveNow board component remains in-tree test-pinned but unmounted, superseded by the live strip and Today's editorial board. Design-challenge evidence (three concepts, screenshots) and the full audit trail live in docs/ui-redesign-2.13/." },
    ],
  },
  {
    version: "2.12.0",
    current: false,
    summary:
      "UI Foundation: a consistency release, not a visual rebrand. Every route now renders on one shared design system — the same KPI cards, section headers, notices, segmented controls and dialogs everywhere — with responsive tables that no longer hide columns on mobile, proper keyboard and tab semantics, and corrected settings/appearance behaviour. Presentation only: no API, database or data-collection changes, and no schema migration. The larger visual redesign is a separate future project (2.13.0).",
    changes: [
      { kind: "Improved", text: "Shared design-system components across all routes: KPI cards and stat strips, section headers, notices, coverage banners, disclosures, progress bars, expandable rows and segmented controls replace the per-page hand-rolled tiles and strips, so Overview, Economy, Progression, Crimes, Combat, Activities, Records, Insights, History, Notifications and Settings all present figures the same way. All calculations, URL state and figures are unchanged." },
      { kind: "Improved", text: "Responsive tables and mobile layouts: columns that were hidden on small screens are present again (Activity, Logs), tables now scroll with every column available, cramped fixed grids on phones were corrected, and the mobile navigation sheet gained a focus trap and body scroll lock." },
      { kind: "Improved", text: "Accessibility and keyboard navigation: tab rails are real tablists with arrow-key roving, segmented controls expose pressed state, touch targets are at least 40px, and the app's remaining native confirm()/alert() calls were replaced by a focus-trapped dialog component with Escape and backdrop cancel." },
      { kind: "Improved", text: "Dialogs and notification UX: deleting a goal, backfilling sync history and removing an alert channel now ask through the shared confirmation dialog instead of browser-native prompts; stale-data and coverage banners use one consistent notice treatment; the Faction page gained ?tab= deep links, and the legacy organized-crimes/ranked-wars subroutes redirect to the right tab." },
      { kind: "Fixed", text: "Settings and appearance corrections: resetting appearance now also resets the canvas choice (it was silently kept), the theme preview follows the chosen accent, the danger zone lost its double border, custom date inputs no longer force a dark color scheme, and the Timeline no longer drops event descriptions on mobile." },
      { kind: "Fixed", text: "Logs: a failed load-more no longer replaces the already-loaded table — the error appears separately with a retry, keeping the rows you were reading." },
      { kind: "Technical", text: "Presentation-only release: no API, database, worker or data-collection changes, no schema migration and no new dependencies. Historical analytics definitions are untouched. Known exceptions carried honestly: native title tooltips remain (a dedicated tooltip component is deferred to its own reviewed pass), Combat's directional columns and Travel's table/card trip log stay as documented deliberate exceptions, and Education keeps its documented hidden date-range reload. The audit trail of the migration lives in docs/ui-refresh-2.12/." },
    ],
  },
  {
    version: "2.11.0",
    current: false,
    summary:
      "Historical analytics expansion: TornScope now closes the Phase 0 collection gaps and lets you measure change over time. Money and education positions are snapshotted hourly, seven more money-log categories are collected, and long histories resume cleanly instead of restarting at the page cap. On top of that history sit Period-over-Period compare blocks on Overview, Economy and Progression, Personal Records, a unified Progression Timeline and a Weekly Summary. Two EXPAND-ONLY migrations add the new snapshot tables and nullable walk-resume columns; no existing history is touched, rewritten or fabricated.",
    changes: [
      { kind: "Added", text: "Period-over-Period compare: Overview, Economy and Progression can show the previous equivalent period next to the current one (?compare=prev), with honest coverage labels — windows that cannot be proven from collected history report coverage instead of zeros." },
      { kind: "Added", text: "Personal Records and the Progression Timeline: all-time records are gathered over the full collected history (not a mislabelled recent window), and Progression gains a unified timeline section combining the existing evidence families." },
      { kind: "Added", text: "Weekly Summary on Today, backed by a weekly_summary_ready notification produced on the Monday-local gate with content-week deduplication, so a week is summarised once — never replayed." },
      { kind: "Added", text: "Hourly MoneySnapshot and change-gated EducationSnapshot collection from the live-only /user/money and /user/education endpoints. History starts at deploy: snapshot series are never backfilled or fabricated retroactively, and education completions are dated by observation window only." },
      { kind: "Added", text: "Seven more money-log categories are now collected (vault, hunting, missions, racing, bounties, education, ammo), widening money-history coverage for existing profiles from their initial-window start." },
      { kind: "Improved", text: "Resumable backward walks: when a paginated history walk reaches the page cap before its boundary, the next run resumes below the last seen position segment-by-segment instead of restarting at the newest page forever (new nullable walkBoundary / walkResumeBefore / walkInitial / walkNewestSeen state on SyncState and SyncCategoryState; existing rows read NULL = no walk in flight)." },
      { kind: "Improved", text: "SyncRun retention: sync-run metadata is pruned to 90 days in daily maintenance (per profile, batched, count-logged), keeping the operational history bounded without touching user history." },
      { kind: "Fixed", text: "Cursor-gap closure: incomplete walks (max_pages, cursor_stalled, callback_stop) no longer advance any cursor — category, resource watermark, attacks or events. Affected categories stay due and drain on later runs instead of silently skipping a segment of history. Already-gapped categories still need the documented one-time restart-backfill; this release prevents new gaps." },
      { kind: "Technical", text: "EXPAND-ONLY migrations: 20261210090000_p0_money_education_snapshots creates the two snapshot tables (empty at deploy) and 20261210120000_p0_walk_resume_columns adds nullable walk-resume columns. No existing table, column or row is altered or dropped. Apply migrations before the 2.11.0 app starts (the Compose migrate service enforces the order); the previous 2.10.3 application tolerates the expanded schema, so an application rollback does not require a schema downgrade. No new environment variables; API additions are backward-compatible." },
    ],
  },
  {
    version: "2.10.3",
    current: false,
    summary:
      "Patch release: travel pre-landing warnings work again with the Torn API v2 live /user payload. The live timer reader now recognises an in-flight selection from time_left > 0 and uses arrival_at as the stable landing instant, with a now + time_left fallback and unchanged legacy v1 compatibility. No schema migration and no new environment variables.",
    changes: [
      { kind: "Fixed", text: "Travel pre-landing warnings (T-10 / T-5 / T-2) are restored: the live /user reader no longer looks for a legacy v1 `traveling` boolean that the v2 response never returns, so a flight is observed, a deadline is persisted and the deadline engine can schedule and deliver the warnings again." },
      { kind: "Fixed", text: "Live v2 detection treats a positive `time_left` as an in-flight flight and uses `arrival_at` as the stable landing instant; when `arrival_at` is absent or in the past it falls back to `now + time_left`. A grounded selection is observed as 'no flight' without fabricating a landing." },
      { kind: "Technical", text: "Legacy v1 payloads with a `traveling` boolean remain supported. Unobserved travel is still never turned into a landing (F13), and a failed fetch still leaves the persisted schedule untouched." },
      { kind: "Fixed", text: "A stale future `nextEligibleAt` value could block live notification evaluation even while a travel deadline was due. With v2 detection restored, the deadline-aware due check and bounded wake take effect again; the affected production notification state was cleared. No new migration is involved." },
    ],
  },
  {
    version: "2.10.2",
    current: false,
    summary:
      "A delivery-correctness patch for travel warnings, timer transitions and notification copy. Travel landing heads-ups are now scheduled against persisted deadlines instead of chance evaluation ticks, timer-transition notifications that a regression had computed but never delivered are ingested again, drug/medical/booster cooldown alerts are distinct, and notification events record lifecycle instants where they are actually observed. A safe EXPAND migration adds nullable observability columns and must be applied before the 2.10.2 app starts.",
    changes: [
      { kind: "Fixed", text: "Travel landing warnings are deadline-scheduled rather than left to a generic evaluation tick: independent T-10, T-5 and T-2 pre-landing thresholds plus a distinct actual-landing event are persisted against the observed landing timestamp and reconciled on every fresh observation. A missed or quiet-hours-deferred deadline expires at its honest usefulness instant (never past landing) instead of producing a late heads-up, and a failed or partial observation leaves the schedule untouched rather than fabricating a landing." },
      { kind: "Fixed", text: "Timer-transition delivery restored: a regression had computed diffTimerTransitions() events and then discarded them, silently dropping cooldown, release, education, bank and nerve notifications. Those transitions are now ingested through the canonical notification path again." },
      { kind: "Fixed", text: "Drug, medical and booster cooldown alerts are now distinct events with their own copy. Drug cooldown copy never names a specific drug: the Torn cooldown selection exposes only a remaining-seconds value, and stored item history is not an authoritative prediction of the next use, so the wording stays generic." },
      { kind: "Added", text: "Notification events record lifecycle instants when they are actually observed (detected, scheduled, evaluated, dispatched, provider-accepted), plus event source, expiry reason and the stable dedupe key. Delivery history exposes these fields; aggregate push health is derived from real ledger totals and a whole-ledger SQL average. Provider acceptance is reported as acceptance only — never as a device display receipt." },
      { kind: "Technical", text: "EXPAND-ONLY migration: the new lifecycle columns are nullable and existing history is untouched. The 2.10.2 migration MUST be applied before the 2.10.2 api/worker start (both fail fast with an actionable error otherwise); docker-compose.unraid.yml enforces this via the one-shot migrate service. The deadline schedule itself lives in the existing NotificationState.systemState JSON column and needs no migration." },
    ],
  },
  {
    version: "2.10.1",
    current: false,
    summary:
      "A reliability patch for Proactive Alerts and Web Push. New alert pushes could be permanently starved by older ones, and stale pushes could arrive hours after the fact. This release adds a persistent push cursor, a central wire-level TTL/urgency policy, honest expiry for late deliveries, stable cooldown episodes, and push health on Sync Status. No new triggers, no schema migration, no new environment variables.",
    changes: [
      { kind: "Fixed", text: "Web Push starvation: the alert→push bridge re-read every committed alert since push activation on each tick, ordered oldest-first with a 20-row cap. Once a profile had more than 20 alerts, those oldest rows (already deduped) filled every batch and a new cooldown push never went out. The bridge now keeps a cursor in the existing NotificationState state, keyed on commit time, so backlogs drain across ticks. On upgrade the cursor starts at now(): existing history is not replayed, so there are no duplicate pushes." },
      { kind: "Fixed", text: "No more mosterd na de maaltijd: deferred flushes and bounded retries now share one expiry gate. A push whose usefulness has passed is recorded as expired in the delivery ledger (never silently dropped, never delivered late), and a retry is never scheduled beyond its expiry instant." },
      { kind: "Fixed", text: "Wire-level push options were missing entirely: web-push silently applied a four-week TTL and normal urgency to every message. A central policy, generated from the existing notification registry, now sets Urgency, TTL and topic per type — actionable triggers (cooldown ready, OC ready, travel landed, bank matured, energy full) get high urgency and a one-hour TTL; informational ones get normal urgency and 12 hours." },
      { kind: "Fixed", text: "Cooldown episodes now use a stable per-kind occurrence id in rule state instead of the reconstructed timer end, which drifted with every live fetch. A new cooldown always opens a fresh episode; a fluctuating end cannot mint a second one. Upgrade seeding keeps existing in-flight cooldowns on the same dedupe key, so no duplicate push appears after deploy." },
      { kind: "Added", text: "Sync Status shows Web Push health — waiting, deferred (quiet hours) and failed event counts, last error category, last successful push and the age of the oldest unfinished event — without digging through logs." },
      { kind: "Technical", text: "No Prisma migration: the push cursor and cooldown occurrence ids live in existing JSON state columns. No new env vars, no Compose changes, no new triggers. Quiet hours still defer (never drop) and episode closing on real recovery is unchanged. README, .env.example pin, docs/ALERTS.md, docs/NOTIFICATIONS.md and the release notes are back in line with the code." },
    ],
  },
  {
    version: "2.10.0",
    current: false,
    summary:
      "Proactive Alerts, production-ready: the trigger catalogue grows from 8 to 16 triggers — each with its own category, severity, dedupe scope and confidence label; every alert now carries a provenance object (where the fact came from); the Alerts page moves under Intelligence with filters, snooze and an explanation panel; and every alert can now also trigger a Web Push — per trigger on/off, with thresholds editable inline in Settings → Notifications. Quiet hours defer instead of dropping. Unavailable data stays \"—\" — never 0.",
    changes: [
      { kind: "Added", text: "Alerts — eight new triggers: net-worth drawdown vs. the 7-day baseline, bar-capped (energy/nerve/happy, at most one per day), bank maturity and OC almost-ready (horizon threshold), goal milestones (the same 50/75/90% breaks as the push engine), rehab advice (drug-volume proxy, honestly labeled as a proxy — Torn publishes no addiction meter), overdose spike (only above 2× your own baseline), and training stagnation. The catalogue declares per trigger a category (economy/progression/health/travel/combat/operational), severity, dedupe scope (per-incident/per-episode/per-day), confidence label and default." },
      { kind: "Added", text: "Web Push for alerts: every trigger has its own push type (alert_<trigger>) in Settings → Notifications — per-trigger on/off, with per-trigger rule thresholds editable inline (stored in the alert rule config, a single source of truth). An alert episode pushes exactly once: the delivery ledger's dedupeKey covers profile dedupe, ticks and restarts. During quiet hours the push is deferred with a deliverAt timestamp in the delivery history — never silently dropped." },
      { kind: "Added", text: "Every alert carries a provenance object (confidence, source tables, observed period, honest caveats) visible in the inbox; episodes are formally defined and close only on genuine recovery — data-quality problems (stale/missing snapshots) never reopen an episode. Drawdown and net-worth-drop episodes never share a namespace." },
      { kind: "Added", text: "Alerts page under Intelligence: filter by category and severity, snooze per trigger type (pauses evaluation without losing state), an activity timeline per trigger, and acknowledge as before. Unread alerts appear at the top of the Command Center feed — priority over cooldowns, goal milestones and insights." },
      { kind: "Improved", text: "Alerts navigation moves from System to Intelligence (alongside Goals, Insights and Command Center); quiet hours now behave as deferral rather than suppression: the AlertDelivery ledger shows \"deferred until <timestamp>\" and the Discord row goes out at that moment (in the absence of channels the deferral disappears without further action). lastState/episode memory survives both snooze and deferral." },
      { kind: "Fixed", text: "The in-app changelog stopped at 2.8.4 — the missing 2.9.0 entry (Proactive Alerts MVP + audit fixes F1–F4) has been restored." },
      { kind: "Technical", text: "New evaluators are pure functions in packages/shared with a documented reason for every ineligible path; migrations 20261124180000_alert_provenance (nullable provenance JSONB), 20261124191555_alert_rule_snooze (nullable snoozedUntil) and 20261124203000_alert_delivery_deferred (nullable deferredUntil) are all three SAFE EXPAND. Parameterized fake-zero test across all 16 triggers: unavailable data never yields a fabricated zero. The stocks_benefit trigger is deliberately not included: no honest deterministic implementation exists without holdings history (docs/STOCKS.md, Known Limitations in docs/ALERTS.md)." },
    ],
  },
  {
    version: "2.9.0",
    current: false,
    summary:
      "Proactive Alerts MVP: a second, self-configurable alert layer alongside the push engine — eight built-in triggers (cooldowns, OC, education, bank, travel, net-worth drop, sync failure/recovery), per-rule quiet hours and Discord webhook delivery, with an in-app inbox as the delivery ledger.",
    changes: [
      { kind: "Added", text: "Alerts engine on the existing scheduler tick (no extra container or queue): one live/stored observation per account, per-rule evaluators as pure functions, and one transaction per logical alert — the (userId, dedupeKey) unique constraint makes every replay idempotent." },
      { kind: "Added", text: "Discord channel with SSRF guard (official webhook hosts only, no redirects), AES-256-GCM encryption at rest, a masked preview in the API and bounded retries that respect Discord's retry_after; test notification without touching rule state." },
      { kind: "Added", text: "In-app inbox: one row per logical alert with per-channel delivery statuses (pending/sent/failed/suppressed) — suppressed by quiet hours stays visible with a record, never silently discarded." },
      { kind: "Improved", text: "Audit fixes F1–F4: per-incident sync dedupe via the SyncState updatedAt stamp (a new incident on the same resource set can alert again), episode-scoped net-worth dedupe that only re-arms after recovery above the threshold, preserved queues for disabled channels, and deterministic decrypt failures." },
      { kind: "Technical", text: "Four new tables (AlertRule, AlertChannel, AlertDelivery, AlertChannelDelivery) with full cascade from User; the engine never evaluates demo profiles. Evaluation contract: first observation = baseline, stale gap = re-baseline, a failed fetch never touches the baseline." },
    ],
  },
  {
    version: "2.8.4",
    current: false,
    summary:
      "Account Effects & Unlocks: the proven Education and Merit data now summarize into combined active account bonuses — one row per effect family with its source(s) listed, merit figures exact (rank × verified formula), course figures quoted verbatim from official catalog text, never summed across sources. Unknown stays unknown.",
    changes: [
      { kind: "Added", text: "Education page — Account effects block: combined active bonuses (merits + completed courses) with source chips, earned degrees and honors; ability/feature unlocks Torn's API does not publish are stated as unknown rather than fabricated." },
      { kind: "Improved", text: "Merits — Current effects regrouped per effect family with percentage, flat and per-rank (special) semantics visually separated; where a completed course states the same family it appears on the same row from its own source." },
      { kind: "Technical", text: "Shared read-time account-effects derivation over the two proven sources only — no double counting across sources, no new upstream calls, no migration. Course effect strings without a stated number stay verbatim text." },
    ],
  },
  {
    version: "2.8.3",
    current: false,
    summary:
      "Merit-effects correctness: the effect formulas for Crime XP (id 14) and Education Length (id 15) were keyed to shifted catalog ids in 2.8.2 — the description anchors correctly blocked any wrong number, but both merits dropped out of the Current-effects summary. Ids verified against the live catalog; both now summarize (+3%×ranks crime XP, −2%×ranks course time).",
    changes: [
      { kind: "Fixed", text: "Current effects now include Crime XP and Education Length at their verified catalog ids — 2.8.2 summarized neither (the anchor guard refused the shifted ids rather than applying a wrong formula)." },
    ],
  },
  {
    version: "2.8.2",
    current: false,
    summary:
      "Education and Merits, made useful: a full Education section on Progression (current course with live ETA, completed/remaining, category degrees, earned-vs-future rewards, per-course filters) and a Current-effects block on Merits that states exactly what the invested ranks do — only where the per-rank formula is provably known.",
    changes: [
      {
        kind: "Added",
        text: "Education section on Progression: current course + live countdown, completed/total against the official 143-course catalog, per-category degree progress, the course list with All / Completed / In progress / Remaining filters plus search, and each course's reward/effect line from the catalog.",
      },
      {
        kind: "Added",
        text: "Earned vs future rewards, strictly separated: working-stat totals from completed courses never mix with what is still available; Torn publishes no completion history, and none is fabricated.",
      },
      {
        kind: "Added",
        text: "Merits — Current effects: computed from exact ranks and Torn's official descriptions with anchor-verified per-rank formulas (+50% bank interest, +20% mug money, +6% defense, −12% course time, weapon masteries grouped). Effects whose formula cannot be stated reliably stay in the ledger only.",
      },
    ],
  },
  {
    version: "2.8.1",
    current: false,
    summary:
      "Overview live-state repair: bars can never read Full while current is below max, percentages are derived from the real values at render time, and the browser cockpit snapshot is judged fresh by the payload's own fetch time — the chain that let a stale snapshot show Energy '25 / 150 — Full · 100%' and keep travel stale for hours.",
    changes: [
      {
        kind: "Fixed",
        text: "Overview and Today can no longer render a bar as Full while current < max: a cached \"full\" regenState is only believed when the values agree, and an expired full-at boundary on a stale snapshot honestly reads as \"stale — revalidating\" instead of a fabricated Full.",
      },
      {
        kind: "Fixed",
        text: "Bar fill percentages are derived from current/max at render time — a stale cached percent (e.g. 100% on a quarter-full bar) is never trusted, on either page.",
      },
      {
        kind: "Fixed",
        text: "The Overview cockpit snapshot is fresh or stale by the today payload's own fetchedAt, atomically. Re-saving the snapshot around an old payload (the previous behavior) no longer makes an hours-old cockpit look fresh and block revalidation — the root cause of bars, cooldowns and travel staying stale indefinitely.",
      },
      {
        kind: "Improved",
        text: "Corrupt cockpit snapshots (unreadable payload stamp, or a payload without the live-status bars subset) are rejected and removed so the next load heals instead of re-rendering the broken state.",
      },
    ],
  },
  {
    version: "2.8.0",
    current: false,
    summary:
      "Coverage expansion from already-stored history: the Combat, Racing and bounty families from your personalstats snapshots — hundreds of thousands of attacking events' worth of counters that TornScope stored but never showed — plus exact per-crime skill levels from the snapshot authority.",
    changes: [
      {
        kind: "Added",
        text: "Combat progression on the Progression page: attacks won/lost/stealthed, critical hits, defends, combat ELO, best killstreak, total cash mugged, largest mug, faction respect and ranked-war hits — exact snapshot deltas with rate/day over any range.",
      },
      {
        kind: "Added",
        text: "Racing and bounty counters: races entered/won, racing points and skill, bounty placed/received/collected values — all from the stored snapshot history.",
      },
      {
        kind: "Improved",
        text: "Crime skill levels now carry Torn's own snapshot authority: every crime shows the exact current level from your latest personalstats snapshot, including crimes with no skill-change log in the stored history (marked 'snapshot'); log-observed levels are never overwritten.",
      },
    ],
  },
  {
    version: "2.7.0",
    current: false,
    summary:
      "Event reward coverage: non-cash reward components that Torn's raw logs always carried — crime item and ammo gains, casino wheel prizes, job/company perks, stock benefit items and subscription rewards — are now parsed, valued from the item catalog where that is defensible, and shown next to the exact cash they never replace.",
    changes: [
      {
        kind: "Added",
        text: "Non-cash reward components on played activities: crime item gains (3,462 in the archive), crime ammo gains, casino wheel item/property prizes, job and company perks, stock benefit items and subscription rewards now appear as structured components with name, type and exact quantity.",
      },
      {
        kind: "Added",
        text: "Crimes page rows and the Rewards page show Other rewards per activity; the Activity page gains a Special rewards domain for the previously invisible perk/benefit families.",
      },
      {
        kind: "Improved",
        text: "Unpriced semantics: value is estimated only where the current item catalog prices the component — anything the catalog cannot price stays visible as 'unpriced', never zeroed, and is never mixed into exact cash totals.",
      },
      {
        kind: "Technical",
        text: "Historical reward-component backfill (dry-run first, idempotent): existing activity rows were stamped from the raw log archive (3,274 rows, 166 with components) and 41 missing special-reward events were inserted; the raw archive stayed read-only and a re-run reports zero.",
      },
    ],
  },
  {
    version: "2.6.2",
    current: false,
    summary:
      "Production regression fix: the Overview cockpit could permanently render every cooldown as green 'Ready' with frozen countdowns from a stale cached snapshot, while the Today page showed the truth. Corrupt payload stamps can no longer own the cockpit clock or suppress fresh live data.",
    changes: [
      {
        kind: "Fixed",
        text: "Overview cooldowns no longer freeze as 'Ready': a cached cockpit snapshot with an impossible (future-fetchedAt) stamp can never fast-forward the shared dashboard clock, and its stamp can never discard fresh live responses — the broken state now heals itself instead of surviving reloads.",
      },
      {
        kind: "Improved",
        text: "Clock-sync hardening: payload timestamps beyond a plausible api↔browser skew bound are treated as corrupt in one shared rule used by Overview, Today and the cockpit snapshot loader — both surfaces always derive identical state from the same payload.",
      },
    ],
  },
  {
    version: "2.6.1",
    current: false,
    summary:
      "Release-safety hardening — no features: the release pipeline itself was made production-safe (isolated smoke tests, immutable release tags, route-integrity guard, hermetic test environment), on top of 2.5.4's deterministic test lifecycle.",
    changes: [
      {
        kind: "Technical",
        text: "Docker smoke tests now run fully isolated under their own compose project and can never touch production resources; release tags are immutable and the CI route-integrity check prevents SvelteKit route pages from being silently ignored or untracked.",
      },
      {
        kind: "Technical",
        text: "Hermetic test environment: test runs use only safe, dedicated test database/Redis configuration, keeping the deterministic test lifecycle from 2.5.4 intact.",
      },
    ],
  },
  {
    version: "2.6.0",
    current: false,
    summary:
      "Data utilization expansion: more value from the history TornScope already stores — long-term account progression, balance-sheet liabilities, internal transfer visibility for vault activity, crime skill progression and faction historical trends, plus a permanent audit that keeps stored-but-unused data visible.",
    changes: [
      {
        kind: "Added",
        text: "Deeper account progression: long-term counters (awards, trains, refills, crimes, hospitalizations, trips and more) with exact snapshot deltas and rate/day on the Progression page.",
      },
      {
        kind: "Added",
        text: "Internal transfer visibility: vault deposits/withdrawals are now neutral ledger transfers with an Economy breakdown per account — never income, never expense, never P/L.",
      },
      {
        kind: "Added",
        text: "Liability context in net-worth analytics: gross assets, liabilities (loans + unpaid fees) and net as balance-sheet figures.",
      },
      {
        kind: "Added",
        text: "Crime skill progression from Torn's own skill bookkeeping, and faction respect/member historical trends from stored snapshots.",
      },
      {
        kind: "Improved",
        text: "Broader utilization of already-stored Torn history; the new audit:data-utilization tool detects stored-but-unused data automatically. Ammo purchases now complete the ledger coverage.",
      },
    ],
  },
  {
    version: "2.5.4",
    current: false,
    summary:
      "Release-infrastructure hardening: every full-suite run now rebuilds the test database to the same baseline automatically, eliminating the test-state leakage that could make release-gate results depend on earlier runs.",
    changes: [
      {
        kind: "Fixed",
        text: "Eliminated test database state leakage that could cause non-reproducible release-gate failures — every vitest run now starts from the same schema-plus-seed baseline, locally and in CI alike.",
      },
      {
        kind: "Fixed",
        text: "Parallel test workers no longer race on shared catalog rows, and the activity repair no longer aborts when a candidate's user disappears mid-run.",
      },
      {
        kind: "Improved",
        text: "Aligned local, release-preflight and CI database lifecycle into one deterministic path; re-running the suite against a reused database is now always safe.",
      },
    ],
  },
  {
    version: "2.5.3",
    current: false,
    summary:
      "Navigation correctness pass: every collapsible section is now led by a real hub page — the Rewards & games header navigates to a light wayfinding hub instead of being an inert, link-looking label — with consistent click targets and keyboard focus handling across desktop and mobile.",
    changes: [
      {
        kind: "Fixed",
        text: "The Rewards & games section header now navigates to a light /rewards-games hub (pointing at Casino, Openables & rewards and Hunting) instead of looking clickable but doing nothing.",
      },
      {
        kind: "Improved",
        text: "Standardized hub navigation: all four collapsible families (Economy, Progression, Activity, Rewards & games) follow one interaction rule — the label navigates, only the chevron expands.",
      },
      {
        kind: "Improved",
        text: "Enlarged the family expand/collapse hit area in the sidebar and returned keyboard focus to the More button when the mobile section sheet closes.",
      },
    ],
  },
  {
    version: "2.5.2",
    current: false,
    summary:
      "Navigation realignment for a growing analytics surface: primary destinations stay visible while secondary pages moved into expandable families, the mobile More menu became a compact accordion sheet, and the current page is always in context. Also carries the Xanax usage/streak presentation clarification and realigns the release identity as 2.5.2.",
    changes: [
      {
        kind: "Improved",
        text: "Reorganized navigation as the analytics surface has grown: Economy, Progression and Activity act as hubs, with Stocks, Energy/Merits/Drugs and Timeline/Logs one expand away.",
      },
      {
        kind: "Improved",
        text: "Reduced sidebar clutter with progressive disclosure for secondary pages — Gameplay and Rewards & games group the rest, and collapsed groups persist per device.",
      },
      {
        kind: "Improved",
        text: "Made the mobile More menu faster to scan: a compact accordion of groups (at most two open at once) instead of a full route matrix, with the current group pre-expanded.",
      },
      {
        kind: "Improved",
        text: "Improved current-section context across secondary pages: an active child expands and lights its family, and the mobile header shows the current page next to the brand.",
      },
      {
        kind: "Fixed",
        text: "Clarified Xanax usage and successful-use streak semantics — the used count includes overdoses, the good streak counts consecutive successful uses across all drugs, and both populations are labeled explicitly.",
      },
    ],
  },
  {
    version: "2.5.1",
    summary:
      "Correctness and resilience hardening for Activity & Rewards: casino totals now use logical-play economics (stakes counted once, withdrawals excluded, pending placements never losses), best/worst session results are computed deterministically, reward parsing survives malformed or evolving payload shapes, and partial valuations are labeled as partial. The utilization audit evaluates payload-shape coverage and explains reconciliation differences.",
    changes: [
      {
        kind: "Fixed",
        text: "Casino aggregation no longer double-counts stakes that appear on both the placement and the settlement (bookie, blackjack), no longer treats bookie withdrawals as winnings, and no longer drops high-low lost stakes from the net. Best and worst session results are computed deterministically.",
      },
      {
        kind: "Fixed",
        text: "Reward parsing hardening: non-array item lists, non-integer ids and invalid quantities are excluded from every total and counted as malformed components — malformed or future payload shapes can no longer break the page, and no invalid value is converted to zero.",
      },
      {
        kind: "Improved",
        text: "Partial valuations are labeled explicitly (complete / partial / unpriced) so an estimated net that excludes unpriced rewards is never presented as complete. Null and exact zero stay strictly distinguished across casino and rewards surfaces.",
      },
      {
        kind: "Technical",
        text: "The utilization audit evaluates every payload shape per log family (not one representative sample), reports coverage by families, shapes and events, flags partially covered families, and emits stable JSON (--json). Casino reconciliation is decomposed into semantic wagers/returns/withdrawals/pending vs signed ledger income/expense/net. Historical repair output clarifies that recognized rows are exactly the rows an apply would insert.",
      },
    ],
  },
  {
    version: "2.5.0",
    summary:
      "Value Coverage Expansion: substantially more of your stored history is now semantically understood and turned into analytics — hunting sessions with skill progression, mission completions with credits, racing performance and upgrade spend, bounty placements and claims, education costs, and legacy casino payouts — with cross-domain value attribution that keeps exact cash, estimated item value and unpriced rewards strictly separate, and a corrected money reconciliation.",
    changes: [
      {
        kind: "Added",
        text: "Hunting analytics (/hunting) — per-session bait costs and prey-sale income (exact from Torn's own logs), net per session, session-type breakdown, and the hunting-skill trajectory they record.",
      },
      {
        kind: "Added",
        text: "Activity & value overview (/activity) — cross-domain value attribution across casino, openables, hunting, missions, racing, bounties and education: exact cash in/out and net, item value estimated at current catalog prices, progression quantities (racing points, mission credits) shown in their own units, and per-domain ledger linkage — semantic-only domains are labeled as such so nothing is double counted.",
      },
      {
        kind: "Added",
        text: "Expanded historical coverage: missions (exact cash + mission credits, credits-only completions included), racing finishes (position, exact racing points, skill gains) and upgrade spend, bounty placements (committed cost) vs claims (income) with correct opposite directions, and education starts (exact committed course cost).",
      },
      {
        kind: "Improved",
        text: "Legacy casino money logs (old-format rows with only an amount and no game attribution) are now normalized as unattributed legacy casino income — the game stays unknown rather than guessed — closing the largest previously unexplained value gap.",
      },
      {
        kind: "Fixed",
        text: "Money reconciliation now sums the signed ledger correctly (expense amounts are stored negative; the previous diagnostic double-flipped them). Differences between the semantic activity view and the ledger are disclosed with their structural causes — slots/keno/blackjack/high-low/bookie cash has no money logs in Torn's API, and lottery/wheel placements are pending — never silently patched.",
      },
      {
        kind: "Technical",
        text: "Expanded deterministic normalizer registry with per-family adapters anchored on category, exact title grammar and semantic payload keys; utilization audit 2.0 (audit:activities) reports recognized/normalized/analytics-used coverage at family and event level with an A–F gap classification; the historical repair covers all new families, stays idempotent, and treats the raw archive as read-only.",
      },
    ],
  },
  {
    version: "2.4.0",
    summary:
      "Activity & Rewards Analytics: a generic normalization layer converts substantially more of your ingested Torn logs into analytics — a retrospective casino ledger (per-game wagers, returns and net P/L, exact from Torn's own logs), openables & rewards tracking (packs, caches, wallets: inputs vs rewards), plus a repair that backfills the newly recognized history and a diagnostic that surfaces value-bearing logs not yet covered.",
    changes: [
      {
        kind: "Added",
        text: "Casino Analytics (/casino) — retrospective per-game wagers, cash returned and net P/L, exact from Torn's own logs: slots, roulette, keno, lottery, spin-the-wheel (all wheel variants), blackjack, high-low and bookie (placement vs settlement semantics; placements never counted as losses). Descriptive history only — never gambling advice.",
      },
      {
        kind: "Added",
        text: "Openables & Rewards (/rewards) — supply packs, caches, wallets and similar openings normalized into input-vs-reward analytics: exact cash rewards, exact item/point quantities, and item values estimated at current catalog prices (clearly labeled, never silently zero) with an estimated net where defensible.",
      },
      {
        kind: "Added",
        text: "Unrecognized value-bearing log diagnostic — casino-routed logs without payload semantics and item-use logs with reward components that no normalizer claims are counted and listed, so future Torn log changes become visible.",
      },
      {
        kind: "Technical",
        text: "Generic ActivityEvent semantic layer (additive migration) with an explicit per-game casino registry and payload-driven openable detection — anchored on category/title grammar and payload keys, never bare keywords. Historical repair backfills from the raw log archive idempotently (raw logs untouched) and a utilization audit reports raw vs recognized vs normalized vs unclassified value-bearing log families. MoneyEvent remains the accounting ledger with reconciliation diagnostics — no double counting.",
      },
    ],
  },
  {
    version: "2.3.1",
    summary:
      "Performance hardening for Decision Intelligence, driven by a measured scalability audit: at extreme in-window density the signal reads now keep the newest history (previously the oldest could survive the read cap and the recent week could go unrepresented), and concurrent cold requests share a single build instead of duplicating work. Includes a reproducible benchmark harness with documented budgets and future trigger points.",
    changes: [
      {
        kind: "Fixed",
        text: "Extreme in-window density — signal reads kept the OLDEST rows above the read cap (ascending order), so the recent week could go unrepresented in comparisons. Reads now keep the newest rows; verified with a dense-recent probe (200k in-window events).",
      },
      {
        kind: "Improved",
        text: "Concurrent cold requests for the same profile share one build (per-user single-flight) instead of running identical gathers — Overview strip and Insights page can both fire within the same cold window.",
      },
      {
        kind: "Technical",
        text: "Reproducible benchmark harness (pnpm benchmark:decision) with deterministic synthetic fixtures at 1x/10x/100x scale, plus documented performance budgets and objective future trigger points in docs/DECISION-INTELLIGENCE-PERFORMANCE.md.",
      },
    ],
  },
  {
    version: "2.3.0",
    summary:
      "Decision Intelligence: a small number of explainable, conservative signals derived from your own Torn history — opportunities, risks, trends and anomalies compared against your own rolling baselines, each with evidence, confidence, provenance and sample-size context. Historical signals only: no live optimization claims, no duplication of live alerts, no new Torn API pressure.",
    changes: [
      {
        kind: "Added",
        text: "Decision Intelligence with personalized opportunities, risks, trends and anomalies derived from your own Torn history.",
      },
      {
        kind: "Added",
        text: "Personal rolling baselines across energy, travel, drugs and money (trailing 7 days versus the previous 30, per covered day).",
      },
      {
        kind: "Added",
        text: "Evidence-backed signal explanations with confidence, provenance and sample-size context.",
      },
      {
        kind: "Added",
        text: "Goal-aware historical pacing signals — only for goals with an explicit target date.",
      },
      {
        kind: "Improved",
        text: "Insights now leads with actionable historical signals instead of isolated metrics; Overview can surface a small number of high-value decision signals without duplicating live heads-up alerts.",
      },
      {
        kind: "Technical",
        text: "Shared deterministic decision engine with bounded queries, coverage guards, robust statistics (median/MAD) and stable signal lifecycle semantics; preferences and lifecycle state reuse the existing settings storage — no new tables, no migration.",
      },
    ],
  },
  {
    version: "2.2.0",
    summary:
      "First regular stable release: TornScope is now presented as the product it already is — a self-hosted Torn analytics and live-status platform in production use — with a simplified release history and a hardened CI pipeline that runs the full verification reliably in a clean environment.",
    changes: [
      {
        kind: "Improved",
        text: "TornScope is presented as a regular stable release rather than a public-testing build — across the interface, documentation and deployment defaults.",
      },
      {
        kind: "Improved",
        text: "Simplified release history: redundant release dates and lifecycle labels were removed from the in-app changelog.",
      },
      {
        kind: "Improved",
        text: "Hardened GitHub CI: the demo-data seed now builds every internal package it depends on, so the complete verification pipeline runs reliably from a clean checkout.",
      },
      {
        kind: "Fixed",
        text: "GitHub CI on main reported a failed status because the seed step resolved an unbuilt internal package on a clean checkout; the build order is fixed and verified against a clean-environment reproduction.",
      },
      {
        kind: "Technical",
        text: "Release and changelog metadata were simplified without changing any historical feature or fix descriptions.",
      },
    ],
  },
  {
    version: "2.1.3",
    summary:
      "Normalizer maintenance: offshore bank movements and travel fees — which Torn files under the Travel category — now reach the money ledger, and the affected historical rows were repaired additively from their raw logs. Demo analytics generation is now day-deterministic, removing a date-sensitive test flake.",
    changes: [
      {
        kind: "Fixed",
        text: "Money ledger — offshore bank deposits/withdrawals (cayman transfers) and travel fees were shadowed by the travel route and never produced money ledger rows; routing now proves the money movement from the payload ({deposited}/{withdrawn}/{cost}) and the ten affected historical rows were repaired additively from their raw logs.",
      },
      {
        kind: "Fixed",
        text: "Demo analytics — incremental demo generation now seeds its per-day randomness by UTC day instead of by sync window, so reruns replay identical decisions regardless of window boundaries, calendar date or timezone.",
      },
      {
        kind: "Improved",
        text: "Regression coverage — cross-domain routing tests (offshore/travel-fee money semantics vs travel transitions, category-authoritative routing) and DB-backed additive repair tests with idempotence.",
      },
    ],
  },
  {
    version: "2.1.2",
    summary:
      "Data correctness fix: tightened drug-log classification so non-drug activity that happens to contain a drug name (gym speed training, job specials) can no longer be counted as substance use, and repaired the affected historical drug and consumption records from their original log provenance.",
    changes: [
      {
        kind: "Fixed",
        text: "Drug classification — routing to the drugs domain now requires definitive category evidence (Drugs / Item use drug) or an explicit name-anchored use title (Item use xanax, Used Speed, Overdosed on Xanax); a bare drug word inside any other title is never sufficient. Gym speed training and job special logs can no longer create Speed use events.",
      },
      {
        kind: "Fixed",
        text: "Historical repair — proven false-positive drug and consumption rows were removed using each row's original log provenance (evidence-based, idempotent, raw archive untouched); legitimate historical Speed use is preserved and downstream drug analytics now compute from clean data.",
      },
    ],
  },
  {
    version: "2.1.1",
    summary:
      "Deep Analytics polish: presentation and documentation refinements across Energy, Drugs, Travel and Logs — clearer provenance wording, better empty/error states and a pagination fix for filtered log queries. Public documentation now describes TornScope features in its own terms.",
    changes: [
      {
        kind: "Fixed",
        text: "Log Explorer — filtered queries (money outcome / amount range) no longer stop paginating early when matches are sparse across many pages; page assembly now continues server-side within a bounded scan budget.",
      },
      {
        kind: "Improved",
        text: "Analytics presentation — the travel activity chart labels its profit lens as estimated, the energy intelligence strip states its provenance per figure, and provenance wording across the Deep Analytics pages is consistent (exact / derived / estimated / inferred).",
      },
      {
        kind: "Improved",
        text: "Documentation — docs/ANALYTICS.md and the built-in changelog describe features independently, without comparisons to other Torn tools; the README intro reflects the current product surface.",
      },
    ],
  },
  {
    version: "2.1.0",
    summary:
      "Deep Analytics: expanded historical analytics across energy, drugs, travel and account activity — a full energy accounting (sources, uses, losses with honest provenance), drug/rehab streaks and deep rehab economics, travel flight-time economics, and a filterable Log Explorer with streaming CSV/JSON export. Everything reads from locally ingested history: opening a page never triggers a Torn fetch, and the production topology stays one stack.",
    changes: [
      {
        kind: "Added",
        text: "Energy Analytics (/energy) — where energy came from and where it went: natural regen (derived), points refills (exact, incl. points spent), Xanax (documented +250 estimate), energy drinks (exact), gym (exact from Torn's gym-train logs), bounded attack/revive inference and exact overdose losses. Stacked daily/weekly/monthly chart, an explicit coverage statement, and derived intelligence (energy/day, Xanax/day, regen lost at cap).",
      },
      {
        kind: "Added",
        text: "Log Explorer (/logs) — filterable audit view over the complete raw log archive: category, type, search, money outcome and amount-range filters, keyset pagination, expandable payload digests, and streaming CSV/JSON export (server-side, capped at 50,000 rows, session-scoped and free of any key material).",
      },
      {
        kind: "Added",
        text: "Drugs & Rehab 2.0 — good-streak accounting (current + longest, per substance and overall), last use / last overdose per substance, OD rate in the stat strip, rehab addiction-points removed, cost-per-addiction-point (only on complete data) and an estimated next-visit cost.",
      },
      {
        kind: "Added",
        text: "Travel Analytics 2.0 — flight-time totals and averages, trips/day, destinations visited, a three-lens activity chart (Profit / Trips / Flight time), a destination-breakdown table (flight time, avg flight, items, spend, profit/trip, profit/hour, last visit) and descriptive best-historical intelligence.",
      },
      {
        kind: "Added",
        text: "Backfill CLI (pnpm backfill status|start [--deep]) — operator control of the historical walk on the existing worker pipeline: resumable, dedupe-safe, rate-limit aware; depth bounded by Torn's own log retention. See docs/ANALYTICS.md.",
      },
      {
        kind: "Improved",
        text: "Provenance visibility — the value ladder gained an explicit inferred level (bounded bar-decline inference) next to exact/derived/estimated, rendered with \u201c~\u201d and an explanation; balances are withheld (\u201cuncovered\u201d) instead of guessed when bar history does not cover the range.",
      },
      {
        kind: "Improved",
        text: "Analytics performance — one additive index (TimelineEvent userId+type+occurredAt) backs the log explorer; page queries measure \u22640.25 ms at 30D/1Y/ALL on production data. All aggregation is server-side with keyset pagination.",
      },
      {
        kind: "Technical",
        text: "One additive migration (CREATE INDEX only); the analytics engine lives in shared pure modules (@tornscope/analytics) covered by new unit and DB-backed integration tests including export isolation and rate-limit semantics.",
      },
    ],
  },
  {
    version: "2.0.7",
    summary:
      "Cached Cockpit update: the Overview opens from the browser's own snapshot and projects timers locally — a rate-limited upstream or an F5 storm can no longer blank the cockpit or glitch the countdowns. Server data is a checkpoint; the browser timer is the live projection.",
    changes: [
      {
        kind: "Fixed",
        text: "Overview — a Torn rate limit (429) no longer replaces the dashboard with a full-page error. When cached state exists, the cockpit keeps rendering from the last-known snapshot with a quiet \u201cUsing cached live data\u201d notice; only a truly unrenderable cold load shows the error screen.",
      },
      {
        kind: "Fixed",
        text: "Overview — countdowns are now monotonic. Each timer is projected per identity (travel landing, bar full-time, cooldown end) and can never run backwards for the same boundary — the 2h\u21921h50m\u21922h glitch class is gone. A real boundary change resets the projection; server clock corrections and arrival-time wobble (up to 90s) can never drag a countdown backwards.",
      },
      {
        kind: "Improved",
        text: "Overview — cache-first loading: the cockpit renders instantly from a versioned, per-user browser snapshot (no secrets, schema-checked), skips the live request entirely while it is fresh, and revalidates in the background. Revisiting within two minutes makes zero live-data requests.",
      },
      {
        kind: "Improved",
        text: "Overview — an F5 storm now replays the browser snapshot instead of hammering the API: ten rapid reloads produce one live fetch (server-side single-flight + minimum refetch spacing guard the shared Torn rate budget; the client adds none).",
      },
      {
        kind: "Improved",
        text: "Cockpit — heads-up cues and travel countdowns keep working from cached timestamps: a landing pre-alert (T-2m) fires from the snapshot without any Torn call, so a rate-limited upstream never silences the warning layer.",
      },
      {
        kind: "Technical",
        text: "Client refresh is decoupled from Torn refresh: /api/today serves the persisted latest-known copy immediately (stale-while-revalidate, single-flight, 15s minimum spacing per user) and background revalidation stays the only path to live Torn data. Out-of-order responses are dropped (monotonic on fetchedAt), and the shared dashboard clock is anchored to performance time — clamped non-decreasing, one 1s ticker for the whole cockpit.",
      },
    ],
  },
  {
    version: "2.0.6",
    summary:
      "Travel freshness hotfix: the cockpit's travel state is now resource-specific — an unrelated section's stale payload can no longer show \u201cTravel data stale\u201d, landings confirm within seconds of the boundary, and the gap reads as an honest \u201cLanding…\u201d transition.",
    changes: [
      {
        kind: "Fixed",
        text: "Overview — travel freshness is now resource-specific. A global payload staleness flag (one failed upstream refresh of ANY section) no longer shows \u201cTravel data stale\u201d: travel is fresh when the served payload is live or when the travel resource itself was recently synced. Money can be stale while travel is fresh.",
      },
      {
        kind: "Fixed",
        text: "Overview — landing transitions no longer disappear behind a stale claim. When the recorded landing time passes without fresh confirmation, the row reads \u201cLanding…\u201d for a short grace window (an honest transition — never stale, never an unconfirmed Home); a confirmation fetch around the boundary flips it to Abroad or Home within seconds.",
      },
      {
        kind: "Improved",
        text: "Cockpit — context-aware travel refresh: while a flight is inside its last five minutes (and briefly after the boundary) the live status refreshes automatically at 30s/15s cadence; at any other time the normal cadence applies. One bounded confirmation burst per landing — no new polling loops.",
      },
      {
        kind: "Fixed",
        text: "Heads-up — travel cues (landing T-2m, at-landing) are suppressed only when TRAVEL itself is stale; unrelated section staleness no longer hides the landing warning. The travel/OC conflict warning follows the same travel-specific freshness.",
      },
      {
        kind: "Technical",
        text: "The Today payload's travel section now carries the travel resource's own last successful sync time (worker bookkeeping, zero extra Torn calls), and the scheduler runs a landing fast-path: while a flight is inside its landing window the travel sync is pulled due every tick so the stored state confirms immediately after landing.",
      },
    ],
  },
  {
    version: "2.0.5",
    summary:
      "Cockpit heads-up update: Active States sort by urgency, configurable pre-alert cues for landing/cooldowns/OC/bank, and a travel-vs-OC timing conflict warning — conservative, deduped, personally configurable.",
    changes: [
      {
        kind: "Added",
        text: "Overview — configurable heads-up alerts: a compact banner warns before (and exactly at) travel landings, cooldown readiness, organized-crime readiness and bank maturity. Thresholds per timer type (e.g. travel T-2 min, OC T-5 min, bank T-10 min) live in Settings → Notifications; every cue has a deterministic one-shot key so rerenders and restarts never duplicate one.",
      },
      {
        kind: "Added",
        text: "Overview — travel/OC timing conflict warning: while you are actually flying, the cockpit compares your round trip (own recorded flight durations + buffers) against the OC ready time and tells you when you may not be back in time. Only for real flights, never for guessed intent; unknown destination duration means no warning.",
      },
      {
        kind: "Improved",
        text: "Overview — Active States now sort by urgency: hard states and in-progress flights first, actionable-now next, then anything finishing within the hour, with same-urgency items ordered by time remaining. Travel stays the top state while away; a compact Home row makes the travel state explicit even when you are simply home.",
      },
      {
        kind: "Improved",
        text: "Overview/Today roles are now explicit: Overview answers \u201cwhat is happening now?\u201d, Today answers \u201cwhat happened today?\u201d — the cockpit link now reads \u201cToday's activity\u201d instead of implying a bigger live view.",
      },
      {
        kind: "Fixed",
        text: "Stale timer data can no longer trigger actionable heads-ups: a stale payload suppresses every cue and the conflict warning. One-shot dedupe covers threshold cues across rerenders; the optional local sound is explicit opt-in, fires once per new cue and never autoplays before page interaction.",
      },
    ],
  },
  {
    version: "2.0.4",
    summary:
      "Live-status correctness: Travel is a canonical state on the Overview — it always renders exactly one explicit status (Home / Flying / Returning / Landed / Abroad / Stale / Unavailable), with flights at the top of the cockpit. Hidden is never a travel state.",
    changes: [
      {
        kind: "Fixed",
        text: "Overview — travel can no longer disappear from the live block. Just landed used to leave NO travel row at all (the traveling card expired while abroad did not apply), making state ambiguous. Travel now always renders exactly one explicit status: Home, Flying to <destination>, Returning from <destination>, Landed, Abroad · <destination>, Travel data stale (with age) or Travel status unavailable. Flights, returns, landed and abroad sit at the top of the active-states block with an accent marker and keep their safe Torn travel link; Home closes the block compactly. Stale or unavailable data never claims Home.",
      },
    ],
  },
  {
    version: "2.0.3",
    summary:
      "Dashboard-first Overview: the homepage now opens with a live cockpit — dominant Energy/Nerve/Happy/Life bars, compact cooldown tiles, current states only, capped Needs-attention and goal mini-cards — with charts and trend data moved below.",
    changes: [
      {
        kind: "Improved",
        text: "Overview — dashboard-first redesign. The first screen is now your live status: four dominant bar rows (Energy, Nerve, Happy, Life) with big current/max numerals and compact timers (over-cap stacking shown honestly), compact cooldown tiles where READY is instantly recognizable, and a current-states block that only renders what is actually active (travel, education, OC, bank, hospital, jail). Needs-attention is capped to the few items that matter now, and up to three goal mini-cards ride along with their projection ranges.",
      },
      {
        kind: "Improved",
        text: "Overview — the net-worth chart, today's story, recent activity and beyond-the-wallet rows move into a dedicated analytics zone below the cockpit; the financial snapshot keeps the hero figures without the chart. On wide screens the cockpit is a real multi-column layout (live block beside attention and goals); on mobile it reads as a compact status app. State and attention are never duplicated: the live block shows state, Needs-attention shows only actions.",
      },
      {
        kind: "Technical",
        text: "No new backend surface: the redesign reuses the existing today/command-center/goals/dashboard endpoints and the tested live-now derivation (now including the Life bar). Public contracts unchanged.",
      },
    ],
  },
  {
    version: "2.0.2",
    summary:
      "Honest labeling pass on the battle-stat projection: it is an EMPIRICAL projection (calibrated on your observed stat growth), not a mechanistic simulator — confidence is now capped so a perfect historical fit can never read as a certain forecast, and the assumptions are stated verbatim.",
    changes: [
      {
        kind: "Improved",
        text: 'Goals — battle-stat projections are reclassified and labeled as what they are: an empirical compounding model, "Projected … from your observed stat growth", calibrated on observed conditions. It does not simulate future gym unlocks or changes in happiness, perks, books, faction bonuses or training frequency, and the copy now says exactly that.',
      },
      {
        kind: "Improved",
        text: 'Goals — confidence semantics: projection confidence is now the minimum of statistical fit quality, horizon distance and a model cap of "medium". A statistically perfect calibration over 30/90 days can no longer produce a high-confidence exact date for a stat goal — a range with a regime-change floor is always shown, because the model assumes recent conditions persist.',
      },
      {
        kind: "Technical",
        text: "Semantic audit documentation gains a three-level taxonomy (DESCRIPTIVE / EMPIRICAL PROJECTION / MECHANISTIC PROJECTION) with battle-stat goals explicitly classified as empirical, plus the investigated-and-documented limits around temporary regimes (books, boost periods) and single-stat training under total battle-stat goals. Public contract values are unchanged.",
      },
    ],
  },
  {
    version: "2.0.1",
    summary:
      "Semantic correctness for the intelligence layer: battle-stat projections now respect Torn's stat scaling (calibrated compounding with honest ETA ranges), level goals no longer claim an ETA, and display-coherence repairs.",
    changes: [
      {
        kind: "Fixed",
        text: 'Goals — battle-stat projections no longer extrapolate a frozen gain-per-day. Torn\u2019s gym gains scale with the current stat, so the model is calibrated on your observed RELATIVE growth and simulated forward (gains rising as the stat rises), producing an honest range ("~2\u20133 months") unless the calibration is strong and the horizon short. Level goals show no ETA at all — that mechanic is not reliably modelable, and very distant wealth ETAs degrade in confidence. See docs/SEMANTIC-AUDIT-2.0.md.',
      },
      {
        kind: "Fixed",
        text: 'Goals — the projection line is internally coherent: step-shaped stat histories no longer co-display "0/day observed growth" next to a live ETA, and a calibration window that ends at-or-below its start withholds the ETA outright.',
      },
      {
        kind: "Fixed",
        text: "System health — the last-sync age no longer renders an impossible duration (timestamp unit mismatch).",
      },
    ],
  },
  {
    version: "2.0.0",
    summary: "From recording your history to acting on it: a Command Center that prioritizes what needs attention, personal goals with honest trend projections, a deterministic insights engine, training & wealth intelligence, smarter notification rules and a real data-freshness view.",
    changes: [
      { kind: "Added", text: "Command Center — the Overview now opens with a prioritized attention feed built from deterministic rules: energy capped (possible regen loss), cooldowns ready, bank matured, travel landing, OC almost ready, education finishing, hospital/jail, goals at a milestone, top insights and data-health warnings. At most one entry per fact, explicit activation thresholds and per-priority caps — information hierarchy instead of notification spam." },
      { kind: "Added", text: "Goals — set personal targets (net worth, liquid wealth, total or individual battle stats, level) with an optional target date. Every goal shows live progress and a PROJECTION of when you'll get there, computed from your own history over a 7/30/90-day lookback with an explicit confidence. When history is short, flat or noisy the ETA is withheld — never guessed." },
      { kind: "Added", text: "Insights — a curated, fully deterministic insight engine over your stored history: income/spending shifts vs your 30-day baseline, travel profit swings, rehab spend highs, xanax usage changes, training efficiency shifts, personal records and net worth milestones. Every insight names its comparison, evidence window and sample size; nothing below the significance gates is shown." },
      { kind: "Added", text: "Training intelligence (Progression) — last 7 days vs previous 7 days vs your 30-day baseline: sessions, energy trained, stat gain, gain-per-energy and hours spent capped, plus personal bests (best gain/E day, best gain day, best week) and — only with enough sessions — an explicitly observational time-of-day comparison." },
      { kind: "Added", text: "Wealth intelligence (Economy) — 7/30/90-day wealth velocity from official snapshots, a 30-day trend projection with confidence, wealth attribution for the selected range (earned income vs true spending vs asset conversions vs the market residual — conversions never count as income or loss) and all-time personal financial records." },
      { kind: "Added", text: "Smart notifications — goal achievements and milestone crossings (50/75/90%), 'OC almost ready' with a configurable window, and at most one significant insight per day (opt-in). Everything reuses the existing quiet-hours, dedupe and delivery-ledger machinery." },
      { kind: "Added", text: "System health — a new page separating 'no data because there is nothing' from 'no data because syncing broke': service status (API, PostgreSQL, Redis, worker, Torn API), queue state, and per-domain data freshness (fresh / delayed / stale / failed / unavailable) derived from real sync bookkeeping." },
      { kind: "Improved", text: "Navigation gains an Intelligence group (Goals, Insights) and System health sits beside Sync status. Demo mode includes goals and the full insights pipeline, so every 2.0 feature is explorable without an API key." },
      { kind: "Improved", text: "Semantic correctness pass over the intelligence layer (\"correct math is not enough\"): battle-stat goal projections no longer extrapolate a frozen gain-per-day — Torn's gym gains scale with the current stat, so goals now project via a model calibrated on your own observed RELATIVE growth (compounding forward, gains rising as the stat rises) with an honest ETA range (\"~4–6 months\") unless the calibration is strong and the horizon short. Level goals no longer claim an ETA at all (the mechanic isn't reliably modelable), and very distant wealth ETAs degrade in confidence. Assumptions are documented in-app on every stat projection." },
      { kind: "Technical", text: "One additive database migration (a Goal table storing user intent only — all analytics keep reading the existing snapshot tables), zero new Torn API calls (2.0 is computed from data already stored), one shared fact-gatherer feeding both the API and the notification worker, and pure analytics modules with per-figure provenance throughout." },
    ],
  },
  {
    version: "1.0.4",
    summary: "Fixed over-capped (stacked) energy being displayed as full — the real value is now shown everywhere, with an honest over-cap note.",
    changes: [
      { kind: "Fixed", text: "Overview / Today — Energy above its natural cap is no longer clamped to \"150 / 150\". Stacked energy — e.g. 400/150 after a Xanax — now shows the real numbers (\"400 / 150\") with a calm \"Stacked · +250 over cap\" note instead of a misleading \"Full\". No full-at countdown is invented while over cap (Torn supplies none: regeneration really is stopped until you drop below the cap), and the normal energy accent is kept — a stack is intentional, not an error. Your natural cap (100 or 150) is always the denominator, never hardcoded." },
      { kind: "Technical", text: "Bar semantics made explicit across the API contract: current (the real Torn value — may legitimately exceed the cap), natural cap, and bar fill (bounded 0–100%) are now separate concepts, with a derived overCap amount exposed by the Today API. Regression tests pin the whole range — 100/150, 150/150, 151/150, 400/150, 1000/150 and 350/100 — the API contract itself (raw Torn 400/150 in → 400/150 out), and the energy ledger (a banked Xanax +250 reconciles exactly — energy above the cap is real, nothing is lost)." },
    ],
  },
  {
    version: "1.0.3",
    summary: "Fixed test push delivery for Apple devices, and rebuilt the Overview \"Right now\" area as an action board with direct Torn.com links.",
    changes: [
      { kind: "Fixed", text: "Notifications — test pushes (and all alerts) now actually arrive on iPhone/iPad. Apple's push service rejected deliveries with 403 BadJwtToken because the server identified itself with a reserved-TLD mailto address; the subject is now the site's own https address. Desktop providers had accepted the old value, which is why only Apple devices were affected." },
      { kind: "Improved", text: "Overview — \"Right now\" is now an action board: Energy/Nerve/Happy bars are larger with readable values, travel shows the destination, the big countdown and the exact landing time together, and every card is one compact, fully-clickable action into Torn (the small Torn/Open buttons are gone — a subtle corner arrow marks the exit)." },
      { kind: "Fixed", text: "Overview — active bank investments are shown again, and a matured investment now stays on the board as \"Ready to collect\" with its payout amount until you actually withdraw it. (Torn clears the maturity timestamp the moment the term ends — that null tripped our data validation and hid the whole bank state, exactly when the money needed collecting.)" },
      { kind: "Improved", text: "Overview — travel, organized crime, education and bank actions now open Torn.com directly (the game where you act); TornScope's own analytics remain one click behind as history links." },
      { kind: "Improved", text: "Notifications — a failed test push now says why: subscription expired (re-enable), push service rejected the delivery (operator config), or a transient failure that retries automatically." },
      { kind: "Technical", text: "Push delivery telemetry: every failed send is logged with the subscription id, endpoint host, provider status and rejection reason — never endpoint tokens or key material. A provider rejection no longer revokes valid devices; only 404/410 does." },
    ],
  },
  {
    version: "1.0.2",
    summary: "Hotfix: enabling push notifications failed on every browser — most visibly on iPhone, where Safari reports it as \"The string contains invalid characters.\"",
    changes: [
      { kind: "Fixed", text: "Notifications — enabling push works again. The server's VAPID public key is base64URL; a settings-rebuild regression fed it to the browser's decoder unnormalized, which browsers reject (WebKit's wording: \"The string contains invalid characters.\") before subscription even starts." },
      { kind: "Improved", text: "Notifications — enable/disable/test failures now explain themselves in plain language (permission blocked, server key misconfigured, service worker unavailable, subscription refused) instead of surfacing raw browser exceptions." },
      { kind: "Technical", text: "Push key decoding and the enable pipeline moved into a tested module (base64url normalization, 65-byte P-256 validation) with secret-free diagnostic logging; the API trims VAPID env values and warns at boot when a key has the wrong shape." },
    ],
  },
  {
    version: "1.0.1",
    summary: "First maintenance release on the production-only workflow: two chart fixes, a notification reliability fix and this changelog.",
    changes: [
      { kind: "Fixed", text: "Overview — the net-worth chart no longer blanks while you hover it; the tooltip, line and area stay visible and mouse-out is clean." },
      { kind: "Fixed", text: "Economy — the \"Received vs spent mix\" donut legends no longer collide across the card; the two charts stack before they get cramped." },
      { kind: "Fixed", text: "Notifications — timeline evaluation no longer fails every cycle for affected profiles (a timestamp was converted to milliseconds twice), so alerts flow and the cursor no longer stalls." },
      { kind: "Added", text: "This Changelog page." },
      { kind: "Technical", text: "Ingestion guard: impossible external timestamps (pre-2004, far future, unparsable) are dropped with a warning at the persistence boundary and can never poison stored history." },
    ],
  },
  {
    version: "v1.0.0",
    summary:
      "First stable release — a year of continuous development certified against live production data, and the culmination of the Public Beta 2 development line.",
    changes: [
      { kind: "Added", text: "Wealth-first financial reporting everywhere: net-worth change first, then true income vs. true costs, with asset conversions and wallet movement as clearly-labeled neutral context — cash moving between forms is never a loss, sale proceeds never profit." },
      { kind: "Added", text: "Merits and Stocks: the full merit ledger with ranks, concentration and unspent points; stock positions with benefit blocks, missing shares, estimated cost-to-reach, yield and payback." },
      { kind: "Added", text: "Notifications: push with per-type control, quiet hours that defer instead of dropping, profile-level dedupe, bounded retries and a plain-language delivery ledger. Installable as a PWA." },
      { kind: "Added", text: "Local time or Torn time for every timestamp, with alternate-zone tooltips; DST handled per event. Today follows your calendar day; range analytics follow Torn's UTC day." },
      { kind: "Added", text: "A clearly-labeled demo profile with 180 days of deterministic history that keeps extending toward the present." },
      { kind: "Added", text: "Light / dark / system themes with accent colors, chart palettes (including colorblind-friendly and monochrome), density and motion preferences — applied before first paint." },
      { kind: "Improved", text: "Overview and Today rebuilt around the story: a net-worth hero with its drivers, and a dated Daily Summary backed by dual reconciliation — your wealth story and your wallet arithmetic each say what they can and cannot explain." },
      { kind: "Improved", text: "Full historical analytics across Economy, Progression, Combat, Crimes, Travel, Drugs, Stocks, Merits and Faction — period-aware, with provenance and data-confidence badges and the raw ledger underneath. Training sessions, gym gains and Xanax funding are reconstructed and evidence-classified, never guessed." },
      { kind: "Improved", text: "Range intelligence: pages remember their own date range; a Settings default governs first visits; custom ranges are explicit Torn-day windows." },
      { kind: "Improved", text: "Multi-profile and security foundations: anonymous browser-bound profiles, AES-256-GCM encrypted API keys, per-route rate limiting, CSRF origin checking, strict demo isolation." },
      { kind: "Technical", text: "Sync reliability rework: per-resource schedules, incremental cursors, capability-aware scheduling and heartbeat-based crash recovery." },
      { kind: "Technical", text: "Data Confidence model — every figure is exact, derived, estimated or inferred, and \"unavailable\" never masquerades as zero." },
      { kind: "Technical", text: "Additive-only database migration policy with production-copy upgrade rehearsals; Docker-first self-hosting with a hardened deploy script and build-identity verification." },
    ],
  },
  {
    version: "v0.1.3",
    summary: "Sync recovery reliability fix for stuck resources.",
    changes: [
      { kind: "Fixed", text: "Stale sync recovery livelock: staleness is now judged by a dedicated run heartbeat instead of a bookkeeping timestamp, so a worker crash mid-run recovers instead of looping \"resource busy\" forever. No cursor or history reset required." },
    ],
  },
  {
    version: "v0.1.1",
    summary: "Layout polish pass on the first public beta.",
    changes: [
      { kind: "Fixed", text: "Settings — the API-key input row and quiet-hours row wrap on narrow phones instead of overflowing." },
      { kind: "Fixed", text: "Global mobile horizontal overflow removed across routes." },
    ],
  },
  {
    version: "v0.1.0-beta.1",
    summary: "The first public beta: the core TornScope record — live account status and the analytics foundation.",
    changes: [
      { kind: "Added", text: "Live account overview, Today view, Timeline, and the first analytics surfaces: Economy, Progression, Combat, Crimes, Drugs, Travel, Stocks and Faction." },
      { kind: "Added", text: "Torn API key onboarding with capability awareness, incremental background syncing with per-resource cursors, and a Sync status view." },
    ],
  },
];

/** Releases ordered latest-first, ready to render. */
export function changelogReleases(): ChangelogRelease[] {
  return CHANGELOG;
}

/** All entries of one release grouped by kind, in canonical kind order. */
export function entriesByKind(release: ChangelogRelease): Array<{ kind: ChangelogKind; entries: string[] }> {
  return CHANGELOG_KINDS.map((kind) => ({
    kind,
    entries: release.changes.filter((c) => c.kind === kind).map((c) => c.text),
  })).filter((group) => group.entries.length > 0);
}
