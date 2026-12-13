# TornScope Companion — architecture & security model

(2.14.3 introduced the Trading Companion; 2.15.0 adds the modular Core,
the instance install/update endpoint and token scope choice. This
document describes the current implementation.)

The Trading Companion is a **thin, read-mostly userscript overlay** on
Torn.com. It is not a second trading engine: there is no Companion
database, no Companion deployment, and no financial logic in the
userscript beyond display formatting. Every figure on a Torn page is
computed by the existing TornScope backend — the Deal Finder summarizer
(`summarizeDealObservations`) and the shared `calculateDeal` calculator
(`@tornscope/shared`) — exactly as in the TornScope web app.

## 1. Components

| Piece | Location | Role |
|---|---|---|
| Userscript source | `apps/companion/src/` (TypeScript): `core/` (GM bridge, settings v2, API client, registry, lifecycle, events, notifier), `ui/` (shell/widgets/theme), `parsers/`, `modules/market.ts` | One internal module registry; the Market module carries the original item/bazaar/trade behavior. Bundled by esbuild to a single `.user.js`. |
| Distribution | Bundle built to `apps/web/companion-dist/`; the web server serves it at `/companion/tornscope-companion.user.js` (`src/routes/companion/tornscope-companion.user.js/+server.ts`) with instance-specific absolute `@updateURL`/`@downloadURL` metadata injected from operator `ORIGIN`/`APP_BASE_URL` (never the request Host) | Tampermonkey/Violentmonkey/Greasemonkey 4 install + updates, versioned with the release; `x-tornscope-update-channel` advertises configured vs unconfigured |
| Contracts | `packages/shared/src/companion.ts` | Strict Zod inputs + DTOs for tokens and contexts. |
| API service | `apps/api/src/services/companion.ts` | Token lifecycle/auth, batched context loading, valuations via the shared calculator. |
| API routes | `apps/api/src/routes.ts` (`/api/companion/*`) | Session-managed token CRUD + token-authenticated context/watchlist endpoints. |
| Data | `CompanionToken` table (migration `20261212171745_companion_tokens`) | SHA-256 token hashes + metadata (scopes as JSON — no migration needed for scope choices). Nothing else is stored. |
| Settings UI | Settings → TornScope Companion (`CompanionSettings.svelte`, dedicated tab) | Instance status + offered version, install URL, create with scope choice (shown once), list with expiry, revoke, HTTPS warning, module overview, troubleshooting. |

Users who never install the userscript get no overlay and no data
surface (the API answers 404 when `COMPANION_ENABLED=false`); the
Settings tab itself is visible to signed-in users by design.

## 2. Page integrations

All parsers are defensive and layered (multiple identity signals:
`?item=`/`#/type=` hrefs, `data-item-id`, hash-router params). Figures
come from the server; parsers extract **identity + quantity only**.

- **Item Market** (`imarket.php`/`itemmarket.php`/`item.php`): per item —
  current catalog price, 30-day median reference, deviation, theoretical
  net/margin after the labelled Item-Market fee preset, Opportunity
  Score **only when the hard data gates pass** (otherwise the concrete
  gate reasons are shown), Data Confidence, Liquidity Confidence,
  enabled price targets with live state, watchlist status, and a
  one-click add-to-watchlist (through the existing trading service;
  inactive rows are reactivated, active rows conflict honestly).
  Missing history renders as `unavailable` — never $0, never a score.
- **Trade** (`trade.php`): a valuation receipt per identified side —
  market value (catalog price × qty), purchase value (recorded
  TornScope cost basis where known), estimated net proceeds (reference
  median, Item-Market preset fee). Sides are attributed only when page
  headings identify them; otherwise items are valued **unlabelled**.
  Trade money-form fields are not modelled in v1 and the receipt says
  so. The script never clicks Torn controls: it cannot accept, send or
  modify a trade.
- **Bazaar** (`bazaar.php`): own stock valued at market price, against
  **known historical cost basis** (per-unit from the journal, capped at
  the journal-recorded quantity — stock beyond the recorded position
  has no known basis and renders `unknown`; today's price is never
  substituted), plus estimated net under the bazaar-channel fee preset,
  targets, and score/confidence where available.

## 3. Pairing & security model

Assets: the pairing token (bearer secret). Non-goals: the token is not
the Torn API key (which never leaves the server and is never present in
the userscript), and not a browser session credential.

- **Issuance:** session-authenticated, same-origin-guarded POST creates
  a token: `tsc_` + 32 random bytes (base64url). Only the SHA-256 hash
  (`hashToken`, same construction as browser sessions) is stored;
  plaintext is returned exactly once. Max 10 active (non-expired,
  non-revoked) tokens per user; creation rate-limited (10/10 min/user);
  optional `expiresInDays` (1–365) at creation. Since 2.15.0 the caller
  may choose a non-empty scope subset (`["context:read"]` for read-only
  tokens); omitting `scopes` keeps the legacy all-scopes default, and
  existing tokens keep their rights unchanged. Token *creation* is
  blocked for demo profiles (existing demo guard on the session
  surface, plus a service-level check). Note the asymmetry by design:
  once issued, a token acts on its owner's real profile even while that
  user's browser session happens to be in demo view — the token is
  bound to the profile, not to a browsing session. The synthetic demo
  identity itself can never hold tokens.
- **Authentication:** context/watchlist endpoints accept **only**
  `Authorization: Bearer …`. Session cookies are rejected there by
  design, and no anonymous profile is ever created for a token request.
  Lookup is by unique hash index; revoked/expired tokens fail
  immediately (per-request DB check). `lastUsedAt` updates are
  throttled (~1/min/token).
- **Authorization:** scopes are checked per route server-side
  (`context:read` for valuation reads, `watchlist:write` for the add
  endpoint). Scope denial is 403. Tokens grant nothing else: token
  management, all other API routes, and all Torn calls are unreachable
  with a Companion token.
- **CSRF:** the token surface uses a custom Authorization header with a
  secret bearer value — no ambient cookie authority, so cross-site
  request forgery has nothing to ride. Session-managed token CRUD keeps
  the existing same-origin guard.
- **XSS:** the panel renders all server/page strings via `textContent`
  inside a closed shadow root; Torn.com page scripts cannot read the
  token (script-manager storage only) and the panel's styles cannot
  leak into Torn.
- **Transport/storage:** requests go through the manager transport
  (`GM_xmlhttpRequest` legacy or `GM.xmlHttpRequest` modern, behind one
  adapter in `core/gm-bridge.ts`) directly to the configured TornScope
  origin (no Torn.com network involvement, no page localStorage/
  cookies). Settings live in a schema-v2 document in manager storage
  (v1 keys migrate automatically without re-pairing); an in-memory copy
  in the bridge exists solely as a write-through cache and as the
  fallback in manager-less environments (tests/dev) — without a manager
  transport, requests fail rather than fall back to page fetch. The
  token is never logged (server logger redacts `authorization`; client
  logs nothing sensitive). `@connect *` is required because self-hosted
  instances have arbitrary origins; the script's only outbound calls go
  to the user-configured TornScope URL. Instance URLs are **HTTPS by
  default**: `http://` is rejected unless the user explicitly ticks
  “Allow insecure HTTP” in the panel (with an inline warning), and the
  web Settings tab warns when the instance itself is served over HTTP.
- **Kill switches:** per-token revoke (Settings), per-instance
  `COMPANION_ENABLED=false` (all `/api/companion/*` → 404), per-user
  profile deletion (FK cascade), optional `expiresAt`.
- **Abuse bounds:** global API rate limit applies plus a per-token
  bucket (120/min) on the context surface; request bodies are strict
  Zod (unknown fields rejected), item batches capped at 100.

Residual risks (accepted, documented): a leaked token grants read
access to the owner's trading context + watchlist writes until revoked
(mitigated by hashing, scoping, rate limits, one-time display);
`@connect *` trusts the pinned bundle to only call the configured
origin (mitigated by serving the script from the user's own instance
and code review); Torn DOM changes degrade parsing to empty states,
never to wrong figures (server re-derives everything from item ids).

## 4. API contracts (summary)

Session surface (cookie + same-origin):

- `GET /api/companion/tokens` → `{items: CompanionTokenView[]}` (no secrets)
- `POST /api/companion/tokens {label?, expiresInDays?, scopes?}` → `CompanionTokenCreatedView` (plaintext once; `scopes` omitted = legacy all-scopes default)
- `DELETE /api/companion/tokens/:id` → `{revoked: true}` (404 for foreign ids)

Token surface (Bearer, scope-checked):

- `POST /api/companion/context/items {itemIds[1..100]}` → item contexts
  (full `DealEvaluationView` + enabled price targets), input order kept.
- `POST /api/companion/context/trade {own?, counterparty?, unlabeled?}` →
  per-side valued lines + totals with completeness flags; Item-Market
  fee preset (bps) echoed for labelling.
- `POST /api/companion/context/bazaar {stock[{itemId, quantity}]}` →
  stock lines with `knownCostBasis` (null = unknown) + totals.
- `POST /api/companion/watchlist {itemId}` → `{itemId, onWatchlist, reactivated}` (409 when already active).

All money is integer dollars or `null`; all timestamps unix seconds.
Unknown cost basis and missing reference prices are `null` by contract.

## 5. Snapshot early trigger (§9)

See `docs/SNAPSHOT-EARLY-TRIGGER.md`. In short: one forced
`torn_catalog` enqueue on the first tick of a UTC day with zero
snapshots observed, flag-guarded at most once per day, idempotence
unchanged (DB unique per item-day). Opt out with
`SNAPSHOT_EARLY_TRIGGER_ENABLED=false`.

## 6. Install/update endpoint & manager support (2.15.0)

`GET /companion/tornscope-companion.user.js` is a SvelteKit endpoint,
not a static file. It reads the built bundle from `companion-dist/`
and, when the operator has configured a canonical origin (`ORIGIN`,
falling back to `APP_BASE_URL` — never the request Host header),
injects absolute `@updateURL`/`@downloadURL` metadata for that origin
after the `@version` line. Without valid canonical config it serves
the bundle unchanged with `x-tornscope-update-channel: unconfigured`.
(Operators: the compose default `ORIGIN` fallback is
`http://localhost:5173` for local dev — a non-local deployment MUST set
`ORIGIN`/`APP_BASE_URL` to its real browser-facing origin, or installed
scripts would point their updates at localhost.)
(versus `instance` when configured); Settings surfaces both the
offered `@version` and this state. No global update URL points at any
single instance.

Manager support: Tampermonkey, Violentmonkey and Greasemonkey 4. The
script grants both API generations (`GM_getValue`… and `GM.getValue`…)
and `core/gm-bridge.ts` normalizes storage, HTTP and menu commands
behind one Promise-based internal contract, preferring `GM.*` when
present. Real-manager update/install behavior is **not** proven by
fixture tests; it is covered by the manual checklist in
`docs/COMPANION-LIVE-TEST.md`, including the update check per manager.

## 7. Test coverage

- **Unit (node/vitest):** parsers + fake DOM, display formatting,
  GM-bridge legacy/modern/memory adapters, settings v1→v2 migration
  and URL rules, API-client wire format, registry isolation, lifecycle
  (delayed `<body>`, debounce, history patch restore), web
  install-endpoint metadata injection.
- **Integration (DB-gated):** `apps/api/tests/companion.test.ts` —
  token lifecycle, scope enforcement (incl. the 2.15.0 scope choice),
  session-vs-bearer separation, killswitch 404.
- **Browser fixtures (Playwright, `apps/companion/tests/browser/`):**
  the real bundle in real Chromium against simulated Torn pages with
  stubbed manager APIs in both shapes — renders, unlabeled fallback,
  CSP mounting, settings persistence across reload, error→retry
  recovery, pushState dispatch, managerless degradation. Fixture proof
  only: it does not claim real extension integration or live Torn.com
  markup validity (see the live checklist).
- **Distribution:** root build bundles + `scripts/ci/companion-bundle-check.mjs`
  asserts banner/`@version` coherence; Docker smoke probes the live
  endpoint (status, content-type, update channel, `@version`).
