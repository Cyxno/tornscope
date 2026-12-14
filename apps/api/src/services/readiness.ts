/**
 * Readiness probes for /api/ready. Pure orchestration, no Fastify: all
 * side-effecting checks are injected, so the status logic is unit-testable
 * without a live stack.
 *
 * Never touches the Torn API; the returned checks carry no credentials,
 * connection strings or topology details.
 *
 * Migration state is intentionally not probed directly: in every supported
 * deployment (Docker Compose, CI) the API process only starts after the
 * `migrate` service has completed `prisma migrate deploy`, so a reachable
 * database plus a live worker implies an up-to-date schema.
 */

/** A worker heartbeat older than this (the key TTL is 180s) counts as stale. */
export const WORKER_HEARTBEAT_MAX_AGE_MS = 180_000;

/** Redis key the worker touches on every scheduler tick (apps/worker). */
export const WORKER_HEARTBEAT_KEY = "tornscope:worker:heartbeat";

export interface ReadinessChecks {
  database: string;
  redis: string;
  worker: string;
}

/** Minimal Redis surface used by the probe (mirrors RedisLike). */
export interface ReadinessRedis {
  ping(): Promise<string>;
  get(key: string): Promise<string | null>;
}

export interface WorkerHeartbeat {
  /** Epoch ms of the last COMPLETED scheduler tick (null when unreadable). */
  at: number | null;
  /** Duration (ms) of that tick; null on legacy plain-timestamp payloads. */
  durationMs: number | null;
}

/**
 * Parse the worker heartbeat payload (AUD-06). Current format is JSON
 * `{at, durationMs}` written ONLY after a completed scheduler tick; legacy
 * payloads were a bare millisecond timestamp string and stay readable so a
 * rolling deploy never reads as a dead worker. Anything else -> nulls.
 */
export function parseWorkerHeartbeat(raw: string | null): WorkerHeartbeat {
  if (raw === null) return { at: null, durationMs: null };
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const at = typeof parsed.at === "number" && Number.isFinite(parsed.at) ? parsed.at : null;
      const durationMs = typeof parsed.durationMs === "number" && Number.isFinite(parsed.durationMs) && parsed.durationMs >= 0 ? parsed.durationMs : null;
      return { at, durationMs };
    } catch {
      return { at: null, durationMs: null };
    }
  }
  const numeric = Number(trimmed);
  return Number.isFinite(numeric) && trimmed !== "" ? { at: numeric, durationMs: null } : { at: null, durationMs: null };
}

export interface ReadinessDeps {
  /** Must reject when PostgreSQL is unreachable. */
  dbPing: () => Promise<unknown>;
  /** Runs fn with the queue Redis connection (connection itself may fail/hang). */
  withRedis: <T>(fn: (redis: ReadinessRedis) => T) => Promise<T>;
  now?: () => number;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms)),
  ]);
}

/** Runs every dependency probe and reports an unambiguous ready/not_ready verdict. */
export async function checkReadiness(
  deps: ReadinessDeps
): Promise<{ checks: ReadinessChecks; ready: boolean }> {
  const now = deps.now ?? Date.now;
  const checks: ReadinessChecks = { database: "unreachable", redis: "unreachable", worker: "unreachable" };
  let ready = true;

  try {
    await deps.dbPing();
    checks.database = "ok";
  } catch {
    ready = false;
  }

  // Redis and the worker heartbeat share a failure domain (the queue
  // connection), so one guard covers both.
  try {
    const redis = await withTimeout(deps.withRedis((r) => r), 5000);
    const pong = await withTimeout(redis.ping(), 3000);
    checks.redis = pong === "PONG" ? "ok" : "unreachable";
    if (pong !== "PONG") ready = false;

    const beat = await withTimeout(redis.get(WORKER_HEARTBEAT_KEY), 2000);
    const { at } = parseWorkerHeartbeat(beat);
    const recent = at !== null && now() - at < WORKER_HEARTBEAT_MAX_AGE_MS;
    checks.worker = recent ? "ok" : "stale";
    if (!recent) ready = false;
  } catch {
    checks.redis = "unreachable";
    checks.worker = "unreachable";
    ready = false;
  }

  return { checks, ready };
}
