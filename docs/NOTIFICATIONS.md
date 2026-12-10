# Notifications

How TornScope's notification platform works: what can notify you, how that is
decided, and how to reason about every delivered, deferred, suppressed or
expired alert. The defining rule is the same as everywhere else in
TornScope: **never invent data, never spam, never silently lose an event**.

## 1. Canonical type registry

Every notification type TornScope can emit is declared exactly once in
`NOTIFICATION_TYPES` (`packages/shared/src/notifications.ts`). Producers,
preferences, quiet-hours policy, the Settings UI and the delivery history all
read semantics from this registry — there is no second place where
notification behavior is configured. Each entry declares:

| Field | Meaning |
|---|---|
| `id` | Stable id; the key stored in the user's preference toggles |
| `label` / `description` | Settings copy — every toggle explains itself |
| `group` | Settings grouping (Torn activity / Travel & timers / Energy & nerve / Account & progression / Economy / System / Proactive alerts) — 7 groups in `NOTIFICATION_GROUPS` |
| `defaultEnabled` | Toggle default (noisy or inference-adjacent types default OFF) |
| `urgency` | `critical` / `time_sensitive` / `normal` / `low` (see §3) |
| `quietHours` | `defer` or `suppress` during quiet hours (see §4) |
| `maxDeferralAgeSeconds` | A deferred event older than this expires instead of delivering stale |
| `requires` | Capability key that must not be false for the type to work |
| `clickPath` | Where the notification click lands |
| `provenance` | How the underlying fact is known (`exact` / `derived` / `estimated` / `inferred`) |
| `config` | Inline per-type settings (thresholds, delivery time) |

Legacy preference maps (pre-registry category ids like `cooldowns`,
`hospital_jail`, `energy_nerve`) are normalized at read time by
`normalizeTypeToggles`: each legacy key fans out to the canonical types it
used to cover, explicit new values win, and the old dead `attention` key is
dropped (no producer ever emitted it).

## 2. Supported types

**Torn activity** (exact, from new Timeline rows): `mail`, `items`, `money`,
`trades`, `rentals`, `faction_oc` — classified by `classifyAttentionEvent`
from real stored Torn titles.

**Travel & timers** (exact, live-state transitions from one bounded Torn
`/user` fetch): `travel_landed` (actual landing), `travel_landing_10m`,
`travel_landing_5m`, `travel_landing_2m` (independent pre-landing warnings —
see §2a), `hospital_release`, `jail_release`, `drug_cooldown`,
`medical_cooldown`, `booster_cooldown` (three independent cooldowns — see
§2b), `education_complete`, `nerve_full`, and `oc_ready_soon` (OC almost ready
within your chosen window). `bank_matured` belongs to **Account & progression**,
not this group.

`travel_arrival` and `travel_landing_soon` are **retired/deprecated** ids: they
remain in the registry so existing stored preferences and historical
`NotificationEvent` rows still resolve, but they are hidden from Settings and
are never emitted by the canonical engine (see §2a).

The browser-local heads-up cues (Overview, thresholds in Settings →
Notifications) project from the cockpit snapshot's cached timestamps (2.0.7):
a landing T-2m cue fires without any Torn call, so a rate-limited upstream
never silences the warning layer. In 2.10.2 `travelPreMin` and the other
heads-up threshold selects drive **ONLY these on-screen cockpit cues** — the
push warnings are the independent T-10 / T-5 / T-2 toggles above and their
persisted deadline schedule. The legacy `travel_landing_soon` single-threshold
pre-alert is retained for compatibility only.

**Energy & nerve** (exact, from fresh 5-minute `BarsSnapshot` data):
`energy_full`, `energy_near_full` (configurable `nearFullThreshold`).
Energy is owned by the bars producer — NOT the live-timer path — with
explicit re-arm hysteresis (fire once per crossing; re-arm only after the
bar drops `ENERGY_FULL_REARM` / `ENERGY_NEAR_REARM` below the threshold).
Nerve stays on the live-timer path: exactly one notification path per bar.
Stale snapshots (> `BARS_MAX_AGE_SECONDS` = 15 min) never drive alerts.

**Account & progression**: `daily_summary_ready` (configurable
`summaryTimeMin`, once per LOCAL day), `progression_milestone` (threshold
crossings with honest crossing windows — "passed 10M between 18:00 and
19:00" — permanently deduped by `progression:<stat>:<threshold>`),
`level_up` (once per level identity), `goal_achieved` (a goal reached its
target, once per goal ever), `goal_milestone` (a goal crossed 50% / 75% /
90% of its target, once per milestone ever), `bank_matured` (city-bank
investment reached its maturity date).

**Economy** (default OFF — thresholds, never spam): `major_cash_movement`
(configurable `cashThreshold`; per-event dedupe `cash:<source>:<sourceRef>`;
item-sale categories are worded as **asset sales — a conversion, not
earnings**), `networth_movement` (configurable `networthThreshold`; official
snapshot delta, explicitly **not a profit figure**; deltas across gaps > 48h
update the cursor silently instead of alarming), `significant_insight` (one
high-confidence insight per day at most — only findings that clear the
significance gates).

**System**: `sync_degraded` (a resource needs ≥ `SYNC_DEGRADED_MIN_ERRORS`
consecutive failed runs; multiple failures coalesce into ONE grouped
notification — "3 data sources are no longer updating"), `sync_recovered`
(default OFF, once per recovered episode), `capability_lost` (critical —
see §6). System wording is jargon-free by construction
(`syncProblemCopy` / `capabilityLostCopy`): "money_logs worker stale_running"
never ships.

**Proactive Alerts (2.10.0)** are not a separate push pipeline: the alerts
worker source (`evaluateAlertDeliveriesForPush`) offers each committed
`AlertDelivery` past the push-activation boundary to the ingest documented
here as generated types `alert_<triggerType>` (group `alerts`, one type per
catalog trigger, toggles in Settings → Notifications). Dedupe key
`alert:<episode key>` gives exactly one push per episode, ever; the registry
severity maps info → `normal` and warning/critical → `time_sensitive` (never
`critical`) for **quiet-hours policy** — the wire-level `Urgency`/`TTL` is a
separate, centrally defined policy (§3, 2.10.1). Since 2.10.1 the bridge uses
a persistent cursor (`NotificationState.systemState.alertPushCursorAtSec`) so
a backlog of older alerts can never starve a new one; on upgrade it seeds at
`now()` and replays no history. See [ALERTS.md](ALERTS.md) for trigger
semantics, stable cooldown occurrence ids, episode rules and the deferred
quiet-hours delivery record.

### 2a. Deadline-aware travel warnings (2.10.2)

Before 2.10.2 a travel heads-up was evaluated only when a generic 120 s
notification tick happened to run while the flight was inside its T-N window,
so a T-2 warning could be skipped entirely, and nothing about a future
warning survived a worker restart. The 2.10.2 scheduler
(`packages/shared/src/deadline-scheduler.ts`, `reconcileTravelDeadlines`) makes
these warnings **persisted deadlines** rather than polling accidents.

| Fact | Behavior |
| --- | --- |
| Persisted state | `NotificationState.systemState.travelDeadlines` (`TRAVEL_SCHEDULE_KEY`), a versioned JSON slice in the existing column — no new table |
| Desired delivery | `landsAt − N minutes` (`travelDeadlineAt`) for each enabled threshold |
| Independent toggles & defaults | T-10 `travel_landing_10m` **off**, T-5 `travel_landing_5m` **off**, T-2 `travel_landing_2m` **on**, actual landing `travel_landed` **on** |
| Stable identity | `travel:<landsAt>:T-<minutes>` — also the `NotificationEvent` dedupe key |
| Bounded polling | `MIN_POLL_SECONDS = 20`, `MAX_POLL_SECONDS = 600` (`boundedNextWake`); never relies exclusively on in-memory timers |
| Due deadlines | `hasDueTravelDeadline()` is a DB-only check that forces an evaluation tick even inside the 120 s throttle — no extra Torn call |
| API failure | observation `null` keeps the previous schedule untouched: no landing fabricated, no warning cancelled, no 600 s deadline-blind blackout |
| Flight change / cancel | a changed `landsAt` invalidates all pending deadlines (`flight_changed`); a cancelled flight invalidates them (`flight_cancelled`); disabled toggles cancel them (`threshold_disabled`) |
| Missed deadlines | cancel as `expired` and **never deliver late** — a "lands in 2 minutes" push after landing would be a lie. Each warning's usefulness window is bounded by `travelLateToleranceSeconds()` (`max(90 s, min(half the advertised window, 120 s))` — one 60 s scheduler tick plus jitter, capped at 2 minutes) and **never past landing** |
| Actual landing | **never scheduled in advance**: emitted only when a fresh `/user` observation confirms the flight is no longer in progress, with its own identity, so a warning and the landing event cannot collide |
| Worker restart | the schedule is persisted, so a due deadline is delivered on the first tick after recovery; the unique `(userId, dedupeKey)` constraint prevents duplicates |
| Destination-identity limitation | the `/user` selection exposes no destination id, so a changed landing timestamp is the flight-change signal; a destination change leaving `landsAt` unchanged cannot be distinguished and deliberately produces no duplicate |

Multiple thresholds crossed in one evaluation window all become due; each is
composed centrally (composeTravelWarning) and ingested independently.

### 2a.1 Live travel detection on Torn API v2 (2.10.3)

The deadline scheduler above can only warn about a flight the live reader
actually observes. `fetchLiveTimers()` used to require a legacy v1
`travel.traveling` boolean; the v2 `/user` response has no such field, so no
flight was observed, no deadline was persisted and no T-10 / T-5 / T-2 warning
was created. Since 2.10.3 an in-flight selection is detected from a positive
`time_left`, with `arrival_at` used as the stable landing instant and
`now + time_left` as the fallback when `arrival_at` is absent or in the past.
Legacy v1 payloads with `traveling: true` still resolve. A grounded selection
is observed as "no flight", and an entirely missing selection remains
unobserved (F13) — neither fabricates a landing or cancels a schedule.

### 2b. Cooldowns and the drug identity rule (2.10.2)

`drug_cooldown`, `medical_cooldown`, `booster_cooldown` are **three independent
registry types, three independent toggles, three independent dedupe identities
and three distinct titles/bodies** end to end: "Drug cooldown ready" /
"Medical cooldown ready" / "Booster cooldown ready", each with its own body.
Copy comes from the shared composition module
(`packages/shared/src/notification-compose.ts`), used by both the canonical
engine and the Proactive Alerts engine. A `cooldown_ready` Proactive Alert
carries `AlertDelivery.payload.cooldownKind`; the push bridge
(`evaluateAlertDeliveriesForPush`) maps it to one of
`alert_cooldown_ready_drug` / `_medical` / `_booster` (`COOLDOWN_ALERT_PUSH_TYPES`),
so the kind survives push ingestion, the title, the preference toggle and the
dedupe. Legacy rows without a payload fall back to the generic (still honest)
`alert_cooldown_ready` type. A failure in one cooldown never suppresses
another: each event is ingested independently and deduped per event.

**Drug identity rule.** Torn's drug cooldown is a general cooldown; it does not
identify which drug will be used next. The `/user` cooldowns selection exposes
only a remaining-seconds value. Stored item history can contain a last-used
drug's item id, but that is a historical fact, not a prediction of the next
use. Therefore the always-safe generic wording
"Drug cooldown ready" / "Your drug cooldown has finished. You can use drugs
again." is shipped. A specific drug name is **never** hardcoded, inferred from
the existence of a cooldown, or guessed from gameplay behavior; there is no
fragile hardcoded drug-name mapping. `composeDrugCooldown()` permits
item-specific wording **only** when a caller supplies an explicitly
`authoritative: true`, catalogued Torn item id plus its official catalog name —
and **no caller in 2.10.2 does**, so unknown, missing, conflicting, inferred
or estimated identity always falls back to generic wording.

### 2c. Timer transitions and stable occurrence ids (2.10.2)

`diffTimerTransitions()` (in `packages/shared/src/notifications.ts`) diffs the
previous and current live-timer snapshots — `TIMER_RULES` now maps
`travelLandsAt` to `travel_landed` — and returns `{ events, nextEligibleAt }`.

**The ingest loop is restored.** Between 2.0.5 and 2.10.1 the canonical
engine destructured `events` and **silently discarded them**: cooldown,
release, education, bank, landing and nerve transitions were computed and
then delivered to nothing. In 2.10.2 `evaluateTimerAndDeadlines()` iterates
every event through the single canonical `ingest()` path. Each event's copy
comes from the **central composition module**
(`packages/shared/src/notification-compose.ts`, `composeNotification` /
`composeTravelLanded` / `composeDrugCooldown`) so the same title and body
reach push, the delivery ledger and diagnostics — no scattered per-rule
strings. The actual landing uses its own stable identity and is distinct
from any pre-landing warning.

`fetchLiveTimers()` reconstructs each timer end as `now + remaining`, so the
raw end drifts with fetch latency. `diffTimerTransitions()` now takes a 5th
optional `occurrences` parameter and `trackTimerOccurrences()` maintains a
stable per-timer id that is **opened** the first time a timer is observed
active, **kept** while it stays active, and **retired** when it becomes
ready. When supplied, the stable occurrence id is used for the dedupe key
instead of the drifting reconstruction; the map is persisted in
`NotificationState.systemState` and seeded from the first active observation,
so in-flight episodes survive worker restarts and upgrades. Legacy callers
without the map fall back to `prevEnd`, which the unique constraint still
dedupes for a single observation.

### Intentionally omitted types

- **Refill available** — Torn exposes no refill-availability state or
  cooldown; deriving it from counters would be guesswork.
- **Happy-jump preparation** — inference-based and inherently speculative;
  a wrong "start your jump now" is worse than no push. May return as an
  explicitly-labeled, opt-in, inference-gated type if product evidence
  supports it.
- **In-app notification center / bell** — deliberately not built: push plus
  the Settings delivery ledger cover the need without a second inbox to
  keep honest. The app shell has no dead bell chrome.

## 3. Urgency model

Two DISTINCT vocabularies — they must never be confused:

**Registry urgency** (`critical` / `time_sensitive` / `normal` / `low`) is
TornScope's internal classification. `critical` is reserved for TornScope's
own delivery health (`capability_lost`). Ordinary game events are
`time_sensitive` (useful soon: travel, cooldowns, energy), `normal`
(deferrable: mail, milestones, summary, economy) or `low` (informational,
default OFF: sync recovery). Nothing business-as-usual is critical, so
nothing business-as-usual wakes you up unless you enabled it and it is not
quiet hours. This field drives `decideQuietHours()` only.

**Wire-level policy (2.10.1)** is what the push service actually receives.
`PUSH_DELIVERY_POLICY` in `@tornscope/shared` is generated from
`NOTIFICATION_TYPES` and passed as the **third argument** to
`web-push.sendNotification()` on every send path (first delivery, deferral
flush, retry, API test push). Before 2.10.1 no options were passed at all, so
every message inherited the library default of a **four-week TTL** and
`normal` urgency — the reason a stale cooldown could arrive hours or days
after it stopped being useful.

| Class | Examples | `Urgency` header | `TTL` | `topic` |
| --- | --- | --- | --- | --- |
| Actionable / time-bound | `alert_cooldown_ready_drug` / `_medical` / `_booster`, `drug_cooldown` / `medical_cooldown` / `booster_cooldown`, `travel_landed`, `travel_landing_10m` / `_5m` / `_2m`, `alert_oc_ready`, `alert_travel_landed`, `alert_bank_matured`, `energy_full` (2.10.1 example `travel_arrival` survives as a retired id) | `high` | 3600 s | `ts-<type>` |
| Informational / digest | `alert_bar_capped`, `mail`, `daily_summary_ready`, `significant_insight` | `normal` | 43200 s | `ts-<type>` |
| Explicit test push | `POST /api/notifications/test` | `high` | 300 s | `ts-test` |

`topic` is deterministic, ≤32 URL-safe characters and scoped **per type**
(never per episode), so a burst can be coalesced without merging two distinct
cooldown occurrences. A bare trigger id (e.g. `cooldown_ready`) resolves to
the same policy as its generated `alert_cooldown_ready` type. Unknown or
retired types get a bounded fallback (12 h / `normal`), never the four-week
default and never `undefined`. `maxDeferralAgeSeconds` governs OUR deferral
queue; `ttlSeconds` governs THE PROVIDER's retention — both must stay short
for actionable events, or the "late push" path reopens at the provider.

## 4. Quiet hours & deferral

Quiet hours are stored as minutes-since-local-midnight in the **user's
timezone** (`User.timezone`; overnight ranges like 22:30 → 07:30 supported;
`nextWallClockOccurrence` resolves the true end instant DST-safely).

The decision is centralized in `decideQuietHours`:

- **Outside quiet hours** → deliver immediately.
- **Inside quiet hours**:
  - `critical` + `bypassCritical` preference (default **true**) → deliver.
  - `critical` + bypass disabled → **suppressed**, reason `quiet_hours`.
  - `defer` types → the event is **parked, not dropped**: status `deferred`
    with `deliverAt` = quiet end and `expiresAt` = occurredAt +
    `maxDeferralAgeSeconds`.
- **Explicit user actions** (the test push) are never deferred — nothing
  about them can be stale.

When quiet hours end the worker flushes due deferred events. An event whose
`expiresAt` has passed is marked `expired` (reason `expired`) instead of
delivered — an "energy full" from 23:40 is useless at 07:30 and is never
sent as if new. Since 2.10.1 the SAME `effectiveExpiresAt()` gate also guards
the retry path: events that were never deferred have no `expiresAt`, so their
usefulness window falls back to the wire-level policy TTL. Quiet hours no
longer silently destroy events: everything that happens to them is visible in
the delivery history, and the deferred count is shown on Sync Status
(`pushHealth`).

## 5. Dedupe, rate limits, coalescing

- **Profile-level**: `NotificationEvent.userId + dedupeKey` is UNIQUE — the
  same logical event can never exist twice, no matter how many devices,
  ticks, restarts or re-evaluations occur. Keys are deterministic per type
  (e.g. `travel:<landsAt>:T-<minutes>` for 2.10.2 deadline warnings,
  `travel:landed:<landsAt>` for the actual landing,
  `cash:<source>:<sourceRef>`, `progression:<stat>:<threshold>`,
  `daily-summary:<localDate>`), never message text.
  The `travelLandsAt:ended:<stable-occurrence-id>` form is an INTERNAL
  timer-transition event key; the engine overrides it with the single
  canonical `travel:landed:<landsAt>` dedupe key before persisting
  (one landing format only, 2.10.2 F17 fix).
- **Device-level**: `NotificationDelivery.subscriptionId + eventKey +
  notificationType` is UNIQUE — restarts and retries cannot double-push to
  one device.
- **State transitions, not polling**: producers fire on crossings
  (active → ready, below → above threshold, healthy → failed, armed →
  triggered) with first-observation suppression (a producer's first run for
  a profile initializes its `NotificationState.systemState` slice silently —
  linking a profile or restarting the worker never floods).
- **Coalescing**: simultaneous sync failures become one grouped
  notification; new failures later join as a fresh episode.
- **Age guards**: source events older than `SOURCE_MAX_AGE_SECONDS` (6h) or
  the activation boundary (`enabledAt`) are never notified; imported history
  can never present itself as new.

## 6. Capability loss semantics

Access loss (`capability_denied` / `access_denied` / `key_invalid` /
`key_paused`) is CRITICAL urgency and worded honestly: "…stopped syncing.
Your existing history is **retained**; new data is no longer collected."
It is never called "sync failed", it bypasses quiet hours only when the user
allows critical bypass, and it fires once per loss episode per resource set.

## 7. Delivery lifecycle & reasons

Event statuses: `pending` → `deferred` / `delivered` / `failed` /
`suppressed` / `expired`. Delivery statuses: `pending` → `sent` / `failed`
(bounded retry) / `invalid_subscription`. "sent" means the push service
**accepted** the payload — browser-level display is never claimed.
`NotificationEvent` gained nullable 2.10.2 lifecycle columns
(`detectedAt`, `scheduledAt`, `evaluatedAt`, `dispatchedAt`,
`providerAcceptedAt`, `expiresAtReason`, `eventSource`) so detection,
scheduling, dispatch and acceptance are distinct steps — a detected event is
not automatically delivered, and an in-app record is not a successful push.

**2.10.2 lifecycle states** (shown in delivery history):
`Detected → Scheduled → Due → Dispatched → Accepted / Failed / Expired`, plus
`Deferred`, `Suppressed`, `Cancelled`, `Duplicate` and `Invalid subscription`.
Pre-2.10.2 rows read NULL on the new instants and the API omits those fields
rather than fabricating a timeline.

Machine reasons (`DELIVERY_REASONS`) with friendly labels
(`DELIVERY_REASON_LABELS`): `quiet_hours`, `disabled_by_user`,
`missing_capability`, `insufficient_confidence`, `duplicate`, `rate_limited`,
`expired`, `demo_suppressed`, `invalid_subscription`, `device_disabled`,
`stale_event`, `unsupported_browser`, `provider_rejected` (present since
2.10.1 — the push service refused the delivery). A type disabled by the user records
nothing (the user decided); every other non-delivery is recorded with its
reason and is visible in Settings → Recent deliveries with a per-row
disclosure (body, provenance, per-device outcomes).

## 8. Retry & invalid subscriptions

Transient push failures retry with bounded backoff
(`RETRY_BACKOFF_MINUTES` = 5 / 25 / 125 minutes, attempts capped). 404/410
responses revoke the subscription immediately (status
`invalid_subscription`), stop all retries, and the dead endpoint is purged
by maintenance after 30 days. Endpoints failing the structural guard
(`checkPushEndpoint`: HTTPS-only, port 443, no credentials, private-range
literal IPs and internal hostnames) are revoked, never POSTed. At subscribe
time the guard is defense-in-depth: structural validation **plus** a DNS
resolution check (`assertPublicEndpoint`) that refuses endpoints resolving
to non-public addresses.

**Expiry beats retry (2.10.1).** Before 2.10.1 a `failed` event had no
expiry check at all, so the backoff ladder could deliver a cooldown push more
than two hours after the fact. Both `flushDeferredForUser()` and
`retryFailedForUser()` now start with `now > effectiveExpiresAt(event)`:
deferred events use their stored `expiresAt`, non-deferred failures use
`occurredAt + policy TTL`. An expired event is retired **honestly** —
`NotificationEvent.status = "expired"`, `reason = "expired"`, and its still
unfinished device rows become `suppressed` / `expired` — never silently
dropped and never delivered late. A retry is never scheduled beyond the
expiry instant; the delivery row is closed with `lastError = "expired"`
instead. Waiting / deferred / failed counts, the last error and the last
successful push are visible on Sync Status (`pushHealth`).

## 9. Privacy model

- Payloads carry title/body/click-target only — no API keys, no raw Torn
  payloads, no internal diagnostics, no identifiers beyond the tag used for
  browser-side grouping.
- `sensitiveDetails` (default OFF) controls whether bodies may contain
  amounts/senders/item names; default bodies stay generic on lock screens.
- The delivery history never exposes endpoint URLs; devices render as
  coarse user-agent labels.
- Multi-user: every query is userId-scoped; a subscription is re-bound to
  the session that proves ownership; the shared demo profile accepts no
  mutations.

## 10. Demo mode

Demo profiles are never evaluated by the notification worker and the global
demo guard blocks all notification mutations, so a demo session can never
emit a real push. The demo seed writes a small synthetic ledger (delivered,
expired, suppressed, test) to a pair of clearly-labeled demo devices so the
Settings UI can be explored safely.

## 11. API

- `GET /api/notifications` — status: devices + resolved preferences
  (toggles normalized to canonical type ids, `bypassCritical`, `typeConfig`
  resolved with defaults).
- `POST /api/notifications/preferences` — partial update: toggles,
  sensitiveDetails, quiet hours, `bypassCritical`, `typeConfig`
  (`TypeConfigSchema`-validated, merged over stored values).
- `GET /api/notifications/history` — the 50 most recent logical events with
  per-device delivery outcomes (user-scoped).
- `POST /api/notifications/subscribe` — device lifecycle, **20 / 10 min per
  IP** (the only per-IP notification limiter; endpoint registration is the one
  push action that writes a subscription row).
- `POST /api/notifications/unsubscribe` / `disable-device` /
  `preferences` — **30 / 10 min per user** (shared `notif-write` bucket).
- `POST /api/notifications/test` — real pipeline, this device only,
  **5 / min per user**, labeled "TornScope test", recorded in the ledger.
- `GET /api/notifications/vapid-public-key` — browser subscription bootstrap.

## 12. Device model

Preferences (toggles, thresholds, quiet hours) are **profile-level**; push
enablement and subscriptions are **device-level**. One logical event = one
event row; delivery = one attempt per active subscribed device. The Settings
device list shows each registration (coarse label, created date) and allows
revoking any of them; the current browser identifies itself by its endpoint.

## 13. Service worker

`apps/web/static/sw.js` handles `push` (JSON payload with graceful
fallback, icon/badge, renotify) and `notificationclick` (focus an existing
TornScope tab and navigate to the payload's `url`, else open a new window).
The click target comes only from the payload TornScope composed — no
arbitrary URL injection surface. There is deliberately no offline cache.

## 14. Retention & observability

Maintenance (daily, canonical scheduler/maintenance path) purges delivery
ledger rows and revoked subscriptions after 30 days and logical events after
90 days. The worker logs a per-tick summary (users evaluated, failures); it
never logs raw payloads, endpoint URLs, VAPID keys or webhook URLs — only
endpoint hosts and machine error kinds. This is aggregate/worker logging, not
a statement about the user's own data: the **owning user's own delivery
history** (Settings → Recent deliveries, `GET /api/notifications/history`) is
user-scoped and **does** show titles and bodies by design, with per-device
outcomes.

**2.10.2 observability.** Two layers, both derived from the caller's OWN rows:

- **Event-level lifecycle timeline (delivery history).** Each entry now carries
  nullable lifecycle instants — `detectedAtSec`, `scheduledAtSec`,
  `evaluatedAtSec`, `dispatchedAtSec`, `providerAcceptedAtSec`, `eventSource`,
  `expiresAtSec` — plus the stable `dedupeKey`, the machine-readable
  `expiresAtReason`, and per-device `providerAcceptedAtSec`
  (`NotificationHistoryResponseSchema`). Pre-2.10.2 rows have NULL / absent
  lifecycle fields and are rendered as "not recorded", never fabricated.
- **Aggregate `pushHealth` (Sync Status → Web Push, `GET /api/sync/health`).**
  Extended in 2.10.2 beyond the 2.10.1 waiting/deferred/failed counts with
  real `groupBy` totals and a real SQL `AVG` over the WHOLE ledger:
  `detectedCount` (events with a recorded detection instant),
  `dispatchedCount` (events with a recorded dispatch instant),
  `acceptedCount` (events with provider acceptance), `expiredCount`,
  `suppressedCount`, `failureCategories` (reason + count),
  `avgSchedulingDelaySec`, `lastProviderAcceptedAt`, `scheduledDeadlines`
  (armed FUTURE warnings) and `nextDeadlineAt`. All 11 new fields are
  OPTIONAL for deploy-order tolerance: a 2.10.2 web build talking to a
  2.10.1 API defaults them to 0 / empty / null instead of crashing.
  No BullMQ/Redis reads, no infrastructure topology in a user-facing payload.

**Honest delivery reporting.** Application detection, application dispatch,
provider acceptance and actual device presentation are kept strictly
separate. The payload carries
`deliveryConfirmation: "provider-acceptance-only"` — TornScope does **not**
claim that any device displayed a notification. Provider acceptance is not a
display receipt; Web Push has no read receipts.

## 15. Known limitations

- Push delivery proves acceptance by the push service, not display on a
  lock screen (Web Push has no read receipts).
- Rate limiting is in-memory per process (single-node deployment); the
  documented horizontal-scaling caveat applies.
- The worker evaluates stored data at most every 120s — "energy full" can
  lag a bars snapshot by up to ~2 minutes plus collection cadence. Due travel
  deadlines (2.10.2) bypass this throttle via a DB-only check (§2a), so a
  T-2 warning is not quantized away. The check pages through EVERY
  non-demo profile with an active device (filtered + ordered, no arbitrary
  500-row cap), and a just-due deadline is armed for one tick so a worker
  restart during the window still forces an evaluation.
- Nerve notifications still require the live-timer fetch (nerve is not in
  stored bar snapshots).
- **Destination identity (2.10.2):** the `/user` selection exposes no
  destination id, so a changed landing timestamp is the flight-change signal;
  a destination change leaving `landsAt` unchanged cannot be distinguished
  and deliberately produces no duplicate (§2a).
- Timer ends are reconstructed as `now + remaining`, so absolute instants
  drift by fetch latency; stable occurrence ids absorb the drift (§2c).
- The current-device identification query parameter (endpoint in the GET
  URL) is a known trade-off documented in the audit; it never appears in
  logs or the ledger.
- Demo devices point at an unresolvable `.example` host by design; they
  never receive anything.
