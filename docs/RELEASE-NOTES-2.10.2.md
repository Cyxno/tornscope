# Release notes — 2.10.2

**Type:** minor release (notification reliability, correctness, scheduling,
diagnostics and documentation). One **safe expand** migration. No new
environment variables. No destructive migrations. No competitor or
wrong-product names appear in the UI or notification copy; legitimate
integration/tooling names (Torn, Discord, Redis, PostgreSQL, Docker, Unraid,
Web Push, iOS, SvelteKit, Prisma, GHCR) are used where they name our own
infrastructure and dependencies.

This release is a reliability upgrade, not a notification-UI redesign. The
2.10.1 Web Push improvements — registry-driven TTL / `Urgency` / `topic`, the
persistent alert→push cursor, expiry-beats-retry, stable cooldown episode
identity and `pushHealth` — are preserved unchanged and built upon.

---

## 1. Root causes discovered

### 1.1 Timer transitions were computed and silently discarded (critical)

`apps/worker/src/notifications/engine.ts` destructured `events` from
`diffTimerTransitions()` and **never used them**. The ingest loop had been
removed by the 2.0.5 heads-up change (commit `91f67566`); the commit message
claimed ingest behavior was unchanged, but it was not.

**Impact:** nine documented notification types never reached Web Push from the
canonical engine: travel landing, hospital release, jail release, drug /
medical / booster cooldown, education completed, bank matured and nerve full
(**eight** of those nine are default-enabled — `nerve_full` is OFF by
default). The engine still paid for the Torn `/user` call, computed the diff
and persisted `previousState` / `nextEligibleAt`, then delivered nothing.
Cooldown readiness reached users only through the separate Proactive Alerts
path — which is why cooldown notifications "sometimes arrive and sometimes do
not". Nerve-full comes from the LIVE `/user` timer path only (it is not
driven by stored bars data), so it was affected by the same discard.

**Fix:** the loop is restored in `evaluateTimerAndDeadlines()`. Every event
now goes through the single canonical `ingest()` path, with central
composition, stable identity and honest lifecycle recording.

### 1.2 T-2 travel warnings were lost to generic polling (high)

The whole notification tick was gated by a process-wide
`MIN_EVALUATE_SECONDS = 120` throttle. A `preWake` deadline at `landsAt − 2
min` could only be honored on the next 120-second-quantized pass; the fire
window `[L−120, L)` is exactly one quantum wide, so any scheduler jitter
pushed the evaluation past landing, where `travelLandingPreAlert()` returns
`null`. Three further factors compounded it:

- `travel_landing_soon` was **off by default** while `travelPreMin` defaulted
  to 2 — the computed pre-alert was dropped by `ingest()` as
  `dropped_disabled` for most users.
- A single failed `/user` fetch overwrote `nextEligibleAt` with a **600 s
  deadline-blind blackout** and discarded the pre-alert wake entirely.
- `travelLandsAt` is reconstructed as `now + time_left` on every fetch, so the
  dedupe key `travelLandsAt:pre:<landsAt>:<preMinutes>` drifted and could mint
  duplicate "Landing soon" pushes within one flight.
- Nothing about a future warning was persisted, so a worker restart during
  the window silently lost it.

**Fix:** deadline-aware scheduling (§2). A T-2 warning is no longer blocked by
the 120 s throttle.

### 1.3 Cooldown alerts lost their kind (high)

`apps/worker/src/alerts/engine.ts::evaluateCooldownReady()` had the per-kind
timer kind in hand (`cooldown_drug` / `cooldown_medical` /
`cooldown_booster`, with correct labels already available in the shared
`TIMER_LABELS`), but committed every one as `title: "Cooldown ready"` /
`message: "The cooldown finished — you can use it again."` with **no
structured payload**. That generic text then flowed unchanged into the in-app
inbox, Discord (`buildDiscordContent`) and Web Push
(`evaluateAlertDeliveriesForPush`), producing the repeated indistinguishable
alerts in the reported screenshot.

**Fix:** the kind is preserved through evaluation → alert creation
(`payload.cooldownKind`) → push ingestion (per-kind push type) → delivery.
Three simultaneous cooldowns produce three independent events.

### 1.4 Two overlapping engines, no cross-layer dedupe (medium)

The canonical notification engine and the Proactive Alerts engine both
evaluate the same live facts, keep separate state and separate dedupe ledgers,
and the alert→push bridge converts committed alerts into a *third* push type.
A single cooldown could therefore produce a canonical push, an `alert_*`
push, an inbox row and a Discord message. Both layers remain (they serve
different user-configurable purposes), but composition and identity are now
consistent and independently controllable.

### 1.5 No way to tell why an expected notification was missing (high)

Before 2.10.2 the delivery ledger recorded a final status and a reason, but
no detection / scheduling / dispatch / acceptance timeline, no aggregate
counts and no persisted future-deadline view. A silently discarded event left
no trace at all.

**Fix:** §4.

---

## 2. Architecture changes

### 2.1 Central typed composition

`packages/shared/src/notification-compose.ts` is now the single source of
titles and bodies for the **canonical notification engine's**
timer/cooldown/travel events (and for the Proactive Alerts engine's cooldown
and actual-landing copy). The canonical engine, the alert→push bridge and the
in-app ledger all resolve those types through it. No generic message is used
when the underlying event type is known, and no detail is fabricated.

**Scope (honest):** this is NOT "every notification TornScope emits".
Timeline-attention classifications, economy/system/insight producers and
the remaining Proactive Alerts rules still own their own fact-specific
copy (they return richer, fact-specific wording that cannot be flattened
into a fixed table). `composeNotification()` deliberately returns `null`
for those types. 2.10.2 removed the two most visible drifts: the alerts
engine's landing copy now uses `composeTravelLanded()` (previously
"Travel landed" vs "You have landed"), and the three cooldown kinds are
composed centrally.

| Event | Title |
| --- | --- |
| Drug cooldown | Drug cooldown ready |
| Medical cooldown | Medical cooldown ready |
| Booster cooldown | Booster cooldown ready |
| Travel T-10 / T-5 / T-2 | Landing in 10 / 5 / 2 minutes |
| Travel landing | You have landed |
| Education | Education completed |
| Bank | Bank investment matured |
| Nerve | Nerve full |
| Energy | Energy full |

### 2.2 Deadline-aware scheduler

`packages/shared/src/deadline-scheduler.ts` is a pure, deterministic
reconciler. The worker persists its output in the **existing**
`NotificationState.systemState` JSON column — no new table.

- Each of T-10 / T-5 / T-2 is an independent type with an independent toggle
  and a stable identity `travel:<landsAt>:T-<minutes>`.
- Desired delivery time = `landsAt − minutes×60`. Bounded polling
  (`MIN_POLL_SECONDS = 20`, `MAX_POLL_SECONDS = 600`) respects Torn API rate
  limits and never relies exclusively on in-memory timers.
- **A due deadline forces an evaluation tick even inside the 120 s throttle**
  (`hasDueTravelDeadline()` — a DB-only check, no extra Torn call).
- Flight time changes cancel all obsolete deadlines (`flight_changed`);
  cancellation cancels them (`flight_cancelled`); disabled thresholds cancel
  them (`threshold_disabled`); missed deadlines are cancelled as `expired`
  and **never produce a misleading late warning**.
- An API failure passes a `null` observation: the schedule is kept untouched,
  no landing is fabricated, and the old 600 s blind blackout is gone.
- Multiple thresholds crossed in one evaluation window all become due.
- Actual landing is **not** scheduled as a future push. It is emitted only
  when a fresh `/user` observation confirms the flight is no longer in
  progress, with its own identity — so a scheduled warning and the landing
  event can never collide.
- Worker restarts are safe: the schedule is persisted, a due deadline is
  delivered on the first tick after recovery, and `NotificationEvent`'s unique
  `(userId, dedupeKey)` constraint prevents duplicates.
- **Destination changes:** the Torn `/user` selection used by TornScope does
  not expose a destination identifier, so a changed landing timestamp is the
  flight-change signal. A destination change that leaves `landsAt` unchanged
  cannot be distinguished and deliberately does **not** create a duplicate
  (documented limitation, §8).

### 2.3 Stable timer occurrence identity

`trackTimerOccurrences()` keeps a stable per-timer id while a timer is active
and retires it when the timer becomes ready, so the drifting
`now + remaining` reconstruction cannot mint a second episode. The map is
persisted in `systemState` and seeded from the first active observation, so
in-flight cooldowns remain correctly identified across upgrades and restarts.

### 2.4 Lifecycle separation

Detection (`evaluateTimerAndDeadlines`) → validation (`ingest`) → deadline
scheduling (`reconcileTravelDeadlines`) → composition
(`notification-compose`) → preference / capability / quiet-hours evaluation
(`ingest`) → dispatch (`deliverEvent`) → retry (`retryFailedForUser`) →
observability (ledger + `pushHealth`) are distinct steps. A detected event is
**not** automatically considered delivered; an in-app record is **not** a
successful push.

---

## 3. Cooldown and drug identity handling

- `drug_cooldown`, `medical_cooldown`, `booster_cooldown` are three distinct
  registry types, three distinct toggles, three distinct dedupe identities and
  three distinct titles/bodies — end to end.
- A `cooldown_ready` Proactive Alert now carries `payload.cooldownKind` and is
  bridged to one of `alert_cooldown_ready_drug` / `_medical` / `_booster`, so
  the kind survives push ingestion and delivery. Legacy rows without a payload
  fall back to the generic (still honest) type.
- A failure in one cooldown never suppresses another: the loop ingests each
  event independently and `ingest()` dedupes per event.
- Existing in-flight cooldowns remain compatible (§6).

**Drug identity — the important rule.** Torn's drug cooldown is a general
cooldown; it does not identify which drug will be used next. The `/user`
cooldowns selection exposes only a remaining-seconds value. Stored item
history can contain the last-used drug's authoritative Torn item id, but that
is a *historical* fact, not a prediction of the next use. Therefore:

- The default and always-safe wording is exactly
  `Drug cooldown ready` / `Your drug cooldown has finished. You can use drugs again.`
- **Xanax (or any specific drug) is never hardcoded, inferred from the
  existence of a cooldown, or guessed from common gameplay behavior.**
- `composeDrugCooldown()` accepts an item-specific name **only** when the
  caller supplies an explicitly `authoritative: true`, catalogued Torn item
  id + official catalog name. No caller in 2.10.2 does, so the generic copy is
  always used. Unknown, missing, conflicting, inferred or estimated identity
  always falls back to generic wording.
- There is no fragile hardcoded drug-name mapping. The optional path is
  designed around authoritative item identifiers and a maintained catalogue;
  it is not enabled until such data is genuinely authoritative.

---

## 4. Settings and UX

- Four independent travel controls: **Landing in 10 minutes** (off),
  **Landing in 5 minutes** (off), **Landing in 2 minutes** (on), **Actual
  landing** (on). Defaults match the specification; nothing noisy is silently
  enabled.
- Three independent cooldown controls (drug / medical / booster), each with a
  clear description and generic drug wording.
- Energy full / energy near full / nerve full remain independent with their
  existing configurable thresholds.
- Education, bank, OC and all other existing types keep their toggles.
- Retired `travel_arrival` / `travel_landing_soon` ids remain in the registry
  (so existing preferences resolve) but are marked `deprecated` and hidden
  from Settings. The legacy `travel` preference key fans out to **all five**
  travel ids (`travel_arrival`, `travel_landed`, `travel_landing_10m`,
  `travel_landing_5m`, `travel_landing_2m`), so a user who opted out of all
  travel pushes in 2.10.1 does not silently inherit the default-ON T-2
  warning (2.10.2 F6 fix). Existing quiet-hours, thresholds,
  sensitive-details and alert-rule configuration are untouched.
  The legacy `travel_landing_soon` producer is gone; `travelPreMin` now
  configures on-screen cockpit cues only, never a push.
- Heads-up threshold selects now explicitly describe themselves as
  **on-screen cockpit cues**, separate from the independent push toggles.
- Mobile-friendly grouped layout, consistent terminology, explicit
  enabled/disabled states.

---

## 5. Diagnostics and observability

### Delivery stages — what TornScope can and cannot claim

These five stages are distinct. A later stage is NEVER implied by an earlier
one, and the server never claims a stage it cannot observe.

| Stage | Meaning | Observable by TornScope? |
| --- | --- | --- |
| **Event detected** | A producer observed a fact and called `ingest()` | Yes — `detectedAt`, `eventSource` |
| **Event persisted** | The logical event row exists (unique `userId + dedupeKey`) | Yes — `NotificationEvent` row |
| **Delivery attempted** | Dispatch to the push service was started | Yes — `dispatchedAt`, per-device `pending`/`failed` rows |
| **Provider accepted** | The push service (FCM/APNs/Web Push endpoint) accepted the message | Yes — `providerAcceptedAt`, status `sent` |
| **Device presented** | The notification was actually rendered on a device | **NO** — Web Push has no read/display receipts |

`deliveryConfirmation: "provider-acceptance-only"` states this limit
explicitly. A test push or a `status: delivered` row proves **provider
acceptance only**; a human must confirm device presentation on the actual
device. Nothing in 2.10.2 claims otherwise.

### Event-level (delivery history)

`NotificationEvent` gained nullable lifecycle columns (§6). Events record,
**when the corresponding stage was actually reached**: event source, detection
instant, desired delivery instant, evaluation instant, dispatch instant and
provider acceptance instant, plus status / machine reason / `expiresAtReason`,
the stable `dedupeKey` and per-device outcomes including per-device
`providerAcceptedAtSec`. Pre-2.10.2 rows have no recorded lifecycle instants
(NULL) and are rendered as "not recorded", never fabricated. Retry-only
successes also record `dispatchedAt` / `providerAcceptedAt` (2.10.2 F8 fix).
States are explicit: `Detected → Scheduled → Due → Dispatched → Accepted /
Failed / Expired`, plus `Deferred`, `Suppressed`, `Cancelled`, `Duplicate`
and `Invalid subscription`. Settings → Recent deliveries shows the timeline
with the honest note that provider acceptance is not a display receipt.

### Aggregate (Sync Status → Web Push)

`GET /api/sync/health`'s `pushHealth` also returns real totals for events
with a recorded detection / dispatch / provider-acceptance instant, expired
and suppressed counts, failure categories with counts, the mean scheduling
delay, last provider acceptance, the number of armed FUTURE deadlines and
the next deadline instant. Counts come from `groupBy` over the caller's own
rows and the mean is a real SQL `AVG` over the whole caller-scoped ledger —
no unordered `take: 200` sample, no fabricated number, no BullMQ/Redis
reads (2.10.2 F9 fix). **All 11 new fields are optional** for deploy-order
tolerance: a 2.10.2 web build talking to a 2.10.1 API defaults them to
0 / empty / null instead of crashing (§6, B4/F4).

### Honest delivery reporting

Application detection, application dispatch, provider acceptance and actual
device presentation are kept strictly separate (table above). TornScope does
not claim that iOS (or any device) displayed a notification. Push endpoints,
VAPID keys and webhook URLs are never exposed; logs carry only endpoint hosts
and machine error kinds.

---

## 6. Database

| Migration | Classification |
| --- | --- |
| `20261207120000_notification_event_lifecycle` | SAFE EXPAND (nullable adds + one non-unique index) |

Adds nullable `NotificationEvent.detectedAt / scheduledAt / evaluatedAt /
dispatchedAt / providerAcceptedAt / expiresAtReason / eventSource`,
`NotificationDelivery.providerAcceptedAt`, and index
`(userId, status, detectedAt)`. **No existing column, row, default or
constraint is touched.** Pre-2.10.2 rows read NULL and the API renders those
fields as "not recorded" rather than fabricating a timeline. The deadline
schedule, stable timer occurrence ids and diagnostics counters live in the
pre-existing `NotificationState.systemState` JSON — no further schema change.

**Deployment contract — MIGRATE FIRST (B4/F4).** Old (2.10.1) app code CAN run
against the expanded schema, but NEW (2.10.2) app code CANNOT run against the
un-migrated 2.10.1 schema: the worker writes the new columns on every
`ingest()` and would otherwise fail silently (the error was swallowed as a
"duplicate", dropping notifications), and the API history endpoint reads
`expiresAtReason`. Both entry points now call
`assertNotificationLifecycleSchema()` at boot and fail fast with an
actionable error. `docker-compose.unraid.yml` enforces the order via the
one-shot `migrate` service (`api` / `worker` depend on
`migrate: service_completed_successfully`). **A rolling deploy that mixes a
new worker with an un-migrated DB is NOT supported.** A 2.10.2 web build is
tolerant of a 2.10.1 API (optional `pushHealth` fields), but all app
containers should come from the same commit. See §10 operator runbook.

**Index lock:** the plain `CREATE INDEX` takes a `SHARE` lock and briefly
blocks writes on `NotificationEvent`; it is NOT non-blocking. Schedule the
deploy in a low-traffic window.

**Compatibility preserved:** `NotificationPreference` (all toggles,
quiet hours, typeConfig, enabledAt), `AlertRule` config / lastState /
cooldownMinutes / snoozedUntil, `AlertDelivery` history (in-app inbox),
`NotificationEvent` / `NotificationDelivery` history, `PushSubscription`
rows, Discord channels and integrations, the 2.10.1
`alertPushCursorAtSec` cursor, and all 2.10.1 expiry / TTL / retry behavior.

**Upgrade behavior:** no historical notification replay, no resetting of
state, no duplicate pushes. The worker's FIRST observation for a profile
without a `NotificationState` row establishes the timeline cursor at the
current high-water mark and does NOT interpret existing timeline rows as new
(2.10.2 B2/F1 fix, verified by a real-PostgreSQL regression test). A 2.10.1
install's first 2.10.2 tick sees no travel schedule and simply arms the
current flight's deadlines. In-flight cooldowns keep their episode identity
via the seeded occurrence map.

**Deployment:** `prisma migrate deploy`, idempotent (second run is a no-op).
**Rollback:** no destructive rollback SQL is shipped; the nullable columns are
harmless to 2.10.1 code (they stay NULL for rows it writes). See
[DATABASE-MIGRATIONS.md](DATABASE-MIGRATIONS.md) and §10.

---

## 7. Testing

Deterministic unit, integration and regression suites were added with fake
clocks and controlled fixtures — no real waiting, no external Torn calls.
Coverage includes: T-10 / T-5 / T-2, exact deadline boundaries, slightly-late
schedulers, flight time changes, destination-stable identity, cancellation,
worker restart, API failure, duplicate observations, already-landed flights,
multiple thresholds in one window, expired deadlines, delayed worker
execution; drug / medical / booster completion, two and three simultaneous
completions, new cooldown episodes, fluctuating reconstruction, in-flight
upgrade; generic drug fallback for unknown / missing / conflicting identity
and item-specific wording only for authoritative catalogued ids; wire policy
for all new types; and the restored timer-transition ingest loop.

The pre-existing 2.10.1 regression gates (TTL / urgency / topic, cursor,
expiry, stable episodes, `pushHealth`, migration safety, changelog/version
consistency) remain in place with their assertions intact — three assertions
were **updated** to the new intended 2.10.2 behavior (new canonical landing
type, retired legacy default, three extra per-kind push types) and were
**strengthened** with additional checks rather than weakened.

**Exact results (this checkout).**

- Unit-only (`pnpm test`, no `TEST_DATABASE_URL`): 139 test files passed,
  39 skipped (178 total); 1906 tests passed, 347 skipped, 0 failed (2253
  total). Baseline before the 2.10.2 work was 1820 passed / 341 skipped;
  the 2.10.2 suites add **86** passing tests (1820 + 86 = 1906) and 6
  database-gated tests. (An earlier draft of these notes said "1820 + 85";
  that arithmetic was off by one — corrected.)
- Full DB-enabled suite (real PostgreSQL + Redis, `TEST_DATABASE_URL` set):
  **178 files / 2253 tests passed, 0 skipped, 0 failed** (independent
  verification, 2026-12-07). After the 2.10.2 remediation the new
  regression suites raise the totals — see the final Phase 5 gate results
  in the release-verification report accompanying this release.
- `pnpm typecheck`, `pnpm check:web` (0 errors / 0 warnings), `pnpm lint`
  (0 errors, 49 pre-existing warnings — the 2.10.1 baseline had 50),
  `pnpm build` and `node scripts/version-check.mjs` pass.
- `docker compose config --quiet` was validated for all four compose files
  (`docker-compose.yml`, `docker-compose.unraid.yml`, `+build`, `.dev`)
  with a standalone Compose v2.39.4 binary (no daemon required). The
  `pnpm verify` chain can therefore pass in full where that binary (or a
  real Docker installation) is available.
- Database/Redis-gated suites remain skipped in environments without a test
  database — the same gate as the 2.10.1 baseline. The 2.10.2 remediation
  adds real-PostgreSQL regression tests for the historical-replay bug
  (B2/F1), quiet-hours deadline expiry (B3/F2), worker restart, duplicate
  evaluation, and startup schema compatibility (B4/F4).

---

## 8. Known limitations

- **Destination identity:** the Torn `/user` selection used does not expose a
  destination id. A changed landing timestamp is the flight-change signal; a
  destination change leaving `landsAt` unchanged cannot be distinguished and
  deliberately produces no duplicate (§2.2).
- **Reconstructed timestamps:** cooldown / travel ends are `now + remaining`,
  so absolute instants drift by fetch latency. Stable occurrence ids absorb
  the drift; the fact timestamps remain honest reconstructions, not exact
  server timestamps.
- **Missed deadlines:** a warning whose usefulness window has fully elapsed
  during an extended outage is cancelled as `expired`, not delivered late.
  This is deliberate (a "lands in 2 minutes" push after landing is a lie) and
  is visible in the ledger.
- **API rate limits:** bounded polling (20 s … 600 s) avoids excessive Torn
  calls but cannot beat the provider's own latency; a deadline due inside a
  long upstream outage may expire.
- **Non-travel timers** (cooldowns, releases, education, bank, nerve) are
  still observed on the general 120 s evaluation cadence plus a
  `curEnd + 45 s` grace wake, so their transition push can be up to roughly
  two minutes late. Only travel warnings get dedicated deadline wakes,
  because only they carry a short, honesty-critical delivery window.
- **Deadline scan:** `hasDueTravelDeadline()` pages through EVERY non-demo
  profile with an active device, filtered and ordered (no arbitrary
  500-row cap — 2.10.2 F5 fix). It parses `NotificationState.systemState`
  JSON in JS because Prisma cannot filter JSON paths server-side; on very
  large installs this is a bounded linear scan per tick. A just-due deadline
  is armed for one tick so a worker restart / scheduler delay still forces
  an evaluation even when the flight was first observed already inside its
  T-N window (2.10.2 F12 fix). A dispatched deadline is recorded as
  resolved and never re-offered, so no per-tick duplicate INSERT occurs
  (2.10.2 F7 fix).
- **Partial Torn responses:** when the `/user` response omits the travel
  selection (permission-limited / partial), travel is treated as NOT
  OBSERVED rather than "landed"; deadlines are preserved and no false
  `travel_landed` is emitted (2.10.2 F13 fix). Other timer transitions from
  the same response still evaluate normally.
- **Actual device presentation** is not observable through Web Push and is
  never claimed. Provider acceptance is reported as acceptance only (§5).
- **Discord** deliveries have no provider-level expiry (unchanged): they are
  bounded by the existing retry ladder, not by the Web Push TTL.
- Item-specific drug wording is **not enabled** in 2.10.2: no authoritative
  "next drug" data exists. Generic wording is the shipped behavior.
- The two engines (canonical notifications and Proactive Alerts) still
  evaluate overlapping domains. They are independently configurable; a user
  who enables both may receive both. Cross-layer suppression is not
  implemented because it would silently override explicit user choices.

---

## 9. Branding

TornScope remains a completely independent product with its own identity,
terminology, UX, documentation and architecture. No **competitor product
names, wrong-product references, or alternative-product framing** appear in
the UI, settings, notification titles/bodies, tooltips, onboarding,
documentation, release notes, changelog, help text, error messages, default
configuration or test fixtures. A repository-wide audit was performed before
release; ideas from external products were translated into independently
designed TornScope functionality and are not described as inspired by,
alternative to, or a clone of anything else.

Legitimate integration and tooling names ARE present where they name our own
infrastructure or a documented dependency: Torn (the game API), Discord
(optional webhook delivery), Redis / PostgreSQL / Docker / Unraid / GHCR
(deployment), Web Push / VAPID / iOS (delivery platform), SvelteKit / Prisma
(framework). These are not competitor or wrong-product contamination. (An
earlier draft of these notes claimed "No external product names" absolutely;
that wording was overstated — corrected.)

---

## 10. Operator upgrade, verification and rollback runbook (Unraid production)

> **This section is a procedure, not an authorization.** Nothing here
> deploys, commits, tags, pushes, pulls an image, stops a container or
> touches production data. Execute only after a separate written release
> authorization. Never run these steps against production credentials from a
> test harness.

### 10.0 Production architecture (verified 2026-12-07 — GHCR prebuilt images)

> **CORRECTED 2026-12-07 (post-deployment docs-only commit).** The original
> §10.0 described a local-build topology that no longer exists on the Unraid
> host. The `/workspace/tornscope` source checkout was lost on 2026-11-24 and
> the production Compose file was reconstructed to use published GHCR images.
> `scripts/deploy-prod.sh` and `docker-compose.unraid.yml` describe the
> **retired** topology and MUST NOT be used on this host.

| Fact | Evidence |
| --- | --- |
| Active compose | `/mnt/cache/appdata/tornscope/compose/docker-compose.yml` (project `tornscope`), reconstructed 2026-11-24; `.env` alongside it (mode 600) |
| App images | **GHCR prebuilt** — `image: ${TORNSCOPE_REGISTRY:-ghcr.io/cyxno}/tornscope-{api,worker,web}:${TORNSCOPE_VERSION}`. No `build:` on this host. |
| `migrate` service | Reuses the published **API image** with `working_dir: /app/packages/database`, `entrypoint: ["npx","prisma","migrate","deploy"]`, `depends_on: postgres: service_healthy` |
| Version selector | `TORNSCOPE_VERSION` in `/mnt/cache/appdata/tornscope/compose/.env`. **Editing this value IS the upgrade.** GHCR publication of `v2.10.2` (via `.github/workflows/publish-images.yml`, run `47836102433`, head `717b1c5`) must succeed first. |
| Build identity | Published images stamp `org.opencontainers.image.revision` / `.version`; the API emits `x-tornscope-build: <full SHA>`. No `GIT_SHA` build arg on this host. |
| PostgreSQL | `postgres:16-alpine`, bind `/mnt/cache/appdata/tornscope/postgres:/var/lib/postgresql/data` (direct pool path — `scripts/preflight-postgres-path.sh` hard-aborts otherwise) |
| Redis | `redis:7-alpine`, `--save "" --appendonly no` |
| Ordering | `api` + `worker` depend on `migrate: service_completed_successfully`; `web` depends on `api: service_started` |
| Only deploy path | `cd /mnt/cache/appdata/tornscope/compose && docker compose -f docker-compose.yml up -d` after bumping `TORNSCOPE_VERSION` and pulling the verified images. Target `migrate` → `api worker` → `web` explicitly so `postgres`/`redis` are never recreated. |

NOTE: `tornscope-postgres-1` / `tornscope-redis-1` still carry the stale Compose
label `/workspace/tornscope/docker-compose.unraid.yml` from before the
reconstruction. This is a label artifact only; do not restart them as part of
the upgrade.

Because all app containers come from ONE published release and the migration
is gated before them, this is a **controlled stop-and-upgrade**, NOT a
rolling deploy. A mixed-version window (new worker / old DB, or new web / old
API) is not a supported state; 2.10.2 additionally fails fast at startup
(B4/F4) and tolerates a missing `pushHealth` field on the web side.

### 10.1 Pre-upgrade checks (read-only)

Run from the **active production Compose directory** (NOT a source checkout —
there is no tornscope checkout on this host):

```bash
cd /mnt/cache/appdata/tornscope/compose        # contains docker-compose.yml + .env

# Release identity (from a machine with the repo / GitHub access):
git ls-remote <origin> refs/heads/main refs/tags/v2.10.2 'refs/tags/v2.10.2^{}'
# expect main == tag-deref == 717b1c506dcd6a970d880a45ee856f2e792c9a31

# GHCR publication is NOT implied by a pushed Git tag — verify explicitly:
#   workflow run for v2.10.2: status=success, jobs build api/worker/web + promote
#   docker manifest inspect ghcr.io/cyxno/tornscope-{api,worker,web}:2.10.2
#   docker pull then docker inspect labels: revision == 717b1c5…, version == 2.10.2
#   `migrate` reuses the api image — no separate image exists.

# Current production state:
grep '^TORNSCOPE_VERSION=' .env                 # expect: 2.10.1
sha256sum docker-compose.yml .env              # record for change-control
docker compose -f docker-compose.yml config --quiet   # expect: exit 0
docker compose -f docker-compose.yml ps
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}'

curl -s http://127.0.0.1:3100/api/ready      # expect {"status":"ready",...}
curl -sI http://127.0.0.1:5173/ | head -1    # expect 200
curl -sI http://127.0.0.1:3100/api/ready | grep -i x-tornscope-build  # RECORD current SHA (v2.10.1 / 0dafc88…)
```

Also confirm (names only, NEVER log values): `.env` contains
`POSTGRES_*`, `API_KEY_ENCRYPTION_KEY`, `VAPID_*`, `TORN_*`, `DISCORD_*`
and `TORNSCOPE_VERSION`/`TORNSCOPE_REGISTRY` as applicable. Confirm the DB
server timezone is **UTC** (`SHOW timezone;`) — a non-UTC test server
previously produced a false `xanax price freshness` failure; production
should be UTC.

Record baseline row counts for comparison after the upgrade:

```sql
SELECT 'NotificationEvent', count(*) FROM "NotificationEvent"
UNION ALL SELECT 'NotificationDelivery', count(*) FROM "NotificationDelivery"
UNION ALL SELECT 'NotificationPreference', count(*) FROM "NotificationPreference"
UNION ALL SELECT 'PushSubscription', count(*) FROM "PushSubscription"
UNION ALL SELECT 'AlertRule', count(*) FROM "AlertRule"
UNION ALL SELECT 'NotificationState', count(*) FROM "NotificationState"
UNION ALL SELECT 'AlertDelivery', count(*) FROM "AlertDelivery"
UNION ALL SELECT 'User', count(*) FROM "User";
```

### 10.2 Backup verification (mandatory)

```bash
umask 077
TS=$(date +%Y%m%d-%H%M%S)
mkdir -p /mnt/user/backups/tornscope
docker exec tornscope-postgres-1 pg_dump -U tornscope -d tornscope -Fc \
  > /mnt/user/backups/tornscope/pre-2.10.2-${TS}.dump
ls -lh /mnt/user/backups/tornscope/pre-2.10.2-${TS}.dump
cp -a .env /mnt/user/backups/tornscope/env-2.10.1-${TS}           # chmod 600, never commit
cp -a docker-compose.yml /mnt/user/backups/tornscope/compose-2.10.1-${TS}.yml
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' \
  > /mnt/user/backups/tornscope/images-2.10.1-${TS}.txt
docker images --format '{{.Repository}}:{{.Tag}}\t{{.ID}}\t{{.CreatedSince}}' | grep -i tornscope \
  >> /mnt/user/backups/tornscope/images-2.10.1-${TS}.txt
```

**Verify the dump is restorable before deploying** — restore it into an
ISOLATED rehearsal container, never production:

```bash
scripts/rehearse-prod-upgrade.sh /mnt/user/backups/tornscope/pre-2.10.2-${TS}.dump
# or, from a production copy: scripts/rehearse-prod-upgrade.sh --from-prod
```

The rehearsal uses a throwaway `postgres:16-alpine` on a localhost-only port
and applies `prisma migrate deploy`. Confirm: 34th migration recorded,
idempotent second run, all legacy rows byte-identical (SHA256 A/B), all new
columns NULL on pre-upgrade rows, and worker startup produces no replay and
no duplicates. **Do not delete the dump.**

### 10.3 Upgrade procedure (the ONLY production path on this host)

Preconditions: §10.1–10.2 green, GHCR `2.10.2` images published with build
identity `717b1c5`, fresh verified backup, and explicit written authorization.

```bash
cd /mnt/cache/appdata/tornscope/compose

# 1. Change-control: back up .env, then change ONLY TORNSCOPE_VERSION.
cp -a .env .env.bak-pre-2.10.2-$(date +%Y%m%d-%H%M%S)
sed -i 's/^TORNSCOPE_VERSION=2\.10\.1$/TORNSCOPE_VERSION=2.10.2/' .env
docker compose -f docker-compose.yml config --quiet   # resolves to :2.10.2

# 2. Pull the VERIFIED images (allowed here; this host uses GHCR).
docker pull ghcr.io/cyxno/tornscope-api:2.10.2
docker pull ghcr.io/cyxno/tornscope-worker:2.10.2
docker pull ghcr.io/cyxno/tornscope-web:2.10.2
# STOP if revision != 717b1c5… or version != 2.10.2.

# 3. Migration-first, explicit service order so postgres/redis are NEVER recreated.
docker compose -f docker-compose.yml up -d migrate     # wait for Exited (0)
docker compose -f docker-compose.yml up -d api worker # gated on migrate success
docker compose -f docker-compose.yml up -d web        # depends on api
```

What happens, in order:

1. `postgres` stays healthy (already running) →
2. `migrate` (published API image) runs `prisma migrate deploy`, applies ONLY
   `20261207120000_notification_event_lifecycle` (33 already applied) and
   exits 0 →
3. `api` + `worker` start ONLY after `migrate: service_completed_successfully`
   (both call `assertNotificationLifecycleSchema()` at boot and would fail
   loudly if the migration were missing) →
4. `web` starts after `api`.
5. Poll `http://127.0.0.1:3100/api/ready` for `{"status":"ready"}`, check
   `http://127.0.0.1:5173/` == 200, then verify `x-tornscope-build` equals
   `717b1c506dcd6a970d880a45ee856f2e792c9a31`.

**Do NOT** run migrations manually against production. **Do NOT** upgrade
PostgreSQL or Redis. **Do NOT** stop containers manually, delete volumes or
expose secrets. Schedule the deploy in a LOW-TRAFFIC window: the plain
`CREATE INDEX` takes a brief `SHARE` lock on `NotificationEvent`.

Rollback (critical verification failure only): restore `TORNSCOPE_VERSION=2.10.1`
from the `.env` backup and re-run steps 2–3 with the `2.10.1` images. Keep the
new nullable columns (EXPAND-only); do NOT restore the database backup unless
data corruption is established and separately authorized.

### 10.4 Migration behavior (what to expect)

- EXPAND only: 7 nullable columns on `NotificationEvent`, 1 on
  `NotificationDelivery`, one non-unique index. No DROP / RENAME / UPDATE /
  DELETE / SET NOT NULL / backfill / constraint change.
- `_prisma_migrations` gains the 34th row; a second `migrate deploy` is a
  no-op ("No pending migrations to apply.").
- All pre-2.10.2 rows keep NULL lifecycle values; **no existing row is
  changed**. Compare the §10.1 row counts — they must be unchanged except
  for legitimate new activity.
- No historical notification replay: the first 2.10.2 tick for a profile
  missing `NotificationState` establishes the timeline baseline without
  pushing history (B2/F1 fix).
- 2.10.1 application code can still run against this schema (rollback-safe).

### 10.5 Container health checks

```bash
cd /mnt/cache/appdata/tornscope/compose
docker compose -f docker-compose.yml ps          # all 6 expected, healthy
docker compose -f docker-compose.yml ps -a | grep migrate   # exited 0
docker compose -f docker-compose.yml logs migrate | tail -30
docker compose -f docker-compose.yml logs --since 10m worker | tail -100
# Expect: "notification tick complete", users>0, failed=0;
# NO "unknown column detectedAt"; NO repeated Prisma P2002 unique errors.
curl -s https://<prod>/api/ready                      # {"status":"ready"}
curl -sI https://<prod>/api/ready | grep -i x-tornscope-build  # == new 2.10.2 SHA
curl -s https://<prod>/api/sync/health | jq '.pushHealth.deliveryConfirmation'
# expect "provider-acceptance-only" (or null if a 2.10.1 API is still serving — tolerated)
```

### 10.6 Post-upgrade verification

1. **Build identity:** every API response's `x-tornscope-build` equals the
   deployed 2.10.2 commit. All app containers from one commit.
2. **Data integrity:** compare §10.1 row counts; confirm no pre-upgrade
   `NotificationEvent` gained a lifecycle timestamp (should remain NULL).
3. **History contract:** `GET /api/notifications/history` — new rows carry
   `detectedAtSec`, `evaluatedAtSec`, `dispatchedAtSec`,
   `providerAcceptedAtSec`, `eventSource`, `dedupeKey`, `expiresAtReason`
   and per-device `providerAcceptedAtSec`.
4. **No replay watch (first hour):** confirm no historical timeline events
   were pushed, especially for any account whose `NotificationState` row was
   missing/lost (B2/F1 regression watch).
5. **Quiet-hours deadline watch:** for a flight inside its T-2 window with
   quiet hours active, confirm the deferred event's `expiresAt` is at or
   before the landing instant and that it is retired as `expired` (never
   delivered ~58 min after landing) — B3/F2 regression watch.
6. **Real push test:** send a test push from Settings → Notifications to one
   owned device. **Distinguish the stages (§5):** `providerAcceptedAt` /
   `status: delivered` proves the push service ACCEPTED it; a human must
   confirm the device actually DISPLAYED it. The server cannot observe the
   fifth stage.
7. **Travel thresholds:** with T-10 / T-5 / T-2 toggles enabled, confirm one
   push each at `landsAt−600 / −300 / −120`, stable dedupe keys
   `travel:<landsAt>:T-<minutes>`, and no late heads-up. Confirm the
   ACTUAL landing event is distinct and separately configurable.
8. **Worker restart:** `docker compose -f docker-compose.yml restart worker` (from `/mnt/cache/appdata/tornscope/compose`)
   mid-flight; compare event counts before/after (+0 or +1), no duplicate
   T-2, persisted `travelDeadlines` schedule intact.
9. **Diagnostics:** `pushHealth` counts are real totals; `avgSchedulingDelaySec`
   is a whole-ledger SQL average; `failureCategories` renders even against
   an old API (no `TypeError`).
10. Monitor `pushHealth.failedCount`, `failureCategories`, worker `failed`
    counter and sync incidents for the first hours.

### 10.7 Rollback procedure

Because the migration is EXPAND-only, **no destructive rollback SQL is
needed or shipped**.

| Step | Action |
| --- | --- |
| 1 | If `/api/ready`, web, build identity, worker health or data integrity fails: **STOP the rollout**. Do not delete the §10.2 dump. |
| 2 | **Do NOT re-point `main` or the published `v2.10.2` tag.** GHCR keeps immutable `2.10.1` and `2.10.2` image tags, so the application rollback is purely a `.env` change. |
| 3 | From `/mnt/cache/appdata/tornscope/compose`: restore `TORNSCOPE_VERSION=2.10.1` from the `.env.bak-pre-2.10.2-*` backup, then `docker compose -f docker-compose.yml up -d migrate api worker web`. `migrate deploy` is a **no-op**; the nullable columns stay. |
| 4 | **Leave the new columns in place.** 2.10.1 code ignores them; rows it writes leave them NULL. Removing them would need a separately reviewed destructive migration (out of scope). |
| 5 | Verify `/api/ready`, web 200, `x-tornscope-build == 0dafc88…`, and the §10.1 row counts (no data loss). |
| 6 | Only if the DB itself were corrupted (not expected): restore the §10.2 `pg_dump` into a fresh volume — a full, SEPARATELY AUTHORIZED recovery, not part of a routine rollback. |

**Rollback caveat:** rows written by the 2.10.2 worker during the window
carry lifecycle timestamps; 2.10.1 simply ignores them. No backfill or
cleanup needed. If web was updated but API was not (or vice versa), the
2.10.2 web still renders thanks to optional `pushHealth` fields — but
ensure all containers come from the same commit. **Never re-point a
published tag**; a broken release ships `2.10.3`.

### 10.8 Recovery from a PARTIAL deployment

| Symptom | Cause | Recovery |
| --- | --- | --- |
| `worker`/`api` exit at boot with "2.10.2 database schema is INCOMPATIBLE — missing required columns …" | Migration did not run (migrate service failed / skipped, or someone ran `up -d --no-deps`) | Check `docker compose -f docker-compose.yml logs migrate`; fix the cause; re-run the §10.3 upgrade sequence. The startup guard prevents silent notification loss. |
| Sync Status page shows zeros/no diagnostics but no crash | New web (2.10.2) + old API (2.10.1) | Expected and tolerated (optional fields). Complete the upgrade so all containers come from one commit. |
| `migrate` container exited non-zero | DDL failure (e.g. lock timeout) | Do NOT proceed. Inspect logs; re-run the §10.3 upgrade sequence in a low-traffic window. The DB is either unchanged (transaction roll-back) or already migrated — `migrate deploy` is idempotent either way. |
| Some containers on 2.10.2, others on 2.10.1 | Interrupted `up -d` | Complete the §10.3 upgrade sequence with `TORNSCOPE_VERSION=2.10.2`; verify `x-tornscope-build` on every API response. |
| Historical notifications replayed | Would indicate a B2/F1 regression | STOP, roll back per §10.7, capture worker logs + `NotificationState` rows for the affected profiles, and treat as a release blocker. |
| A T-2 arrives after landing | Would indicate a B3/F2 regression | STOP, roll back per §10.7, capture the event's `expiresAt` / `occurredAt` / `expiresAtReason`, treat as a release blocker. |
| Data loss suspected | — | Do NOT restart containers repeatedly. Restore the §10.2 dump into isolated infrastructure first, compare, then escalate to a separately authorized full recovery. |

### 10.9 GO / NO-GO gate for the release operation

A **GO** means the CODE is ready for an explicitly authorized release
operation; it does NOT authorize deployment. Prerequisites:

- [ ] All five blockers B1–B5 resolved (B1 requires the separate commit /
      merge / push operation, which is NOT part of this code-remediation task).
- [ ] Full DB-enabled suite green (0 skipped, 0 failed), typecheck / lint /
      Svelte checks / build / version checks green.
- [ ] All four `docker compose config --quiet` validations green.
- [ ] Migration against a genuine 2.10.1 baseline verified (data integrity,
      idempotence, no replay, no late heads-up).
- [ ] Prod-copy rehearsal (`scripts/rehearse-prod-upgrade.sh` with a real
      `pg_dump` copy) passed on isolated infrastructure.
- [ ] This runbook reviewed against the real Unraid architecture (§10.0).
- [ ] Explicit written authorization to perform the release operation.

Until every box is checked: **NO-GO**.
