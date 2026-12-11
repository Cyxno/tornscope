# TornScope 2.13.3 — Quality, Notifications & Live UX

**Type:** patch. Quality-and-correctness release: a complete audit of every
notification type and delivery path with functional fixes, destination-aware
travel copy, an editorial PWA branding refresh, Live as the default landing
page, and a responsive desktop fix for the live-resource strip. No database
migration (baseline stays at 36 migrations,
`20261210120000_p0_walk_resume_columns`), no new dependencies, no new
environment variables, and no API contract changes. The annotated tag
`v2.13.3` points to the release (merge) commit; the `web`, `api` and
`worker` images published as `2.13.3` are built from the same commit
(multi-arch `linux/amd64` + `linux/arm64`).

**Positioning:** 2.13.2 made Today the compact live dashboard; 2.13.3 makes
it the front door, makes its notifications tell you *where* you are landing,
and fixes the notification paths that were silently dead, suppressed
forever, or delivered stale. Correctness and regression safety first, UX
second, release preparation last.

---

## 1. What changed

### 1.1 Complete notification audit (highest priority)

Every registered type was inventoried from the implementation (registry in
`packages/shared/src/notifications.ts`: 54 push types — 35 canonical incl. 2
deprecated legacy ids, 16 generated `alert_*` types, 3 per-kind cooldown
alert types — plus the `test` push), and every delivery path was traced:
the canonical worker engine (`ingest()` → quiet-hours defer/suppress →
per-device Web Push → bounded retry → delivery ledger), the persisted
travel deadline scheduler, the Proactive Alerts engine and its push bridge,
the in-app Alerts inbox, and the Settings delivery history. Findings, in
severity order:

| # | Finding | Status in 2.13.3 |
|---|---|---|
| P0-1 | `fetchLiveTimers` read non-existent Torn v2 fields (`education.timeleft`, `bars.*.fulltime`): education-complete, nerve-full and bar-capped timers were **permanently null and could never fire** | Fixed — reads `education.current.until` and `bars.*.full_time` with `normalizeTornTimestamp` (the Today service's rule); covered by new fetchLiveTimers fixture tests for every selection |
| P0-2 | Timeline dedupe keys were built from templated titles only ("Money receive", "You received mail from X"): after the first occurrence, **every repeat was suppressed forever** by the unique constraint | Fixed — dedupe key is classifier key + timeline row id (replays of the same row stay idempotent) |
| P1-1 | Alert engine fabricated landings/completions when the travel/cooldown/education selection was absent from a partial API response (canonical engine had the F13 guard; alerts did not) | Fixed — per-selection observed flags in both engines; unobserved ⇒ no transition |
| P1-2 | Bank maturity and education completion were produced by **two** producers (timeline classifier + live timer) with different keys and different wording → duplicate pushes | Fixed — exactly one producer (live timer); timeline rows no longer classify for these types |
| P1-3 | Timer transitions used `occurredAt = now`, bypassing the staleness gate — after worker downtime a days-old cooldown delivered as fresh | Fixed — events carry their true elapsed fact time (`endedAt`) |
| P1-4 | Provider TTL (3600s) vastly exceeded usefulness windows (T-2 ≈ 2 min); the service worker displayed anything received | Fixed — TTL clamped to remaining usefulness (`pushOptionsForExpiry`); SW drops expired pushes |
| P1-5 | The alert→push bridge ignored alert-rule quiet hours (push fired inside quiet windows while Discord correctly waited) | Fixed — deferred rows hold the bridge cursor until their window ends |
| P1-6 | A due persisted travel deadline was silently dropped if the Torn fetch failed at the due instant (next good fetch found it expired) | Fixed — still-valid persisted deadlines fire on fetch failure |
| P1-7 | Same fact pushed twice when *both* the canonical toggle and a Proactive Alert rule were enabled (distinct engines/keys, both default-on) | Fixed (final audit) — shared event-level dedupe at the alert→push bridge (below) |
| P1-8 | Goal achievement flipped goal status while its toggle was off; only active goals are queried later, so opting in afterwards could never notify | Fixed — status flip is gated on the toggle |
| P1-9 | `ingest()` catch-all returned `"duplicate"` for *any* DB error, masking outages as dedupe | Fixed — only P2002 is a duplicate; other errors propagate |

**Cross-engine dedupe (final pre-release audit).** The canonical engine
and the Proactive Alerts engine could both push the same fact (cooldowns,
landing, bank maturity, education, goal milestones, sync incidents) when
both were enabled. The alert→push bridge now applies a shared event-level
dedupe (`alertCanonicalCounterpart` in
`packages/shared/src/notifications.ts`): for same-fact families it checks
for a delivered/deferred canonical ledger row for that fact (timer/sync
families by fact time within ±15 min — both engines reconstruct the same
end from independent fetches, drifting by seconds; goal milestones by
exact canonical dedupe identity) and skips the second push. Independent
preferences are preserved exactly: suppression requires a canonical row,
which only exists when the canonical toggle was on (toggle-off creates
none, so the alert pushes; canonical capability/stale drops likewise leave
the alert path intact). Triggers measuring genuinely different moments
(OC almost-ready vs ready, bank-soon vs matured, bar-capped vs bar-full)
deliberately do not map. The alert's in-app inbox row and channel
deliveries are unaffected — only the duplicate *push* is suppressed, and
the suppression is counted in notification diagnostics. A related
hardening: unobserved selections now carry their last known timer ends
forward as the persisted baseline (all selections, not just travel), so a
transition completing during a partial API response fires exactly once on
the next observed tick instead of being lost.

Wording harmonization (one central composition in
`packages/shared/src/notification-compose.ts`): bank maturity ("Your bank
investment has matured — collect your funds."), education completion,
energy full/near-full, OC-soon remaining time (minute-honest: "in about 20
minutes", never "about 1h" for 20 minutes), outgoing-cash amounts (no more
double-negated "A payment of −$5.0m"), sync recovery naming the resources
that actually recovered, alert goal milestones using the human metric label
instead of the raw metric id, and the Today upcoming-events fallback no
longer reading "Land in destination".

### 1.2 Travel destinations

Travel warnings never resolved a destination — `fetchLiveTimers` discarded
`travel.destination`, so copy was generic ("Landing in 2 minutes"). Now the
canonical travel destination (target country outbound; `"Torn"` while
returning home, exactly as the Today service resolves it — never a
hardcoded country list) threads through `LiveTimerState`, is persisted on
each scheduled deadline, and composes centrally:

| Situation | Before | After (2.13.3) |
|---|---|---|
| Flying to UAE, T-2 | "Landing in 2 minutes" / "Your flight lands in about 2 minutes." | "Landing in UAE in 2 minutes" / "Your flight lands in UAE in about 2 minutes." |
| Returning to Torn, T-5 | "Landing in 5 minutes" | "Landing in Torn in 5 minutes" |
| Flying to Canada, T-10 | "Landing in 10 minutes" | "Landing in Canada in 10 minutes" |
| Actual landing in UAE | "You have landed" | "Landed in UAE" / "You have landed in UAE. You can act again." |
| Actual landing home | "You have landed" | "Landed in Torn" |
| Destination unknown | (same generic) | Generic fallback, unchanged — never fabricated |

Destinations are sanitized at composition (trimmed, length-capped,
letters/spaces/punctuation only); unknown or implausible values fall back
to the generic wording. Push, in-app inbox, delivery ledger and diagnostics
all carry the identical title/body (single composition site). The legacy
`travel_arrival` / `travel_landing_soon` ids remain handled for stored
preferences/history and are never emitted.

### 1.3 PWA branding refresh

The app icon was the pre-editorial cyan crosshair/scope. All assets are now
generated from one vector description (`scripts/generate-pwa-icons.mjs`,
pure Node — re-run after artwork changes): opaque Dark Ink `#16130f` field,
restrained gold editorial "T" column monogram with a cream rule and a fine
gold keyline on larger sizes. Regenerated: favicon (16px PNG + ICO 16/32),
32/48/96/180/192/512, maskable 512 (glyph in the center safe zone), Apple
touch icon 180 (now correctly opaque — the old file had transparent
corners), notification bell 192/512 and the monochrome push badge (white
silhouette on transparency). Manifest `theme_color`/`background_color`
move from the retired teal `#2dd4bf`/`#131316` to `#16130f` (matching
`app.html` and `--ds-bg`); filenames and purposes are unchanged, so
installed PWAs keep their identity (`id: /` preserved) and pick up the new
artwork on update. The welcome page now uses a theme-aware editorial text
wordmark; the retired cyan brand plates were removed.

### 1.4 Live is the default landing page

`/` now 302-redirects to `/today` — the existing compact live dashboard,
canonically at `/today` (renaming it to `/live` was deliberately rejected:
every date/weekly deep link, notification click path and the PWA
`start_url: /today` keep working untouched). Overview remains a
first-class page at `/overview` (clean route move; it was not deleted or
orphaned). The nav model leads with Live (Core section and mobile tabs),
the masthead primary row leads with Live and the wordmark links there, and
user-facing "Today" labels become "Live" where they name the page (nav,
masthead, strip link, page title, Sections Index — which now also lists
Overview). No default/last-page preference existed or was invented; the
onboarding guard and demo flow behave exactly as before (the installed
PWA has always landed on `/today`). A 302 (not 308) keeps the landing
choice reversible and uncacheable by intermediaries.

### 1.5 Desktop live-resource strip

`LiveStatusStrip` was an unconditional nowrap `overflow-x-auto` row with a
hidden scrollbar: at 1024–1440px the bars + ready pills + timers + Live
link overflowed the capped container and trailing items (Education, later
timers, the Live link) were silently clipped with no affordance. Below
`lg` the mobile finger-swipe row is byte-identical. At `lg`+ the strip now
wraps (`lg:flex-wrap lg:overflow-visible lg:gap-y-1`, the repo's existing
pattern in drugs/alerts/settings): every item is reachable at
1024/1280/1440, bounded to one extra slim row only when content actually
overflows, with bar numbers still never truncated (`shrink-0` retained).

## 2. Scope and compatibility

- **No database migration.** `packages/database` schema unchanged; the
  production baseline stays at 36 migrations. The only persisted-shape
  change is additive and optional: scheduled travel deadlines gain a
  `destination` field in the existing `NotificationState.systemState` JSON
  (older schedules without it parse and compose generic wording).
- **No new dependencies, no new environment variables.** The icon
  generator is a zero-dependency Node script (dev-time only).
- **API contracts unchanged.** `LiveTimerState`/`AlertTimerState` gain
  optional metadata fields (observed flags, travel destination) — additive
  only. The `/today` payload and all routes except the root redirect are
  unchanged; `/overview` is the former `/` page verbatim.
- **User-visible behavior changes to note:** `/` lands on Live; nav label
  Today → Live (URL unchanged); travel notifications name destinations;
  education/bank notifications now come solely from the live-timer path
  (identical or better coverage, no duplicates); a goal reached while its
  notification toggle was off will now notify once when the toggle is
  enabled (by design); expired pushes are dropped instead of displayed.
- Stored preferences: no migration needed. Legacy toggle fan-out, quiet
  hours, thresholds, dedupe keys for timer/deadline events are unchanged;
  timeline-derived dedupe keys gain a row-id suffix (one-time effect: a
  repeat event that was previously suppressed forever can now notify —
  intended).

## 3. Validation performed

- Full Vitest suite on the final tree: **2089 passed, 380 skipped, 0 failed**
  (151 files passed, 43 skipped of 194), including new regression coverage:
  destination-aware travel copy + sanitization fallbacks, v2 live-fetch
  fields for every selection, unobserved-selection guards (canonical +
  alert), scheduler destination persistence and due-on-fetch-failure,
  push-expiry TTL clamping, goals-producer toggle gating and OC wording,
  Live-first routing contract, hotbar wrap contract, and PWA icon
  dimensions/colors. (2.13.2 baseline: 2055 passed / 376 skipped.)
- DB-backed suites (380 skipped locally): this environment has no
  PostgreSQL/Docker and no `TEST_DATABASE_URL`, so DB suites — including
  the new DB-backed tests (timeline-repeat dedupe, bridge deferred
  quiet-hours, cross-engine push dedupe, unobserved-selection
  carry-forward) — did **not** run locally and require the hosted CI run.
  They are written against the existing DB harness patterns.
- `pnpm lint`: 0 errors (49 pre-existing warnings in untouched files;
  none introduced). `pnpm typecheck` (`tsc -b`): clean. `pnpm check:web`
  (svelte-check): 0 errors, 0 warnings. Production build (`pnpm build`):
  successful. `scripts/version-check.mjs`: PASS (9 manifests == 2.13.3,
  pnpm pin coherent).
- Docker Compose validation: `docker` is unavailable in this environment;
  all four compose files parse as valid YAML (js-yaml) and the only change
  is the `TORNSCOPE_VERSION` comment pin. `docker compose config` must be
  re-run in CI/operator environment.
- Built-server smoke (local): `GET /` → `302 location: /today`;
  `GET /today`, `/today?date=2026-12-11`, `/overview` → 200; manifest
  serves `#16130f` colors. Viewport screenshots at
  320/390/768/1024/1280/1440 were attempted with headless Chromium but the
  sandbox lacks the browser's system libraries (libglib); instead the
  generated CSS was verified to contain the `lg:flex-wrap` /
  `lg:overflow-visible` rules inside the 64rem media query, the strip
  contract test pins the classes, and the pre-change width audit (content
  ≈1.33–1.51k px vs ≈0.98–1.12k px container at desktop widths) confirms
  wrapping makes every item reachable while <1024px markup is unchanged.
  A full screenshot pass with `scripts/ui-visual-check.mjs` against a
  running demo stack remains a CI/pre-release step.

## 4. Known exceptions

- Cross-engine pushes for the same fact are deduped at the push bridge
  (above); the alert's in-app inbox entry and any Discord/channel
  deliveries from the alerts engine still occur (those are the rule
  engine's own configured surfaces, not duplicate pushes).
- Historic wording investigation ("Landing from TornScope in X minutes"):
  that exact string exists in **no** tagged release, branch or clone
  (pickaxe-verified across all refs and the prototype checkouts), and the
  service worker has always passed payload titles through verbatim. The
  received notification was the destination-less title "Landing in
  N minutes" rendered under the OS/browser's TornScope app attribution —
  reading as landing "from" the app because no destination was named.
  The destination-aware copy in §1.2 removes the ambiguity; the bounded
  push TTL + service-worker expiry drop also close the secondary legacy
  path (pre-2.10.1 pushes carried the provider's 4-week default TTL).
- `.github/social-preview.png` still shows 2.13.2 screenshots and its
  "TORNSCOPE 2.13.2" caption; it is a GitHub repository-settings asset (no
  code references). Refresh manually after release if desired.
- Priority-blind spot inherited and unchanged: a *first observed* timer
  that is already finished (never observed active) emits nothing by
  design (anti-fabrication); education/bank rely on the worker observing
  them active at least once, as they last hours-to-days.

## 10. Operator upgrade runbook (Unraid production)

Identical topology and procedure to §10 of `RELEASE-NOTES-2.13.2.md`, with
`2.13.3` substituted for the target version everywhere (pre-upgrade version
expectation is `2.13.2`; backup names use `pre-2.13.3-…`; rollback restores
the `pre-2.13.3-…` backups and verifies `x-tornscope-build` == the 2.13.2
release commit `1bdfb42…`). No migration runs; only `web`/`api`/`worker`
are recreated with `--no-deps` after pulling the verified `2.13.3` GHCR
images (revision == the `v2.13.3` release commit). Never `docker compose
down`; PostgreSQL and Redis stay untouched and keep their original
containers.

Notes specific to 2.13.3:

- Installed PWAs and browsers may keep serving the old service worker/push
  registration until next load (`skipWaiting` + `clients.claim()` already
  shorten this); icon artwork updates with the new web build. No operator
  action is needed for the branding change.
- Existing push subscriptions are unaffected (same VAPID, same types);
  only notification *content* and *content timing* improve.
- If a rollback to 2.13.2 happens, no data cleanup is needed: the
  optional deadline `destination` field is ignored by the older parser
  (2.13.2's `validDeadline` is a structural check on the original fields
  only; extra keys pass through harmlessly and are dropped the next time
  the old worker rewrites the schedule).
