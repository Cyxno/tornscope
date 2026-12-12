# Trading Companion (2.14.3) — architecture & security model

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
| Userscript source | `apps/companion/src/` (TypeScript) | Page detection + defensive parsers (identity/quantity only), shadow-DOM panel, GM_xmlhttpRequest client. Bundled by esbuild to a single `.user.js`. |
| Distribution | Web image serves `/companion/tornscope-companion.user.js` (built into `apps/web/static/companion/` by `docker/web.Dockerfile`) | Tampermonkey/Greasemonkey/Violentmonkey install + `@version` updates, versioned with the release. |
| Contracts | `packages/shared/src/companion.ts` | Strict Zod inputs + DTOs for tokens and contexts. |
| API service | `apps/api/src/services/companion.ts` | Token lifecycle/auth, batched context loading, valuations via the shared calculator. |
| API routes | `apps/api/src/routes.ts` (`/api/companion/*`) | Session-managed token CRUD + token-authenticated context/watchlist endpoints. |
| Data | `CompanionToken` table (migration `20261212171745_companion_tokens`) | SHA-256 token hashes + metadata. Nothing else is stored. |
| Settings UI | Settings → Trading Companion (`CompanionSettings.svelte`) | Create (shown once), list, revoke tokens; install link. |

Users who never install the userscript see no change: no tokens exist, no
pages render differently, and the API surface answers 404 when
`COMPANION_ENABLED=false`.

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
  optional `expiresInDays` (1–365) at creation. Token *creation* is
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
  token (script-manager storage only, `GM_setValue`) and the panel's
  styles cannot leak into Torn.
- **Transport/storage:** requests go via `GM_xmlhttpRequest` directly
  from the userscript to the configured TornScope origin (no Torn.com
  network involvement, no page localStorage/cookies). In a real
  userscript manager the token lives only in manager storage
  (`GM_setValue`); an in-memory copy exists solely as a fallback in
  manager-less environments (tests/dev). The token is never logged
  (server logger redacts `authorization`; client logs nothing
  sensitive). `@connect *` is required because self-hosted instances
  have arbitrary origins; the script's only outbound calls go to the
  user-configured TornScope URL. Configuring an `http://` instance URL
  would send the token unencrypted — use https (the UI and install
  guide say so; http is accepted for trusted LAN/dev setups only).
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
- `POST /api/companion/tokens {label?}` → `CompanionTokenCreatedView` (plaintext once)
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
