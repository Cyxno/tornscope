/**
 * Shared Redis/BullMQ plumbing helpers (AUD-41/A6).
 *
 * PURE by design: this module imports neither bullmq nor ioredis — each app
 * constructs its own clients (api/worker have different dependency graphs)
 * and passes them in. What was duplicated verbatim in both apps
 * (`apps/api/src/redis.ts` ≡ `apps/worker/src/redis.ts`) lives here once:
 * the minimal Redis surface TornScope uses, extracted from a BullMQ queue's
 * client with strict types instead of `any`.
 */

/** Minimal Redis surface used by TornScope probes/bookkeeping. */
export interface RedisLike {
  ping(): Promise<string>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", ttlSeconds: number): Promise<unknown>;
}

/**
 * Structural queue shape: anything with a promise-valued `client` (a BullMQ
 * Queue qualifies) — no bullmq type import needed here.
 */
export interface QueueClientSource {
  client: PromiseLike<unknown>;
}

/** Extract the typed minimal Redis surface from a queue's client. */
export async function queueRedis(queue: QueueClientSource): Promise<RedisLike> {
  return (await queue.client) as unknown as RedisLike;
}

/**
 * Pure BullMQ connection-options builder ({ url } ioredis shorthand).
 * Apps pass the result to their own `new Queue(name, { connection })`;
 * shared stays dependency-free (see queues.ts createSyncQueueOptions).
 */
export function redisConnectionOptions(url: string): { url: string } {
  return { url };
}
