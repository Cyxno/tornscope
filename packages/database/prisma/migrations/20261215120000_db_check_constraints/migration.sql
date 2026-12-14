-- TornScope 2.16.0 (AUD-26 / D-1) — DB-level invariant backstop for the
-- stringly-typed status/range fields that were previously enforced only by
-- application Zod schemas. Worker/seed/direct-SQL writers can no longer
-- persist junk vocabulary or out-of-range values unnoticed.
--
-- EXPAND ONLY: this migration adds CHECK constraints and nothing else — no
-- column, table or index is created, altered or removed, and no row is
-- rewritten. Adding a CHECK validates existing rows; a violating legacy
-- row would fail the deploy at the one-shot migrate gate (before any
-- 2.16.0 app code starts) instead of corrupting silently. That is the
-- repo's established fail-fast deploy contract.
--
-- SAFETY EVIDENCE (machine-checked in
-- packages/database/tests/migration-safety.test.ts + live rehearsal):
-- every allowed value below is the exact vocabulary of the shared const /
-- Zod enum that owns the field, cross-checked against every writer in
-- apps/, packages/ and scripts/ (services, worker engines, repositories,
-- seed, repair scripts) and against git history. The migration was
-- rehearsed live on PostgreSQL 16 against (a) an empty database and
-- (b) a database migrated to the previous head, demo-seeded, and loaded
-- with boundary rows for every allowed value (feeBps 0 and 10000,
-- frequencySeconds 60 and 604800 writer-clamp bounds, every status
-- literal). Pre-deploy rehearsal query
-- shape on a production copy:
--   SELECT count(*) FROM "User" WHERE "role" NOT IN ('owner','user');
-- (analogous per constraint; all must be 0 before deploy).
--
-- DELIBERATELY EXCLUDED (would break legitimate existing/production rows
-- or fight documented design):
-- * Any quantity bound. Signed quantity is deliberate design (C-06):
--   adjustments may be negative, deposit/withdrawal rows carry 0, and a
--   position may transiently sit at/below zero. NO qty>0-style check.
-- * NotificationEvent "expiresAt" > "createdAt": a hard usefulness
--   deadline may already have elapsed when the event is persisted
--   (worker notifications engine, deadlineElapsed path), so an
--   already-past expiresAt is legitimate there.
-- * Torn-provided open vocabularies (TravelEvent.status,
--   OrganizedCrime.status, FactionArmoryEvent.action, SyncState
--   stopReason/lastErrorKind, ...) — owned by the upstream payload.
-- * AlertChannel.type (documented as additive for future channels).
-- * TradingWatchlistItem min<=max (no service/Zod cross-field proof).
-- * CompanionToken "expiresAt" > "createdAt": creation always satisfies
--   it (min 1-day lifetime), but backdating expiresAt is a legitimate
--   elapsed/revoked-token path (direct update; exercised by the
--   companion expiry test simulating an elapsed token), and a table
--   CHECK cannot distinguish creation-time from later updates. Proven
--   unsafe against the full live suite; deliberately omitted.
--
-- Rollback: application-only (repo model: expand-only + app rollback).
-- The constraints are harmless to older app code; removing them is a
-- forward migration if ever needed, never a data migration.

-- User.role — writers: auth/me/maintenance create role 'user' (schema
-- default), demo seed + owner path use 'owner'. No other value exists in
-- code or git history.
ALTER TABLE "User"
  ADD CONSTRAINT "User_role_valid" CHECK ("role" IN ('owner', 'user'));

-- SyncState.status — claim writes 'running'; completeResource writes
-- 'idle' (success) or 'failed'; capability loss writes
-- 'capability_denied'. 'success' is retained as a legacy/direct-write
-- value (written by older tests/direct SQL; never by current producers)
-- so existing rows can never violate.
ALTER TABLE "SyncState"
  ADD CONSTRAINT "SyncState_status_valid" CHECK ("status" IN ('idle', 'running', 'failed', 'capability_denied', 'success'));

-- SyncState.frequencySeconds — ensured defaults are positive and the
-- setter clamps to 60..604800; no writer emits 0 (no pause sentinel).
ALTER TABLE "SyncState"
  ADD CONSTRAINT "SyncState_frequencySeconds_positive" CHECK ("frequencySeconds" > 0);

-- SyncCategoryState.status — schema-documented set, written by the sync
-- handlers ('active' / 'source_exhausted' / 'access_denied' / 'failed').
ALTER TABLE "SyncCategoryState"
  ADD CONSTRAINT "SyncCategoryState_status_valid" CHECK ("status" IN ('active', 'access_denied', 'source_exhausted', 'failed'));

-- SyncRun.status — recordSyncRun callers write exactly these four.
ALTER TABLE "SyncRun"
  ADD CONSTRAINT "SyncRun_status_valid" CHECK ("status" IN ('success', 'failed', 'skipped', 'recovered'));

-- SavedDeal — DEAL_STATUSES / DEAL_CHANNELS (shared/deal.ts) and the
-- calculator's feeBps range 0..10000 (Zod min/max mirror it).
ALTER TABLE "SavedDeal"
  ADD CONSTRAINT "SavedDeal_status_valid" CHECK ("status" IN ('watching', 'interested', 'purchased', 'sold', 'rejected'));
ALTER TABLE "SavedDeal"
  ADD CONSTRAINT "SavedDeal_channel_valid" CHECK ("channel" IN ('item_market', 'item_market_anonymous', 'bazaar', 'direct_trade'));
ALTER TABLE "SavedDeal"
  ADD CONSTRAINT "SavedDeal_feeBps_range" CHECK ("feeBps" >= 0 AND "feeBps" <= 10000);

-- NotificationEvent.status — NOTIFICATION_EVENT_STATUSES (shared/
-- notifications.ts); the six literals exhaust every writer.
ALTER TABLE "NotificationEvent"
  ADD CONSTRAINT "NotificationEvent_status_valid" CHECK ("status" IN ('pending', 'deferred', 'delivered', 'failed', 'suppressed', 'expired'));

-- NotificationDelivery.status — DELIVERY_STATUSES (shared/notifications.ts,
-- includes the event-level 'deferred' member of the shared vocabulary).
ALTER TABLE "NotificationDelivery"
  ADD CONSTRAINT "NotificationDelivery_status_valid" CHECK ("status" IN ('pending', 'deferred', 'sent', 'failed', 'invalid_subscription', 'suppressed'));

-- Goal.status — GOAL_STATUSES (shared/goals.ts).
ALTER TABLE "Goal"
  ADD CONSTRAINT "Goal_status_valid" CHECK ("status" IN ('active', 'achieved', 'archived'));

-- Trading journal — TRADING_TRANSACTION_TYPES / _SOURCES /
-- TRADING_QUANTITY_SOURCES / TRADING_PRICE_TARGET_DIRECTIONS
-- (shared/trading.ts). Quantity itself is intentionally unconstrained
-- (see exclusion note above).
ALTER TABLE "TradingTransaction"
  ADD CONSTRAINT "TradingTransaction_type_valid" CHECK ("type" IN ('buy', 'sell', 'adjustment', 'deposit', 'withdrawal'));
ALTER TABLE "TradingTransaction"
  ADD CONSTRAINT "TradingTransaction_source_valid" CHECK ("source" IN ('manual', 'imported', 'system'));
ALTER TABLE "TradingPosition"
  ADD CONSTRAINT "TradingPosition_quantitySource_valid" CHECK ("quantitySource" IN ('manual', 'imported', 'mixed'));
ALTER TABLE "TradingPriceTarget"
  ADD CONSTRAINT "TradingPriceTarget_direction_valid" CHECK ("direction" IN ('below', 'above'));

-- Alerts — ALERT_DELIVERY_STATUSES (shared/alerts.ts) for the logical
-- delivery; channel deliveries use their documented four-value set
-- (schema comment; dispatch writes pending/sent/failed, 'suppressed'
-- retained from the documented lifecycle).
ALTER TABLE "AlertDelivery"
  ADD CONSTRAINT "AlertDelivery_status_valid" CHECK ("status" IN ('pending', 'sent', 'failed', 'suppressed', 'deferred'));
ALTER TABLE "AlertChannelDelivery"
  ADD CONSTRAINT "AlertChannelDelivery_status_valid" CHECK ("status" IN ('pending', 'sent', 'failed', 'suppressed'));
