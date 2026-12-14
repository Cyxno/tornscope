import pino from "pino";
import { clampIntEnv } from "@tornscope/shared";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: {
    // Defense in depth: never log secrets even if they end up in an object.
    // AUD-54 (F-7): widened to the same name set as the API loggers — push
    // `endpoint` embeds the subscription capability token; `auth`/`p256dh`
    // are push key material; `token`/`encryptedKey` are credential material.
    paths: [
      "apiKey", "api_key", "key", "*.apiKey", "*.api_key", "*.key", "authorization",
      "endpoint", "token", "url", "p256dh", "auth", "encryptedKey",
      "*.endpoint", "*.token", "*.url", "*.p256dh", "*.auth", "*.encryptedKey",
    ],
    censor: "[REDACTED]",
  },
});

export const env = {
  databaseUrl: process.env.DATABASE_URL ?? "",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  tornBaseUrl: process.env.TORN_API_BASE_URL ?? "https://api.torn.com/v2",
  tornMinRequestIntervalMs: Number(process.env.TORN_API_MIN_REQUEST_INTERVAL_MS ?? 700),
  /**
   * Requested initial history window in days (default 180). Configurable via
   * TORN_SYNC_INITIAL_HISTORY_DAYS — 30, 90, 180, 365 ... are all valid; the
   * value is not capped at 180, only clamped to a sane 1..3650 range.
   */
  initialHistoryDays: Math.max(1, Math.min(3650, Math.round(Number(process.env.TORN_SYNC_INITIAL_HISTORY_DAYS ?? 180)) || 180)),
  encryptionKey: process.env.API_KEY_ENCRYPTION_KEY ?? "",
  /**
   * Proactive Alerts engine (2.9.0). Disabling ALERTS_ENABLED stops new
   * evaluation AND dispatch; existing pending deliveries are retained, never
   * deleted. Numeric values are clamped to safe ranges — a stray value
   * degrades to the default instead of wedging the delivery loop.
   */
  /**
   * Early daily snapshot trigger (2.14.3): enqueue one torn_catalog sync
   * on the first scheduler tick of a UTC day that has no price snapshot
   * yet, instead of waiting for the per-user daily anchor. Idempotent by
   * the snapshot DB unique constraint; at most one extra Torn catalog
   * call per day. Set SNAPSHOT_EARLY_TRIGGER_ENABLED=false to opt out.
   */
  snapshotEarlyTrigger: {
    enabled: !/^(false|0|off|no)$/i.test((process.env.SNAPSHOT_EARLY_TRIGGER_ENABLED ?? "").trim()),
  },
  alerts: {
    enabled: !/^(false|0|off|no)$/i.test((process.env.ALERTS_ENABLED ?? "").trim()),
    discordTimeoutMs: clampIntEnv(process.env.DISCORD_WEBHOOK_TIMEOUT_MS, 8000, 1000, 30_000),
    deliveryMaxRetries: clampIntEnv(process.env.ALERT_DELIVERY_MAX_RETRIES, 5, 0, 10),
  },
} as const;

// AUD-41: clampIntEnv imported from @tornscope/shared (was a local copy,
// byte-identical to the API's clampInt).
