import { Queue, Worker, type ConnectionOptions, type Processor } from "bullmq";
import {
  createSyncQueueOptions,
  SCHEDULER_QUEUE,
  SCHEDULER_TICK_JOB_ID,
  SCHEDULER_TICK_JOB_NAME,
  SYNC_QUEUE,
  type SyncJobData as SharedSyncJobData,
} from "@tornscope/shared";

/**
 * BullMQ wiring. Two queues:
 * - tornscope-sync: one job per (user, resource) sync, concurrency 1 to stay
 *   polite to the Torn API (the torn-api client limiter spaces requests too).
 * - tornscope-scheduler: a repeating tick that enqueues due resources.
 *
 * Queue/job names live in @tornscope/shared (queues.ts) so the API and the
 * worker can never drift apart.
 */

export interface SyncJobData extends SharedSyncJobData {}

// AUD-40: the `ioredis` dependency in apps/worker/package.json is kept even
// though this module only passes a URL string to BullMQ: the docker-compose
// worker healthchecks run `node -e 'require("ioredis")'` against Redis, so
// the package must stay resolvable in the worker image. Removing it breaks
// the healthcheck, not the queue wiring.
export function connectionOptions(redisUrl: string): ConnectionOptions {
  return { url: redisUrl };
}

export function createSyncQueue(redisUrl: string): Queue<SyncJobData> {
  // AUD-04: attempts/backoff/retention defaults live in the shared factory
  // (@tornscope/shared queues.ts) so the API producer inherits the same
  // policy — never hand-roll defaultJobOptions here again.
  return new Queue<SyncJobData>(SYNC_QUEUE, createSyncQueueOptions({ url: redisUrl }));
}

export function createSyncWorker(redisUrl: string, processor: Processor<SyncJobData>): Worker {
  return new Worker<SyncJobData>(SYNC_QUEUE, processor, {
    connection: connectionOptions(redisUrl),
    concurrency: 1,
    // Long initial backfills run far longer than the default 30s lock.
    lockDuration: 30 * 60_000,
    // Renew the lock while a job runs so long backfills are never stolen.
    lockRenewTime: 60_000,
  });
}

export function createSchedulerQueue(redisUrl: string): Queue {
  return new Queue(SCHEDULER_QUEUE, { connection: connectionOptions(redisUrl) });
}

export function createSchedulerWorker(redisUrl: string, processor: Processor): Worker {
  return new Worker(SCHEDULER_QUEUE, processor, {
    connection: connectionOptions(redisUrl),
    concurrency: 1,
    lockDuration: 5 * 60_000,
  });
}

/** Register the repeating 60s tick (idempotent thanks to a fixed jobId). */
export async function registerSchedulerTick(schedulerQueue: Queue): Promise<void> {
  await schedulerQueue.add(
    SCHEDULER_TICK_JOB_NAME,
    {},
    {
      repeat: { every: 60_000 },
      jobId: SCHEDULER_TICK_JOB_ID,
      removeOnComplete: 10,
      removeOnFail: 10,
    }
  );
}
