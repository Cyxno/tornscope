# ADR-0002 — Shared queue factory in `@tornscope/shared`

- **Status:** Accepted (AUD-04, 2.16.0 remediation)
- **Date:** 2026-12-15

## Context

The worker defined retry/retention defaults on its BullMQ Queue while the
API producer constructed `new Queue(SYNC_QUEUE, { connection })` with no
`defaultJobOptions` and sent only `{ jobId }` on `add()`. Manual, initial
and backfill jobs from the API silently missed the retry policy (audit
I-1): e.g. a first-sync job got `attempts: 1` semantics the worker never
intended.

## Decision

Queue names, job names/ids and the job policy (`attempts: 2`, fixed 60 s
backoff, `removeOnComplete`/`removeOnFail` count 500) live **once** in
`packages/shared/src/queues.ts` (`SYNC_DEFAULT_JOB_OPTIONS`,
`createSyncQueueOptions`, `buildSyncJobOptions`). Both apps construct their
Queue through the factory and API producers pass `buildSyncJobOptions(jobId)`
explicitly. `@tornscope/shared` stays dependency-free: the factory returns
plain option objects; each app passes them to its own BullMQ/ioredis client
(same pattern as the shared Redis-options helper, ADR-0002/AUD-41).

## Consequences

- Retry/retention policy cannot diverge between producer and consumer again.
- The failed set (retention 500) doubles as dead-letter retention; final
  failures are surfaced via the failed-jobs snapshot (AUD-05), replay is an
  operator procedure ([runbook](../runbooks/dlq-replay.md)), never automatic.
- Changing attempts/backoff is a one-line shared change; tests pin the
  wiring on both sides.
