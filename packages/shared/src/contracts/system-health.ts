/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { DataFreshnessEntrySchema } from "../freshness.js";

/* -------------------------------------------------------------------------- */
/* System Health (2.0)                                                         */
/* -------------------------------------------------------------------------- */

export const SystemHealthResponseSchema = z.object({
  generatedAt: z.number(),
  services: z.object({
    api: z.object({ status: z.literal("ok"), version: z.string(), gitSha: z.string(), environment: z.string() }),
    database: z.object({ status: z.string() }),
    redis: z.object({ status: z.string() }),
    // AUD-06: lastTickDurationMs is additive/optional — duration of the last
    // COMPLETED scheduler tick from the worker heartbeat payload (null on
    // legacy plain-timestamp heartbeats / before the first completed tick).
    worker: z.object({ status: z.string(), heartbeatAgeSeconds: z.number().nullable(), lastTickDurationMs: z.number().nullable().optional() }),
    tornApi: z.object({ status: z.enum(["ok", "degraded", "unknown"]), lastSuccessAt: z.number().nullable(), note: z.string() }),
  }),
  sync: z.object({
    running: z.boolean(),
    failingResources: z.array(z.object({ resource: z.string(), state: z.string(), lastErrorKind: z.string().nullable() })),
    lastSuccessAt: z.number().nullable(),
    queue: z.object({
      waiting: z.number(),
      active: z.number(),
      delayed: z.number(),
      failed: z.number(),
      oldestOutstandingAt: z.number().nullable(),
      // AUD-05 (additive): worker-recorded FINAL sync failures — cumulative
      // counter + last occurrence (epoch sec). Distinct from `failed`
      // above, which is the current BullMQ failed-set size (technical
      // failures only; handled business failures complete in BullMQ).
      finalFailedJobs: z.number().optional(),
      lastFinalFailureAt: z.number().nullable().optional(),
      // F-02 (additive): the final-failure total split by queue fate —
      // handled business failures (job completed in BullMQ) vs technical
      // BullMQ failures (attempts exhausted). Absent on legacy snapshots.
      finalFailedHandledJobs: z.number().optional(),
      finalFailedTechnicalJobs: z.number().optional(),
      // AUD-25 restant (WS9): whether the global counts above are VISIBLE to
      // this caller (owner, non-demo) or withheld zero placeholders for a
      // guest/demo profile. Additive/optional so older payloads stay valid;
      // the service always sets it (true only in the owner-visible branch).
      queueVisible: z.boolean().optional(),
    }),
  }),
  freshness: z.array(DataFreshnessEntrySchema),
});
export type SystemHealthResponse = z.infer<typeof SystemHealthResponseSchema>;

