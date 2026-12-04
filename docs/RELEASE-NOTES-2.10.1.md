# Release notes — 2.10.1

**Type:** patch (bugfixes, reliability, observability, documentation). No new
triggers, no schema migration, no new environment variables.

## Fixed

### Web Push: new alerts were starved by older ones
`evaluateAlertDeliveriesForPush()` re-read every `AlertDelivery` since the
push-activation boundary on every tick, ordered oldest-first with `take: 20`.
Once a profile had more than 20 committed alerts, those 20 oldest rows (all
absorbed as duplicates by `ingest`) permanently filled the batch and a newly
committed alert — most visibly `cooldown_ready` — never reached Web Push again.

The bridge now uses a persistent cursor stored in the existing
`NotificationState.systemState` JSON slice (`alertPushCursorAtSec`), keyed on
`createdAt` (commit order, not fact time). A backlog larger than one batch
drains across ticks instead of being skipped.

**Upgrade behavior:** on the first 2.10.1 tick the cursor is absent, so it is
initialized to `now()` and **no historical alert is replayed**. Existing
self-hosters get no duplicate pushes and no inbox-history rewrite. Only alerts
committed after the upgrade are eligible. No migration is required.

### Web Push: stale pushes arrived hours late
`flushDeferredForUser()` only checked `expiresAt` for deferred events, and
`retryFailedForUser()` had no expiry check at all — the 5 / 25 / 125-minute
backoff ladder could deliver a "cooldown ready" push more than two hours after
the fact. Both paths now share one `effectiveExpiresAt()` gate: deferred events
use their stored `expiresAt`, non-deferred failures fall back to the policy
TTL. Expired events are recorded honestly (`status: expired`, `reason:
expired`; device rows `suppressed` / `expired`) instead of disappearing or
being delivered late. A retry is never scheduled beyond the expiry instant.

### Web Push: provider-level TTL / urgency / topic were missing
No options were passed to `web-push`'s `sendNotification()`, so every trigger
inherited the library default (**four-week TTL**, `normal` urgency). A new
central `PUSH_DELIVERY_POLICY` in `@tornscope/shared` is generated from the
existing `NOTIFICATION_TYPES` registry and is now passed as the third argument
on every send path (first delivery, deferral flush, retry, and the API test
push):

| Class | Types (examples) | `Urgency` | `TTL` |
| --- | --- | --- | --- |
| Actionable / time-bound | cooldown ready, OC ready, travel landed, bank matured, energy full, travel arrival | `high` | 3600 s (1 h) |
| Informational / digest | bar capped, mail, milestones, daily summary, insights | `normal` | 43200 s (12 h) |
| Explicit test push | `POST /api/notifications/test` | `high` | 300 s |

Each type also gets a deterministic `topic` (≤32 URL-safe chars) so a burst of
the same kind can be coalesced without merging distinct episodes. Unknown or
retired types get a bounded fallback — never the four-week default.

### Cooldown episodes had an unstable identity
`fetchLiveTimers()` reconstructs a cooldown end as `now + remaining` on every
`/user` call, so `prevEndSec` drifts with fetch latency and was not a safe
episode identity. `cooldown_ready` now keeps a **per-kind occurrence id** in
`AlertRule.lastState.cooldownOccurrences`, seeded from the first observation of
an active cooldown and retired when the cooldown becomes ready. A subsequent
cooldown of the same kind therefore always opens a fresh episode, while a
fluctuating reconstruction can no longer mint a second one. The occurrence map
is keyed per kind because one rule may watch drug, booster and medical at once.

**Upgrade behavior:** on the first 2.10.1 evaluation an existing rule's
`lastState.timers` seeds the occurrence id with its existing `prevEnd`, so the
dedupe key is unchanged and an in-flight cooldown does not produce a duplicate
push. Existing inbox history is untouched.

## Observability

`GET /api/sync/health` now returns a `pushHealth` block, shown on the existing
Sync Status page (no new page, no new route): real totals of waiting / deferred
/ failed events, the most recent failure reason (event + per-device ledger),
the last successful push and the age of the oldest unfinished event. Counts
come from a single `groupBy` over the caller's own rows — no BullMQ reads, no
infrastructure topology in a user-facing payload.

## Documentation

README version indicator, Docker tag table (now maintenance-free: points at
`TORNSCOPE_VERSION` in `.env.example`, rolling tags described as `2` / `2.x` /
`latest`), feature summary (Alerts row added, Notifications row corrected),
known limitations, "Current focus / Next up" and release-notes links all
brought back in line with the code. `.env.example` and every workspace package
are pinned/bumped to `2.10.1`. `docs/ALERTS.md` and `docs/NOTIFICATIONS.md`
describe the new delivery policy.

## Compatibility

- No Prisma schema change and no migration.
- No new environment variables; no changes required to Compose files.
- No new triggers, no changes to trigger configuration or the in-app
  `/changelog` data shape.
- Quiet hours still **defer** (never drop); episode closing on real recovery
  is unchanged. There is still no "override quiet hours" feature.
